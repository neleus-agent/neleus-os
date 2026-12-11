/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The cross-domain link-traversal candidate producer.
 *
 * THE INTERACTION THIS SERVES, as a user would put it: "if you select that search for cross domain, and you
 * would type in engineering, you would see all nodes that have a cross domain link to the engineering
 * department."
 *
 * ⚠ THE TYPED TEXT RESOLVES AN ANCHOR — IT DOES NOT FILTER RESULTS, and getting that backwards builds
 * a plausible, wrong feature. `engineering` names the *starting node*, not a property of the answers.
 * Anchor resolution therefore happens BEFORE this module and before the route: the operator searches
 * normally, sees the candidates, and PICKS one — because when several nodes match `engineering`, a
 * silent choice changes every single result. The route takes the resolved anchor as `:id`; by the time
 * we are here, the ambiguity is already settled by a human. The optional `search` this producer's
 * caller supports is a *post-traversal filter on the connected set*, which is a different thing
 * wearing a similar name, and it is documented as such at the route.
 *
 * WALKED INSIDE THE AUTHORISED SET, NOT FILTERED AFTER IT. Every recursive step
 * tests membership of the id set resolved by services/search/authorisedSet.ts. This is not belt and
 * braces on top of the where clause — it is the only thing that closes the path channel, because the
 * PATH is a second output: an edge resolved after the fact hands back sourceNodeId/targetNodeId for
 * nodes the caller cannot see, while the node list looks clean. A node the caller may not see is
 * never in the graph being walked, so it cannot appear in a path, cannot be counted as a hop, and
 * cannot be reached THROUGH. That last one is a deliberate semantic: a match reachable only via an
 * invisible node is not a justification anyone could show an auditor.
 *
 * DIRECTION IS SEMANTIC. `NodeLink` is directional and the types are asymmetric — GOVERNS and
 * RAISED_BY mean different things read backwards — so `both` is offered but is NOT the silent default
 * anywhere it matters; the route requires the caller to have chosen. Returning a GOVERNS edge walked
 * backwards as though it were a relationship of the same kind would assert something about the estate
 * that is not true.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../node/client';
import type { AuthorisedSet } from './authorisedSet';

export type LinkDirection = 'outbound' | 'inbound' | 'both';
export const LINK_DIRECTIONS: readonly LinkDirection[] = ['outbound', 'inbound', 'both'];

/**
 * The link types the schema defines — the validation source, deliberately NOT the types in use in
 * the data. Validating against observed usage would refuse a legitimate new relationship the first
 * time anyone created one, and would silently start accepting a typo the moment someone made that
 * mistake twice.
 */
export const LINK_TYPES = [
  'RELATES_TO', 'CONSUMES', 'PRODUCES', 'DERIVES_FROM', 'AGGREGATES', 'PRESENTED_IN',
  'MONITORS', 'RUNS_ON', 'COMPENSATES', 'RAISED_BY', 'AFFECTS', 'ESCALATES_TO',
  'FED_BY', 'STORED_IN', 'GOVERNS', 'COMPUTED_BY',
] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export const LINK_DEFAULT_MAX_HOPS = 3;
export const LINK_MAX_HOPS_CEILING = 6;

/**
 * Breadth ceiling. Same reasoning and the same honesty as the free-text and lineage ceilings: reasoned, not measured, and it
 * does not bite on a small graph. Surfaced as `truncated` when hit — never a
 * silent cap.
 */
export const LINK_NODE_CEILING = 25_000;

/** One traversed edge, as the search contract's SearchPathEdge. Only ever between authorised nodes. */
export interface CrossDomainEdge {
  linkId: string;
  linkType: string;
  sourceNodeId: string;
  targetNodeId: string;
}

export interface CrossDomainEntry {
  /** Hops from the anchor. Always >= 1 — the anchor seeds the walk, it is not one of its answers. */
  hops: number;
  /** The edges walked to get here, anchor-first. The justification, not a decoration. */
  path: CrossDomainEdge[];
}

export interface CrossDomainResult {
  ids: string[];
  entries: Map<string, CrossDomainEntry>;
  truncated: boolean;
}

export interface CrossDomainInput {
  groupId: string;
  anchorId: string;
  direction: LinkDirection;
  maxHops?: number;
  /** Optional enum filter. Bound as a parameter array — never string-interpolated into the SQL. */
  linkTypes?: LinkType[];
  /** The authorised-set gate. Required, not optional: a walk with no authorised set leaks the path channel. */
  authorised: AuthorisedSet;
}

/**
 * Walk `NodeLink` outward from `anchorId`, returning reachable node ids with their hop count and the
 * edges walked to reach them.
 *
 * THE ANCHOR MUST ITSELF BE AUTHORISED — checked by the caller before we are entered, and re-checked
 * here as a cheap fail-closed guard. An unauthorised anchor returns an empty walk rather than an
 * error, because the route has already refused it; this is the second lock, not the first.
 */
export async function crossDomainCandidateIds(input: CrossDomainInput): Promise<CrossDomainResult> {
  const { groupId, anchorId, direction, linkTypes, authorised } = input;
  const maxHops = Math.max(1, Math.min(input.maxHops ?? LINK_DEFAULT_MAX_HOPS, LINK_MAX_HOPS_CEILING));

  const empty: CrossDomainResult = { ids: [], entries: new Map(), truncated: false };
  if (!authorised.has(anchorId) || authorised.size === 0) return empty;

  // THE GATE, as a parameter. Both the seed and every recursive step test membership, so the walk
  // cannot enter — and therefore cannot report, count or route through — a node outside the set.
  const allowed = Prisma.sql`(${Prisma.join(authorised.ids)})`;

  const typeFilter = linkTypes && linkTypes.length
    ? Prisma.sql`AND l."linkType"::text IN (${Prisma.join(linkTypes)})`
    : Prisma.empty;

  // ⚠ ONE ARM, NOT ONE PER DIRECTION — and this is a Postgres rule, not a style choice.
  //
  // A recursive term may reference its own CTE EXACTLY ONCE. Two arms (one joining on sourceNodeId,
  // one on targetNodeId) unioned inside the recursive term is a hard error: "recursive reference to
  // query walk must not appear more than once". The lineage producer sidesteps this by declaring two SEPARATE recursive
  // CTEs, because ancestors and descendants genuinely are two different walks.
  //
  // That trick would be WRONG here, and quietly so. Two separate walks would find pure-outbound
  // chains and pure-inbound chains — and silently lose every MIXED path. A →B ←C means A and C both
  // point at B, which is exactly the "what connects to this at all" relationship `both` exists to
  // surface, and neither pure walk would ever reach C. The bug would look like a sparse graph rather
  // than a broken query.
  //
  // So: one join whose ON clause carries the direction, and the next node picked from whichever end
  // we did not arrive on. The OR-join is less indexable than two equality joins; over 909 edges that
  // is not a trade worth making the results wrong for.
  const step =
    direction === 'outbound' ? { on: Prisma.sql`w.id = l."sourceNodeId"`, next: Prisma.sql`l."targetNodeId"` }
    : direction === 'inbound' ? { on: Prisma.sql`w.id = l."targetNodeId"`, next: Prisma.sql`l."sourceNodeId"` }
    : {
        on: Prisma.sql`(w.id = l."sourceNodeId" OR w.id = l."targetNodeId")`,
        next: Prisma.sql`CASE WHEN w.id = l."sourceNodeId" THEN l."targetNodeId" ELSE l."sourceNodeId" END`,
      };

  // `path_nodes` is the cycle guard; `path_links` is the explanation. Both accumulate, and neither
  // can contain an unauthorised node because the step cannot select one.
  const recursiveArm = Prisma.sql`
      SELECT ${step.next} AS id, w.hops + 1, w.path_nodes || ${step.next},
             w.path_links || jsonb_build_object(
               'linkId', l."id", 'linkType', l."linkType"::text,
               'sourceNodeId', l."sourceNodeId", 'targetNodeId', l."targetNodeId")
        FROM "NodeLink" l JOIN walk w ON ${step.on}
        WHERE w.hops < ${maxHops}
          AND ${step.next} IN ${allowed}
          AND NOT (${step.next} = ANY(w.path_nodes))
          ${typeFilter}`;

  const rows = await prisma.$queryRaw<{ id: string; hops: number; path_links: any }[]>(Prisma.sql`
    WITH RECURSIVE walk(id, hops, path_nodes, path_links) AS (
      SELECT n."id", 0::int, ARRAY[n."id"]::text[], '[]'::jsonb
        FROM "Node" n
        WHERE n."id" = ${anchorId} AND n."groupId" = ${groupId} AND n."id" IN ${allowed}
      UNION ALL
      ${recursiveArm}
    ),
    -- Keep the SHORTEST path to each node. A longer route to the same place is a worse justification,
    -- and showing both would make one result look like two relationships.
    best AS (
      SELECT DISTINCT ON (id) id, hops, path_links
        FROM walk WHERE hops > 0
        ORDER BY id, hops ASC
    )
    SELECT id, hops, path_links FROM best
    ORDER BY hops ASC, id ASC
    LIMIT ${LINK_NODE_CEILING + 1}
  `);

  const truncated = rows.length > LINK_NODE_CEILING;
  const kept = truncated ? rows.slice(0, LINK_NODE_CEILING) : rows;

  return {
    ids: kept.map((r) => r.id),
    entries: new Map(kept.map((r) => [
      r.id,
      {
        hops: Number(r.hops),
        // jsonb comes back parsed; the cast is defensive against a driver that hands back a string.
        path: (typeof r.path_links === 'string' ? JSON.parse(r.path_links) : r.path_links) as CrossDomainEdge[],
      },
    ])),
    truncated,
  };
}

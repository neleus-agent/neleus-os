/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The family-lineage candidate-id producer.
 *
 * WHAT THIS REPLACES. Three app-level recursions already walk `Node.parentId`, none of them wired
 * into search: `getNodeAncestors` loops sequential `findUnique` calls, `getNodeDescendants` runs a
 * manual BFS queue one round trip per level, and `getOrgRootId` climbs with a `seen` set.
 * A recursive CTE answers the same question in one statement. This is that CTE, and it is one round trip rather than one per level.
 *
 * IT IS THE SAME SHAPE AS THE FREE-TEXT CANDIDATE PRODUCER, ON PURPOSE. This function returns candidate ids and nothing else.
 * They are AND-appended to the authorised where clause built by services/node/where.ts as
 * `{ id: { in: [...] } }` — the identical seam `searchNodeIds` and `excludeNodeIds` already use —
 * so tenant, org-unit scope and the private-floor exclusion all still run on the same
 * `findMany`, and an intersection can only ever NARROW. That is what lets a raw-SQL producer sit
 * next to two-lock RBAC without becoming a second authorisation implementation.
 *
 * ✅ THE WALK HAS NO INFERENCE CHANNEL.
 *
 * Constraining this walk by tenant and by the private-floor id array alone is not enough. Org-unit
 * scope is NOT re-expressed here, because it is a three-branch
 * clause over `domainCode`/`orgUnitNodeId` (where.ts) and rewriting it in SQL would be the second
 * authorisation implementation that drifts. Without it, for an org-scoped caller the walk
 * could pass THROUGH a node they could not see, so a hit beyond it would arrive carrying a `depth` that
 * implied an unnamed intermediate existed.
 *
 * The authorised-set gate closes that WITHOUT creating a second implementation: `services/search/authorisedSet.ts` asks
 * `buildNodeWhereClause` — the one place the rule lives — which ids this caller may see, and the
 * walk is run inside that answer. One rule, evaluated twice; never two rules. A node the caller may
 * not see is never entered, so it cannot be counted as a hop or routed through.
 *
 * ⚠ THE SET IS RESOLVED WITH `includeDeleted: true` ON PURPOSE. Archival is a visibility default,
 * not an authorisation boundary — an archived intermediate must not sever live descendants from the
 * anchor. Walk by permission,
 * display by preference.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../node/client';
import type { AuthorisedSet } from './authorisedSet';

export type LineageDirection = 'up' | 'down' | 'both';
export const LINEAGE_DIRECTIONS: readonly LineageDirection[] = ['up', 'down', 'both'];

/**
 * Depth default and hard ceiling.
 *
 * The default matches `getNodeDescendants`' long-standing `maxDepth = 10`, so a caller who asks for
 * nothing gets the reach they already had. The ceiling exists because a *corrupted* parent chain
 * must not be able to hang the query — the cycle guard below already stops a true loop, but a very
 * deep or adversarially-shaped tree should still terminate on a bound the caller cannot raise.
 */
export const LINEAGE_DEFAULT_MAX_DEPTH = 10;
export const LINEAGE_MAX_DEPTH_CEILING = 32;

/**
 * Breadth ceiling — how many related nodes the producer will hand on.
 *
 * ⚠ NOT MEASURED, and stated as such. It mirrors the free-text CANDIDATE_CEILING for the same reason (an
 * `id IN (...)` array has a real cost the RLS question would remove) but the crossover has not been
 * measured. A single family is far below this ceiling at typical sizes.
 *
 * NOT a silent cap. When it is hit, `truncated` is returned and surfaces on the response envelope
 * as `truncated: true`. A silent truncation reads as "that's everything", and the
 * ordering below makes the kept half the defensible one: nearest kin first.
 */
export const LINEAGE_NODE_CEILING = 25_000;

export interface LineageEntry {
  /** Hops from the anchor. Always >= 1 — the anchor itself is the seed, never a hit. */
  depth: number;
  direction: 'up' | 'down';
}

export interface LineageResult {
  /** Related node ids, nearest first. Empty = a real, exact zero (a leaf with no parent). */
  ids: string[];
  /** depth + direction per id, re-attached by the caller — neither is a column on Node. */
  entries: Map<string, LineageEntry>;
  /** True when the breadth ceiling stopped the walk. Never silent. */
  truncated: boolean;
}

/**
 * Resolve the family of `anchorId`: ancestors, descendants, or both.
 *
 * DIRECTION IS TAGGED, NOT COLLAPSED. "three up" and "three down" are different answers to a
 * governance question — an obligation inherited from a parent policy is not the same finding as one
 * raised against a child process — and the UI has to be able to say which. Collapsing them to a
 * distance would make the explainer a number rather than a justification.
 *
 * THE ANCHOR IS NEVER A HIT. It seeds both walks at depth 0 and is then filtered out, matching
 * `getNodeAncestors` (which skips self) and `getNodeDescendants` (which starts from the children).
 * It is reported once, as the envelope's `anchor` — returning it again as depth 0 with no direction
 * would force every consumer to special-case it.
 *
 * ARCHIVED NODES ARE WALKED THROUGH, NOT WALKED AROUND. The CTE deliberately does not filter
 * `isActive`: an archived intermediate must not sever live descendants from the anchor, and whether
 * the *hit* is visible is the authorised where clause's decision (`includeDeleted`), not this
 * producer's. Structural walk, authoritative filter — the same division as the free-text candidate producer.
 */
export async function lineageCandidateIds(params: {
  groupId: string;
  anchorId: string;
  direction: LineageDirection;
  maxDepth?: number;
  /**
   * The id set the walk may move through — tenant, org scope and the private floor,
   * all decided by `buildNodeWhereClause` rather than re-expressed here. Required: a walk without it
   * is the inference channel described in the module header.
   */
  authorised: AuthorisedSet;
}): Promise<LineageResult> {
  const { groupId, anchorId, direction, authorised } = params;
  const maxDepth = Math.max(1, Math.min(params.maxDepth ?? LINEAGE_DEFAULT_MAX_DEPTH, LINEAGE_MAX_DEPTH_CEILING));

  if (!authorised.has(anchorId) || authorised.size === 0) {
    return { ids: [], entries: new Map(), truncated: false };
  }

  // The gate is applied to the WALK, not to its output. Filtering afterwards would still let an
  // unseeable node act as a BRIDGE — its children would surface carrying a depth that counted a hop
  // through a node the caller may not know exists. Membership is tested on every recursive step, so
  // such a node is never entered at all.
  const allowed = Prisma.sql`AND n."id" IN (${Prisma.join(authorised.ids)})`;

  // The unwanted arm is left OUT of the union rather than switched off inside it. `AND false` would
  // still reference the CTE, and a referenced recursive CTE is always materialised — the walk would
  // run in full and be discarded. An unreferenced one is never executed at all.
  const wantDown = direction === 'down' || direction === 'both';
  const wantUp = direction === 'up' || direction === 'both';
  const arms: Prisma.Sql[] = [];
  if (wantDown) arms.push(Prisma.sql`SELECT id, depth, 'down'::text AS direction FROM down WHERE depth > 0`);
  if (wantUp) arms.push(Prisma.sql`SELECT id, depth, 'up'::text AS direction FROM up WHERE depth > 0`);
  const unionArms = Prisma.join(arms, ' UNION ALL ');

  // Both arms carry an accumulated `path` and test `NOT (id = ANY(path))` before recursing. That is
  // the cycle guard, and it is a correctness requirement rather than a nicety: `validateParentChild`
  // rejects a circular move at write time, but a chain corrupted by a direct DB edit or a partially
  // applied migration would otherwise spin here until the request timed out.
  const rows = await prisma.$queryRaw<{ id: string; depth: number; direction: 'up' | 'down' }[]>(Prisma.sql`
    WITH RECURSIVE
    down AS (
      SELECT n."id", 0::int AS depth, ARRAY[n."id"]::text[] AS path
        FROM "Node" n WHERE n."id" = ${anchorId} AND n."groupId" = ${groupId}
      UNION ALL
      SELECT n."id", d.depth + 1, d.path || n."id"
        FROM "Node" n JOIN down d ON n."parentId" = d."id"
        WHERE n."groupId" = ${groupId}
          AND d.depth < ${maxDepth}
          AND NOT (n."id" = ANY(d.path))
          ${allowed}
    ),
    up AS (
      SELECT n."id", n."parentId", 0::int AS depth, ARRAY[n."id"]::text[] AS path
        FROM "Node" n WHERE n."id" = ${anchorId} AND n."groupId" = ${groupId}
      UNION ALL
      SELECT n."id", n."parentId", u.depth + 1, u.path || n."id"
        FROM "Node" n JOIN up u ON n."id" = u."parentId"
        WHERE n."groupId" = ${groupId}
          AND u.depth < ${maxDepth}
          AND NOT (n."id" = ANY(u.path))
          ${allowed}
    ),
    -- Deduplicate before ordering. In a well-formed tree the two arms are disjoint (an ancestor
    -- cannot also be a descendant); in a corrupted one they are not, and the nearer hop is the
    -- honest answer. DISTINCT ON keeps the smallest depth, with 'down' winning an exact tie so the
    -- result is deterministic rather than plan-dependent.
    family AS (
      SELECT DISTINCT ON (id) id, depth, direction FROM (
        ${unionArms}
      ) both_arms
      ORDER BY id, depth ASC, direction ASC
    )
    SELECT id, depth, direction FROM family
    ORDER BY depth ASC, id ASC
    LIMIT ${LINEAGE_NODE_CEILING + 1}
  `);

  const truncated = rows.length > LINEAGE_NODE_CEILING;
  const kept = truncated ? rows.slice(0, LINEAGE_NODE_CEILING) : rows;

  return {
    ids: kept.map((r) => r.id),
    entries: new Map(kept.map((r) => [r.id, { depth: Number(r.depth), direction: r.direction }])),
    truncated,
  };
}

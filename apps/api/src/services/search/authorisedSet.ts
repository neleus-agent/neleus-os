/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The authorised id set a graph walk is allowed to move through.
 *
 * WHY THIS EXISTS, IN ONE SENTENCE: constraining a traversal is not the same as filtering its output,
 * and only the first one is safe.
 *
 * THE LEAK IT CLOSES. Lineage search and link search both return candidate ids that are intersected with the authorised
 * where clause, which is correct *for the nodes*. But a graph walk has a SECOND output channel that
 * the node list does not: the shape of the path. Link search returns the traversed edges so a match is
 * explainable, and resolving those `NodeLink` rows after the fact hands back
 * `sourceNodeId`/`targetNodeId` for nodes the caller cannot see — their existence, their identity and
 * their relationship type — while the node list stays perfectly clean. One gate, two exits. The lineage
 * channel is narrower but the same kind: a hop counted through an invisible node is a `depth` that
 * asserts the invisible node exists.
 *
 * THE FIX IS NOT A SECOND AUTHORISATION IMPLEMENTATION, and that distinction is the whole design.
 * Nothing here decides who may see what. It calls `buildNodeWhereClause` — the ONE place that
 * decision lives, with tenant, org-unit scope and the private floor all still in it — and
 * asks Postgres which ids satisfy it. The walk is then run INSIDE that answer. Rewriting the org-scope
 * branch in SQL so it could be JOINed is the obvious alternative and the wrong one: it is the
 * inert-control hazard in its classic form, where the copy that is not exercised silently stops
 * matching the copy that is.
 *
 * "BLOCKED TRAVERSAL THROUGH AN INVISIBLE NODE" IS CORRECT BEHAVIOUR, NOT A LIMITATION. A match
 * reachable only *through* a node the caller cannot see is a justification they could not show an
 * auditor. Under cite-or-flag it should not appear at all. This is the rare case where the secure
 * answer and the honest answer are the same answer.
 *
 * ⚠ SCALE. This materialises an id array, and `id IN (...)` is fine at thousands and not at tens of
 * thousands: past that, page the set or move the filter into SQL.
 *
 * THIS MODULE STAYS UNDER ROW-LEVEL SECURITY.
 * The database policies enforce tenant and domain only. Org-unit scope and the private floor depend on
 * the requester's role, install mode, staff status and the acting agent's floors, and stay in the app
 * layer by design, so this set is layer 2 permanently. Do not delete it, and do not remove the `id IN`
 * clause it feeds, on the strength of RLS.
 */
import { prisma } from '../node/client';
import { buildNodeWhereClause } from '../node/where';

/**
 * Everything the authorisation decision needs, and nothing else.
 *
 * These are the SAME values the list route computes for an ordinary read — the caller resolves them
 * once and passes them here, rather than this module reaching for the request and re-deriving them.
 * Re-deriving is how two copies of a rule are born.
 */
export interface AuthorisedSetInput {
  groupId: string;
  /** Pre-resolved ORG subtree ids; `undefined` means the caller is unscoped (sees the whole tenant). */
  orgUnitScopeNodeIds?: string[];
  /** Private-floor ids to exclude. */
  excludeNodeIds?: string[];
  /**
   * domain-read grants. `undefined` = unrestricted; `[]` = may read nothing.
   *
   * This belongs in the SET, not on the result, and the distinction is the same one the module header
   * makes about the private floor: a domain the caller may not read is a node the walk must not pass
   * THROUGH, not merely one to drop on the way out. Filtering it afterwards would leave the path array
   * naming the unreadable node — the second output channel, reopened one domain over.
   */
  readableDomainCodes?: string[];
  /**
   * ⚠ GRAPH WALKS SHOULD PASS `true`, AND THE REASON IS NOT OBVIOUS.
   *
   * Archival is a VISIBILITY DEFAULT, not an AUTHORISATION BOUNDARY. An archived node is one the
   * caller may see the moment they tick `includeDeleted`; a node outside their org scope is one they
   * may never see. Folding the two together here would make an archived intermediate SEVER a live
   * subtree from its anchor: the live descendants of an archived node must still be reachable
   * *through* it.
   *
   * So the walk is authorised over the archived-inclusive set, and the RESULT is filtered by the
   * ordinary read defaults on the way out. Walk by permission, display by preference.
   */
  includeDeleted?: boolean;
}

export interface AuthorisedSet {
  /** Every node id the caller may see. The walk may not leave this set. */
  ids: string[];
  /** Membership test for the walk's own bookkeeping, built once. */
  has: (id: string) => boolean;
  /** Size, so a caller can log or refuse on it without materialising anything twice. */
  size: number;
}

/**
 * Resolve the ids this caller is authorised to see, tenant-wide.
 *
 * DELIBERATELY UNFILTERED BY DOMAIN, LAYER OR STATUS. Those are *query* narrowings the caller chose;
 * this is the *authorisation* boundary, and the two must not be conflated. Narrowing the walk by a
 * domain filter would make the graph disconnected for a reason that has nothing to do with
 * permission — a CTRL two hops away through a PROC would vanish because the caller ticked a box —
 * and the resulting absence would be indistinguishable from a refusal. Query filters belong on the
 * RESULT, after the walk; authorisation belongs on the WALK.
 */
export async function resolveAuthorisedSet(input: AuthorisedSetInput): Promise<AuthorisedSet> {
  const where = buildNodeWhereClause({
    groupId: input.groupId,
    orgUnitScopeNodeIds: input.orgUnitScopeNodeIds,
    excludeNodeIds: input.excludeNodeIds,
    readableDomainCodes: input.readableDomainCodes,
    includeDeleted: input.includeDeleted ?? false,
  });

  const rows = await prisma.node.findMany({ where, select: { id: true } });
  const ids = rows.map((r) => r.id);
  const set = new Set(ids);
  return { ids, has: (id: string) => set.has(id), size: ids.length };
}

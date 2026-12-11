/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — family-lineage search.
 *
 * GET /api/nodes/:id/lineage-search — the anchored surface the search-mode contract points a
 * `lineage` request at. It answers one question: *within this node's family, what matches?*
 *
 * ⚠ This is PARENTAGE lineage (ancestors and descendants of a governed node), not field-level data
 * lineage, which is not part of the core. Two different meanings of one word; the `-search` suffix
 * keeps this route apart from any data-lineage prefix, so do not "tidy" it away.
 *
 * WHY THE TERM IS OPTIONAL AND THE ANCHOR IS NOT. Anchored is the whole distinction: `direct` asks
 * "what matches?", `lineage` asks "what matches *here*?". With no term the surface answers "who is
 * in this family", which is a real question and the natural first click; with a term it is the same
 * family narrowed. Both go through the same authorised where clause.
 *
 * THE AUTHORISATION ORDER IS THE POINT, so it is written out rather than left to reading order:
 *   1. authenticated                                     → 401
 *   2. anchor exists IN THE CALLER'S TENANT              → 404 (existence-hiding)
 *   3. caller may READ the anchor's domain               → 403
 *   4. anchor is inside the caller's org-unit scope      → 403
 *   5. the private floor is cut from the WALK ITSELF     → never traversed
 *   6. every hit passes buildNodeWhereClause unchanged   → tenant + org scope + private floor again
 * Step 4 is not redundant with step 6. Step 6 cleans the RESULTS; without step 4 a scoped caller
 * could anchor on a node outside their scope and read the SHAPE of its family — how many relatives
 * it has and at what depths — from a result set that is itself empty. The refusal has to happen at
 * the anchor, because that is where the information is.
 */

import { Request, Response } from 'express';
import nodeService from '../../services/nodeService';
import { maskNodesForUser } from '../../services/fieldVisibility';
import { validateSearchQuery } from '../../validators/nodeValidator';
import { resolveSearchMode } from '../../services/search/contract';
import type { LineageMatch, SearchEnvelope } from '../../services/search/contract';
import {
  lineageCandidateIds,
  LINEAGE_DEFAULT_MAX_DEPTH,
  LINEAGE_MAX_DEPTH_CEILING,
  LINEAGE_DIRECTIONS,
  type LineageDirection,
} from '../../services/search/lineage';
import { resolveAuthorisedSet } from '../../services/search/authorisedSet';
import { privateFloorExclusion, floorRequesterFrom } from '../../services/node/privateFloor';
import { denyHiddenNode } from './readGate';
import {
  getAuthUser,
  getAuthInfo,
  authorizeDomain,
  resolveOrgUnitScope,
  resolveReadableDomainCodes,
  isNodeInOrgScope,
} from './shared';

/** The canonical route string this handler serves — matched against MODE_SURFACE (the search-mode contract). */
const LINEAGE_ROUTE = 'GET /api/nodes/:id/lineage-search';

export async function lineageSearchHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // The mode switch runs on THIS route too, and defaults to `lineage` rather than `direct` — the
    // registry says this surface serves lineage, so an absent parameter means the mode the surface
    // exists for. `mode=direct` here is a 400 naming GET /api/nodes, the exact mirror of asking for
    // lineage on the flat route. Symmetry is what makes the registry a switch rather than a lookup.
    const modeResolution = resolveSearchMode(req.query.mode ?? 'lineage', LINEAGE_ROUTE);
    if (!modeResolution.ok) {
      const { status, ...body } = modeResolution.refusal;
      return res.status(status).json(body);
    }

    const { id } = req.params;

    // the anchor must be in the caller's tenant before anything walks from it —
    // otherwise the family shape leaks cross-tenant. 404 rather than 403: existence-hiding.
    const anchor = await nodeService.getNodeById(id, user.groupId);
    if (!anchor) {
      return res.status(404).json({ error: 'Node not found' });
    }
    if (await denyHiddenNode(req, res, user.groupId, anchor)) return;

    // Domain read gate on the ANCHOR (GET /api/nodes/:id/descendants gates its anchor the same way).
    const authz = await authorizeDomain(req, 'read', anchor.domainCode);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to read ${anchor.domainCode} domain data`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }

    // Step 4 — see the header. An out-of-scope anchor is refused, not silently answered with zero.
    if (!(await isNodeInOrgScope(req, id))) {
      return res.status(403).json({
        error: 'Access denied',
        message: 'Node is outside your organizational unit scope',
      });
    }

    const direction = (String(req.query.direction ?? 'both').trim().toLowerCase()) as LineageDirection;
    if (!LINEAGE_DIRECTIONS.includes(direction)) {
      return res.status(400).json({
        error: 'Invalid direction',
        code: 'UNKNOWN_LINEAGE_DIRECTION',
        message: `Unknown direction "${String(req.query.direction)}". Valid: ${LINEAGE_DIRECTIONS.join(', ')}.`,
      });
    }

    const rawDepth = req.query.maxDepth !== undefined ? parseInt(String(req.query.maxDepth), 10) : undefined;
    if (rawDepth !== undefined && (Number.isNaN(rawDepth) || rawDepth < 1)) {
      return res.status(400).json({
        error: 'Invalid maxDepth',
        code: 'INVALID_MAX_DEPTH',
        message: `maxDepth must be an integer >= 1 (ceiling ${LINEAGE_MAX_DEPTH_CEILING}).`,
      });
    }
    const maxDepth = Math.min(rawDepth ?? LINEAGE_DEFAULT_MAX_DEPTH, LINEAGE_MAX_DEPTH_CEILING);

    let validatedSearch: string | undefined;
    try {
      validatedSearch = validateSearchQuery(req.query.search as string | undefined);
    } catch (error: any) {
      return res.status(400).json({ error: error.message });
    }

    const { orgUnitScopeNodeId } = getAuthInfo(req);
    const orgUnitScopeNodeIds = await resolveOrgUnitScope(orgUnitScopeNodeId);
    const excludeNodeIds = await privateFloorExclusion(
      floorRequesterFrom(req),
      user.groupId
    );

    // the anchor's domain is gated above, but a FAMILY spans domains — a readable ORG
    // node's descendants can sit in RISK. The grant set constrains the walk, so an unreadable relative
    // is not merely dropped from the results: it is never traversed, and no `depth` is reported that
    // would assert it exists.
    const readableDomainCodes = await resolveReadableDomainCodes(req);

    // The id set the walk may move through, resolved from the SAME where clause that filters the
    // results below. `includeDeleted: true` because archival is a visibility default rather than an
    // authorisation boundary — an archived intermediate must not sever live descendants.
    // Walk by permission, display by preference.
    const authorised = await resolveAuthorisedSet({
      groupId: user.groupId,
      orgUnitScopeNodeIds,
      excludeNodeIds,
      readableDomainCodes,
      includeDeleted: true,
    });

    const family = await lineageCandidateIds({
      groupId: user.groupId,
      anchorId: id,
      direction,
      maxDepth,
      authorised,
    });

    const anchorSummary = {
      id: anchor.id,
      name: anchor.name,
      omnitrexId: anchor.omnitrexId,
      domainCode: anchor.domainCode,
    };

    // A node with no relatives is a real answer, not an error, and it must not become a flat search.
    // Short-circuiting here rather than passing an empty array is only an optimisation — where.ts
    // honours `lineageNodeIds: []` as "no hits" precisely so this path cannot degrade if it changes.
    if (family.ids.length === 0) {
      const empty: SearchEnvelope = {
        mode: 'lineage',
        query: validatedSearch ?? '',
        anchor: anchorSummary,
        hits: [],
        truncated: false,
      };
      return res.json({ ...empty, nodes: [], nextCursor: null, hasNextPage: false });
    }

    const {
      page,
      pageSize = '50',
      limit = '50',
      cursor,
      sortBy = 'name',
      sortOrder = 'asc',
      domainCode,
      domainCodes,
      status,
      includeExtension = 'false',
      includeAncestorPath = 'false',
    } = req.query;

    const result = await nodeService.listNodes({
      groupId: user.groupId,
      // The two narrowings are independent and both apply: the family, AND the term within it.
      lineageNodeIds: family.ids,
      search: validatedSearch,
      domainCode: domainCode as string | undefined,
      domainCodes: domainCodes ? (domainCodes as string).split(',').map((d) => d.trim()) : undefined,
      clientStatus: status ? (status as string).split(',') : undefined,
      limit: Math.min(parseInt(limit as string), 100),
      cursor: cursor as string | undefined,
      page: page ? parseInt(page as string) : undefined,
      pageSize: Math.min(parseInt(pageSize as string), 100),
      sortBy: sortBy as any,
      sortOrder: sortOrder as 'asc' | 'desc',
      includeExtension: includeExtension === 'true',
      includeAncestorPath: includeAncestorPath === 'true',
      orgUnitScopeNodeIds,
      excludeNodeIds,
      readableDomainCodes,
    });

    maskNodesForUser(result.nodes, user);

    // The explainer is attached ALWAYS here, not behind `includeMatch` as it is on the flat route.
    // On GET /api/nodes the parameter exists to keep the default response shape stable; this route
    // has no such shape to preserve, and direction+depth ARE the answer — a lineage hit stripped of
    // where it sits relative to the anchor is just a hit, which is the mode the caller did not ask
    // for. Computed after masking so it can never describe a field the caller may not see.
    for (const node of result.nodes) {
      const entry = family.entries.get(node.id);
      if (!entry) continue;
      const match: LineageMatch = { mode: 'lineage', direction: entry.direction, depth: entry.depth };
      node.match = match;
    }

    const envelope: SearchEnvelope = {
      mode: 'lineage',
      query: validatedSearch ?? '',
      anchor: anchorSummary,
      hits: result.nodes,
      // Surfaced, never swallowed: `true` means the breadth ceiling stopped the walk and the family
      // shown is the nearest slice of a larger one (a silent cap reads as "that's all").
      truncated: family.truncated,
    };

    // `hits` is the contract's name; `nodes` is what every existing list consumer reads. Both point
    // at the SAME array — one shape for the envelope, one for the table, no second copy to drift.
    return res.json({
      ...envelope,
      nodes: result.nodes,
      pagination: result.pagination,
      nextCursor: result.nextCursor ?? null,
      hasNextPage: result.hasNextPage ?? false,
      ...(result.relevanceUnavailable ? { relevanceUnavailable: result.relevanceUnavailable } : {}),
    });
  } catch (error) {
    console.error('Error running lineage search:', error);
    return res.status(500).json({ error: 'Failed to run lineage search' });
  }
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — cross-domain link search, on the authorised traversal.
 *
 * GET /api/nodes/:id/link-search — "what is connected to this, and why?"
 *
 * ⚠ THE ANCHOR IS RESOLVED BEFORE THIS ROUTE, BY A HUMAN. The mode's semantic is that typed text
 * names the STARTING node, not a property of the answers: `engineering` → the Engineering department
 * → traverse from it. When several nodes match `engineering` the operator picks, because a silent
 * choice changes every result. That resolution is an ordinary direct search (`GET /api/nodes?search=`)
 * followed by a click; by the time this route is entered the ambiguity is settled and arrives as
 * `:id`.
 *
 * The optional `search` parameter here is therefore NOT that text. It filters the already-traversed
 * connected set, exactly as it does on the lineage route. Two different jobs, so they are kept on two
 * different steps and this comment exists so nobody wires the anchor text into it later.
 *
 * ⚠ THIS ROUTE IS NOT `GET /api/nodes/:id/links/traverse`, AND DELIBERATELY DOES NOT CALL IT. That
 * route is a separate, older traversal with its own gating. Building
 * this search on it would inherit whatever that route lets through and widen it, because this surface
 * returns the PATH. The traversal here runs inside the authorised id set instead.
 *
 * THE AUTHORISATION ORDER:
 *   1. authenticated                                → 401
 *   2. anchor exists IN THE CALLER'S TENANT         → 404 (existence-hiding)
 *   3. caller may READ the anchor's domain          → 403
 *   4. anchor is inside the caller's org scope      → 403
 *   5. the WALK runs inside the authorised id set   → a hidden node is never entered, so it can never
 *                                                     appear in a path, be counted as a hop, or be
 *                                                     traversed THROUGH to something visible
 *   6. every hit still passes buildNodeWhereClause  → the same clause, unchanged
 * Step 5 is the one that distinguishes this from a filtered traversal, and it is why the path can be
 * returned at all.
 */

import { Request, Response } from 'express';
import nodeService from '../../services/nodeService';
import { maskNodesForUser } from '../../services/fieldVisibility';
import { validateSearchQuery } from '../../validators/nodeValidator';
import { resolveSearchMode } from '../../services/search/contract';
import type { CrossDomainMatch, SearchEnvelope } from '../../services/search/contract';
import { resolveAuthorisedSet } from '../../services/search/authorisedSet';
import {
  crossDomainCandidateIds,
  LINK_DIRECTIONS,
  LINK_TYPES,
  LINK_DEFAULT_MAX_HOPS,
  LINK_MAX_HOPS_CEILING,
  type LinkDirection,
  type LinkType,
} from '../../services/search/crossDomain';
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

const LINK_ROUTE = 'GET /api/nodes/:id/link-search';

export async function linkSearchHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // Absent `mode` defaults to the mode this surface exists for, mirroring the lineage route.
    const modeResolution = resolveSearchMode(req.query.mode ?? 'cross-domain', LINK_ROUTE);
    if (!modeResolution.ok) {
      const { status, ...body } = modeResolution.refusal;
      return res.status(status).json(body);
    }

    const { id } = req.params;

    const anchor = await nodeService.getNodeById(id, user.groupId);
    if (!anchor) {
      return res.status(404).json({ error: 'Node not found' });
    }
    if (await denyHiddenNode(req, res, user.groupId, anchor)) return;

    const authz = await authorizeDomain(req, 'read', anchor.domainCode);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to read ${anchor.domainCode} domain data`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }

    if (!(await isNodeInOrgScope(req, id))) {
      return res.status(403).json({
        error: 'Access denied',
        message: 'Node is outside your organizational unit scope',
      });
    }

    // Direction is REQUIRED to be a known value and defaults to 'both' only because the route is
    // read-only and exploratory. The asymmetry warning lives on the response: `both` walks GOVERNS
    // backwards, and a caller reading those as forward relationships would be reading a claim the
    // estate does not make.
    const direction = String(req.query.direction ?? 'both').trim().toLowerCase() as LinkDirection;
    if (!LINK_DIRECTIONS.includes(direction)) {
      return res.status(400).json({
        error: 'Invalid direction',
        code: 'UNKNOWN_LINK_DIRECTION',
        message: `Unknown direction "${String(req.query.direction)}". Valid: ${LINK_DIRECTIONS.join(', ')}.`,
      });
    }

    // Validated against the ENUM, not against the types in use in the data — observed usage
    // would refuse a legitimate new relationship and would learn to accept a repeated typo.
    let linkTypes: LinkType[] | undefined;
    if (req.query.linkTypes) {
      const requested = String(req.query.linkTypes).split(',').map((t) => t.trim().toUpperCase());
      const unknown = requested.filter((t) => !(LINK_TYPES as readonly string[]).includes(t));
      if (unknown.length) {
        return res.status(400).json({
          error: 'Invalid link type',
          code: 'UNKNOWN_LINK_TYPE',
          // Refused, not silently dropped: quietly ignoring an unknown type would return a WIDER
          // result set than the caller asked for while looking like it had been filtered.
          message: `Unknown link type(s): ${unknown.join(', ')}. Valid: ${LINK_TYPES.join(', ')}.`,
        });
      }
      linkTypes = requested as LinkType[];
    }

    const rawHops = req.query.maxHops !== undefined ? parseInt(String(req.query.maxHops), 10) : undefined;
    if (rawHops !== undefined && (Number.isNaN(rawHops) || rawHops < 1)) {
      return res.status(400).json({
        error: 'Invalid maxHops',
        code: 'INVALID_MAX_HOPS',
        message: `maxHops must be an integer >= 1 (ceiling ${LINK_MAX_HOPS_CEILING}).`,
      });
    }
    const maxHops = Math.min(rawHops ?? LINK_DEFAULT_MAX_HOPS, LINK_MAX_HOPS_CEILING);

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

    // domain read grants. This route is CROSS-DOMAIN by definition, so it is the one
    // that most needs them — its whole purpose is to leave the anchor's domain, and the anchor gate
    // above says nothing about where the walk lands. Constraining the set (rather than filtering the
    // output) is what also keeps the unreadable node out of the returned `path`.
    const readableDomainCodes = await resolveReadableDomainCodes(req);

    // The set the walk may move through. Resolved from the SAME where clause that filters the
    // results, so there is one authorisation rule, evaluated twice, never two rules.
    const authorised = await resolveAuthorisedSet({
      groupId: user.groupId,
      orgUnitScopeNodeIds,
      excludeNodeIds,
      readableDomainCodes,
      // Archival is a visibility default, not an authorisation boundary — see the field's note. The
      // walk may pass through an archived node; the result list still excludes it, because listNodes
      // applies the ordinary `isActive` default below.
      includeDeleted: true,
    });

    const connected = await crossDomainCandidateIds({
      groupId: user.groupId,
      anchorId: id,
      direction,
      maxHops,
      linkTypes,
      authorised,
    });

    const anchorSummary = {
      id: anchor.id,
      name: anchor.name,
      omnitrexId: anchor.omnitrexId,
      domainCode: anchor.domainCode,
    };

    if (connected.ids.length === 0) {
      const empty: SearchEnvelope = {
        mode: 'cross-domain',
        query: validatedSearch ?? '',
        anchor: anchorSummary,
        hits: [],
        truncated: false,
      };
      return res.json({ ...empty, nodes: [], nextCursor: null, hasNextPage: false });
    }

    const {
      page, pageSize = '50', limit = '50', cursor,
      sortBy = 'name', sortOrder = 'asc',
      domainCode, domainCodes, status,
      includeExtension = 'false', includeAncestorPath = 'false',
    } = req.query;

    const result = await nodeService.listNodes({
      groupId: user.groupId,
      linkNodeIds: connected.ids,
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

    // hops + the edges walked. This is the compliance answer, not an annotation: a two-hop match
    // through GOVERNS then RAISED_BY is a claim about the estate, and it has to be inspectable.
    for (const node of result.nodes) {
      const entry = connected.entries.get(node.id);
      if (!entry) continue;
      const match: CrossDomainMatch = { mode: 'cross-domain', hops: entry.hops, path: entry.path };
      node.match = match;
    }

    const envelope: SearchEnvelope = {
      mode: 'cross-domain',
      query: validatedSearch ?? '',
      anchor: anchorSummary,
      hits: result.nodes,
      truncated: connected.truncated,
    };

    return res.json({
      ...envelope,
      nodes: result.nodes,
      pagination: result.pagination,
      nextCursor: result.nextCursor ?? null,
      hasNextPage: result.hasNextPage ?? false,
      ...(result.relevanceUnavailable ? { relevanceUnavailable: result.relevanceUnavailable } : {}),
    });
  } catch (error) {
    console.error('Error running link search:', error);
    return res.status(500).json({ error: 'Failed to run link search' });
  }
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Prisma } from '@prisma/client';
import { prisma } from './client';
import { batchGetAncestorPaths, batchGetOwnershipPaths, getOrgNodeAndDescendants } from './paths';
import { buildNodeWhereClause } from './where';
import { privateFloorExclusion, type PrivateFloorRequester } from './privateFloor';
import { searchCandidateIds } from '../search/candidates';
import { semanticSearchProvider, type SemanticCoverage, type SemanticHit } from '../search/semanticProvider';
import type { SearchMode } from '../search/contract';
import type { ListNodesInput } from './types';
import { extensionTableIncludes } from './extensionTables';

/**
 * Resolve a free-text term to candidate ids via the indexed UNION query, or report that the
 * caller must fall back to the ORM predicate.
 *
 * Both the list and the count go through here, and they MUST: if one used the candidate set and the
 * other the ORM predicate, the total and the page would be computed by different queries, and any
 * divergence between them would show up as a pagination bug nobody could reproduce.
 */
async function resolveSearchCandidates(groupId: string, search?: string, mode: SearchMode = 'direct') {
  if (!search) {
    return { clause: { searchNodeIds: undefined, search: undefined }, candidates: null, semantic: null };
  }

  // The mode chooses the PRODUCER; everything downstream — the AND-appended `searchNodeIds`, the
  // authorise-then-order-then-slice sequence, the count that must agree with the page — is identical.
  // That is the shared candidate-id shape earning its keep: a fourth arm, and no fourth path.
  //
  // It reuses `searchNodeIds` rather than adding a field beside `lineageNodeIds`/`linkNodeIds`,
  // because it means the same thing those do not: "the free-text term resolved to these ids". Direct
  // and semantic are mutually exclusive on this route, so one slot is correct and two would invite a
  // future caller to set both and silently intersect two different readings of one term.
  if (mode === 'semantic') {
    // The mode resolver refuses `semantic` with a 501 when no extension provides it, so a provider is here.
    const provider = semanticSearchProvider();
    if (!provider) throw new Error('semantic search mode reached the query without a registered provider');
    const result = await provider.candidateIds(groupId, search);
    return {
      clause: { searchNodeIds: result.ids, search: undefined },
      candidates: result,
      semantic: result,
    };
  }

  const result = await searchCandidateIds(groupId, search);
  return {
    clause: result.fallback
      ? { searchNodeIds: undefined, search }
      : { searchNodeIds: result.ids, search: undefined },
    candidates: result.fallback ? null : result,
    semantic: null,
  };
}

/**
 * Get a node by ID
 */
export async function getNodeById(nodeId: string, groupId?: string) {
  return prisma.node.findFirst({
    where: { id: nodeId, ...(groupId ? { groupId } : {}) },
    include: {
      parent: { select: { id: true, name: true, omnitrexId: true, sourceId: true } },
      orgUnit: { select: { id: true, name: true, omnitrexId: true } },
      children: {
        where: { isActive: true },
        select: { id: true, name: true, omnitrexId: true },
      },
      head: { select: { id: true, firstName: true, lastName: true, email: true, avatarUrl: true } },
      assignee: { select: { id: true, firstName: true, lastName: true, email: true } },
      createdBy: { select: { id: true, firstName: true, lastName: true } },
      modifiedBy: { select: { id: true, firstName: true, lastName: true } },
      groupLayerConfig: {
        select: {
          id: true,
          code: true,
          singularLabel: true,
          pluralLabel: true,
          extensionType: true,
        },
      },
      nodeLegalEntityInfo: true,
      nodeProcessInfo: true,
      nodeAssetInfo: true,
      nodeVendorInfo: true,
      nodeRiskInfo: true,
      nodeControlInfo: true,
      nodeIncidentInfo: true,
      nodeAuditInfo: true,
      nodeProjectInfo: true,
      nodeTrainingInfo: true,
      nodePolicyInfo: true,
      nodeDataInfo: true,
      nodeCustomerInfo: true,
      nodePortfolioInfo: true,
      nodeReportInfo: true,
      nodeProductInfo: true,
      nodeFindingInfo: true,
      nodeIndicatorInfo: true,
      ...extensionTableIncludes(),
      customFieldValues: {
        include: {
          fieldDefinition: true,
        },
      },
      linksAsA: {
        include: {
          targetNode: {
            select: {
              id: true,
              name: true,
              omnitrexId: true,
              domainCode: true,
              orgUnitNodeId: true,
            },
          },
        },
      },
      linksAsB: {
        include: {
          sourceNode: {
            select: {
              id: true,
              name: true,
              omnitrexId: true,
              domainCode: true,
              orgUnitNodeId: true,
            },
          },
        },
      },
      _count: {
        select: { children: true },
      },
    },
  });
}

/**
 * Get a node by its ID.
 * SECURITY: pass groupId to enforce tenant isolation (mirrors getNodeById). Without it,
 * any authenticated user could read any tenant's node by its ID (cross-tenant IDOR).
 */
export async function getNodeByOmnitrexId(omnitrexId: string, groupId?: string) {
  return prisma.node.findFirst({
    where: { omnitrexId, ...(groupId ? { groupId } : {}) },
    include: {
      parent: { select: { id: true, name: true, omnitrexId: true, sourceId: true } },
      orgUnit: { select: { id: true, name: true, omnitrexId: true } },
      head: { select: { id: true, firstName: true, lastName: true, email: true, avatarUrl: true } },
      groupLayerConfig: {
        select: {
          id: true,
          code: true,
          singularLabel: true,
          pluralLabel: true,
        },
      },
      _count: {
        select: { children: true },
      },
    },
  });
}

/**
 * Count nodes matching filter criteria
 */
export async function countNodes(input: {
  groupId: string;
  domainCode?: string;
  layerLevel?: number;
  parentId?: string | null;
  clientStatus?: string[];
  search?: string;
  /** Semantic mode — see ListNodesInput. The count must be produced by the SAME arm as the list it counts. */
  searchMode?: SearchMode;
  includeDeleted?: boolean;
  excludeNodeIds?: string[];
  /** see ListNodesInput. The count must agree with the list it counts. */
  readableDomainCodes?: string[];
}): Promise<number> {
  const where = buildNodeWhereClause({
    ...input,
    ...(await resolveSearchCandidates(input.groupId, input.search, input.searchMode)).clause,
  });
  return prisma.node.count({ where });
}

/**
 * The sanctioned enumeration primitive — the way to enumerate nodes for an
 * external caller. Computes the private-floor (Personal cell) exclusion for the requester and
 * merges it into listNodes' excludeNodeIds so an unauthorized caller can never enumerate the
 * Personal subtree. New route enumeration surfaces MUST route through here (or thread the gate by
 * hand) — enforced by the no-restricted-syntax ESLint rule on src/routes/**.
 */
export async function listNodesForRequester(requester: PrivateFloorRequester, input: ListNodesInput) {
  const exclusion = await privateFloorExclusion(requester, input.groupId);
  const excludeNodeIds = exclusion.length
    ? [...new Set([...(input.excludeNodeIds ?? []), ...exclusion])]
    : input.excludeNodeIds;
  return listNodes({ ...input, excludeNodeIds });
}

/**
 * The list surface's return shape, pinned explicitly.
 *
 * Left to inference it would be a union of object literals — one per pagination
 * path, plus the relevance branch — and callers reading `.pagination` would rely on that union
 * collapsing a particular way, which it does not once there are four shapes. Declaring it once
 * keeps every return path on the same contract.
 */
export interface ListNodesResult {
  nodes: any[];
  pagination?: {
    page: number;
    pageSize: number;
    totalCount: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };
  nextCursor: string | null;
  hasNextPage: boolean;
  /** Relevance was requested but could not be computed — see the reason. Never silently ignored. */
  relevanceUnavailable?: string;
  /**
   * Present only in `semantic` mode, and ALWAYS present then.
   *
   * `coverage` is the half a caller cannot infer from the hits: how much of the tenant the provider's
   * index can actually reach. Zero hits over an unindexed estate and zero hits over a fully indexed
   * one are the same JSON without it, and they are opposite facts — one is a statement about the
   * estate, the other about us. The surface is required to distinguish them.
   */
  semantic?: {
    coverage: SemanticCoverage;
    /** True when the top-N ranking was cut — the tail exists, it was not scored as absent. */
    truncated: boolean;
    /** Per-node explainer: the best match, its similarity, and whether its index entry is stale. */
    hits: Record<string, SemanticHit>;
  };
}

/**
 * List nodes with filtering and pagination
 * Supports both cursor-based (for infinite scroll) and offset-based (for page numbers) pagination
 */
export async function listNodes(input: ListNodesInput): Promise<ListNodesResult> {
  const {
    groupId,
    domainCode,
    domainCodes,
    layerLevel,
    layerCodes,
    parentId,
    clientStatus,
    search,
    lineageNodeIds,
    linkNodeIds,
    nameSearch,
    headId,
    assigneeId,
    delegateId,
    personId,
    agentId,
    personSearch,
    orgUnitNodeId,
    orgSearch,
    sourceSystem,
    idSearch,
    limit = 50,
    cursor,
    page,
    pageSize = 50,
    sortBy = 'name',
    sortOrder = 'asc',
    includeDeleted = false,
    includeExtension = false,
    includeAncestorPath = false,
    includeOwnership = false,
    includeCreatedBy = false,
    entityId,
    departmentId,
    teamId,
    columnFilters,
    orgUnitScopeNodeIds,
    excludeNodeIds,
    readableDomainCodes,
    excludeStatusValues,
    searchMode,
  } = input;

  // Resolve the free-text term to an indexed candidate id set before building the clause. On
  // fallback (term under 3 characters, or more candidates than the ceiling) this returns the term
  // unchanged and the ORM predicate runs instead — same rows either way, only slower.
  // In `semantic` mode the ids come from the semantic provider instead. Same slot, same intersection.
  const { clause: searchClause, candidates, semantic } = await resolveSearchCandidates(groupId, search, searchMode);

  // Use shared where clause builder
  let where: Prisma.NodeWhereInput = buildNodeWhereClause({
    groupId,
    domainCode,
    domainCodes,
    layerLevel,
    layerCodes,
    parentId,
    clientStatus,
    ...searchClause,
    lineageNodeIds,
    linkNodeIds,
    nameSearch,
    headId,
    assigneeId,
    delegateId,
    personId,
    agentId,
    personSearch,
    orgUnitNodeId,
    orgSearch,
    sourceSystem,
    idSearch,
    includeDeleted,
    columnFilters,
    orgUnitScopeNodeIds,
    excludeNodeIds,
    readableDomainCodes,
    excludeStatusValues,
  });

  // Filter by ownership hierarchy (OWNS links from ORG domain)
  // Use the most specific filter available (team > department > entity)
  const ownerOrgId = teamId || departmentId || entityId;
  if (ownerOrgId && domainCode !== 'ORG') {
    // Find nodes that are owned by the specified ORG node (or its descendants)
    // First get all ORG node IDs in the ownership chain (the selected node and its children)
    const orgNodesInChain = await getOrgNodeAndDescendants(ownerOrgId);

    // Find node IDs that have links from any of these ORG nodes
    const ownedNodeLinks = await prisma.nodeLink.findMany({
      where: {
        sourceNodeId: { in: orgNodesInChain },
      },
      select: { targetNodeId: true },
    });

    const ownedNodeIds = ownedNodeLinks.map(link => link.targetNodeId);

    if (ownedNodeIds.length > 0) {
      where = {
        ...where,
        id: { in: ownedNodeIds },
      };
    } else {
      // No nodes owned by this ORG - return empty result
      where = {
        ...where,
        id: { in: [] },
      };
    }
  }

  // Build include object - add extension data when requested
  const include: Prisma.NodeInclude = {
    parent: { select: { id: true, name: true, omnitrexId: true, sourceId: true } },
    orgUnit: { select: { id: true, name: true, omnitrexId: true } },
    head: { select: { id: true, firstName: true, lastName: true, email: true, avatarUrl: true } },
    assignee: { select: { id: true, firstName: true, lastName: true, email: true } },
    delegate: { select: { id: true, firstName: true, lastName: true, email: true } },
    groupLayerConfig: {
      select: {
        id: true,
        code: true,
        singularLabel: true,
        extensionType: true,
      },
    },
    _count: {
      select: { children: true, linksAsA: true, linksAsB: true },
    },
  };

  // Optionally include createdBy user info (for SEARCH page)
  if (includeCreatedBy) {
    include.createdBy = { select: { id: true, firstName: true, lastName: true } };
    include.modifiedBy = { select: { id: true, firstName: true, lastName: true } };
  }

  // Add extension data when requested (for exports)
  if (includeExtension) {
    include.nodeAssetInfo = true;
    include.nodeProcessInfo = true;
    include.nodeVendorInfo = true;
    include.nodeRiskInfo = true;
    include.nodeControlInfo = true;
    include.nodeIncidentInfo = true;
    include.nodeAuditInfo = true;
    include.nodeProjectInfo = true;
    include.nodeTrainingInfo = true;
    include.nodeLegalEntityInfo = true;
    include.nodeDataInfo = true;
    include.nodePolicyInfo = true;
    include.nodeCustomerInfo = true;
    include.nodePortfolioInfo = true;
    include.nodeReportInfo = true;
    include.nodeProductInfo = true;
    include.nodeFindingInfo = true;
    include.nodeIndicatorInfo = true;
    // An installed extension's tables, exactly as getNodeById includes them (extensionTables.ts contract).
    Object.assign(include, extensionTableIncludes());
  }

  // ── Relevance ordering ─────────────────────────────────────────────────────
  // Ordering by full-text rank cannot be expressed as a Prisma `orderBy`: the rank lives in the
  // candidate set, not on the row. So the ordering is applied to the candidate ids — which arrive
  // already rank-sorted — and only AFTER authorisation has had its say.
  //
  // The sequence matters and is deliberate: authorise first (a cheap id-only query against the same
  // `where` every other path uses), then order, then slice, then fetch. Ordering before authorising
  // would page over rows the caller may not see, so page 2 would silently be short. Fetching before
  // slicing would pull up to CANDIDATE_CEILING full rows to show fifty.
  //
  // Relevance asked for and not available — no search term, a term under three characters, or a
  // candidate set over the ceiling — falls through to name ordering below AND says so in the
  // response. Serving name-ordered rows as "most relevant first" is a lie the caller cannot detect.
  const relevanceUnavailable =
    sortBy === 'relevance' && !candidates
      ? (!search ? 'no-search-term' : 'unavailable-for-this-term')
      : undefined;
  const orderByField = sortBy === 'relevance' ? 'name' : sortBy;

  // Semantic envelope: attached to every return path, not just the relevance one. A semantic search sorted by name
  // is still a semantic search, and it still needs to declare what its index could reach.
  const semanticEnvelope = semantic
    ? {
      semantic: {
        coverage: semantic.coverage,
        truncated: semantic.truncated,
        hits: Object.fromEntries(semantic.scores),
      },
    }
    : {};

  if (sortBy === 'relevance' && candidates) {
    const authorised = new Set(
      (await prisma.node.findMany({ where, select: { id: true } })).map((n) => n.id)
    );
    const ordered = candidates.ids.filter((id) => authorised.has(id));

    const effectivePageSize = Math.min(page !== undefined ? pageSize : limit, 100);
    const currentPage = page !== undefined && page >= 1 ? page : 1;
    const skip = (currentPage - 1) * effectivePageSize;
    const pageIds = ordered.slice(skip, skip + effectivePageSize);

    const rows = pageIds.length
      ? await prisma.node.findMany({ where: { id: { in: pageIds } }, include })
      : [];
    // findMany does not preserve the order of an `in` list, so restore it from the ranked slice.
    const byId = new Map(rows.map((r: any) => [r.id, r]));
    let nodesWithPaths = pageIds.map((id) => byId.get(id)).filter(Boolean) as any[];

    if (includeAncestorPath && nodesWithPaths.length > 0) {
      const ancestorPaths = await batchGetAncestorPaths(nodesWithPaths.map((n) => n.id));
      nodesWithPaths = nodesWithPaths.map((n) => ({ ...n, ancestorPath: ancestorPaths.get(n.id) || [] }));
    }
    if (includeOwnership && nodesWithPaths.length > 0) {
      const ownershipPaths = await batchGetOwnershipPaths(nodesWithPaths.map((n) => n.id));
      nodesWithPaths = nodesWithPaths.map((n) => ({ ...n, ownershipPath: ownershipPaths.get(n.id) || [] }));
    }
    for (const n of nodesWithPaths) n.searchRank = candidates.ranks.get(n.id) ?? 0;

    const totalPages = Math.ceil(ordered.length / effectivePageSize);
    return {
      nodes: nodesWithPaths,
      pagination: {
        page: currentPage,
        pageSize: effectivePageSize,
        totalCount: ordered.length,
        totalPages,
        hasNextPage: currentPage < totalPages,
        hasPrevPage: currentPage > 1,
      },
      nextCursor: null,
      hasNextPage: currentPage < totalPages,
      ...semanticEnvelope,
    };
  }

  // Offset-based pagination (page numbers)
  if (page !== undefined && page >= 1) {
    const effectivePageSize = Math.min(pageSize, 100); // Cap at 100
    const skip = (page - 1) * effectivePageSize;

    // Get total count for pagination metadata
    const totalCount = await prisma.node.count({ where });
    const totalPages = Math.ceil(totalCount / effectivePageSize);

    const nodes = await prisma.node.findMany({
      where,
      take: effectivePageSize,
      skip,
      orderBy: { [orderByField]: sortOrder },
      include,
    });

    // Optionally include ancestor paths for hierarchy display
    let nodesWithPaths = nodes as any[];
    if (includeAncestorPath && nodes.length > 0) {
      const ancestorPaths = await batchGetAncestorPaths(nodes.map(n => n.id));
      nodesWithPaths = nodesWithPaths.map(node => ({
        ...node,
        ancestorPath: ancestorPaths.get(node.id) || [],
      }));
    }

    // Optionally include ownership paths (from OWNS links to ORG domain)
    if (includeOwnership && nodes.length > 0) {
      const ownershipPaths = await batchGetOwnershipPaths(nodes.map(n => n.id));
      nodesWithPaths = nodesWithPaths.map(node => ({
        ...node,
        ownershipPath: ownershipPaths.get(node.id) || [],
      }));
    }

    return {
      nodes: nodesWithPaths,
      pagination: {
        page,
        pageSize: effectivePageSize,
        totalCount,
        totalPages,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
      // Legacy cursor fields for backwards compatibility
      nextCursor: null,
      hasNextPage: page < totalPages,
      ...(relevanceUnavailable ? { relevanceUnavailable } : {}),
      ...semanticEnvelope,
    };
  }

  // Cursor-based pagination (legacy/infinite scroll)
  const effectiveLimit = Math.min(limit, 100);
  const nodes = await prisma.node.findMany({
    where,
    take: effectiveLimit + 1, // Fetch one extra to determine if there's a next page
    cursor: cursor ? { id: cursor } : undefined,
    skip: cursor ? 1 : 0,
    orderBy: { [orderByField]: sortOrder },
    include,
  });

  const hasNextPage = nodes.length > effectiveLimit;
  if (hasNextPage) {
    nodes.pop();
  }

  // Optionally include ancestor paths for hierarchy display
  let nodesWithPaths = nodes as any[];
  if (includeAncestorPath && nodes.length > 0) {
    const ancestorPaths = await batchGetAncestorPaths(nodes.map(n => n.id));
    nodesWithPaths = nodesWithPaths.map(node => ({
      ...node,
      ancestorPath: ancestorPaths.get(node.id) || [],
    }));
  }

  // Optionally include ownership paths (from OWNS links to ORG domain)
  if (includeOwnership && nodes.length > 0) {
    const ownershipPaths = await batchGetOwnershipPaths(nodes.map(n => n.id));
    nodesWithPaths = nodesWithPaths.map(node => ({
      ...node,
      ownershipPath: ownershipPaths.get(node.id) || [],
    }));
  }

  return {
    nodes: nodesWithPaths,
    nextCursor: hasNextPage ? nodes[nodes.length - 1].id : null,
    hasNextPage,
    ...(relevanceUnavailable ? { relevanceUnavailable } : {}),
    ...semanticEnvelope,
  };
}

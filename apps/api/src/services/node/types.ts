/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { NodeAuditAction } from '@prisma/client';
import type { SearchMode } from '../search/contract';

export interface CreateNodeInput {
  groupId: string;
  groupLayerConfigId: string;
  domainCode: string;
  layerLevel: number;
  parentId?: string;
  name: string;
  sourceId?: string; // Optional - will be auto-set if golden source is OMNITREX
  sourceSystem?: string;
  description?: string;
  notes?: string;
  headId?: string;
  assigneeId?: string;
  delegateId?: string;
  // Agent seats, settable at create for parity with UpdateNodeInput. Without these a
  // caller must follow every create with a second governed update purely to record
  // agent ownership, which doubles the audit rows for no governance benefit.
  agentAssigneeId?: string;
  agentSecondaryId?: string;
  statusValue?: string;
  region?: string;
  orgUnitNodeId?: string;
  recordClass?: 'RECORD' | 'CONTROLLED_DOCUMENT'; // settable at create so LIVING docs mint as governed working-doc nodes
  createdById: string;
  // Audit context
  apiKeyId?: string;
  ipAddress?: string;
  userAgent?: string;
  // AI provenance (from X-AI-* headers via aiContextMiddleware)
  aiGenerated?: boolean;
  aiModel?: string;
  aiSessionId?: string;
  // OmniVault dual-principal provenance (set by the two-lock gate when an agent acts on behalf of a human)
  agentId?: string;
  onBehalfOfUserId?: string;
}

// Column filter types for server-side filtering
export interface ColumnFilter {
  column: string;
  operator: 'eq' | 'neq' | 'contains' | 'startsWith' | 'endsWith' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'between';
  value: string | string[] | number | [number, number] | [string, string];
}

export interface ListNodesInput {
  groupId: string;
  domainCode?: string;
  domainCodes?: string[];      // Multi-domain filter for SEARCH page
  layerLevel?: number;
  layerCodes?: string[];       // Multi-layer filter for SEARCH page
  parentId?: string | null;
  clientStatus?: string[];
  search?: string;
  // Which producer resolves `search` to ids — the search contract's mode, already validated by the
  // route against MODE_SURFACE. Absent ⇒ 'direct' ⇒ byte-identical behaviour to a call without it.
  // It never widens a query: both producers return ids that are AND-appended to the same authorised
  // where clause.
  searchMode?: SearchMode;
  // Lineage search: pre-resolved family ids from services/search/lineage.ts. Intersected, never substituted —
  // an empty array legitimately means "this node has no relatives", not "no restriction".
  lineageNodeIds?: string[];
  // Link search: pre-resolved link-connected ids from services/search/crossDomain.ts. Same contract as above.
  linkNodeIds?: string[];
  nameSearch?: string;         // Search name + description only
  headId?: string;             // Filter by owner
  assigneeId?: string;         // Filter by assignee
  delegateId?: string;         // Filter by delegate
  personId?: string;           // Unified person filter: OR(headId, assigneeId, delegateId)
  agentId?: string;            // Unified agent-seat filter: OR(agentAssigneeId, agentSecondaryId)
  personSearch?: string;       // Text search for person name across head/assignee/delegate
  orgUnitNodeId?: string;      // Filter by org unit
  orgSearch?: string;          // Text search for org unit name
  sourceSystem?: string;       // Filter by source system
  idSearch?: string;           // Search omnitrexId OR sourceId
  limit?: number;
  cursor?: string;
  // Offset pagination (alternative to cursor)
  page?: number;
  pageSize?: number;
  // 'relevance' is not a column — it orders by full-text rank, which lives in the candidate set
  // rather than on the row, and is served by a dedicated branch in listNodes.
  sortBy?: 'name' | 'createdAt' | 'updatedAt' | 'omnitrexId' | 'domainCode' | 'layerCode' | 'statusValue' | 'relevance';
  sortOrder?: 'asc' | 'desc';
  includeDeleted?: boolean; // If true, include soft-deleted nodes
  includeExtension?: boolean; // If true, include extension data for exports
  includeAncestorPath?: boolean; // If true, include hierarchy path for each node
  includeOwnership?: boolean; // If true, include ownership path from OWNS links to ORG domain
  includeCreatedBy?: boolean; // If true, include createdBy user info
  // Hierarchy filters (ancestor IDs)
  entityId?: string; // Filter by ORG entity ancestor
  departmentId?: string; // Filter by ORG department ancestor
  teamId?: string; // Filter by ORG team ancestor
  // Column-based filters
  columnFilters?: ColumnFilter[];
  // Org-unit scope (pre-resolved list of allowed ORG node IDs)
  orgUnitScopeNodeIds?: string[];
  // Private-floor exclusion (pre-resolved list of node IDs to hide from enumeration)
  excludeNodeIds?: string[];
  // domain-read authorisation (pre-resolved by resolveReadableDomainCodes).
  // undefined = unrestricted; [] = may read nothing and MUST return nothing.
  readableDomainCodes?: string[];
  // Statuses a listing must not show (services/node/listingExclusions.ts); unset in the shipped core.
  excludeStatusValues?: string[];
}

// Ancestor path entry for hierarchy display
export interface AncestorPathEntry {
  id: string;
  name: string;
  omnitrexId: string;
  layerCode: string;
  layerLevel: number;
}

export interface UpdateNodeInput {
  name?: string;
  sourceId?: string;
  description?: string;
  notes?: string;
  headId?: string | null;
  assigneeId?: string | null;
  delegateId?: string | null;
  agentAssigneeId?: string | null;
  agentSecondaryId?: string | null;
  criticality?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  // Governance class. Human-only and upgrade-only — the route, not this type, enforces both.
  recordClass?: 'RECORD' | 'CONTROLLED_DOCUMENT';
  sourceSystem?: string;
  statusValue?: string;
  parentId?: string | null;
  region?: string | null;
  orgUnitNodeId?: string | null;
  modifiedById: string;
  // Audit context
  apiKeyId?: string;
  ipAddress?: string;
  userAgent?: string;
  // AI provenance (from X-AI-* headers via aiContextMiddleware)
  aiGenerated?: boolean;
  aiModel?: string;
  aiSessionId?: string;
  // OmniVault dual-principal provenance (set by the two-lock gate when an agent acts on behalf of a human)
  agentId?: string;
  onBehalfOfUserId?: string;
}

export interface GetAuditLogInput {
  nodeId: string;
  limit?: number;
  cursor?: string;
  action?: NodeAuditAction;
}

export interface HierarchyOption {
  id: string;
  name: string;
  count: number;
  parentId?: string | null;
}

export interface HierarchyOptions {
  entities: HierarchyOption[];
  departments: HierarchyOption[];
  teams: HierarchyOption[];
}

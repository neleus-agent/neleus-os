/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Prisma } from '@prisma/client';
import type { ColumnFilter } from './types';
import { nullSafeNot } from '../../utils/nullSafeNot';
import { buildDirectSearchOr, NAME_SEARCH_ONLY } from '../search/contract';

/**
 * Build where clause for node queries (shared between count and list)
 * Supports org-unit scoping: when orgUnitScopeNodeIds is set, restricts results
 * to nodes within the scoped ORG subtree.
 */
export function buildNodeWhereClause(input: {
  groupId: string;
  domainCode?: string;
  domainCodes?: string[];
  layerLevel?: number;
  layerCodes?: string[];
  parentId?: string | null;
  clientStatus?: string[];
  search?: string;
  /**
   * Pre-resolved free-text candidate ids (services/search/candidates.ts). When present it
   * REPLACES the `search` OR — the text match has already happened, indexably, and what arrives here
   * is an id set to intersect. When absent (short term, ceiling exceeded), `search` is used as before.
   */
  searchNodeIds?: string[];
  /**
   * Pre-resolved family-lineage ids (services/search/lineage.ts). A SEPARATE field from
   * `searchNodeIds` rather than a reuse of it, because the lineage-search surface applies BOTH — a
   * term searched WITHIN a family is two independent narrowings, and folding them into one field
   * would silently make the second overwrite the first.
   */
  lineageNodeIds?: string[];
  /**
   * Pre-resolved cross-domain link-traversal ids (services/search/crossDomain.ts).
   *
   * A THIRD named field rather than a shared one. `searchNodeIds`, `lineageNodeIds` and this one all
   * AND-append an id set, and collapsing them into a single array-of-arrays was considered and
   * rejected: when a result comes back empty, the named field tells you WHICH narrowing emptied it,
   * and an anonymous list does not. If a fourth arrives, generalise then — three is still readable.
   */
  linkNodeIds?: string[];
  /**
   * the domain codes this caller has READ permission for — the authorisation boundary
   * the domain filters above are NOT.
   *
   * `domainCode`/`domainCodes` are a caller's CHOICE of what to look at; this is the authorisation
   * answer to what they may look at, and the two must never be conflated. Enforcement cannot
   * live only in `requireDomainRead`, which resolves the domain from `req.query.domainCode` and
   * calls next() when there is none — `?domainCode=RISK` would be a correct 403 while a bare list handed
   * back the same RISK node. The gate would be bypassed by omitting a parameter.
   *
   * `undefined` = UNRESTRICTED (the caller may read every domain present in the tenant — an ADMIN, or
   * a user whose grants already cover all of them). An EMPTY ARRAY means "may read nothing" and MUST
   * yield zero rows; treating [] as "no restriction" is the same silent-fallback failure,
   * one layer down.
   *
   * Resolved by `resolveReadableDomainCodes` (routes/nodes/shared.ts), which asks `authorizeDomain` —
   * the one place the rule lives — rather than re-expressing grant lookup here. This clause only
   * applies the answer.
   */
  readableDomainCodes?: string[];
  nameSearch?: string;
  headId?: string;
  assigneeId?: string;
  delegateId?: string;
  personId?: string;
  agentId?: string;
  personSearch?: string;
  orgUnitNodeId?: string;
  orgSearch?: string;
  sourceSystem?: string;
  idSearch?: string;
  includeDeleted?: boolean;
  columnFilters?: ColumnFilter[];
  orgUnitScopeNodeIds?: string[];
  excludeNodeIds?: string[];
  /**
   * Status values a listing must not show (services/node/listingExclusions.ts). Unset in the shipped core.
   * AND-appended so it can only narrow.
   */
  excludeStatusValues?: string[];
}): Prisma.NodeWhereInput {
  const { groupId, domainCode, domainCodes, layerLevel, layerCodes, parentId, clientStatus, search, searchNodeIds, lineageNodeIds, linkNodeIds, readableDomainCodes, nameSearch, headId, assigneeId, delegateId, personId, agentId, personSearch, orgUnitNodeId, orgSearch, sourceSystem, idSearch, includeDeleted, columnFilters, orgUnitScopeNodeIds, excludeNodeIds, excludeStatusValues } = input;

  const where: Prisma.NodeWhereInput = { groupId };

  if (!includeDeleted) {
    where.isActive = true;
  }

  // Domain filtering: domainCodes (multi) takes precedence over domainCode (single)
  if (domainCodes && domainCodes.length > 0) {
    where.domainCode = { in: domainCodes };
  } else if (domainCode) {
    where.domainCode = domainCode;
  }

  // domain-read authorisation. AND-appended rather than assigned to `where.domainCode`,
  // for two reasons: the caller's own domain narrowing above already owns that key (assigning would
  // WIDEN a chosen filter back out to everything readable), and intersection is the only composition
  // that can be trusted here — it can narrow and never widen, whatever else the clause accumulates.
  // An empty array is deliberately NOT ignored: "may read nothing" must return nothing.
  if (readableDomainCodes) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { domainCode: { in: readableDomainCodes } },
    ];
  }

  if (layerCodes && layerCodes.length > 0) {
    where.layerCode = { in: layerCodes };
  }
  if (layerLevel !== undefined) where.layerLevel = layerLevel;
  if (parentId !== undefined) where.parentId = parentId;
  if (clientStatus && clientStatus.length > 0) {
    // `clientStatus` is the legacy filter param name; it filters on statusValue
    // (the single source of truth — there is no clientStatus column).
    where.statusValue = { in: clientStatus };
  }
  if (headId) where.headId = headId;
  if (assigneeId) where.assigneeId = assigneeId;
  if (delegateId) where.delegateId = delegateId;
  // Unified person filter: match any of headId, assigneeId, delegateId
  if (personId) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { OR: [{ headId: personId }, { assigneeId: personId }, { delegateId: personId }] },
    ];
  }
  // Unified agent-seat filter: match either agent seat (primary assignee or secondary).
  // AND-appended (never assigned bare) so it composes with org-scope/person/search conditions.
  if (agentId) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { OR: [{ agentAssigneeId: agentId }, { agentSecondaryId: agentId }] },
    ];
  }
  // Text-based person search: match user name across head/assignee/delegate
  if (personSearch) {
    const nameFilter = { contains: personSearch, mode: 'insensitive' as const };
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { OR: [
        { head: { OR: [{ firstName: nameFilter }, { lastName: nameFilter }] } },
        { assignee: { OR: [{ firstName: nameFilter }, { lastName: nameFilter }] } },
        { delegate: { OR: [{ firstName: nameFilter }, { lastName: nameFilter }] } },
      ] },
    ];
  }
  if (orgUnitNodeId) where.orgUnitNodeId = orgUnitNodeId;
  // Text-based org unit search: match org unit node name
  if (orgSearch) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { orgUnit: { name: { contains: orgSearch, mode: 'insensitive' } } },
    ];
  }
  if (sourceSystem) where.sourceSystem = { contains: sourceSystem, mode: 'insensitive' };
  // Unified ID search: match omnitrexId OR sourceId
  if (idSearch) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { OR: [
        { omnitrexId: { contains: idSearch, mode: 'insensitive' } },
        { sourceId: { contains: idSearch, mode: 'insensitive' } },
      ] },
    ];
  }
  // Free-text search over the fields declared in services/search/contract.ts. The OR array is
  // GENERATED from DIRECT_SEARCH_FIELDS rather than written out here, so the "which field matched"
  // explainer reads the same table this query does — two hand-kept copies would drift
  // silently, because a wrong explanation still comes with plausible-looking hits.
  // When the text match has already been resolved to an id set by the indexed candidate query,
  // intersect on that instead of re-running the unindexable OR. AND-APPENDED, never assigned to
  // `where.id` — the ORG-scope branch below and the ownership filter in query.ts both write
  // `where.id`, and assigning here would clobber one of them. Intersection can only narrow, which is
  // what makes this safe: candidates.ts is a performance path, not an authorisation one.
  if (searchNodeIds) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { id: { in: searchNodeIds } },
    ];
  } else if (search) {
    const searchCondition: Prisma.NodeWhereInput = { OR: buildDirectSearchOr(search) };
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      searchCondition,
    ];
  }
  // Restrict to a pre-resolved family (services/search/lineage.ts). AND-appended for the same
  // reason as searchNodeIds — the ORG-scope branch below and the ownership filter in query.ts both
  // write `where.id`, so assigning here would clobber one of them. An empty array is NOT ignored: a
  // node with no family must yield no hits, and treating "no relatives" as "no restriction" would
  // turn a lineage search into a flat one — the silent-fallback failure the search contract exists to
  // prevent, arriving one layer lower down.
  if (lineageNodeIds) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { id: { in: lineageNodeIds } },
    ];
  }
  // Restrict to a pre-resolved link-connected set. Same AND-append, same reason, and the same
  // treatment of []: a node connected to nothing must yield no hits, never every node in the tenant.
  if (linkNodeIds) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { id: { in: linkNodeIds } },
    ];
  }
  // Name-only search: match name + description (no IDs) — the same table, narrowed.
  if (nameSearch) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { OR: buildDirectSearchOr(nameSearch, NAME_SEARCH_ONLY) },
    ];
  }

  // Org-unit scope filtering: restrict to nodes within the user's scoped ORG subtree
  if (orgUnitScopeNodeIds && orgUnitScopeNodeIds.length > 0) {
    const effectiveDomain = domainCode || (domainCodes && domainCodes.length === 1 ? domainCodes[0] : undefined);

    if (effectiveDomain === 'ORG') {
      // For ORG domain: only show ORG nodes that are in the subtree
      where.id = { in: orgUnitScopeNodeIds };
    } else if (!effectiveDomain || (domainCodes && domainCodes.length > 1)) {
      // Multi-domain query (e.g., search across all domains):
      // ORG nodes must be in subtree, non-ORG nodes must have orgUnitNodeId in subtree
      // Use AND to combine with existing conditions (search OR is separate)
      const scopeCondition: Prisma.NodeWhereInput = {
        OR: [
          { domainCode: 'ORG', id: { in: orgUnitScopeNodeIds } },
          { domainCode: { not: 'ORG' }, orgUnitNodeId: { in: orgUnitScopeNodeIds } },
        ],
      };
      where.AND = [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), scopeCondition];
    } else {
      // Single non-ORG domain: filter by orgUnitNodeId
      where.orgUnitNodeId = { in: orgUnitScopeNodeIds };
    }
  }

  // Apply column-based filters
  if (columnFilters && columnFilters.length > 0) {
    const filterConditions: Prisma.NodeWhereInput[] = [];

    for (const filter of columnFilters) {
      const condition = buildColumnFilterCondition(filter);
      if (condition) {
        filterConditions.push(condition);
      }
    }

    if (filterConditions.length > 0) {
      // APPEND (never overwrite): a bare `where.AND = filterConditions` here would silently discard every
      // AND-condition accumulated above — the org-unit-scope subtree isolation, the unified person
      // filter, and the text-search OR — letting a scoped user widen their visible set by adding a
      // column filter. Compose instead.
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
        ...filterConditions,
      ];
    }
  }

  // Demo-surface status exclusion — OR-with-null rather than a bare notIn, because SQL's
  // NOT IN drops NULL-status rows too, and a node with no status is not an archived one.
  if (excludeStatusValues && excludeStatusValues.length > 0) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { OR: [{ statusValue: null }, { statusValue: { notIn: excludeStatusValues } }] },
    ];
  }

  // Private-floor exclusion — composes via AND so it cannot be clobbered by (nor
  // clobber) the ORG-scope branch's `where.id`. Applied last so it survives the columnFilters block.
  if (excludeNodeIds && excludeNodeIds.length > 0) {
    where.AND = [
      ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
      { NOT: { id: { in: excludeNodeIds } } },
    ];
  }

  return where;
}

/**
 * Build a Prisma filter condition for a column filter
 */
function buildColumnFilterCondition(filter: ColumnFilter): Prisma.NodeWhereInput | null {
  const { column, operator, value } = filter;

  // Whitelist of allowed columns to filter
  const allowedColumns = ['name', 'sourceId', 'omnitrexId', 'description', 'region', 'statusValue', 'domainCode', 'layerCode', 'createdAt', 'updatedAt'];
  if (!allowedColumns.includes(column)) {
    return null;
  }

  // Handle string columns (statusValue is the unified status — there is no clientStatus enum column)
  if (['name', 'sourceId', 'omnitrexId', 'description', 'region', 'statusValue'].includes(column)) {
    switch (operator) {
      case 'eq':
        return { [column]: value as string };
      case 'neq':
        // statusValue, description and region are nullable — a bare { not }
        // silently drops every row where the column was never set (when every node has
        // region=NULL, a region≠X filter returns nothing instead of everything).
        return nullSafeNot(column, value as string) as Prisma.NodeWhereInput;
      case 'contains':
        return { [column]: { contains: value as string, mode: 'insensitive' } };
      case 'startsWith':
        return { [column]: { startsWith: value as string, mode: 'insensitive' } };
      case 'endsWith':
        return { [column]: { endsWith: value as string, mode: 'insensitive' } };
      case 'in':
        return { [column]: { in: value as string[] } };
      default:
        return null;
    }
  }

  // Handle date columns
  if (['createdAt', 'updatedAt'].includes(column)) {
    switch (operator) {
      case 'eq': {
        // For date equality, compare within the same day
        const date = new Date(value as string);
        const startOfDay = new Date(date.setHours(0, 0, 0, 0));
        const endOfDay = new Date(date.setHours(23, 59, 59, 999));
        return { [column]: { gte: startOfDay, lte: endOfDay } };
      }
      case 'gt':
        return { [column]: { gt: new Date(value as string) } };
      case 'gte':
        return { [column]: { gte: new Date(value as string) } };
      case 'lt':
        return { [column]: { lt: new Date(value as string) } };
      case 'lte':
        return { [column]: { lte: new Date(value as string) } };
      case 'between': {
        const [start, end] = value as [string, string];
        return { [column]: { gte: new Date(start), lte: new Date(end) } };
      }
      default:
        return null;
    }
  }

  return null;
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

/**
 * StatusConfig Service
 * Simplified unified status system — a list of status options per layer/scope.
 * Default = first by sortOrder. No flags, no colors, no special semantics.
 */

import { createPrismaClient } from '../lib/prismaFactory';
import { assertExtensionsLoaded } from '../extensions';

const prisma = createPrismaClient();

// ============================================
// CONSTANTS
// ============================================

const UPPER_SNAKE_RE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
const MAX_VALUE_LENGTH = 50;

// ============================================
// SEED TYPES + ARRAYS
// ============================================

/**
 * `requiresClosureAct` marks a status that MEANS a human decided
 * something: approve it, sign it, go live. Reaching it by
 * machine PATCH is refused by services/node/closureGuard.ts; the authorized routes (mint-to-close,
 * human closure act) are unaffected — they ARE the ceremony. Absent = false.
 */
export type StatusSeed = { value: string; label: string; sortOrder: number; requiresClosureAct?: boolean };

/** Generic node statuses — fallback for domains without specific defaults */
export const DEFAULT_NODE_STATUSES: StatusSeed[] = [
  { value: 'ACTIVE',   label: 'Active',   sortOrder: 0 },
  { value: 'DRAFT',    label: 'Draft',    sortOrder: 1 },
  { value: 'INACTIVE', label: 'Inactive', sortOrder: 2 },
  { value: 'ARCHIVED', label: 'Archived', sortOrder: 3 },
];

const PROJECT_STATUSES: StatusSeed[] = [
  { value: 'BACKLOG',     label: 'Backlog',     sortOrder: 0 },
  { value: 'TODO',        label: 'To Do',       sortOrder: 1 },
  { value: 'IN_PROGRESS', label: 'In Progress', sortOrder: 2 },
  { value: 'IN_REVIEW',   label: 'In Review',   sortOrder: 3 },
  { value: 'ON_HOLD',     label: 'On Hold',     sortOrder: 4 },
  { value: 'DONE',        label: 'Done',        sortOrder: 5 },
  { value: 'CANCELLED',   label: 'Cancelled',   sortOrder: 6 },
];

const INCIDENT_STATUSES: StatusSeed[] = [
  { value: 'OPEN',        label: 'Open',        sortOrder: 0 },
  { value: 'TRIAGED',     label: 'Triaged',     sortOrder: 1 },
  { value: 'IN_PROGRESS', label: 'In Progress', sortOrder: 2 },
  { value: 'RESOLVED',    label: 'Resolved',    sortOrder: 3 },
  { value: 'CLOSED',      label: 'Closed',      sortOrder: 4 },
];

const AUDIT_STATUSES: StatusSeed[] = [
  { value: 'PLANNED',   label: 'Planned',   sortOrder: 0 },
  { value: 'FIELDWORK', label: 'Fieldwork', sortOrder: 1 },
  { value: 'REVIEW',    label: 'Review',    sortOrder: 2 },
  { value: 'COMPLETED', label: 'Completed', sortOrder: 3 },
  { value: 'CANCELLED', label: 'Cancelled', sortOrder: 4 },
];

const POLICY_STATUSES: StatusSeed[] = [
  { value: 'DRAFT',     label: 'Draft',     sortOrder: 0 },
  { value: 'IN_REVIEW', label: 'In Review', sortOrder: 1 },
  { value: 'APPROVED',  label: 'Approved',  sortOrder: 2 },
  { value: 'PUBLISHED', label: 'Published', sortOrder: 3 },
  { value: 'REVISION',  label: 'Revision',  sortOrder: 4 },
  { value: 'RETIRED',   label: 'Retired',   sortOrder: 5 },
];

const ASSET_STATUSES: StatusSeed[] = [
  { value: 'PLANNED',     label: 'Planned',     sortOrder: 0 },
  { value: 'ACTIVE',      label: 'Active',      sortOrder: 1 },
  { value: 'MAINTENANCE', label: 'Maintenance', sortOrder: 2 },
  { value: 'DEPRECATED',  label: 'Deprecated',  sortOrder: 3 },
  { value: 'RETIRED',     label: 'Retired',     sortOrder: 4 },
];

const CUSTOMER_STATUSES: StatusSeed[] = [
  { value: 'LEAD',        label: 'Lead',        sortOrder: 0 },
  { value: 'QUALIFIED',   label: 'Qualified',   sortOrder: 1 },
  { value: 'PROPOSAL',    label: 'Proposal',    sortOrder: 2 },
  { value: 'NEGOTIATION', label: 'Negotiation', sortOrder: 3 },
  { value: 'ACTIVE',      label: 'Active',      sortOrder: 4 },
  { value: 'CHURNED',     label: 'Churned',     sortOrder: 5 },
];

const RISK_STATUSES: StatusSeed[] = [
  { value: 'IDENTIFIED', label: 'Identified', sortOrder: 0 },
  { value: 'ASSESSING',  label: 'Assessing',  sortOrder: 1 },
  { value: 'OPEN',       label: 'Open',       sortOrder: 2 },
  { value: 'MITIGATING', label: 'Mitigating', sortOrder: 3 },
  { value: 'MITIGATED',  label: 'Mitigated',  sortOrder: 4 },
  { value: 'ACCEPTED',   label: 'Accepted',   sortOrder: 5 },
  { value: 'CLOSED',     label: 'Closed',     sortOrder: 6 },
];

const CONTROL_STATUSES: StatusSeed[] = [
  { value: 'PLANNED',        label: 'Planned',        sortOrder: 0 },
  { value: 'IMPLEMENTED',    label: 'Implemented',    sortOrder: 1 },
  { value: 'EFFECTIVE',      label: 'Effective',      sortOrder: 2 },
  { value: 'INEFFECTIVE',    label: 'Ineffective',    sortOrder: 3 },
  { value: 'NOT_APPLICABLE', label: 'Not Applicable', sortOrder: 4 },
];

const VENDOR_STATUSES: StatusSeed[] = [
  { value: 'PROSPECTIVE',  label: 'Prospective',  sortOrder: 0 },
  { value: 'ONBOARDING',   label: 'Onboarding',   sortOrder: 1 },
  { value: 'ACTIVE',       label: 'Active',       sortOrder: 2 },
  { value: 'UNDER_REVIEW', label: 'Under Review', sortOrder: 3 },
  { value: 'OFFBOARDED',   label: 'Offboarded',   sortOrder: 4 },
];

const TRAINING_STATUSES: StatusSeed[] = [
  { value: 'PLANNED',   label: 'Planned',   sortOrder: 0 },
  { value: 'ACTIVE',    label: 'Active',    sortOrder: 1 },
  { value: 'COMPLETED', label: 'Completed', sortOrder: 2 },
  { value: 'OVERDUE',   label: 'Overdue',   sortOrder: 3 },
  { value: 'CANCELLED', label: 'Cancelled', sortOrder: 4 },
];

const PROCESS_STATUSES: StatusSeed[] = [
  { value: 'DRAFT',        label: 'Draft',        sortOrder: 0 },
  { value: 'ACTIVE',       label: 'Active',       sortOrder: 1 },
  { value: 'UNDER_REVIEW', label: 'Under Review', sortOrder: 2 },
  { value: 'DEPRECATED',   label: 'Deprecated',   sortOrder: 3 },
  { value: 'RETIRED',      label: 'Retired',      sortOrder: 4 },
];

const PORTFOLIO_STATUSES: StatusSeed[] = [
  { value: 'PROPOSED',  label: 'Proposed',  sortOrder: 0 },
  { value: 'ACTIVE',    label: 'Active',    sortOrder: 1 },
  { value: 'ON_HOLD',   label: 'On Hold',   sortOrder: 2 },
  { value: 'COMPLETED', label: 'Completed', sortOrder: 3 },
  { value: 'CANCELLED', label: 'Cancelled', sortOrder: 4 },
];

const PRODUCT_STATUSES: StatusSeed[] = [
  { value: 'CONCEPT',     label: 'Concept',     sortOrder: 0 },
  { value: 'DEVELOPMENT', label: 'Development', sortOrder: 1 },
  { value: 'ACTIVE',      label: 'Active',      sortOrder: 2 },
  { value: 'END_OF_LIFE', label: 'End of Life', sortOrder: 3 },
  { value: 'RETIRED',     label: 'Retired',     sortOrder: 4 },
];

const DATA_STATUSES: StatusSeed[] = [
  { value: 'DRAFT',        label: 'Draft',        sortOrder: 0 },
  { value: 'ACTIVE',       label: 'Active',       sortOrder: 1 },
  { value: 'UNDER_REVIEW', label: 'Under Review', sortOrder: 2 },
  { value: 'DEPRECATED',   label: 'Deprecated',   sortOrder: 3 },
  { value: 'ARCHIVED',     label: 'Archived',     sortOrder: 4 },
];

const REPORT_STATUSES: StatusSeed[] = [
  { value: 'DRAFT',      label: 'Draft',      sortOrder: 0 },
  { value: 'GENERATING', label: 'Generating', sortOrder: 1 },
  { value: 'PUBLISHED',  label: 'Published',  sortOrder: 2 },
  { value: 'ARCHIVED',   label: 'Archived',   sortOrder: 3 },
];

// FINDING lifecycle.
const FINDING_STATUSES: StatusSeed[] = [
  { value: 'OPEN',          label: 'Open',          sortOrder: 0 },
  { value: 'IN_PROGRESS',   label: 'In Progress',   sortOrder: 1 },
  { value: 'REMEDIATED',    label: 'Remediated',    sortOrder: 2 },
  { value: 'CLOSED',        label: 'Closed',        sortOrder: 3 },
  { value: 'RISK_ACCEPTED', label: 'Risk Accepted', sortOrder: 4 },
];

// INDICATOR lifecycle (RAG breach is currentStatus, not node status).
const INDICATOR_STATUSES: StatusSeed[] = [
  { value: 'DRAFT',   label: 'Draft',   sortOrder: 0 },
  { value: 'ACTIVE',  label: 'Active',  sortOrder: 1 },
  { value: 'RETIRED', label: 'Retired', sortOrder: 2 },
];

/**
 * Closure acts that are layer-specific inside a SHARED extension type. A layer may reuse another
 * type's vocabulary while one of its states means something more there (a human decision a machine
 * may not take). The flag then cannot live in the shared vocabulary. Keyed by LAYER code, applied on
 * top of the type's defaults. Empty in core; an installed extension fills it (registerLayerClosureActs).
 */
const CLOSURE_ACT_BY_LAYER: Record<string, string[]> = {};

/** The core vocabularies, keyed by ExtensionType. An installed extension adds its own (registerStatusVocabulary). */
const STATUS_DEFAULTS: Record<string, StatusSeed[]> = {
  PROJECT:   PROJECT_STATUSES,
  INCIDENT:  INCIDENT_STATUSES,
  AUDIT:     AUDIT_STATUSES,
  POLICY:    POLICY_STATUSES,
  ASSET:     ASSET_STATUSES,
  CUSTOMER:  CUSTOMER_STATUSES,
  RISK:      RISK_STATUSES,
  CONTROL:   CONTROL_STATUSES,
  VENDOR:    VENDOR_STATUSES,
  TRAINING:  TRAINING_STATUSES,
  PROCESS:   PROCESS_STATUSES,
  PORTFOLIO: PORTFOLIO_STATUSES,
  PRODUCT:   PRODUCT_STATUSES,
  DATA:      DATA_STATUSES,
  REPORT:    REPORT_STATUSES,
  FINDING:   FINDING_STATUSES,
  INDICATOR: INDICATOR_STATUSES,
};

/**
 * An installed extension brings the vocabulary of an extension type of its own, from its register().
 * Appended after the core's, in registration order. A type may be registered once; a core type cannot
 * be replaced.
 */
export function registerStatusVocabulary(extensionType: string, statuses: StatusSeed[]): void {
  if (Object.prototype.hasOwnProperty.call(STATUS_DEFAULTS, extensionType)) {
    throw new Error(`a status vocabulary for "${extensionType}" is already registered`);
  }
  STATUS_DEFAULTS[extensionType] = statuses;
}

/** An installed extension marks states of a layer of its own as closure acts (see CLOSURE_ACT_BY_LAYER). */
export function registerLayerClosureActs(layerCode: string, values: string[]): void {
  if (Object.prototype.hasOwnProperty.call(CLOSURE_ACT_BY_LAYER, layerCode)) {
    throw new Error(`closure acts for layer "${layerCode}" are already registered`);
  }
  CLOSURE_ACT_BY_LAYER[layerCode] = values;
}

/**
 * Lookup: ExtensionType → domain-specific status defaults (core plus every installed extension's).
 * Complete only once extensions are loaded, so every read checks that first.
 */
export const EXTENSION_STATUS_DEFAULTS: Record<string, StatusSeed[]> = new Proxy(STATUS_DEFAULTS, {
  get(target, key, receiver) {
    assertExtensionsLoaded('status vocabulary');
    return Reflect.get(target, key, receiver);
  },
  has(target, key) {
    assertExtensionsLoaded('status vocabulary');
    return Reflect.has(target, key);
  },
  ownKeys(target) {
    assertExtensionsLoaded('status vocabulary');
    return Reflect.ownKeys(target);
  },
  getOwnPropertyDescriptor(target, key) {
    assertExtensionsLoaded('status vocabulary');
    return Reflect.getOwnPropertyDescriptor(target, key);
  },
});

/**
 * Get default statuses for a given extension type, falling back to generic defaults.
 *
 * `layerCode` is optional and only ever ADDS a closure-act flag (CLOSURE_ACT_BY_LAYER) — it never
 * changes which values a layer gets. Callers that do not know the layer get the type's defaults
 * exactly as before.
 */
export function getDefaultsForExtension(extensionType?: string | null, layerCode?: string | null): StatusSeed[] {
  assertExtensionsLoaded('status vocabulary');
  const base = (extensionType && STATUS_DEFAULTS[extensionType]) || DEFAULT_NODE_STATUSES;
  const overrides = layerCode ? CLOSURE_ACT_BY_LAYER[layerCode] : undefined;
  if (!overrides) return base;
  return base.map((s) => (overrides.includes(s.value) ? { ...s, requiresClosureAct: true } : s));
}

/** Default user statuses seeded for USER scope */
export const DEFAULT_USER_STATUSES: StatusSeed[] = [
  { value: 'ACTIVE',        label: 'Active',        sortOrder: 0 },
  { value: 'PROBATION',     label: 'Probation',     sortOrder: 1 },
  { value: 'ON_LEAVE',      label: 'On Leave',      sortOrder: 2 },
  { value: 'NOTICE_PERIOD', label: 'Notice Period', sortOrder: 3 },
  { value: 'SUSPENDED',     label: 'Suspended',     sortOrder: 4 },
  { value: 'TERMINATED',    label: 'Terminated',    sortOrder: 5 },
];

export const USER_SCOPE_KEY = 'USER';

// ============================================
// SEED HELPERS
// ============================================

/**
 * Seed default StatusConfig entries for a single scope (idempotent via upsert).
 */
export async function seedStatusConfigsForScope(
  groupId: string,
  scopeKey: string,
  groupLayerConfigId: string | null,
  defaults: StatusSeed[],
) {
  for (const d of defaults) {
    await prisma.statusConfig.upsert({
      where: {
        groupId_scopeKey_value: { groupId, scopeKey, value: d.value },
      },
      update: {}, // don't overwrite customisations
      create: {
        groupId,
        groupLayerConfigId,
        scopeKey,
        value: d.value,
        label: d.label,
        sortOrder: d.sortOrder,
        requiresClosureAct: d.requiresClosureAct ?? false,
      },
    });
  }
}

/**
 * Seed node-layer statuses for a single GroupLayerConfig.
 * When extensionType is provided, seeds domain-specific statuses instead of generic ones.
 * `layerCode` only adds the closure-act flag where a shared type needs a per-layer one (CHNL).
 */
export async function seedStatusConfigsForLayer(
  groupId: string,
  groupLayerConfigId: string,
  extensionType?: string | null,
  layerCode?: string | null,
) {
  await seedStatusConfigsForScope(groupId, groupLayerConfigId, groupLayerConfigId, getDefaultsForExtension(extensionType, layerCode));
}

/**
 * Seed user statuses for a group.
 */
export async function seedStatusConfigsForUsers(groupId: string) {
  await seedStatusConfigsForScope(groupId, USER_SCOPE_KEY, null, DEFAULT_USER_STATUSES);
}

/**
 * Seed all StatusConfigs for a group (all existing layers + USER).
 * Idempotent — safe to re-run.
 */
export async function seedAllStatusConfigsForGroup(groupId: string) {
  const layers = await prisma.groupLayerConfig.findMany({
    where: {
      groupDomainConfig: { groupId },
    },
    select: { id: true, extensionType: true, code: true },
  });

  for (const layer of layers) {
    await seedStatusConfigsForLayer(groupId, layer.id, layer.extensionType, layer.code);
  }

  await seedStatusConfigsForUsers(groupId);
}

// ============================================
// QUERY HELPERS (used by other services)
// ============================================

/**
 * Get status configs for a scope, ordered by sortOrder.
 */
export async function getStatusConfigs(groupId: string, scopeKey: string) {
  return prisma.statusConfig.findMany({
    where: { groupId, scopeKey },
    orderBy: { sortOrder: 'asc' },
  });
}

/**
 * Validate that a value is a valid status for the given scope.
 */
export async function validateStatusValue(groupId: string, scopeKey: string, value: string): Promise<boolean> {
  const count = await prisma.statusConfig.count({
    where: { groupId, scopeKey, value },
  });
  return count > 0;
}

/**
 * Get the first status for a scope (by sortOrder). Used as default for new nodes.
 */
export async function getFirstStatus(groupId: string, scopeKey: string) {
  return prisma.statusConfig.findFirst({
    where: { groupId, scopeKey },
    orderBy: { sortOrder: 'asc' },
  });
}

/**
 * the restore-status rule. Restore must never mint vocabulary:
 *  - an explicitly requested value must be in the scope's StatusConfig vocabulary, else throw
 *    (same contract as create/update);
 *  - no request → keep the node's pre-archive statusValue when it is still valid vocabulary and
 *    not ARCHIVED (an active node must not wear ARCHIVED);
 *  - otherwise the scope's first status; an empty vocabulary yields null — "no status recorded"
 *    is honest, an invented constant is the defect this rule exists to prevent.
 */
export async function resolveRestoreStatusValue(
  node: { groupId: string; groupLayerConfigId: string | null; statusValue: string | null },
  requested?: string | null
): Promise<string | null> {
  const scopeKey = node.groupLayerConfigId ?? '';
  if (requested) {
    if (!(await validateStatusValue(node.groupId, scopeKey, requested))) {
      throw new Error(`Invalid status "${requested}" for this layer.`);
    }
    return requested;
  }
  if (
    node.statusValue &&
    node.statusValue !== 'ARCHIVED' &&
    (await validateStatusValue(node.groupId, scopeKey, node.statusValue))
  ) {
    return node.statusValue;
  }
  const first = await getFirstStatus(node.groupId, scopeKey);
  return first?.value ?? null;
}

/**
 * Get aggregated (deduplicated) status values across multiple scopes.
 * Used by the search page to show a merged status filter dropdown.
 */
export async function getAggregatedStatusValues(groupId: string, scopeKeys: string[]) {
  const configs = await prisma.statusConfig.findMany({
    where: { groupId, scopeKey: { in: scopeKeys } },
    select: { value: true, label: true },
    distinct: ['value'],
    orderBy: { sortOrder: 'asc' },
  });
  return configs;
}

// ============================================
// ADMIN CRUD
// ============================================

export interface CreateStatusConfigInput {
  groupId: string;
  scopeKey: string;
  groupLayerConfigId?: string | null;
  value: string;
  label: string;
  description?: string;
  sortOrder?: number;
  colorKey?: string;
}

export async function createStatusConfig(input: CreateStatusConfigInput) {
  // Validate value format
  if (!UPPER_SNAKE_RE.test(input.value) || input.value.length > MAX_VALUE_LENGTH) {
    throw new Error(`value must be UPPER_SNAKE_CASE, max ${MAX_VALUE_LENGTH} characters`);
  }

  // Determine sortOrder if not provided
  let sortOrder = input.sortOrder;
  if (sortOrder === undefined) {
    const maxOrder = await prisma.statusConfig.aggregate({
      where: { groupId: input.groupId, scopeKey: input.scopeKey },
      _max: { sortOrder: true },
    });
    sortOrder = (maxOrder._max.sortOrder ?? -1) + 1;
  }

  return prisma.statusConfig.create({
    data: {
      groupId: input.groupId,
      groupLayerConfigId: input.groupLayerConfigId ?? null,
      scopeKey: input.scopeKey,
      value: input.value,
      label: input.label,
      description: input.description,
      colorKey: input.colorKey,
      sortOrder,
    },
  });
}

export interface UpdateStatusConfigInput {
  label?: string;
  description?: string;
  sortOrder?: number;
  colorKey?: string;
}

export async function updateStatusConfig(id: string, groupId: string, input: UpdateStatusConfigInput) {
  const existing = await prisma.statusConfig.findFirst({
    where: { id, groupId },
  });

  if (!existing) {
    throw new Error('StatusConfig not found');
  }

  return prisma.statusConfig.update({
    where: { id },
    data: input,
  });
}

export async function deleteStatusConfig(id: string, groupId: string) {
  const existing = await prisma.statusConfig.findFirst({
    where: { id, groupId },
  });

  if (!existing) {
    throw new Error('StatusConfig not found');
  }

  // Check usage — nodes
  if (existing.scopeKey === USER_SCOPE_KEY) {
    const userCount = await prisma.user.count({
      where: { groupId, statusValue: existing.value },
    });
    if (userCount > 0) {
      throw Object.assign(
        new Error(`Cannot delete: ${userCount} user(s) currently use this status. Change their status first.`),
        { status: 409 },
      );
    }
  } else {
    const nodeCount = await prisma.node.count({
      where: { groupId, statusValue: existing.value, groupLayerConfigId: existing.groupLayerConfigId ?? undefined },
    });
    if (nodeCount > 0) {
      throw Object.assign(
        new Error(`Cannot delete: ${nodeCount} node(s) currently use this status. Change their status first.`),
        { status: 409 },
      );
    }
  }

  return prisma.statusConfig.delete({ where: { id } });
}

/**
 * Bulk reorder statuses for a scope.
 */
export async function reorderStatusConfigs(groupId: string, scopeKey: string, orderedIds: string[]) {
  // Verify all IDs belong to this group+scope
  const existing = await prisma.statusConfig.findMany({
    where: { groupId, scopeKey },
    select: { id: true },
  });

  const existingIds = new Set(existing.map((e) => e.id));
  for (const id of orderedIds) {
    if (!existingIds.has(id)) {
      throw new Error(`StatusConfig ${id} not found in scope ${scopeKey}`);
    }
  }

  // Update sortOrder in a transaction
  await prisma.$transaction(
    orderedIds.map((id, index) =>
      prisma.statusConfig.update({
        where: { id },
        data: { sortOrder: index },
      }),
    ),
  );

  return getStatusConfigs(groupId, scopeKey);
}

export default {
  // Seed
  seedStatusConfigsForScope,
  seedStatusConfigsForLayer,
  seedStatusConfigsForUsers,
  seedAllStatusConfigsForGroup,
  // Query
  getStatusConfigs,
  getAggregatedStatusValues,
  validateStatusValue,
  getFirstStatus,
  resolveRestoreStatusValue,
  // Admin CRUD
  createStatusConfig,
  updateStatusConfig,
  deleteStatusConfig,
  reorderStatusConfigs,
};

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * fieldRegistry.ts — the SINGLE source of truth for the node UPDATE field surface.
 *
 * Three lists govern every node write; hand-copied they drift silently, each failing
 * differently:
 *   1. the route body-allowlist (`if ('x' in req.body) updateInput.x = ...`) — decides what is writable
 *   2. the audit comparison-select (updateNode's `findUnique … select`) — snapshots the OLD value
 *   3. auditService.logNodeChanges `fieldsToTrack` — decides what change is written to the trail
 * A field writable but untracked moves state with NO audit row; a field tracked but unselected logs
 * a false `null -> newValue`. Declaring the surface ONCE here removes the drift, and the sibling test
 * (fieldRegistry.test.ts) asserts the one literal that must stay hand-written for Prisma's type
 * inference — NODE_UPDATE_SELECT — never diverges from these arrays.
 *
 * The invariant __tests__/unit/fieldRegistry.test.ts enforces: every body-writable field is audited (no silent unaudited write),
 * and the select keys are exactly the audited fields plus the read-only validation context fields.
 */
import type { Prisma } from '@prisma/client';

/**
 * Plain pass-through fields: the route copies `req.body[field]` -> `updateInput[field]` verbatim,
 * with no per-field validation. (parentId and orgUnitNodeId are copied here; their guards —
 * org-scope and ORG-domain validation — run as separate adjacent checks, unchanged.)
 */
export const NODE_PLAIN_WRITABLE_FIELDS = [
  'name',
  'sourceId',
  'description',
  'notes',
  'headId',
  'assigneeId',
  'delegateId',
  'agentAssigneeId',
  'agentSecondaryId',
  'sourceSystem',
  'parentId',
  'orgUnitNodeId',
] as const;

/**
 * Writable, but each carries dedicated validation/guards in the route and is handled explicitly
 * (NOT by the plain loop): criticality (enum), recordClass (human-only + one-way downgrade),
 * statusValue (terminal-state guards + the legacy clientStatus alias).
 */
export const NODE_GUARDED_WRITABLE_FIELDS = [
  'criticality',
  'recordClass',
  'statusValue',
  // These three are MANDATORY-with-default on the base Node. They must be in this registry:
  // absent from it, a PATCH silently no-ops and every node keeps its default forever —
  // INTERNAL / UNKNOWN / null — while the UI offers the fields. An unwritable classification
  // is a classification nobody can correct. Writable under recordClass's exact human-only rule.
  'informationClassification',
  'piiPresence',
  'lawfulBasis',
] as const;

/**
 * The HUMAN-ONLY subset of the guarded fields (recordClass and the three classification
 * fields). Classifying a node — its governance nature, its A.5.12 sensitivity, whether it holds
 * personal data and under which Art. 6 basis — is an accountable act with legal consequences, never
 * an agent's to make. The route refuses any agent-context write of these with 403, by this list.
 */
export const NODE_HUMAN_ONLY_WRITABLE_FIELDS = [
  'recordClass',
  'informationClassification',
  'piiPresence',
  'lawfulBasis',
] as const;

/**
 * Audited-and-selected but NOT body-writable today: tracked so that if the value is ever set by
 * another path its change leaves a trail, but the update route never copies it from the body.
 */
export const NODE_AUDIT_ONLY_FIELDS = [
  'region',
] as const;

/** Every field whose change is written to the audit trail (auditService fieldsToTrack). */
export const NODE_AUDITED_FIELDS: string[] = [
  ...NODE_PLAIN_WRITABLE_FIELDS,
  ...NODE_GUARDED_WRITABLE_FIELDS,
  ...NODE_AUDIT_ONLY_FIELDS,
];

/** Every field the update route may write from the request body (plain + guarded). */
export const NODE_BODY_WRITABLE_FIELDS: string[] = [
  ...NODE_PLAIN_WRITABLE_FIELDS,
  ...NODE_GUARDED_WRITABLE_FIELDS,
];

/**
 * The BULK-update writable subset. Bulk deliberately supports fewer fields than the
 * single-node path — you don't bulk-edit name/description/criticality/recordClass — so this is a
 * curated subset, NOT the full body-writable set. These are the nullable relational fields the bulk
 * route copies with empty-string -> null (clear) coercion; statusValue stays explicit in the route
 * (legacy clientStatus alias + terminal-state guards). MUST be ⊆ body-writable AND ⊆ audited — the
 * test enforces both, so the bulk allowlist cannot drift from the single-node registry, and
 * every bulk write remains auditable via logNodeChanges.
 */
export const NODE_BULK_WRITABLE_FIELDS = [
  'headId',
  'assigneeId',
  'delegateId',
  'orgUnitNodeId',
] as const;

/**
 * Context fields the update service selects for VALIDATION logic (hierarchy, org-scope, layer/status
 * rules) — read, never tracked as a user edit. These pad the select beyond the audited set.
 */
export const NODE_UPDATE_CONTEXT_FIELDS = [
  'layerLevel',
  'domainCode',
  'groupId',
  'groupLayerConfigId',
] as const;

/**
 * The Prisma select for updateNode's old-value snapshot. This ONE literal stays hand-written because
 * `satisfies` (not a type annotation) keeps the literal `true`s, so Prisma still infers the narrowed
 * result type that the downstream code depends on (currentNode.domainCode, .layerLevel, …). The
 * sibling test asserts its keys equal NODE_AUDITED_FIELDS ∪ NODE_UPDATE_CONTEXT_FIELDS, so it cannot
 * silently drift from the arrays above.
 */
export const NODE_UPDATE_SELECT = {
  name: true,
  sourceId: true,
  description: true,
  notes: true,
  headId: true,
  assigneeId: true,
  delegateId: true,
  agentAssigneeId: true,
  agentSecondaryId: true,
  criticality: true,
  recordClass: true,
  informationClassification: true, //
  piiPresence: true,               //
  lawfulBasis: true,               //
  sourceSystem: true,
  statusValue: true,
  parentId: true,
  region: true,
  orgUnitNodeId: true,
  layerLevel: true,
  domainCode: true,
  groupId: true,
  groupLayerConfigId: true,
} satisfies Prisma.NodeSelect;

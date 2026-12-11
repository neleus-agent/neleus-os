/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Field-level visibility — sensitivity-tier masking.
 *
 * Scope: tier-masking only (role max-clearance over HIGH/MEDIUM fields). Fine-grained per-field
 * RBAC + row-scoping are not implemented.
 *
 * A user's effective clearance is HIGH for ADMINs (full visibility), otherwise their
 * `maxClearanceTier`. Any extension field whose registry sensitivity tier exceeds the clearance
 * is nulled out (along with its `*Encrypted` companion column) before the node is serialized.
 * The field→tier map is generated from DATA_DICTIONARY.csv (see config/fieldSensitivity.generated.ts).
 */
import { FIELD_SENSITIVITY, SensitivityTier } from '../config/fieldSensitivity.generated';

const TIER_ORDER: Record<SensitivityTier, number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };

// node extension relation -> registry extension type (the FIELD_SENSITIVITY key).
const INFO_KEY_TO_EXT: Record<string, string> = {
  nodeLegalEntityInfo: 'LEGAL', nodeProcessInfo: 'PROCESS', nodeAssetInfo: 'ASSET',
  nodeVendorInfo: 'VENDOR', nodeRiskInfo: 'RISK', nodeControlInfo: 'CONTROL',
  nodeIncidentInfo: 'INCIDENT', nodeAuditInfo: 'AUDIT', nodeProjectInfo: 'PROJECT',
  nodeTrainingInfo: 'TRAINING', nodePolicyInfo: 'POLICY', nodeDataInfo: 'DATA',
  nodeCustomerInfo: 'CUSTOMER', nodePortfolioInfo: 'PORTFOLIO', nodeReportInfo: 'REPORT',
  nodeFindingInfo: 'FINDING', nodeIndicatorInfo: 'INDICATOR', // no FIELD_SENSITIVITY rows yet → no-op until tiers defined
};

export interface ClearedUser {
  role?: string | null;
  maxClearanceTier?: SensitivityTier | null;
}

/** Effective clearance: ADMIN bypasses (HIGH); otherwise the user's maxClearanceTier (default MEDIUM). */
export function effectiveClearance(user: ClearedUser | null | undefined): SensitivityTier {
  if (!user) return 'LOW';
  if (user.role === 'ADMIN') return 'HIGH';
  return (user.maxClearanceTier as SensitivityTier) || 'MEDIUM';
}

/**
 * Mutate-and-return a node, nulling any extension field above `clearance`. Safe to call on a
 * fresh Prisma query result (plain objects). No-op when clearance is HIGH.
 */
export function maskNodeForClearance<T extends Record<string, any>>(node: T | null, clearance: SensitivityTier): T | null {
  if (!node) return node;
  if (clearance === 'HIGH') return node;
  const allow = TIER_ORDER[clearance] ?? TIER_ORDER.MEDIUM;
  for (const [infoKey, ext] of Object.entries(INFO_KEY_TO_EXT)) {
    const info = node[infoKey];
    if (!info || typeof info !== 'object') continue;
    const tiers = FIELD_SENSITIVITY[ext];
    if (!tiers) continue;
    for (const [field, tier] of Object.entries(tiers)) {
      if (TIER_ORDER[tier] > allow) {
        if (field in info) info[field] = null;
        const enc = `${field}Encrypted`;
        if (enc in info) info[enc] = null;
      }
    }
  }
  return node;
}

/** Convenience: mask a node for a given user (resolves clearance first). */
export function maskNodeForUser<T extends Record<string, any>>(node: T | null, user: ClearedUser | null | undefined): T | null {
  return maskNodeForClearance(node, effectiveClearance(user));
}

/** Mask a list of nodes for a user. */
export function maskNodesForUser<T extends Record<string, any>>(nodes: T[], user: ClearedUser | null | undefined): T[] {
  const clearance = effectiveClearance(user);
  if (clearance === 'HIGH') return nodes;
  for (const n of nodes) maskNodeForClearance(n, clearance);
  return nodes;
}

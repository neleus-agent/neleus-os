/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Field-level sensitivity-tier masking.
 * Pure logic — no DB. Drives the FIELD_SENSITIVITY map off the generated registry,
 * so the tests adapt to whatever tiers the registry currently defines.
 */
import { describe, it, expect } from 'vitest';
import {
  effectiveClearance,
  maskNodeForClearance,
  maskNodeForUser,
  maskNodesForUser,
} from '../../services/fieldVisibility';
import { FIELD_SENSITIVITY } from '../../config/fieldSensitivity.generated';

// ext (registry key) -> node.<infoKey> relation, mirroring INFO_KEY_TO_EXT in the source.
const EXT_TO_INFO: Record<string, string> = {
  LEGAL: 'nodeLegalEntityInfo', PROCESS: 'nodeProcessInfo', ASSET: 'nodeAssetInfo',
  VENDOR: 'nodeVendorInfo', RISK: 'nodeRiskInfo', CONTROL: 'nodeControlInfo',
  INCIDENT: 'nodeIncidentInfo', AUDIT: 'nodeAuditInfo', PROJECT: 'nodeProjectInfo',
  TRAINING: 'nodeTrainingInfo', POLICY: 'nodePolicyInfo', DATA: 'nodeDataInfo',
  CUSTOMER: 'nodeCustomerInfo', PORTFOLIO: 'nodePortfolioInfo', REPORT: 'nodeReportInfo',
};

/** Find the first ext that has a field at the requested tier (registry-driven). */
function findField(tier: 'MEDIUM' | 'HIGH'): { ext: string; field: string } | null {
  for (const [ext, fields] of Object.entries(FIELD_SENSITIVITY)) {
    if (!EXT_TO_INFO[ext]) continue;
    for (const [field, t] of Object.entries(fields)) if (t === tier) return { ext, field };
  }
  return null;
}

describe('effectiveClearance', () => {
  it('is LOW for an absent user', () => {
    expect(effectiveClearance(null)).toBe('LOW');
    expect(effectiveClearance(undefined)).toBe('LOW');
  });
  it('is HIGH for ADMINs regardless of stored tier', () => {
    expect(effectiveClearance({ role: 'ADMIN', maxClearanceTier: 'LOW' })).toBe('HIGH');
  });
  it("uses the user's maxClearanceTier, defaulting to MEDIUM", () => {
    expect(effectiveClearance({ role: 'VIEWER', maxClearanceTier: 'HIGH' })).toBe('HIGH');
    expect(effectiveClearance({ role: 'VIEWER' })).toBe('MEDIUM');
    expect(effectiveClearance({ role: 'EDITOR', maxClearanceTier: null })).toBe('MEDIUM');
  });
});

describe('maskNodeForClearance', () => {
  it('returns null/undefined unchanged', () => {
    expect(maskNodeForClearance(null, 'LOW')).toBeNull();
  });

  it('is a no-op at HIGH clearance', () => {
    const node: any = { id: 'n1', nodeCustomerInfo: { contactEmail: 'a@example.test' } };
    const out = maskNodeForClearance(node, 'HIGH');
    expect(out).toBe(node);
    expect(out.nodeCustomerInfo.contactEmail).toBe('a@example.test');
  });

  const high = findField('HIGH');
  const medium = findField('MEDIUM');

  it('nulls a HIGH-tier field (and its *Encrypted companion) for a LOW user', () => {
    if (!high) return; // registry defines no HIGH field yet — nothing to assert
    const info: any = { [high.field]: 'secret', [`${high.field}Encrypted`]: 'cipher', keep: 'ok' };
    const node: any = { id: 'n', [EXT_TO_INFO[high.ext]]: info };
    maskNodeForClearance(node, 'LOW');
    expect(info[high.field]).toBeNull();
    expect(info[`${high.field}Encrypted`]).toBeNull();
    expect(info.keep).toBe('ok'); // untracked field untouched
  });

  it('keeps a MEDIUM-tier field for a MEDIUM user but nulls it for a LOW user', () => {
    if (!medium) return;
    const mk = () => ({ id: 'n', [EXT_TO_INFO[medium.ext]]: { [medium.field]: 'v' } } as any);
    const atMedium = mk();
    maskNodeForClearance(atMedium, 'MEDIUM');
    expect(atMedium[EXT_TO_INFO[medium.ext]][medium.field]).toBe('v');
    const atLow = mk();
    maskNodeForClearance(atLow, 'LOW');
    expect(atLow[EXT_TO_INFO[medium.ext]][medium.field]).toBeNull();
  });

  it('tolerates a missing / non-object extension relation', () => {
    const node: any = { id: 'n', nodeVendorInfo: null, nodeRiskInfo: 'oops' };
    expect(() => maskNodeForClearance(node, 'LOW')).not.toThrow();
  });
});

describe('maskNodeForUser / maskNodesForUser', () => {
  it('masks a single node via the resolved user clearance', () => {
    const node: any = { id: 'n', nodeCustomerInfo: { x: 1 } };
    expect(maskNodeForUser(node, { role: 'ADMIN' })).toBe(node); // HIGH → untouched
  });
  it('returns the same array (HIGH = untouched fast path)', () => {
    const nodes: any[] = [{ id: 'a' }, { id: 'b' }];
    expect(maskNodesForUser(nodes, { role: 'ADMIN' })).toBe(nodes);
  });
  it('masks every node in the list for a low-clearance user', () => {
    const medium = findField('MEDIUM');
    if (!medium) return;
    const nodes: any[] = [1, 2].map(() => ({ [EXT_TO_INFO[medium.ext]]: { [medium.field]: 'v' } }));
    maskNodesForUser(nodes, { role: 'VIEWER', maxClearanceTier: 'LOW' });
    for (const n of nodes) expect(n[EXT_TO_INFO[medium.ext]][medium.field]).toBeNull();
  });
});

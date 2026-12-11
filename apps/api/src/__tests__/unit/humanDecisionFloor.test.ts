/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The human-decision floor.
 *
 * RISK -> ACCEPTED, FINDING -> RISK_ACCEPTED and CONTROL -> EFFECTIVE are human decisions: an agent or API
 * key may not move a node into them, whatever the tenant's StatusConfig rows say. The floor sits under the
 * closure-act guard, so PATCH, bulk and create inherit it; the import builds its human-decision set from it.
 * A human-direct caller is unchanged, and so is the same value on a layer of another type.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { statusConfigMock, groupLayerConfigMock, agentDelegationMock } = vi.hoisted(() => ({
  statusConfigMock: { findUnique: vi.fn() },
  groupLayerConfigMock: { findUnique: vi.fn() },
  agentDelegationMock: { findUnique: vi.fn(), updateMany: vi.fn() },
}));

vi.mock('../../lib/prismaFactory', () => ({
  createPrismaClient: () => new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'statusConfig') return statusConfigMock;
      if (prop === 'groupLayerConfig') return groupLayerConfigMock;
      if (prop === 'agentDelegation') return agentDelegationMock;
      if (prop === '$extends') return function (this: unknown) { return this; };
      if (prop === 'then') return undefined;
      throw new Error(`no DB in this test (${String(prop)})`);
    },
  }),
}));

import { closureActRefusal, createStatusRefusal } from '../../services/node/closureGuard';
import { isHumanDecisionForType } from '../../services/node/statusConstants';
import { statusRowRefusal } from '../../services/nodeImportService';

const AGENT = { headers: { 'x-api-key': 'k' } } as any;
const ACTING = { headers: { 'x-acting-agent-id': 'some-agent' } } as any;
const HUMAN = { headers: { authorization: 'Bearer jwt' } } as any;

beforeEach(() => {
  vi.clearAllMocks();
  // No tenant row flags anything: only the floor can refuse.
  statusConfigMock.findUnique.mockResolvedValue({ requiresClosureAct: false });
  agentDelegationMock.findUnique.mockResolvedValue(null);
});

const patch = (req: any, extensionType: string, newStatus: string, currentStatus = 'OPEN') => {
  groupLayerConfigMock.findUnique.mockResolvedValue({ extensionType });
  return closureActRefusal({ req, nodeId: 'n1', groupId: 'g1', scopeKey: 'layer-1', newStatus, currentStatus });
};

describe('the floor names exactly the three ruled decisions', () => {
  it.each([['RISK', 'ACCEPTED'], ['FINDING', 'RISK_ACCEPTED'], ['CONTROL', 'EFFECTIVE']])('%s -> %s', (t, s) => {
    expect(isHumanDecisionForType(t, s)).toBe(true);
  });
  it.each([['RISK', 'MITIGATED'], ['FINDING', 'CLOSED'], ['CONTROL', 'IMPLEMENTED'], ['CUSTOMER', 'ACCEPTED'], [null, 'EFFECTIVE']])(
    '%s -> %s is not on the floor', (t, s) => {
      expect(isHumanDecisionForType(t as any, s)).toBe(false);
    });
});

describe('PATCH and bulk (closureActRefusal): a machine move into a ruled decision is refused', () => {
  it.each([
    ['RISK', 'ACCEPTED', AGENT], ['FINDING', 'RISK_ACCEPTED', AGENT], ['CONTROL', 'EFFECTIVE', AGENT],
    ['RISK', 'ACCEPTED', ACTING], ['FINDING', 'RISK_ACCEPTED', ACTING], ['CONTROL', 'EFFECTIVE', ACTING],
  ])('%s -> %s', async (t, s, req) => {
    const r = await patch(req, t as string, s as string);
    expect(r).toMatchObject({ code: 'STATUS_REQUIRES_CLOSURE_ACT', statusValue: s });
  });

  it.each([['RISK', 'ACCEPTED'], ['FINDING', 'RISK_ACCEPTED'], ['CONTROL', 'EFFECTIVE']])('a human-direct %s -> %s proceeds', async (t, s) => {
    expect(await patch(HUMAN, t, s)).toBeNull();
  });

  it('an agent may still move a finding into CLOSED (the operator approves the write)', async () => {
    expect(await patch(AGENT, 'FINDING', 'CLOSED', 'REMEDIATED')).toBeNull();
  });

  it('the same value on a layer of another type is not a ruled decision', async () => {
    expect(await patch(AGENT, 'CUSTOMER', 'ACCEPTED')).toBeNull();
  });

  it('a same-status write is not a move', async () => {
    expect(await patch(AGENT, 'CONTROL', 'EFFECTIVE', 'EFFECTIVE')).toBeNull();
  });
});

describe('create (createStatusRefusal)', () => {
  it('refuses a machine create of a CONTROL in EFFECTIVE', async () => {
    groupLayerConfigMock.findUnique.mockResolvedValue({ extensionType: 'CONTROL' });
    const r = await createStatusRefusal({ req: AGENT, groupId: 'g1', scopeKey: 'layer-1', statusValue: 'EFFECTIVE' });
    expect(r).toMatchObject({ code: 'STATUS_REQUIRES_CLOSURE_ACT', statusValue: 'EFFECTIVE' });
  });
  it('lets a human create it', async () => {
    groupLayerConfigMock.findUnique.mockResolvedValue({ extensionType: 'CONTROL' });
    expect(await createStatusRefusal({ req: HUMAN, groupId: 'g1', scopeKey: 'layer-1', statusValue: 'EFFECTIVE' })).toBeNull();
  });
});

describe('import (statusRowRefusal) refuses a ruled decision once it is in the human-decision set', () => {
  const humanDecision = new Set(['EFFECTIVE']);
  it('create', () => {
    expect(statusRowRefusal({ isUpdate: false, currentStatus: null, status: 'EFFECTIVE', humanDecision, governanceLayer: false })).toMatch(/human decision/);
  });
  it('update', () => {
    expect(statusRowRefusal({ isUpdate: true, currentStatus: 'IMPLEMENTED', status: 'EFFECTIVE', humanDecision, governanceLayer: false })).toMatch(/human decision/);
  });
});

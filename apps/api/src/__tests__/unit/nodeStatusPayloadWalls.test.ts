/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Status and payload walls on the node routes:
 *  - a status is set, never cleared: a null or empty status is a 400 (it read as "no change" to the
 *    terminal-state and closure-act guards while the write stored it);
 *  - restore brings back an ARCHIVED node and is not a status edit: an agent may not choose the status;
 *  - an extension payload writes its own columns only (no id, nodeId, node or nested write), and an agent
 *    may not set the fields that record a human decision;
 *  - the other nodes an answer names (a link's far end) pass the read walls (readableNodeFilter).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
  const NODES: Record<string, { id: string; domainCode: string; orgUnitNodeId: string | null; name: string; groupId: string; statusValue: string; omnitrexId: string }> = {
    'personal-1': { id: 'personal-1', domainCode: 'ORG', orgUnitNodeId: null, name: 'Personal', groupId: 'g1', statusValue: 'ACTIVE', omnitrexId: 'T-1' },
    'open-1': { id: 'open-1', domainCode: 'RISK', orgUnitNodeId: null, name: 'Open', groupId: 'g1', statusValue: 'OPEN', omnitrexId: 'T-2' },
  };
  const db = {
    node: {
      findFirst: vi.fn(async ({ where }: any) => (NODES[where.id] ? { ...NODES[where.id] } : null)),
      findMany: vi.fn(async ({ where }: any) => (where.id.in as string[]).filter((id) => NODES[id]).map((id) => ({ ...NODES[id] }))),
    },
    nodeLink: { findUnique: vi.fn() },
    nodeAttachment: { findFirst: vi.fn() },
    agentDelegation: { findUnique: vi.fn(async () => null) },
  };
  return {
    NODES,
    db,
    nodeServiceMock: { getNodeById: vi.fn(async (id: string) => (NODES[id] ? { ...NODES[id] } : null)) },
    layerServiceMock: { getLayerConfigByCode: vi.fn(async () => ({ id: 'layer-1', level: 1 })), isRootLayer: vi.fn(async () => true) },
    exclusionMock: vi.fn(),
    authorizeMock: vi.fn(),
    inOrgScopeMock: vi.fn(),
    actingAgentMock: vi.fn(),
    client: () => new Proxy(db as Record<string, unknown>, {
      get: (t, p) => {
        if (p in t) return t[p as string];
        if (p === 'then') return undefined;
        if (p === '$extends') return function (this: unknown) { return this; };
        throw new Error(`no DB in this test (${String(p)})`);
      },
    }),
  };
});

vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: h.client }));
vi.mock('../../lib/prisma', () => ({ prisma: h.client() }));
vi.mock('../../services/nodeService', () => ({ default: h.nodeServiceMock }));
vi.mock('../../services/layerService', () => ({ default: h.layerServiceMock }));
vi.mock('../../services/makerChecker', () => ({ makerCheckerRequired: async () => false, MAKER_CHECKER_REFUSAL: { reason: 'MAKER_CHECKER' } }));
vi.mock('../../services/node/privateFloor', () => ({
  privateFloorExclusion: h.exclusionMock,
  floorRequesterFrom: (req: any) => ({ userId: req?.user?.userId, role: req?.user?.role }),
}));
vi.mock('../../services/permissionService', async (orig) => ({ ...(await orig<object>()), resolveActingAgent: h.actingAgentMock }));
vi.mock('../../routes/nodes/shared', () => ({
  prisma: h.client(),
  ACTING_AGENT_HEADER: 'x-acting-agent-id',
  getAuthUser: (req: any) => ({ userId: req.user.userId, groupId: req.user.groupId, role: req.user.role, email: '' }),
  getAuthInfo: (req: any) => ({ groupId: req.user.groupId, userId: req.user.userId, orgUnitScopeNodeId: null }),
  resolveOrgUnitScope: vi.fn(async () => undefined),
  resolveReadableDomainCodes: vi.fn(async () => undefined),
  denyUnreadableDomain: vi.fn(async () => false),
  authorizeDomain: h.authorizeMock,
  checkDomainPermission: vi.fn(async () => false),
  isNodeInOrgScope: h.inOrgScopeMock,
  evidenceCascadeGuard: vi.fn(),
  principalRefusal: vi.fn(async () => null),
  upload: { single: () => vi.fn() },
}));

import { updateNodeHandler, restoreNodeHandler } from '../../routes/nodes/crud';
import { readableNodeFilter } from '../../routes/nodes/readGate';
import { assertExtensionData, machineExtensionRefusal, ExtensionDataError } from '../../services/node/lifecycle';

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  res.setHeader = vi.fn();
  return res;
}
const ADMIN = { userId: 'admin', groupId: 'g1', role: 'ADMIN' };
const reqWith = (params: Record<string, string>, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  ({ user: ADMIN, params, body, headers, query: {} } as any);

beforeEach(() => {
  vi.clearAllMocks();
  h.exclusionMock.mockResolvedValue([]);
  h.authorizeMock.mockResolvedValue({ allow: true });
  h.inOrgScopeMock.mockResolvedValue(true);
  h.actingAgentMock.mockResolvedValue(null);
});

describe('PATCH /api/nodes/:id: a status cannot be cleared', () => {
  it.each([['statusValue', null], ['statusValue', ''], ['clientStatus', null]])('%s = %j is a 400', async (k, v) => {
    const res = mockRes();
    await updateNodeHandler(reqWith({ id: 'open-1' }, { [k]: v }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toMatch(/cannot be cleared/);
  });
});

describe('POST /api/nodes/:id/restore', () => {
  it('refuses a node that is not archived', async () => {
    (h.NODES['open-1'] as any).isActive = true;
    const res = mockRes();
    await restoreNodeHandler(reqWith({ id: 'open-1' }), res);
    expect(res.statusCode).toBe(400);
  });
  it('refuses an agent that chooses the status', async () => {
    h.NODES['arch-1'] = { id: 'arch-1', domainCode: 'RISK', orgUnitNodeId: null, name: 'A', groupId: 'g1', statusValue: 'ARCHIVED', omnitrexId: 'T-3' };
    (h.NODES['arch-1'] as any).isActive = false;
    const res = mockRes();
    await restoreNodeHandler(reqWith({ id: 'arch-1' }, { status: 'CLOSED' }, { 'x-api-key': 'k' }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body.error).toMatch(/status on restore/);
  });
});

describe('extension payloads', () => {
  it.each([[{ nodeId: 'other' }], [{ id: 'x' }], [{ node: { connect: { id: 'x' } } }], [{ testRecords: { create: [{}] } }]])(
    'refuses %j', (data) => {
      expect(() => assertExtensionData(data as any)).toThrow(ExtensionDataError);
    });
  it('accepts plain columns, arrays and JSON objects without write operators', () => {
    expect(() => assertExtensionData({ likelihood: 3, regulatoryReferences: ['DORA'], encrypted: { iv: 'a', ct: 'b' } })).not.toThrow();
  });
  it.each([
    ['RISK', { riskAccepted: true }, 'riskAccepted'],
    ['RISK', { acceptedById: 'u' }, 'acceptedById'],
    ['FINDING', { closedDate: '2026-01-01' }, 'closedDate'],
    ['CONTROL', { operatingEffectiveness: 'EFFECTIVE' }, 'operatingEffectiveness'],
  ])('a machine may not set %s %j', (t, data, field) => {
    expect(machineExtensionRefusal(t, data)).toBe(field);
  });
  it('a machine may record a control as INEFFECTIVE, and write other fields', () => {
    expect(machineExtensionRefusal('CONTROL', { designEffectiveness: 'INEFFECTIVE' })).toBeNull();
    expect(machineExtensionRefusal('RISK', { likelihood: 2 })).toBeNull();
  });
});

describe('readableNodeFilter: the far end of a link', () => {
  it('leaves out a node behind the private floor and keeps a readable one', async () => {
    h.exclusionMock.mockResolvedValue(['personal-1']);
    const readable = await readableNodeFilter(reqWith({}), 'g1');
    expect(readable(h.NODES['personal-1'])).toBe(false);
    expect(readable(h.NODES['open-1'])).toBe(true);
  });
});

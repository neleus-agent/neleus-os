/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The closure-act wall on a node's INITIAL status (POST /api/nodes).
 *
 * PATCH and bulk refuse a machine caller moving a node into a human-owned terminal status or a status its
 * StatusConfig row marks as a human decision. Creating the node straight into that status is the same
 * decision, so the create refuses it too, before any write. A human creator is unchanged, and an agent
 * creating at an ordinary status is unchanged.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { statusConfigMock, groupLayerConfigMock, nodeServiceMock, layerServiceMock } = vi.hoisted(() => ({
  statusConfigMock: { findUnique: vi.fn() },
  groupLayerConfigMock: { findUnique: vi.fn() },
  nodeServiceMock: { createNode: vi.fn() },
  layerServiceMock: { getLayerConfigByCode: vi.fn(), isRootLayer: vi.fn() },
}));

// Every client built at module load (closureGuard's included) answers the StatusConfig lookup from the mock
// and refuses anything else, so a test that reached the database would fail loudly.
vi.mock('../../lib/prismaFactory', () => ({
  createPrismaClient: () => new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'statusConfig') return statusConfigMock;
      if (prop === 'groupLayerConfig') return groupLayerConfigMock;
      if (prop === '$extends') return function (this: unknown) { return this; };
      if (prop === 'then') return undefined;
      throw new Error(`no DB in this test (${String(prop)})`);
    },
  }),
}));
vi.mock('../../lib/prisma', () => ({ prisma: new Proxy({}, { get: (_t, p) => { if (p === 'then') return undefined; throw new Error('no DB in this test'); } }) }));
vi.mock('../../services/nodeService', () => ({ default: nodeServiceMock }));
vi.mock('../../services/layerService', () => ({ default: layerServiceMock }));
vi.mock('../../routes/nodes/shared', () => ({
  prisma: {},
  getAuthUser: (req: any) => ({ userId: req.user.userId, groupId: req.user.groupId, role: req.user.role, email: '' }),
  getAuthInfo: (req: any) => ({ groupId: req.user.groupId, userId: req.user.userId, orgUnitScopeNodeId: null }),
  authorizeDomain: vi.fn(),
  resolveOrgUnitScope: vi.fn(),
  resolveReadableDomainCodes: vi.fn(),
  isNodeInOrgScope: vi.fn(async () => true),
  evidenceCascadeGuard: vi.fn(),
  denyUnreadableDomain: vi.fn(),
  principalRefusal: vi.fn(async () => null),
}));

import { createNodeHandler } from '../../routes/nodes/crud';

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  return res;
}

const AGENT = { 'x-api-key': 'k' };
const ACTING = { 'x-acting-agent-id': 'some-agent' };
const HUMAN = { authorization: 'Bearer jwt' };
const req = (headers: Record<string, string>, statusValue?: string, legacy = false) => ({
  headers,
  user: { userId: 'u1', groupId: 'g1', role: 'EDITOR' },
  body: { domainCode: 'RISK', layerCode: 'L1', name: 'n', ...(statusValue ? { [legacy ? 'clientStatus' : 'statusValue']: statusValue } : {}) },
  query: {},
  params: {},
} as any);

beforeEach(() => {
  vi.clearAllMocks();
  layerServiceMock.getLayerConfigByCode.mockResolvedValue({ id: 'layer-1', level: 1 });
  layerServiceMock.isRootLayer.mockResolvedValue(true);
  nodeServiceMock.createNode.mockResolvedValue({ id: 'new-1' });
  // 'APPROVED' is this tenant's StatusConfig human decision; everything else is ordinary.
  statusConfigMock.findUnique.mockImplementation(async ({ where }: any) =>
    ({ requiresClosureAct: where.groupId_scopeKey_value.value === 'APPROVED' && where.groupId_scopeKey_value.scopeKey === 'layer-1' }));
  groupLayerConfigMock.findUnique.mockResolvedValue({ extensionType: 'RISK' });
});

describe('POST /api/nodes: an agent may not create a node in a human-decision status', () => {
  it.each([
    ['CLOSED', AGENT],
    ['RISK_ACCEPTED', AGENT],
    ['APPROVED', AGENT],
    ['CLOSED', ACTING],
    ['APPROVED', ACTING],
    // The code floor: accepting a risk is a human decision on a RISK layer even
    // though this tenant's StatusConfig row does not flag it.
    ['ACCEPTED', AGENT],
    ['ACCEPTED', ACTING],
  ])('refuses %s with 403 STATUS_REQUIRES_CLOSURE_ACT and creates nothing', async (status, headers) => {
    const res = mockRes();
    await createNodeHandler(req(headers, status), res);
    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({ code: 'STATUS_REQUIRES_CLOSURE_ACT', statusValue: status });
    expect(nodeServiceMock.createNode).not.toHaveBeenCalled();
  });

  it('refuses the legacy clientStatus alias the same way', async () => {
    const res = mockRes();
    await createNodeHandler(req(AGENT, 'RISK_ACCEPTED', true), res);
    expect(res.statusCode).toBe(403);
    expect(nodeServiceMock.createNode).not.toHaveBeenCalled();
  });

  it('asks StatusConfig under the layer scope key', async () => {
    const res = mockRes();
    await createNodeHandler(req(AGENT, 'APPROVED'), res);
    expect(statusConfigMock.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { groupId_scopeKey_value: { groupId: 'g1', scopeKey: 'layer-1', value: 'APPROVED' } },
    }));
  });
});

describe('POST /api/nodes: what stays allowed', () => {
  it.each([['CLOSED'], ['RISK_ACCEPTED'], ['APPROVED'], ['ACCEPTED']])('a human creator may create in %s', async (status) => {
    const res = mockRes();
    await createNodeHandler(req(HUMAN, status), res);
    expect(res.statusCode).toBe(201);
    expect(nodeServiceMock.createNode).toHaveBeenCalledWith(expect.objectContaining({ statusValue: status }));
  });

  it('an agent may create at an ordinary status', async () => {
    const res = mockRes();
    await createNodeHandler(req(AGENT, 'OPEN'), res);
    expect(res.statusCode).toBe(201);
    expect(nodeServiceMock.createNode).toHaveBeenCalledWith(expect.objectContaining({ statusValue: 'OPEN' }));
  });

  it('an agent may create with no status at all (the layer default applies)', async () => {
    const res = mockRes();
    await createNodeHandler(req(AGENT), res);
    expect(res.statusCode).toBe(201);
    expect(statusConfigMock.findUnique).not.toHaveBeenCalled();
  });
});

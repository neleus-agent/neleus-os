/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Every write route that addresses a node by id applies the by-id read walls (routes/nodes/readGate.ts)
 * BEFORE its write gates: a caller without the private floor (an ADMIN acting through an agent without
 * the PERSONAL floor, for one) can neither write a Personal or out-of-scope node nor read it back in the
 * write's answer. The nodes a write NAMES (a destination parent, an org unit, a link's far end) are walled
 * the same way.
 *
 * privateFloorExclusion is mocked per case; the real one returns the Personal subtree to such a caller.
 * Each route is driven:
 *  - on a hidden node: 404, and its first write gate is never reached;
 *  - as a human-direct ADMIN (nothing excluded): the walls pass and the route reaches that gate, which the
 *    test makes refuse so the route stops there;
 *  - where it names another node: that node hidden gives 404 too.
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

import { updateNodeHandler, archiveNodeHandler, restoreNodeHandler, permanentDeleteNodeHandler, createNodeHandler } from '../../routes/nodes/crud';
import { moveNodeHandler } from '../../routes/nodes/hierarchy';
import { updateExtensionHandler } from '../../routes/nodes/extensions';
import { createLinkHandler, updateLinkHandler, deleteLinkHandler } from '../../routes/nodes/links';
import { uploadAttachmentHandler, deleteAttachmentHandler, pruneAttachmentHandler } from '../../routes/nodes/attachments';
import { humanClosureActHandler } from '../../routes/nodes/closureActs';
import { mintCloseAuthorizationHandler, executeCloseHandler } from '../../routes/nodes/statusClose';
import customFieldsRouter from '../../routes/customFields';

const customValuesPatch = (customFieldsRouter as any).stack
  .find((l: any) => l.route?.path === '/nodes/:nodeId/custom-values' && l.route.methods.patch).route.stack.at(-1).handle;

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  res.setHeader = vi.fn();
  return res;
}

const ADMIN = { userId: 'admin', groupId: 'g1', role: 'ADMIN' };
const reqWith = (params: Record<string, string>, body: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ user: ADMIN, params, body, headers: {}, query: {}, ...extra } as any);

type Gate = 'authorize' | 'orgScope' | 'agent' | 'token';
const gateCalled = (g: Gate) => ({
  authorize: h.authorizeMock, orgScope: h.inOrgScopeMock, agent: h.actingAgentMock, token: h.db.agentDelegation.findUnique,
}[g]).mock.calls.length > 0;

/** A route acting ON a node, driven with that node's id. */
const ON_NODE: Array<{ name: string; call: (req: any, res: any) => Promise<unknown>; req: (id: string) => any; gate: Gate }> = [
  { name: 'PATCH /:id', call: updateNodeHandler, req: (id) => reqWith({ id }, { name: 'x' }), gate: 'orgScope' },
  { name: 'POST /:id/archive', call: archiveNodeHandler, req: (id) => reqWith({ id }), gate: 'orgScope' },
  { name: 'POST /:id/restore', call: restoreNodeHandler, req: (id) => reqWith({ id }), gate: 'orgScope' },
  { name: 'DELETE /:id/permanent', call: permanentDeleteNodeHandler, req: (id) => reqWith({ id }), gate: 'authorize' },
  { name: 'POST /:id/move', call: moveNodeHandler, req: (id) => reqWith({ id }, {}), gate: 'authorize' },
  { name: 'PATCH /:id/extension', call: updateExtensionHandler, req: (id) => reqWith({ id }, { extensionType: 'RISK', data: {} }), gate: 'authorize' },
  { name: 'POST /:id/links', call: createLinkHandler, req: (id) => reqWith({ id }, { targetNodeId: 'none' }), gate: 'authorize' },
  { name: 'PATCH /:id/links/:linkId', call: updateLinkHandler, req: (id) => reqWith({ id, linkId: 'l-own' }), gate: 'authorize' },
  { name: 'DELETE /:id/links/:linkId', call: deleteLinkHandler, req: (id) => reqWith({ id, linkId: 'l-own' }), gate: 'authorize' },
  { name: 'POST /:id/attachments (upload)', call: uploadAttachmentHandler, req: (id) => reqWith({ id }, {}, { file: { originalname: 'f.txt' } }), gate: 'authorize' },
  { name: 'DELETE /:id/attachments/:attachmentId', call: deleteAttachmentHandler, req: (id) => reqWith({ id, attachmentId: 'a1' }), gate: 'authorize' },
  { name: 'POST /:id/attachments/:attachmentId/prune', call: pruneAttachmentHandler, req: (id) => reqWith({ id, attachmentId: `att-${id}` }, { verifierAgentId: 'v', verifierAttestationToken: 't' }), gate: 'agent' },
  { name: 'POST /:id/closure-act', call: humanClosureActHandler, req: (id) => reqWith({ id }, { act: 'APPROVED' }), gate: 'authorize' },
  { name: 'POST /:id/close-authorization', call: mintCloseAuthorizationHandler, req: (id) => reqWith({ id }, { statusValue: 'CLOSED' }), gate: 'authorize' },
  { name: 'POST /:id/close', call: executeCloseHandler, req: (id) => reqWith({ id }, { statusValue: 'CLOSED', authorizationToken: 'tok' }), gate: 'token' },
  { name: 'PATCH /custom-fields/nodes/:nodeId/custom-values', call: customValuesPatch, req: (id) => reqWith({ nodeId: id }, { values: [] }), gate: 'authorize' },
];

beforeEach(() => {
  vi.clearAllMocks();
  h.exclusionMock.mockResolvedValue([]);
  h.authorizeMock.mockResolvedValue({ allow: false });
  h.inOrgScopeMock.mockResolvedValue(false);
  h.actingAgentMock.mockResolvedValue({ denyReason: 'TEST_STOP' });
  h.db.nodeLink.findUnique.mockImplementation(async ({ where }: any) => (where.id === 'l-own'
    ? { id: 'l-own', sourceNodeId: 'open-1', targetNodeId: 'open-1' }
    : where.id === 'l-far' ? { id: 'l-far', sourceNodeId: 'open-1', targetNodeId: 'personal-1' } : null));
  h.db.nodeAttachment.findFirst.mockImplementation(async ({ where }: any) => {
    const nodeId = String(where.id).replace(/^att-/, '');
    return h.NODES[nodeId] ? { node: { ...h.NODES[nodeId] } } : null;
  });
});

describe.each(ON_NODE)('$name', ({ call, req, gate }) => {
  it('404 on a node behind the private floor, before any write gate', async () => {
    h.exclusionMock.mockResolvedValue(['personal-1']);
    const r = req('personal-1');
    if (r.params.linkId) r.params.linkId = 'l-far';
    const res = mockRes();
    await call(r, res);
    expect(res.statusCode).toBe(404);
    expect(gateCalled(gate)).toBe(false);
  });

  it('a human-direct ADMIN passes the walls and reaches the write gate', async () => {
    const res = mockRes();
    await call(req('open-1'), res);
    expect(res.statusCode).toBe(403);
    expect(gateCalled(gate)).toBe(true);
  });
});

describe('the nodes a write names are walled too', () => {
  beforeEach(() => { h.exclusionMock.mockResolvedValue(['personal-1']); });

  it.each([
    ['PATCH /:id moving under a Personal parent', updateNodeHandler, () => reqWith({ id: 'open-1' }, { parentId: 'personal-1' })],
    ['PATCH /:id handing the node to a Personal org unit', updateNodeHandler, () => reqWith({ id: 'open-1' }, { orgUnitNodeId: 'personal-1' })],
    ['POST /:id/move to a Personal parent', moveNodeHandler, () => reqWith({ id: 'open-1' }, { newParentId: 'personal-1' })],
    ['POST /:id/links to a Personal target', createLinkHandler, () => reqWith({ id: 'open-1' }, { targetNodeId: 'personal-1' })],
    ['PATCH a link whose far end is Personal', updateLinkHandler, () => reqWith({ id: 'open-1', linkId: 'l-far' })],
    ['DELETE a link whose far end is Personal', deleteLinkHandler, () => reqWith({ id: 'open-1', linkId: 'l-far' })],
    ['POST /api/nodes under a Personal parent', createNodeHandler, () => reqWith({}, { domainCode: 'RISK', layerCode: 'L1', name: 'n', parentId: 'personal-1' })],
  ])('%s: 404, no write gate reached', async (_name, call, mk) => {
    const res = mockRes();
    await (call as any)(mk(), res);
    expect(res.statusCode).toBe(404);
    expect(h.authorizeMock).not.toHaveBeenCalled();
    expect(h.inOrgScopeMock).not.toHaveBeenCalled();
  });

  it('DELETE of a link that does not touch the addressed node is a 404 (it was deleted by id alone before)', async () => {
    h.exclusionMock.mockResolvedValue([]);
    h.db.nodeLink.findUnique.mockResolvedValue({ id: 'l-other', sourceNodeId: 'x', targetNodeId: 'y' });
    const res = mockRes();
    await deleteLinkHandler(reqWith({ id: 'open-1', linkId: 'l-other' }), res);
    expect(res.statusCode).toBe(404);
    expect(h.authorizeMock).not.toHaveBeenCalled();
  });

  it('POST /api/nodes under a readable parent reaches the org-scope gate', async () => {
    h.exclusionMock.mockResolvedValue([]);
    const res = mockRes();
    await createNodeHandler(reqWith({}, { domainCode: 'RISK', layerCode: 'L1', name: 'n', parentId: 'open-1' }), res);
    expect(res.statusCode).toBe(403);
    expect(h.inOrgScopeMock).toHaveBeenCalled();
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Every direct write to an existing node runs the gates PATCH /api/nodes/:id runs (routes/nodes/writeGate.ts),
 * so bulk, import, links, move, extension, attachments, custom values and the working doc are no way around
 * them:
 *   - a node behind the private floor: 404;
 *   - a node the caller may READ (holding view) but not WRITE (outside their own org unit): 403;
 *   - maker-checker (a tenant with two or more people), for the writes a proposal can carry: 403;
 *   - otherwise the route reaches its own domain decision.
 * The writes no proposal action can carry (link notes, evidence, custom values, the working doc) are
 * deliberately not under maker-checker: a refusal there would leave a multi-person tenant no way to make
 * the change at all. Those rows assert that they still reach their gate with maker-checker on.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
  type N = { id: string; domainCode: string; orgUnitNodeId: string | null; name: string; groupId: string; statusValue: string; omnitrexId: string; sourceId: string; isActive: boolean; recordClass: string };
  const mk = (id: string, domainCode: string, unit: string | null, sourceId: string): N =>
    ({ id, domainCode, orgUnitNodeId: unit, name: id, groupId: 'g1', statusValue: 'OPEN', omnitrexId: `T-${id}`, sourceId, isActive: true, recordClass: 'RECORD' });
  const NODES: Record<string, N> = {
    'personal-1': mk('personal-1', 'ORG', null, 'dept:personal'),
    'open-1': mk('open-1', 'RISK', 'unit-a', 'S-OPEN'),
    'open-2': mk('open-2', 'RISK', 'unit-a', 'S-OPEN2'),
    'far-1': mk('far-1', 'RISK', 'unit-b', 'S-FAR'),
  };
  const pick = (where: any) => {
    if (where?.id?.in) return (where.id.in as string[]).filter((id) => NODES[id]).map((id) => ({ ...NODES[id] }));
    if (where?.sourceId?.in) return Object.values(NODES).filter((n) => (where.sourceId.in as string[]).includes(n.sourceId)).map((n) => ({ ...n }));
    return [];
  };
  const db = {
    node: {
      findFirst: vi.fn(async ({ where }: any) => (NODES[where.id] ? { ...NODES[where.id] } : null)),
      findMany: vi.fn(async ({ where }: any) => pick(where)),
    },
    nodeLink: { findUnique: vi.fn(async () => ({ id: 'l1', sourceNodeId: 'open-1', targetNodeId: 'open-2' })) },
    nodeAttachment: { findFirst: vi.fn() },
    customFieldNodeValue: { findMany: vi.fn(async ({ where }: any) => (where.nodeId.in as string[]).map((nodeId) => ({ nodeId, value: 1 }))) },
    user: { findMany: vi.fn(async ({ where }: any) => (where.id.in as string[]).filter((id) => id.startsWith('u-')).map((id) => ({ id }))) },
  };
  // The caller's own unit is unit-a; the holding read view also covers unit-b.
  const orgScope = async (scopeNodeId: string | null, opts?: { holding?: boolean }) =>
    (scopeNodeId ? (opts?.holding ? ['unit-a', 'unit-b'] : ['unit-a']) : undefined);
  return {
    NODES, db, orgScope,
    nodeServiceMock: { getNodeById: vi.fn(async (id: string) => (NODES[id] ? { ...NODES[id] } : null)) },
    layerServiceMock: { getLayerConfigByCode: vi.fn(async () => ({ id: 'layer-1', level: 1 })), isRootLayer: vi.fn(async () => true) },
    importServiceMock: { importNodes: vi.fn(async () => ({ success: 1 })) },
    exclusionMock: vi.fn(),
    authorizeMock: vi.fn(),
    makerMock: vi.fn(),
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
vi.mock('../../services/nodeImportService', () => ({ default: h.importServiceMock }));
vi.mock('../../services/makerChecker', () => ({ makerCheckerRequired: h.makerMock, MAKER_CHECKER_REFUSAL: { reason: 'MAKER_CHECKER' } }));
vi.mock('../../services/node/privateFloor', () => ({
  privateFloorExclusion: h.exclusionMock,
  floorRequesterFrom: (req: any) => ({ userId: req?.user?.userId, role: req?.user?.role }),
}));
vi.mock('../../routes/nodes/shared', () => ({
  prisma: h.client(),
  ACTING_AGENT_HEADER: 'x-acting-agent-id',
  getAuthUser: (req: any) => ({ userId: req.user.userId, groupId: req.user.groupId, role: req.user.role, email: '' }),
  getAuthInfo: (req: any) => ({ groupId: req.user.groupId, userId: req.user.userId, orgUnitScopeNodeId: req.user.orgUnitScopeNodeId ?? null }),
  resolveOrgUnitScope: h.orgScope,
  resolveReadableDomainCodes: vi.fn(async () => undefined),
  denyUnreadableDomain: vi.fn(async () => false),
  authorizeDomain: h.authorizeMock,
  isNodeInOrgScope: async (req: any, id: string) => !req.user.orgUnitScopeNodeId || h.NODES[id]?.orgUnitNodeId === 'unit-a',
  evidenceCascadeGuard: vi.fn(),
  principalRefusal: vi.fn(async () => null),
}));

import { bulkUpdateHandler, bulkDeleteHandler, bulkRestoreHandler, bulkPermanentDeleteHandler, bulkLinksHandler } from '../../routes/nodes/bulk';
import { importNodesHandler } from '../../routes/nodes/import';
import { checkoutWorkingDocHandler, checkinWorkingDocHandler, freezeWorkingDocHandler } from '../../routes/nodes/workingDoc';
import { updateExtensionHandler } from '../../routes/nodes/extensions';
import { moveNodeHandler } from '../../routes/nodes/hierarchy';
import { createLinkHandler, updateLinkHandler, deleteLinkHandler } from '../../routes/nodes/links';
import { uploadAttachmentHandler, deleteAttachmentHandler } from '../../routes/nodes/attachments';
import { restoreNodeHandler, updateNodeHandler, createNodeHandler } from '../../routes/nodes/crud';
import customFieldsRouter from '../../routes/customFields';

const customValuesBatch = (customFieldsRouter as any).stack
  .find((l: any) => l.route?.path === '/nodes/batch' && l.route.methods.post).route.stack.at(-1).handle;
const customValuesPatch = (customFieldsRouter as any).stack
  .find((l: any) => l.route?.path === '/nodes/:nodeId/custom-values' && l.route.methods.patch).route.stack.at(-1).handle;

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  res.setHeader = vi.fn();
  return res;
}

const EDITOR = { userId: 'editor', groupId: 'g1', role: 'EDITOR' };
const req = (user: object, params: Record<string, string>, body: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ user, params, body, headers: {}, query: {}, ...extra } as any);

type Route = { name: string; call: (req: any, res: any) => Promise<unknown>; mk: (user: object, id: string) => any; maker: boolean; reached: () => boolean };
const authorized = () => h.authorizeMock.mock.calls.length > 0;
const ROUTES: Route[] = [
  { name: 'PATCH /api/nodes/bulk', call: bulkUpdateHandler, mk: (u, id) => req(u, {}, { nodeIds: [id], updates: { name: 'x' } }), maker: true, reached: authorized },
  { name: 'POST /api/nodes/bulk/delete', call: bulkDeleteHandler, mk: (u, id) => req(u, {}, { nodeIds: [id] }), maker: true, reached: authorized },
  { name: 'POST /api/nodes/bulk/restore', call: bulkRestoreHandler, mk: (u, id) => req(u, {}, { nodeIds: [id] }), maker: true, reached: authorized },
  { name: 'DELETE /api/nodes/bulk/permanent', call: bulkPermanentDeleteHandler, mk: (u, id) => req({ ...u, role: 'ADMIN' }, {}, { nodeIds: [id] }), maker: false, reached: authorized },
  { name: 'POST /api/nodes/bulk/links', call: bulkLinksHandler, mk: (u, id) => req(u, {}, { sourceNodeIds: [id], targetNodeId: 'open-2' }), maker: true, reached: authorized },
  { name: 'POST /api/nodes/import (UPDATE)', call: importNodesHandler, mk: (u, id) => req(u, {}, { domainCode: 'RISK', layerCode: 'L1', mode: 'UPDATE', data: [{ sourceId: h.NODES[id].sourceId, name: 'n' }] }), maker: true, reached: () => h.importServiceMock.importNodes.mock.calls.length > 0 },
  { name: 'POST /:id/working-doc/checkout', call: checkoutWorkingDocHandler, mk: (u, id) => req(u, { id }), maker: false, reached: authorized },
  { name: 'POST /:id/working-doc/checkin', call: checkinWorkingDocHandler, mk: (u, id) => req(u, { id }, { body: 'text' }), maker: false, reached: authorized },
  { name: 'POST /:id/working-doc/freeze', call: freezeWorkingDocHandler, mk: (u, id) => req(u, { id }), maker: false, reached: authorized },
  { name: 'PATCH /:id/extension', call: updateExtensionHandler, mk: (u, id) => req(u, { id }, { extensionType: 'RISK', data: {} }), maker: true, reached: authorized },
  { name: 'POST /:id/move', call: moveNodeHandler, mk: (u, id) => req(u, { id }, {}), maker: true, reached: authorized },
  { name: 'POST /:id/links', call: createLinkHandler, mk: (u, id) => req(u, { id }, { targetNodeId: 'open-2' }), maker: true, reached: authorized },
  { name: 'PATCH /:id/links/:linkId', call: updateLinkHandler, mk: (u, id) => req(u, { id, linkId: 'l1' }), maker: false, reached: authorized },
  { name: 'DELETE /:id/links/:linkId', call: deleteLinkHandler, mk: (u, id) => req(u, { id, linkId: 'l1' }), maker: true, reached: authorized },
  { name: 'POST /:id/attachments', call: uploadAttachmentHandler, mk: (u, id) => req(u, { id }, {}, { file: { originalname: 'f.txt' } }), maker: false, reached: authorized },
  { name: 'DELETE /:id/attachments/:attachmentId', call: deleteAttachmentHandler, mk: (u, id) => req(u, { id, attachmentId: 'a1' }), maker: false, reached: authorized },
  { name: 'PATCH /custom-fields/nodes/:nodeId/custom-values', call: customValuesPatch, mk: (u, id) => req(u, { nodeId: id }, { values: [] }), maker: false, reached: authorized },
  { name: 'POST /:id/restore', call: restoreNodeHandler, mk: (u, id) => req(u, { id }), maker: true, reached: authorized },
];

beforeEach(() => {
  vi.clearAllMocks();
  h.exclusionMock.mockResolvedValue(['personal-1']);
  h.authorizeMock.mockResolvedValue({ allow: false });
  h.makerMock.mockResolvedValue(false);
  // The link fixtures for update/delete touch the node under test.
  h.db.nodeLink.findUnique.mockImplementation((async ({ where }: any) => ({ id: where.id, sourceNodeId: 'open-1', targetNodeId: 'open-2' })) as any);
});

describe.each(ROUTES)('$name', ({ call, mk, maker, reached }) => {
  it('404 for a node behind the private floor', async () => {
    h.db.nodeLink.findUnique.mockImplementation((async () => ({ id: 'l1', sourceNodeId: 'personal-1', targetNodeId: 'open-2' })) as any);
    const res = mockRes();
    await call(mk(EDITOR, 'personal-1'), res);
    expect(res.statusCode).toBe(404);
    expect(reached()).toBe(false);
  });

  it('403 for a node the caller may read but not write (outside their own org unit)', async () => {
    h.db.nodeLink.findUnique.mockImplementation((async () => ({ id: 'l1', sourceNodeId: 'far-1', targetNodeId: 'open-2' })) as any);
    const res = mockRes();
    await call(mk({ ...EDITOR, orgUnitScopeNodeId: 'unit-a' }, 'far-1'), res);
    expect(res.statusCode).toBe(403);
    expect(String(res.body?.message)).toMatch(/organizational unit/);
    expect(reached()).toBe(false);
  });

  if (maker) {
    it('403 MAKER_CHECKER in a tenant with two or more people', async () => {
      h.makerMock.mockResolvedValue(true);
      const res = mockRes();
      await call(mk(EDITOR, 'open-1'), res);
      expect(res.statusCode).toBe(403);
      expect(res.body).toMatchObject({ reason: 'MAKER_CHECKER' });
      expect(reached()).toBe(false);
    });
  } else {
    it('has no proposal equivalent, so maker-checker does not refuse it (it reaches its gate)', async () => {
      h.makerMock.mockResolvedValue(true);
      const res = mockRes();
      await call(mk(EDITOR, 'open-1'), res);
      expect(reached()).toBe(true);
    });
  }

  it('allowed: an in-scope, visible node in a solo tenant reaches the route own gate', async () => {
    const res = mockRes();
    await call(mk({ ...EDITOR, orgUnitScopeNodeId: 'unit-a' }, 'open-1'), res);
    expect(reached()).toBe(true);
  });
});

describe('the people a node write names must be this tenant users', () => {
  it.each([
    ['PATCH /api/nodes/:id', updateNodeHandler, () => req(EDITOR, { id: 'open-1' }, { headId: 'foreign-user' })],
    ['PATCH /api/nodes/bulk', bulkUpdateHandler, () => req(EDITOR, {}, { nodeIds: ['open-1'], updates: { assigneeId: 'foreign-user' } })],
    ['POST /api/nodes', createNodeHandler, () => req(EDITOR, {}, { domainCode: 'RISK', layerCode: 'L1', name: 'n', delegateId: 'foreign-user' })],
  ])('%s: 400 for another tenant user, before any write gate', async (_n, call, mk) => {
    const res = mockRes();
    await (call as any)(mk(), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ error: 'Unknown user' });
    expect(h.authorizeMock).not.toHaveBeenCalled();
  });

  it('a user of this tenant passes (bulk reaches its domain gate)', async () => {
    const res = mockRes();
    await bulkUpdateHandler(req(EDITOR, {}, { nodeIds: ['open-1'], updates: { assigneeId: 'u-1', headId: null } }), res);
    expect(h.authorizeMock).toHaveBeenCalled();
  });
});

describe('POST /api/custom-fields/nodes/batch', () => {
  it('omits a node behind the private floor and returns the readable ones', async () => {
    const res = mockRes();
    await customValuesBatch(req(EDITOR, {}, { nodeIds: ['personal-1', 'open-1'] }), res);
    expect(Object.keys(res.body.byNode)).toEqual(['open-1']);
    expect(h.db.customFieldNodeValue.findMany.mock.calls[0][0].where.nodeId.in).toEqual(['open-1']);
  });

  it('a human-direct ADMIN with nothing excluded gets every node', async () => {
    h.exclusionMock.mockResolvedValue([]);
    const res = mockRes();
    await customValuesBatch(req({ ...EDITOR, role: 'ADMIN' }, {}, { nodeIds: ['personal-1', 'open-1'] }), res);
    expect(Object.keys(res.body.byNode).sort()).toEqual(['open-1', 'personal-1']);
  });
});

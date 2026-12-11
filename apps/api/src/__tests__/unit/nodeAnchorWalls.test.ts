/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Every read route that loads ONE node from a request parameter applies the by-id read walls
 * (routes/nodes/readGate.ts) before its domain gate: a node on the private floor, or outside the caller's
 * org units, is a 404 and the route reads nothing further.
 *
 * Each route is driven twice with the same node:
 *  - hidden (privateFloorExclusion names it, as it does for an ADMIN acting through an agent without the
 *    PERSONAL floor): 404, and the next gate is never reached;
 *  - visible (a human-direct ADMIN: no exclusion): the walls pass and the route reaches its next gate,
 *    which the test makes refuse so the route stops there without needing more fixtures.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
  const db = {
    node: { findFirst: vi.fn() },
    nodeAttachment: { findFirst: vi.fn(), findMany: vi.fn() },
    nodeWorkingDoc: { findUnique: vi.fn() },
    customFieldNodeValue: { findMany: vi.fn() },
  };
  return {
    db,
    nodeServiceMock: { getNodeById: vi.fn(), getNodeDescendants: vi.fn() },
    exclusionMock: vi.fn(),
    denyDomainMock: vi.fn(),
    authorizeMock: vi.fn(),
    inOrgScopeMock: vi.fn(),
    // Any client a module builds answers from `db`; a property it does not hold fails the test loudly.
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
vi.mock('../../services/node/privateFloor', () => ({
  privateFloorExclusion: h.exclusionMock,
  floorRequesterFrom: (req: any) => ({ userId: req?.user?.userId, role: req?.user?.role }),
}));
vi.mock('../../services/search/authorisedSet', () => ({ resolveAuthorisedSet: vi.fn(async () => ({ has: () => true })) }));
vi.mock('../../routes/nodes/shared', () => ({
  prisma: h.client(),
  getAuthUser: (req: any) => ({ userId: req.user.userId, groupId: req.user.groupId, role: req.user.role, email: '' }),
  getAuthInfo: (req: any) => ({ groupId: req.user.groupId, userId: req.user.userId, orgUnitScopeNodeId: null }),
  resolveOrgUnitScope: vi.fn(async () => undefined),
  resolveReadableDomainCodes: vi.fn(async () => undefined),
  denyUnreadableDomain: h.denyDomainMock,
  authorizeDomain: h.authorizeMock,
  isNodeInOrgScope: h.inOrgScopeMock,
  evidenceCascadeGuard: vi.fn(),
  principalRefusal: vi.fn(async () => null),
}));

import { descendantsHandler } from '../../routes/nodes/hierarchy';
import { getAttachmentsHandler, downloadAttachmentHandler } from '../../routes/nodes/attachments';
import { auditLogHandler } from '../../routes/nodes/audit';
import { getLinksHandler, traverseLinksHandler } from '../../routes/nodes/links';
import { linkSearchHandler } from '../../routes/nodes/linkSearch';
import { lineageSearchHandler } from '../../routes/nodes/lineageSearch';
import { getWorkingDocHandler } from '../../routes/nodes/workingDoc';
import { deletePreviewHandler } from '../../routes/nodes/crud';
import customFieldsRouter from '../../routes/customFields';

const customValuesHandler = (customFieldsRouter as any).stack
  .find((l: any) => l.route?.path === '/nodes/:nodeId/custom-values' && l.route.methods.get).route.stack.at(-1).handle;

function mockRes() {
  const res: any = { statusCode: 200, body: undefined, headers: {} };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; };
  res.send = (b: unknown) => { res.body = b; return res; };
  return res;
}

const PERSONAL = { id: 'personal-1', domainCode: 'ORG', orgUnitNodeId: null, name: 'Personal', groupId: 'g1', recordClass: 'RECORD', omnitrexId: 'T-1' };
const ADMIN = { userId: 'admin', groupId: 'g1', role: 'ADMIN' };
const reqFor = (params: Record<string, string>, headers: Record<string, string> = {}) =>
  ({ user: ADMIN, params, headers, query: {}, body: {} } as any);

/** Each route, how to call it, and the gate it reaches next when the walls pass. */
const ROUTES: Array<{ name: string; call: (req: any, res: any) => Promise<unknown>; params: Record<string, string>; next: 'domain' | 'authorize' | 'orgScope' }> = [
  { name: 'GET /:id/descendants', call: descendantsHandler, params: { id: 'personal-1' }, next: 'domain' },
  { name: 'GET /:id/attachments', call: getAttachmentsHandler, params: { id: 'personal-1' }, next: 'domain' },
  { name: 'GET /:id/attachments/:attachmentId/download', call: downloadAttachmentHandler, params: { id: 'personal-1', attachmentId: 'a1' }, next: 'domain' },
  { name: 'GET /:id/audit-log', call: auditLogHandler, params: { id: 'personal-1' }, next: 'domain' },
  { name: 'GET /:id/links', call: getLinksHandler, params: { id: 'personal-1' }, next: 'domain' },
  { name: 'GET /:id/links/traverse', call: traverseLinksHandler, params: { id: 'personal-1' }, next: 'domain' },
  { name: 'GET /:id/link-search', call: linkSearchHandler, params: { id: 'personal-1' }, next: 'authorize' },
  { name: 'GET /:id/lineage-search', call: lineageSearchHandler, params: { id: 'personal-1' }, next: 'authorize' },
  { name: 'GET /:id/working-doc', call: getWorkingDocHandler, params: { id: 'personal-1' }, next: 'domain' },
  { name: 'GET /custom-fields/nodes/:nodeId/custom-values', call: customValuesHandler, params: { nodeId: 'personal-1' }, next: 'domain' },
  { name: 'GET /:id/delete-preview', call: deletePreviewHandler, params: { id: 'personal-1' }, next: 'orgScope' },
];

beforeEach(() => {
  vi.clearAllMocks();
  h.nodeServiceMock.getNodeById.mockResolvedValue({ ...PERSONAL });
  h.db.node.findFirst.mockResolvedValue({ ...PERSONAL });
  h.db.nodeAttachment.findFirst.mockResolvedValue({ fileName: 'f', fileType: 'text/plain', node: { id: 'personal-1', domainCode: 'ORG', orgUnitNodeId: null } });
  h.denyDomainMock.mockImplementation(async (_req: unknown, res: any) => { res.status(403).json({ gate: 'domain' }); return true; });
  h.authorizeMock.mockResolvedValue({ allow: false });
  h.inOrgScopeMock.mockResolvedValue(false);
});

const nextGateCalled = (next: string) =>
  next === 'domain' ? h.denyDomainMock.mock.calls.length > 0
    : next === 'authorize' ? h.authorizeMock.mock.calls.length > 0
      : h.inOrgScopeMock.mock.calls.length > 0;

describe.each(ROUTES)('$name', ({ call, params, next }) => {
  it('404 for a node behind the private floor (ADMIN acting through an agent without the floor), next gate untouched', async () => {
    h.exclusionMock.mockResolvedValue(['personal-1']);
    const res = mockRes();
    await call(reqFor(params, { 'x-acting-agent-id': 'some-agent' }), res);
    expect(res.statusCode).toBe(404);
    expect(nextGateCalled(next)).toBe(false);
  });

  it('a human-direct ADMIN passes the walls and reaches the next gate', async () => {
    h.exclusionMock.mockResolvedValue([]);
    const res = mockRes();
    await call(reqFor(params), res);
    expect(res.statusCode).toBe(403);
    expect(nextGateCalled(next)).toBe(true);
  });
});

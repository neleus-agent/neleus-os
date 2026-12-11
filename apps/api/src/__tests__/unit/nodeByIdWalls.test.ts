/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The read walls on routes that read ONE node, or one user's grants, by id.
 *
 * - GET /api/nodes/:id, /by-omnitrex-id/:omnitrexId, /:id/ancestors: the private-floor and org-unit walls
 *   the list routes apply (404 when hidden); ancestors drop the ones the caller could not read.
 * - GET /api/nodes/:id/custom-fields: tenant, walls and domain gate before any value is read; values are
 *   scoped to the caller's tenant. PATCH: definitions must be the tenant's, for the node's domain.
 * - GET /api/users/:id/permissions: the user themself or an ADMIN, behind the member wall.
 *
 * privateFloorExclusion is mocked per case: the real one returns the Personal subtree to an ADMIN acting
 * through an agent without the PERSONAL floor, and nothing to a human-direct ADMIN.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  noDb: () => new Proxy({}, { get: (_t, p) => { if (p === 'then' || p === '$extends') return undefined; throw new Error(`no DB in this test (${String(p)})`); } }),
  prismaMock: {
    node: { findMany: vi.fn() },
    customFieldValue: { findMany: vi.fn(), upsert: vi.fn() },
    customFieldDefinition: { findMany: vi.fn() },
    user: { findFirst: vi.fn() },
    userDomainPermission: { findMany: vi.fn() },
  },
  nodeServiceMock: { getNodeById: vi.fn(), getNodeByOmnitrexId: vi.fn(), getNodeAncestors: vi.fn() },
  exclusionMock: vi.fn(),
  orgScopeMock: vi.fn(),
  denyDomainMock: vi.fn(),
  readableMock: vi.fn(),
  authorizeMock: vi.fn(),
  inOrgScopeMock: vi.fn(),
}));

vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: h.noDb }));
vi.mock('../../lib/prisma', () => ({ prisma: h.noDb() }));
vi.mock('../../services/nodeService', () => ({ default: h.nodeServiceMock }));
vi.mock('../../services/node/privateFloor', () => ({
  privateFloorExclusion: h.exclusionMock,
  floorRequesterFrom: (req: any) => ({ userId: req?.user?.userId, role: req?.user?.role }),
  filterPrivateFloorMembers: async (_r: unknown, _g: string, rows: Array<{ departmentNodeId?: string | null }>) => {
    const excl = new Set<string>(await h.exclusionMock());
    return rows.filter((x) => !x.departmentNodeId || !excl.has(x.departmentNodeId));
  },
}));
vi.mock('../../routes/nodes/shared', () => ({
  prisma: h.prismaMock,
  getAuthUser: (req: any) => ({ userId: req.user.userId, groupId: req.user.groupId, role: req.user.role, email: '' }),
  getAuthInfo: (req: any) => ({ groupId: req.user.groupId, userId: req.user.userId, orgUnitScopeNodeId: req.user.orgUnitScopeNodeId ?? null }),
  resolveOrgUnitScope: h.orgScopeMock,
  denyUnreadableDomain: h.denyDomainMock,
  resolveReadableDomainCodes: h.readableMock,
  authorizeDomain: h.authorizeMock,
  isNodeInOrgScope: h.inOrgScopeMock,
  evidenceCascadeGuard: vi.fn(),
  principalRefusal: vi.fn(async () => null),
}));
vi.mock('../../routes/users/shared', () => ({
  prisma: h.prismaMock,
  getAuthInfo: (req: any) => ({ groupId: req.user.groupId, userId: req.user.userId, role: req.user.role }),
}));
vi.mock('../../services/auditService', () => ({ extractAuditContext: () => ({}), createSystemAuditLog: vi.fn() }));
vi.mock('../../services/authorityService', () => ({ refuseOwnerAct: vi.fn(), ownerConstraintRefusal: () => false }));

import { getNodeHandler, getNodeByOmnitrexIdHandler } from '../../routes/nodes/crud';
import { ancestorsHandler } from '../../routes/nodes/hierarchy';
import { getCustomFieldsHandler, updateCustomFieldsHandler } from '../../routes/nodes/extensions';
import { getPermissions } from '../../routes/users/permissions';

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  res.setHeader = vi.fn();
  return res;
}

const ADMIN = { userId: 'admin', groupId: 'g1', role: 'ADMIN' };
const VIEWER = { userId: 'viewer', groupId: 'g1', role: 'VIEWER' };
const AGENT = { 'x-acting-agent-id': 'some-agent' };
const req = (user: object, params: Record<string, string>, headers: Record<string, string> = {}, body: unknown = {}) =>
  ({ user, params, headers, body, query: {} } as any);

const PERSONAL = { id: 'personal-1', domainCode: 'ORG', orgUnitNodeId: null, name: 'Personal', children: [{ id: 'cell-1' }] };
const ROOT = { id: 'root', domainCode: 'ORG', orgUnitNodeId: null, name: 'Company', children: [{ id: 'personal-1' }, { id: 'sales' }] };
const RISK = { id: 'risk-1', domainCode: 'RISK', orgUnitNodeId: 'sales', name: 'Risk', children: [] };

beforeEach(() => {
  vi.clearAllMocks();
  h.exclusionMock.mockResolvedValue([]);
  h.orgScopeMock.mockResolvedValue(undefined);
  h.denyDomainMock.mockResolvedValue(false);
  h.readableMock.mockResolvedValue(undefined);
  h.authorizeMock.mockResolvedValue({ allow: true });
  h.inOrgScopeMock.mockResolvedValue(true);
});

describe('GET /api/nodes/:id and /by-omnitrex-id: the private-floor and org-unit walls', () => {
  it('an ADMIN acting through an agent without the PERSONAL floor gets 404 for the Personal department', async () => {
    h.exclusionMock.mockResolvedValue(['personal-1', 'cell-1']);
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...PERSONAL });
    const res = mockRes();
    await getNodeHandler(req(ADMIN, { id: 'personal-1' }, AGENT), res);
    expect(res.statusCode).toBe(404);
    expect(h.denyDomainMock).not.toHaveBeenCalled();
  });

  it('a human-direct ADMIN reads it (200)', async () => {
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...PERSONAL });
    const res = mockRes();
    await getNodeHandler(req(ADMIN, { id: 'personal-1' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.node.id).toBe('personal-1');
  });

  it('the same wall holds on the guessable omnitrexId door', async () => {
    h.exclusionMock.mockResolvedValue(['personal-1']);
    h.nodeServiceMock.getNodeByOmnitrexId.mockResolvedValue({ ...PERSONAL });
    const res = mockRes();
    await getNodeByOmnitrexIdHandler(req(VIEWER, { omnitrexId: 'record-personal-dept' }), res);
    expect(res.statusCode).toBe(404);
  });

  it('a visible node does not name a hidden child', async () => {
    h.exclusionMock.mockResolvedValue(['personal-1', 'cell-1']);
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...ROOT, children: [...ROOT.children] });
    const res = mockRes();
    await getNodeHandler(req(VIEWER, { id: 'root' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.node.children).toEqual([{ id: 'sales' }]);
  });

  it('an org-scoped user gets 404 for a node owned by a unit outside their (holding) scope, 200 inside it', async () => {
    h.orgScopeMock.mockResolvedValue(['marketing']);
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...RISK });
    const out = mockRes();
    await getNodeHandler(req({ ...VIEWER, orgUnitScopeNodeId: 'marketing' }, { id: 'risk-1' }), out);
    expect(out.statusCode).toBe(404);
    expect(h.orgScopeMock).toHaveBeenCalledWith('marketing', { holding: true });

    h.orgScopeMock.mockResolvedValue(['sales']);
    const inside = mockRes();
    await getNodeHandler(req({ ...VIEWER, orgUnitScopeNodeId: 'sales' }, { id: 'risk-1' }), inside);
    expect(inside.statusCode).toBe(200);
  });
});

describe('GET /api/nodes/:id/ancestors', () => {
  const CHAIN = [{ id: 'root' }, { id: 'personal-1' }, { id: 'pdoc-parent' }, { id: 'risk-parent' }];
  beforeEach(() => {
    h.nodeServiceMock.getNodeAncestors.mockResolvedValue(CHAIN);
    h.prismaMock.node.findMany.mockResolvedValue([
      { id: 'root', domainCode: 'ORG', orgUnitNodeId: null },
      { id: 'personal-1', domainCode: 'ORG', orgUnitNodeId: null },
      { id: 'pdoc-parent', domainCode: 'PDOC', orgUnitNodeId: 'sales' },
      { id: 'risk-parent', domainCode: 'RISK', orgUnitNodeId: 'sales' },
    ]);
  });

  it('404 when the anchor itself is hidden, before any ancestor is read', async () => {
    h.exclusionMock.mockResolvedValue(['personal-1']);
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...PERSONAL });
    const res = mockRes();
    await ancestorsHandler(req(ADMIN, { id: 'personal-1' }, AGENT), res);
    expect(res.statusCode).toBe(404);
    expect(h.nodeServiceMock.getNodeAncestors).not.toHaveBeenCalled();
  });

  it('drops ancestors on the private floor or in an unreadable domain', async () => {
    h.exclusionMock.mockResolvedValue(['personal-1']);
    h.readableMock.mockResolvedValue(['ORG', 'RISK']);
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...RISK });
    const res = mockRes();
    await ancestorsHandler(req(VIEWER, { id: 'risk-1' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.ancestors).toEqual([{ id: 'root' }, { id: 'risk-parent' }]);
  });

  it('a human-direct ADMIN gets the whole chain', async () => {
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...RISK });
    const res = mockRes();
    await ancestorsHandler(req(ADMIN, { id: 'risk-1' }), res);
    expect(res.body.ancestors).toEqual(CHAIN);
  });

  it('applies the domain read gate to the anchor', async () => {
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...RISK });
    h.denyDomainMock.mockImplementation(async (_req: unknown, res: any) => { res.status(403).json({}); return true; });
    const res = mockRes();
    await ancestorsHandler(req(VIEWER, { id: 'risk-1' }), res);
    expect(res.statusCode).toBe(403);
    expect(h.nodeServiceMock.getNodeAncestors).not.toHaveBeenCalled();
  });
});

describe('GET /api/nodes/:id/custom-fields', () => {
  it('404 for a node outside the tenant, and no value is read', async () => {
    h.nodeServiceMock.getNodeById.mockResolvedValue(null);
    const res = mockRes();
    await getCustomFieldsHandler(req(VIEWER, { id: 'foreign' }), res);
    expect(res.statusCode).toBe(404);
    expect(h.nodeServiceMock.getNodeById).toHaveBeenCalledWith('foreign', 'g1');
    expect(h.prismaMock.customFieldValue.findMany).not.toHaveBeenCalled();
  });

  it('404 for a node behind the private floor', async () => {
    h.exclusionMock.mockResolvedValue(['personal-1']);
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...PERSONAL });
    const res = mockRes();
    await getCustomFieldsHandler(req(ADMIN, { id: 'personal-1' }, AGENT), res);
    expect(res.statusCode).toBe(404);
    expect(h.prismaMock.customFieldValue.findMany).not.toHaveBeenCalled();
  });

  it('403 when the domain is unreadable', async () => {
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...RISK });
    h.denyDomainMock.mockImplementation(async (_req: unknown, res: any) => { res.status(403).json({}); return true; });
    const res = mockRes();
    await getCustomFieldsHandler(req(VIEWER, { id: 'risk-1' }), res);
    expect(res.statusCode).toBe(403);
    expect(h.prismaMock.customFieldValue.findMany).not.toHaveBeenCalled();
  });

  it('a readable node returns its values, scoped to the caller tenant', async () => {
    h.nodeServiceMock.getNodeById.mockResolvedValue({ ...RISK });
    h.prismaMock.customFieldValue.findMany.mockResolvedValue([{ id: 'v1' }]);
    const res = mockRes();
    await getCustomFieldsHandler(req(VIEWER, { id: 'risk-1' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ customFields: [{ id: 'v1' }] });
    expect(h.prismaMock.customFieldValue.findMany.mock.calls[0][0].where).toEqual({ nodeId: 'risk-1', fieldDefinition: { groupId: 'g1' } });
  });
});

describe('PATCH /api/nodes/:id/custom-fields', () => {
  beforeEach(() => { h.nodeServiceMock.getNodeById.mockResolvedValue({ ...RISK }); });

  it('refuses a definition from another tenant or domain with 400 and writes nothing', async () => {
    h.prismaMock.customFieldDefinition.findMany.mockResolvedValue([{ id: 'def-mine' }]);
    const res = mockRes();
    await updateCustomFieldsHandler(req(VIEWER, { id: 'risk-1' }, {}, { fields: [{ fieldDefinitionId: 'def-mine', value: 1 }, { fieldDefinitionId: 'def-foreign', value: 2 }] }), res);
    expect(res.statusCode).toBe(400);
    expect(h.prismaMock.customFieldDefinition.findMany.mock.calls[0][0].where).toEqual({ id: { in: ['def-mine', 'def-foreign'] }, groupId: 'g1', domainCode: 'RISK' });
    expect(h.prismaMock.customFieldValue.upsert).not.toHaveBeenCalled();
  });

  it('refuses a node outside the caller org-unit write scope', async () => {
    h.inOrgScopeMock.mockResolvedValue(false);
    const res = mockRes();
    await updateCustomFieldsHandler(req(VIEWER, { id: 'risk-1' }, {}, { fields: [] }), res);
    expect(res.statusCode).toBe(403);
    expect(h.authorizeMock).not.toHaveBeenCalled();
  });

  it('writes when every definition is the tenant own, for the node domain', async () => {
    h.prismaMock.customFieldDefinition.findMany.mockResolvedValue([{ id: 'def-mine' }]);
    h.prismaMock.customFieldValue.upsert.mockResolvedValue({ id: 'v1' });
    const res = mockRes();
    await updateCustomFieldsHandler(req(VIEWER, { id: 'risk-1' }, {}, { fields: [{ fieldDefinitionId: 'def-mine', value: 1 }] }), res);
    expect(res.statusCode).toBe(200);
    expect(h.prismaMock.customFieldValue.upsert).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/users/:id/permissions', () => {
  beforeEach(() => {
    h.prismaMock.user.findFirst.mockResolvedValue({ departmentNodeId: 'cell-1' });
    h.prismaMock.userDomainPermission.findMany.mockResolvedValue([{ domainCode: 'PDOC', role: 'EDITOR' }]);
  });

  it('refuses another user\'s grants to a non-ADMIN with 403, reading nothing', async () => {
    const res = mockRes();
    await getPermissions(req(VIEWER, { id: 'target' }), res);
    expect(res.statusCode).toBe(403);
    expect(h.prismaMock.userDomainPermission.findMany).not.toHaveBeenCalled();
  });

  it('gives a user their own grants', async () => {
    const res = mockRes();
    await getPermissions(req(VIEWER, { id: 'viewer' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.permissions).toHaveLength(1);
  });

  it('an agent-acting ADMIN gets 404 for a hidden Personal-cell member', async () => {
    h.exclusionMock.mockResolvedValue(['cell-1']);
    const res = mockRes();
    await getPermissions(req(ADMIN, { id: 'target' }, AGENT), res);
    expect(res.statusCode).toBe(404);
    expect(h.prismaMock.userDomainPermission.findMany).not.toHaveBeenCalled();
  });

  it('a human-direct ADMIN reads them, and an unknown user is a 404', async () => {
    const ok = mockRes();
    await getPermissions(req(ADMIN, { id: 'target' }), ok);
    expect(ok.statusCode).toBe(200);
    h.prismaMock.user.findFirst.mockResolvedValue(null);
    const missing = mockRes();
    await getPermissions(req(ADMIN, { id: 'nobody' }), missing);
    expect(missing.statusCode).toBe(404);
  });
});

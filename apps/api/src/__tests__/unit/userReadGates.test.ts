/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The read gates on the per-user routes and the recent-activity feed.
 *
 * - GET /api/users/:id/audit-log: the user themself or an ADMIN; system AuditLog rows are ADMIN-only;
 *   node audit rows pass the domain-read gate and the private-floor wall.
 * - GET /api/users/:id/activity: nodes and audit rows filtered by readable domains and the private floor.
 * - GET /api/users/:id: the HR block only for the user themself or an ADMIN; a Personal-cell member the
 *   roster hides is a 404 for anyone else.
 * - GET /api/nodes/audit/recent: the same domain and floor filter, and a clamped limit.
 *
 * Each gate is proved both ways: the denied caller and the allowed caller.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock, readableMock, exclusionMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findFirst: vi.fn() },
    auditLog: { findMany: vi.fn() },
    nodeAuditLog: { findMany: vi.fn(), count: vi.fn() },
    node: { findMany: vi.fn(), findUnique: vi.fn() },
  },
  readableMock: vi.fn(),
  exclusionMock: vi.fn(),
}));

vi.mock('../../routes/users/shared', () => ({
  prisma: prismaMock,
  getAuthInfo: (req: any) => ({ groupId: req.user?.groupId ?? null, userId: req.user?.userId ?? null, role: req.user?.role ?? null }),
}));
vi.mock('../../routes/nodes/shared', () => ({
  prisma: prismaMock,
  getAuthUser: (req: any) => (req.user?.userId ? { userId: req.user.userId, groupId: req.user.groupId, role: req.user.role || 'VIEWER', email: '' } : null),
  denyUnreadableDomain: vi.fn(),
  resolveReadableDomainCodes: readableMock,
}));
vi.mock('../../services/node/privateFloor', () => ({
  privateFloorExclusion: exclusionMock,
  floorRequesterFrom: (req: any) => ({ userId: req?.user?.userId, role: req?.user?.role }),
  filterPrivateFloorMembers: async (_r: unknown, _g: string, rows: Array<{ departmentNodeId?: string | null }>) => {
    const excl = new Set<string>(await exclusionMock());
    return rows.filter((x) => !x.departmentNodeId || !excl.has(x.departmentNodeId));
  },
}));
vi.mock('../../services/nodeService', () => ({ default: {} }));
vi.mock('../../services/domainEvents', () => ({ dispatchEvent: vi.fn() }));
vi.mock('../../services/auditService', () => ({ createSystemAuditLog: vi.fn(), authorityAuditCtx: () => ({}) }));
vi.mock('../../services/authorityService', () => ({ refuseOwnerAct: vi.fn(), ownerConstraintRefusal: () => false }));

import { getUserAuditLog } from '../../routes/users/termination';
import { getUserActivity, getUser } from '../../routes/users/listings';
import { recentActivityHandler } from '../../routes/nodes/audit';

function mockRes() {
  const res: any = {
    statusCode: 200,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { this.body = payload; return this; },
  };
  return res;
}

const ADMIN = { userId: 'admin', groupId: 'g1', role: 'ADMIN' };
const VIEWER = { userId: 'viewer', groupId: 'g1', role: 'VIEWER' };
const req = (user: object, params: Record<string, string> = {}, query: Record<string, string> = {}) =>
  ({ user, params, query, headers: {} } as any);

const FULL_USER = {
  id: 'target',
  email: 't@example.test',
  firstName: 'T',
  lastName: 'U',
  role: 'VIEWER',
  phone: '000',
  departmentNodeId: 'dept-1',
  maxClearanceTier: 'HIGH',
  terminatedAt: null,
  terminationReason: 'reason',
  leaveStartDate: new Date('2026-01-01'),
  leaveEndDate: null,
  leaveType: 'SICK',
  emergencyContactName: 'E',
  emergencyContactPhone: '111',
  emergencyContactRelation: 'Sibling',
};
const HR = ['maxClearanceTier', 'terminatedAt', 'terminationReason', 'leaveStartDate', 'leaveEndDate', 'leaveType',
  'emergencyContactName', 'emergencyContactPhone', 'emergencyContactRelation'];

beforeEach(() => {
  vi.clearAllMocks();
  readableMock.mockResolvedValue(undefined);
  exclusionMock.mockResolvedValue([]);
  prismaMock.user.findFirst.mockResolvedValue({ ...FULL_USER });
  prismaMock.auditLog.findMany.mockResolvedValue([{ id: 'a1' }]);
  prismaMock.nodeAuditLog.findMany.mockResolvedValue([]);
  prismaMock.node.findMany.mockResolvedValue([]);
  prismaMock.node.findUnique.mockResolvedValue({ id: 'dept-1', name: 'Dept' });
});

describe('GET /api/users/:id/audit-log', () => {
  it('refuses another user\'s trail to a non-ADMIN with 403 and reads nothing', async () => {
    const res = mockRes();
    await getUserAuditLog(req(VIEWER, { id: 'target' }), res);
    expect(res.statusCode).toBe(403);
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.auditLog.findMany).not.toHaveBeenCalled();
    expect(prismaMock.nodeAuditLog.findMany).not.toHaveBeenCalled();
  });

  it('gives a non-ADMIN their own node trail, domain-gated and floor-walled, and no system rows', async () => {
    readableMock.mockResolvedValue(['RISK']);
    exclusionMock.mockResolvedValue(['personal-1']);
    const res = mockRes();
    await getUserAuditLog(req(VIEWER, { id: 'viewer' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.entries).toEqual([]);
    expect(prismaMock.auditLog.findMany).not.toHaveBeenCalled();
    const where = prismaMock.nodeAuditLog.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      userId: 'viewer',
      groupId: 'g1',
      node: { domainCode: { in: ['RISK'] } },
      nodeId: { not: null, notIn: ['personal-1'] },
    });
  });

  it('withholds deleted-node rows from a non-ADMIN even with no floor to apply', async () => {
    const res = mockRes();
    await getUserAuditLog(req(VIEWER, { id: 'viewer' }), res);
    expect(prismaMock.nodeAuditLog.findMany.mock.calls[0][0].where.nodeId).toEqual({ not: null });
  });

  it('gives an ADMIN another user\'s system rows (tenant-scoped) and node rows, limit clamped to 100', async () => {
    const res = mockRes();
    await getUserAuditLog(req(ADMIN, { id: 'target' }, { limit: '100000' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.entries).toEqual([{ id: 'a1' }]);
    const sys = prismaMock.auditLog.findMany.mock.calls[0][0];
    expect(sys.where).toEqual({ userId: 'target', groupId: 'g1' });
    expect(sys.take).toBe(100);
    const node = prismaMock.nodeAuditLog.findMany.mock.calls[0][0];
    expect(node.take).toBe(100);
    expect(node.where.node).toBeUndefined();
    expect(node.where.nodeId).toBeUndefined();
  });

  it('answers 404 for a user outside the tenant, even to an ADMIN', async () => {
    prismaMock.user.findFirst.mockResolvedValue(null);
    const res = mockRes();
    await getUserAuditLog(req(ADMIN, { id: 'elsewhere' }), res);
    expect(res.statusCode).toBe(404);
  });
});

describe('GET /api/users/:id/activity', () => {
  it('filters nodes and audit rows by readable domains and the private floor for a restricted caller', async () => {
    readableMock.mockResolvedValue(['RISK', 'ORG']);
    exclusionMock.mockResolvedValue(['personal-1', 'personal-2']);
    const res = mockRes();
    await getUserActivity(req(VIEWER, { id: 'target' }), res);
    expect(res.statusCode).toBe(200);
    for (const call of prismaMock.node.findMany.mock.calls) {
      expect(call[0].where).toMatchObject({
        domainCode: { in: ['RISK', 'ORG'] },
        id: { notIn: ['personal-1', 'personal-2'] },
      });
    }
    expect(prismaMock.node.findMany).toHaveBeenCalledTimes(2);
    const audit = prismaMock.nodeAuditLog.findMany.mock.calls[0][0].where;
    expect(audit.node).toEqual({ groupId: 'g1' });
    expect(audit.AND).toEqual([{ node: { domainCode: { in: ['RISK', 'ORG'] } }, nodeId: { not: null, notIn: ['personal-1', 'personal-2'] } }]);
  });

  it('adds no domain or floor clause for an unrestricted ADMIN', async () => {
    const res = mockRes();
    await getUserActivity(req(ADMIN, { id: 'target' }), res);
    for (const call of prismaMock.node.findMany.mock.calls) {
      expect(call[0].where.domainCode).toBeUndefined();
      expect(call[0].where.id).toBeUndefined();
    }
    expect(prismaMock.nodeAuditLog.findMany.mock.calls[0][0].where.AND).toEqual([{}]);
  });
});

describe('GET /api/users/:id', () => {
  it('strips the HR block for another non-ADMIN user', async () => {
    const res = mockRes();
    await getUser(req(VIEWER, { id: 'target' }), res);
    expect(res.statusCode).toBe(200);
    for (const f of HR) expect(res.body.user).not.toHaveProperty(f);
    // The roster fields stay, as on GET /api/users.
    expect(res.body.user).toMatchObject({ id: 'target', email: 't@example.test', phone: '000', department: { id: 'dept-1', name: 'Dept' } });
  });

  it('returns the HR block to the user themself', async () => {
    prismaMock.user.findFirst.mockResolvedValue({ ...FULL_USER, id: 'viewer' });
    const res = mockRes();
    await getUser(req(VIEWER, { id: 'viewer' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.user).toMatchObject({ terminationReason: 'reason', emergencyContactPhone: '111', maxClearanceTier: 'HIGH' });
  });

  it('returns the HR block to an ADMIN', async () => {
    const res = mockRes();
    await getUser(req(ADMIN, { id: 'target' }), res);
    expect(res.body.user).toMatchObject({ terminationReason: 'reason', leaveType: 'SICK', emergencyContactName: 'E' });
  });

  it('answers 404 to a non-ADMIN for a Personal-cell member the roster hides', async () => {
    exclusionMock.mockResolvedValue(['dept-1']);
    const res = mockRes();
    await getUser(req(VIEWER, { id: 'target' }), res);
    expect(res.statusCode).toBe(404);
    expect(prismaMock.node.findUnique).not.toHaveBeenCalled();
  });
});

describe('GET /api/nodes/audit/recent', () => {
  it('filters by readable domains and the private floor, and clamps the limit', async () => {
    readableMock.mockResolvedValue(['RISK']);
    exclusionMock.mockResolvedValue(['personal-1']);
    const res = mockRes();
    await recentActivityHandler(req(VIEWER, {}, { limit: '999999' }), res);
    expect(res.statusCode).toBe(200);
    const call = prismaMock.nodeAuditLog.findMany.mock.calls[0][0];
    expect(call.where).toEqual({
      groupId: 'g1',
      node: { domainCode: { in: ['RISK'] } },
      nodeId: { not: null, notIn: ['personal-1'] },
    });
    expect(call.take).toBe(100);
  });

  it('a caller who may read nothing gets an empty domain set, not the whole feed', async () => {
    readableMock.mockResolvedValue([]);
    const res = mockRes();
    await recentActivityHandler(req(VIEWER), res);
    expect(prismaMock.nodeAuditLog.findMany.mock.calls[0][0].where.node).toEqual({ domainCode: { in: [] } });
  });

  it('keeps deleted-node rows for an unrestricted ADMIN and uses the default limit', async () => {
    const res = mockRes();
    await recentActivityHandler(req(ADMIN, {}, { limit: 'garbage' }), res);
    const call = prismaMock.nodeAuditLog.findMany.mock.calls[0][0];
    expect(call.where).toEqual({ groupId: 'g1' });
    expect(call.take).toBe(10);
  });
});

describe('the Personal-cell member wall holds for an ADMIN acting through an agent', () => {
  // The real privateFloorExclusion admits a human-direct ADMIN ([]) and walls an ADMIN acting through
  // an agent without the PERSONAL floor (the Personal subtree). The mock states each answer directly.
  const AGENT_ADMIN_REQ = () => ({ ...req(ADMIN, { id: 'target' }), headers: { 'x-acting-agent-id': 'some-agent' } });

  it('GET /users/:id: an agent-acting ADMIN gets 404 for a Personal-cell member, and no HR block', async () => {
    exclusionMock.mockResolvedValue(['dept-1']);
    const res = mockRes();
    await getUser(AGENT_ADMIN_REQ(), res);
    expect(res.statusCode).toBe(404);
    expect(prismaMock.node.findUnique).not.toHaveBeenCalled();
  });

  it('GET /users/:id: a human-direct ADMIN still reads the member with the HR block', async () => {
    exclusionMock.mockResolvedValue([]);
    const res = mockRes();
    await getUser(req(ADMIN, { id: 'target' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.user).toMatchObject({ terminationReason: 'reason' });
  });

  it('GET /users/:id: a Personal-cell member reads their own record', async () => {
    exclusionMock.mockResolvedValue(['dept-1']);
    prismaMock.user.findFirst.mockResolvedValue({ ...FULL_USER, id: 'viewer' });
    const res = mockRes();
    await getUser(req(VIEWER, { id: 'viewer' }), res);
    expect(res.statusCode).toBe(200);
  });

  it('GET /users/:id/activity: 404 for a hidden member, before any node or audit read', async () => {
    exclusionMock.mockResolvedValue(['dept-1']);
    const res = mockRes();
    await getUserActivity({ ...req(ADMIN, { id: 'target' }), headers: { 'x-acting-agent-id': 'some-agent' } }, res);
    expect(res.statusCode).toBe(404);
    expect(prismaMock.node.findMany).not.toHaveBeenCalled();
    expect(prismaMock.nodeAuditLog.findMany).not.toHaveBeenCalled();
  });

  it('GET /users/:id/activity: the member themself gets their panel', async () => {
    exclusionMock.mockResolvedValue(['dept-1']);
    const res = mockRes();
    await getUserActivity(req({ ...VIEWER, userId: 'target' }, { id: 'target' }), res);
    expect(res.statusCode).toBe(200);
    expect(prismaMock.user.findFirst).not.toHaveBeenCalled();
  });
});

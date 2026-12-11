/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The users and nodes a user write names are this tenant's (refuseForeignRefs): a manager, a replacement
 * person on termination, and the nodes a termination reassigns. A foreign id is a 400, before any write.
 * Also: moving people between departments is a human act like every other bulk user route.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const { userCount, nodeCount, userFindMany, auditFindMany, nodeAuditFindMany, transaction } = vi.hoisted(() => ({
  userCount: vi.fn(), nodeCount: vi.fn(), userFindMany: vi.fn(), auditFindMany: vi.fn(), nodeAuditFindMany: vi.fn(), transaction: vi.fn(),
}));
vi.mock('../../lib/prismaFactory', () => ({
  createPrismaClient: () => ({
    user: { count: userCount, findMany: userFindMany }, node: { count: nodeCount },
    auditLog: { findMany: auditFindMany }, nodeAuditLog: { findMany: nodeAuditFindMany }, $transaction: transaction,
  }),
}));
vi.mock('../../services/authorityService', () => ({ refuseOwnerAct: async () => false, ownerConstraintRefusal: () => false }));

import { refuseForeignRefs } from '../../routes/users/shared';
import { bulkPermanentDelete } from '../../routes/users/bulk';

function mockRes() {
  const res: any = { statusCode: 200 };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  return res;
}

beforeEach(() => { vi.clearAllMocks(); });

describe('refuseForeignRefs', () => {
  it('refuses a user id that is not in the tenant', async () => {
    userCount.mockResolvedValue(0);
    const res = mockRes();
    expect(await refuseForeignRefs(res, 'g1', { userIds: ['foreign'] })).toBe(true);
    expect(res.statusCode).toBe(400);
    expect(userCount).toHaveBeenCalledWith({ where: { id: { in: ['foreign'] }, groupId: 'g1' } });
  });
  it('refuses a node id that is not in the tenant', async () => {
    userCount.mockResolvedValue(1);
    nodeCount.mockResolvedValue(1);
    const res = mockRes();
    expect(await refuseForeignRefs(res, 'g1', { userIds: ['u'], nodeIds: ['n1', 'n2'] })).toBe(true);
    expect(res.statusCode).toBe(400);
  });
  it('passes tenant ids, and ignores null or empty (a clear)', async () => {
    userCount.mockResolvedValue(1);
    nodeCount.mockResolvedValue(1);
    const res = mockRes();
    expect(await refuseForeignRefs(res, 'g1', { userIds: ['u', 'u', null, ''], nodeIds: ['n1'] })).toBe(false);
    expect(await refuseForeignRefs(res, 'g1', { userIds: [undefined] })).toBe(false);
    expect(res.statusCode).toBe(200);
  });
});

describe('permanent delete keeps every account the audit trail names', () => {
  const req = (userIds: string[]) => ({ user: { userId: 'admin', groupId: 'g1', role: 'ADMIN' }, body: { userIds, confirmation: 'DELETE' }, headers: {} }) as any;
  beforeEach(() => {
    userFindMany.mockResolvedValue([{ id: 'u1' }, { id: 'u2' }]);
    auditFindMany.mockResolvedValue([]);
    nodeAuditFindMany.mockResolvedValue([]);
    transaction.mockResolvedValue({ count: 2 });
  });
  it('refuses with 409 when an account is the actor of a system audit row, and deletes nothing', async () => {
    auditFindMany.mockResolvedValue([{ userId: 'u1' }]);
    const res = mockRes();
    await bulkPermanentDelete(req(['u1', 'u2']), res);
    expect(res.statusCode).toBe(409);
    expect(res.body.reason).toBe('IN_AUDIT_TRAIL');
    expect(res.body.userIds).toEqual(['u1']);
    expect(res.body.error).toMatch(/audit trail/);
    expect(res.body.error).toMatch(/Deactivate/);
    expect(transaction).not.toHaveBeenCalled();
  });
  it('refuses when an account is the actor or the accountable human of a node audit row', async () => {
    nodeAuditFindMany.mockImplementation(async (q: any) => (q.where.onBehalfOfUserId ? [{ onBehalfOfUserId: 'u2' }] : [{ userId: 'u1' }]));
    const res = mockRes();
    await bulkPermanentDelete(req(['u1', 'u2']), res);
    expect(res.statusCode).toBe(409);
    expect(res.body.userIds).toEqual(['u1', 'u2']);
    expect(transaction).not.toHaveBeenCalled();
  });
  it('checks only the accounts of this tenant that the call would delete', async () => {
    userFindMany.mockResolvedValue([{ id: 'u1' }]);
    const res = mockRes();
    await bulkPermanentDelete(req(['u1', 'foreign']), res);
    expect(auditFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: { in: ['u1'] } } }));
  });
  it('still deletes an account with no audit rows', async () => {
    const res = mockRes();
    await bulkPermanentDelete(req(['u1', 'u2']), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true, deleted: 2 });
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});

describe('the user routes use it, and bulk-reassign is human-only', () => {
  const src = (p: string) => readFileSync(join(__dirname, '../../routes', p), 'utf8');
  it('create and update check managerId; terminate checks the replacement people and nodes', () => {
    expect(src('users/crud.ts').match(/refuseForeignRefs\(res, groupId!?, \{ userIds: \[managerId\] \}\)/g)?.length).toBe(2);
    expect(src('users/termination.ts')).toMatch(/refuseForeignRefs\(res, groupId!, \{ userIds: named\.map/);
  });
  it('POST /users/bulk-reassign carries humanOnly', () => {
    expect(src('users.ts')).toMatch(/'\/bulk-reassign', requireScope\('users:write'\), humanOnly\('GRANT_OR_SEAT'\)/);
  });
  it('the tenant audit listing and its count use the node audit read filter', () => {
    const s = src('users/listings.ts');
    expect(s).toMatch(/AND: \[where, await nodeAuditReadWhere\(req, groupId\)\]/);
    expect(s).toMatch(/nodeAuditLog\.count\(\{ where: scoped \}\)/);
  });
  it('the permanent delete removes permissions only of users in this tenant', () => {
    expect(src('users/bulk.ts')).toMatch(/userDomainPermission\.deleteMany\(\{\s*where: \{ userId: \{ in: ownIds \} \}/);
  });
});

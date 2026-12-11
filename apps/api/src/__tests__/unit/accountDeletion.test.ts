/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * accountDeletion.test.ts: what a member who deletes the account is told is what happens. The account is deactivated
 * (so the member cannot sign in to cancel), the message says an administrator can reactivate it and promises no
 * deletion and no date, because no job deletes accounts automatically (the API starts none), and every administrator
 * reactivation clears a date an earlier version may have recorded. Mocked database: nothing is written.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const h = vi.hoisted(() => ({
  updates: [] as any[],
  updateMany: [] as any[],
}));
vi.mock('../../lib/prisma', () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async () => ({ id: 'u1', passwordHash: 'hash', isActive: true })),
      update: vi.fn(async (a: any) => { h.updates.push(a); return {}; }),
    },
  };
  return { prisma, default: prisma };
});
vi.mock('../../utils/password', () => ({ comparePassword: vi.fn(async () => true), hashPassword: vi.fn(), validatePasswordStrength: vi.fn() }));
vi.mock('../../services/auth/tokenService', () => ({ logoutAll: vi.fn(async () => undefined) }));
vi.mock('../../routes/users/shared', () => ({
  prisma: { user: { updateMany: vi.fn(async (a: any) => { h.updateMany.push(a); return { count: 1 }; }) } },
  getAuthInfo: () => ({ groupId: 'g1', userId: 'admin', role: 'ADMIN' }),
  refuseForeignRefs: vi.fn(async () => false),
}));
vi.mock('../../services/auditService', () => ({ createSystemAuditLog: vi.fn(async () => undefined), createNodeAuditLog: vi.fn(async () => undefined), extractAuditContext: () => ({}) }));
vi.mock('../../services/domainEvents', () => ({ dispatchEvent: vi.fn() }));
vi.mock('../../services/userProvisioningService', () => ({ provisionDefaultDomainPermissions: vi.fn() }));
vi.mock('../../services/authorityService', () => ({ refuseOwnerAct: vi.fn(async () => false), ownerConstraintRefusal: vi.fn(() => false), touchesStanding: vi.fn(() => false) }));

import { requestAccountDeletion } from '../../services/auth/accountService';
import { reactivateUser } from '../../routes/users/crud';

const SRC = path.join(__dirname, '../../..', 'src');
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: any) => { r.body = b; return r; }; return r; };

beforeEach(() => { h.updates.length = 0; h.updateMany.length = 0; });

describe('account deletion: what the member is told', () => {
  it('deactivates the account, records and returns no deletion date, and says an administrator can reactivate it', async () => {
    const r = await requestAccountDeletion('u1', 'pw');
    expect(h.updates[0].data).toEqual({ isActive: false });
    expect(r).toEqual({ message: 'Account deactivated. An administrator can reactivate it.' });
    expect(r.message).not.toMatch(/delet|cancel|30 days|by logging in/i);
  });
  it('the response announces a deactivation, not a scheduled deletion, and no cancel route is offered', () => {
    const controller = fs.readFileSync(path.join(SRC, 'controllers', 'authController.ts'), 'utf8');
    expect(controller).toMatch(/successResponse\(res, result, 'Account deactivated'\)/);
    expect(controller).not.toMatch(/deletion scheduled/i);
    expect(fs.readFileSync(path.join(SRC, 'routes', 'auth.ts'), 'utf8')).not.toMatch(/cancel-deletion|GDPR account/);
  });
  it('the controller makes no compliance claim it does not prove', () => {
    expect(fs.readFileSync(path.join(SRC, 'controllers', 'authController.ts'), 'utf8')).not.toMatch(/GDPR compliant/);
  });
});

describe('account deletion: an administrator reactivation cancels it', () => {
  it('reactivateUser clears the scheduled deletion date', async () => {
    const r = res();
    await reactivateUser({ params: { id: 'u1' } } as any, r);
    expect(r.body).toEqual({ success: true });
    expect(h.updateMany[0].data).toEqual({ isActive: true, deletionScheduledAt: null });
  });
  it('the user update and the bulk reactivation clear it too', () => {
    const crud = fs.readFileSync(path.join(SRC, 'routes', 'users', 'crud.ts'), 'utf8');
    const bulk = fs.readFileSync(path.join(SRC, 'routes', 'users', 'bulk.ts'), 'utf8');
    expect(crud).toMatch(/\.\.\.\(isActive === true && \{ deletionScheduledAt: null \}\)/);
    expect(bulk).toMatch(/'BULK_REACTIVATE', userIds, \{ isActive: true, statusValue: 'ACTIVE', deletionScheduledAt: null \}/);
  });
});

describe('account deletion: no automatic deletion', () => {
  it('the API starts no job that deletes accounts', () => {
    const server = fs.readFileSync(path.join(SRC, 'server.ts'), 'utf8');
    const start = server.slice(server.indexOf('// Start cron jobs'), server.indexOf('for (const extension of extensions) extension.startCrons'));
    expect(start).toMatch(/startTokenCleanupCron\(\);/); // the slice is the job list
    expect(server).not.toMatch(/processScheduledDeletions|ScheduledDeletions|scheduledDeletions/);
    expect(fs.existsSync(path.join(SRC, 'cron', 'scheduledDeletions.ts'))).toBe(false);
  });
});

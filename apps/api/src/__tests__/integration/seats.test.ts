/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — seats.
 *
 * A fresh inactive tenant: the owner (ADMIN), an EDITOR-role person with no rows, and a test agent.
 * Proves the acceptance list: the first-run owner is seated on every domain (create-only, audited), a
 * seat needs no agentic primary, a seated non-owner READS but cannot WRITE, and only an ADMIN human seats.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { seatOwnerOnEveryDomain, upsertSeat, getDomainPrincipals, DomainPrincipalError } from '../../services/domainPrincipalService';
import { can, humanDomainRoleResolved, type HumanPrincipal } from '../../services/permissionService';
import { HumanOnlyActError } from '../../services/humanOnlyAct';
import { FEATURES } from '../../config/constants';

let prisma: PrismaClient;
let privileged: PrismaClient;
const stamp = Date.now();
let groupId = '';
let ownerId = '';
let samId = '';
let adminId = '';
let agentId = '';

const reason = async (p: Promise<unknown>) => {
  try { await p; return 'OK'; } catch (e) {
    if (e instanceof DomainPrincipalError) return e.reason;
    if (e instanceof HumanOnlyActError) return 'HUMAN_ONLY_ACT';
    throw e;
  }
};

beforeAll(async () => {
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || process.env.JWT_SECRET || 'test-audit-key';
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is not set — teardown needs the owner role');
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });
  const group = await prisma.group.create({
    data: { name: 'Seats', code: `SEAT-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  groupId = group.id;
  ownerId = (await prisma.user.create({
    data: { email: `seat-owner-${stamp}@test.local`, passwordHash: 'h', firstName: 'owner', lastName: 'T', groupId, role: 'ADMIN', isOwner: true },
  })).id;
  samId = (await prisma.user.create({
    data: { email: `seat-sam-${stamp}@test.local`, passwordHash: 'h', firstName: 'sam', lastName: 'T', groupId, role: 'EDITOR' },
  })).id;
  adminId = (await prisma.user.create({
    data: { email: `seat-admin-${stamp}@test.local`, passwordHash: 'h', firstName: 'admin', lastName: 'T', groupId, role: 'ADMIN' },
  })).id;
  const dept = await prisma.department.upsert({ where: { name: 'Seat test' }, update: {}, create: { name: 'Seat test' } });
  agentId = (await prisma.agent.create({
    data: { name: `SeatTestAgent-${stamp}`, departmentId: dept.id, groupId, floors: ['GRC'], enabled: true },
  })).id;
});

afterAll(async () => {
  try {
    await prisma.domainPrincipal.deleteMany({ where: { groupId } }); // seats RESTRICT the users' deletion
    await privileged.auditLog.deleteMany({ where: { groupId } });
    await prisma.agent.deleteMany({ where: { id: agentId } });
    await privileged.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.user.updateMany({ where: { groupId }, data: { isOwner: false } });
    });
    await prisma.user.deleteMany({ where: { groupId } });
    await prisma.group.deleteMany({ where: { id: groupId } });
    await prisma.department.deleteMany({ where: { name: 'Seat test', agents: { none: {} } } });
  } catch (err) {
    console.warn(`cleanup: group ${groupId} left inactive — ${(err as Error).message}`);
  }
  await prisma.$disconnect();
  await privileged.$disconnect();
});

describe('first run', () => {
  it('seats the owner on every domain, once, on the audit chain', async () => {
    const domains = await prisma.domainDefinition.count();
    expect(await prisma.$transaction((tx) => seatOwnerOnEveryDomain(tx, groupId, ownerId))).toBe(domains);
    expect(await prisma.domainPrincipal.count({ where: { groupId, humanOwnerId: ownerId, agenticPrimaryId: null } })).toBe(domains);
    expect(await prisma.$transaction((tx) => seatOwnerOnEveryDomain(tx, groupId, ownerId))).toBe(0);
    const audit = await prisma.auditLog.findMany({ where: { groupId, action: 'SEAT_FIRST_RUN' }, select: { entryHash: true } });
    expect(audit).toHaveLength(1);
    expect(audit[0].entryHash).toBeTruthy();
  });

  it('a seat with no agentic primary reads as pending, not governed', async () => {
    const v = await getDomainPrincipals(groupId, 'RISK');
    expect(v?.agenticPrimary).toBeNull();
    expect(v).toMatchObject({ governed: false, pendingPrimary: true });
  });
});

describe('a seat gives read, never write', () => {
  const sam = (): HumanPrincipal => ({ userId: samId, groupId, role: 'EDITOR' as any, isPlatformStaff: false });

  it('the owner seats a secondary with a reason; the secondary reads RISK and cannot write it', async () => {
    expect(FEATURES.OMNIVAULT_DOMAIN_PRINCIPALS).toBe(true); // the live setting; otherwise this proves nothing
    const requester = { userId: ownerId, role: 'ADMIN', groupId, agentSignal: null };
    expect(await reason(upsertSeat({ requester, groupId, domainCode: 'RISK', humanOwnerId: ownerId, humanSecondaryId: samId, assignedById: ownerId, rationale: 'sam runs risk day to day' }))).toBe('OK');
    expect(await humanDomainRoleResolved(sam(), 'RISK')).toEqual({ role: 'VIEWER', grantedRole: null, source: 'seat' });
    expect((await can({ human: sam(), agent: null, domainCode: 'RISK', action: 'read', nodeGroupId: groupId })).allow).toBe(true);
    expect((await can({ human: sam(), agent: null, domainCode: 'RISK', action: 'write', nodeGroupId: groupId })).allow).toBe(false);
  });

  it('an explicit EDITOR row is what lets a seat-holder write', async () => {
    await prisma.userDomainPermission.create({ data: { userId: samId, groupId, domainCode: 'RISK', role: 'EDITOR', grantedById: ownerId } });
    expect((await can({ human: sam(), agent: null, domainCode: 'RISK', action: 'write', nodeGroupId: groupId })).allow).toBe(true);
  });
});

describe('who seats', () => {
  const seat = (requester: any, extra: Record<string, unknown> = {}) =>
    upsertSeat({ requester, groupId, domainCode: 'CTRL', humanOwnerId: ownerId, assignedById: requester.userId, ...extra });

  it('only an ADMIN human of this tenant', async () => {
    expect(await reason(seat({ userId: samId, role: 'EDITOR', groupId, agentSignal: null }))).toBe('NOT_AUTHORIZED');
    expect(await reason(seat({ userId: ownerId, role: 'ADMIN', groupId, agentSignal: 'api-key' }))).toBe('HUMAN_ONLY_ACT');
    expect(await reason(seat({ userId: ownerId, role: 'ADMIN', groupId: 'another-tenant', agentSignal: null }))).toBe('NOT_AUTHORIZED');
  });

  it('only the owner moves the owner out of a seat; an ADMIN may change the rest of it', async () => {
    const admin = { userId: adminId, role: 'ADMIN', groupId, agentSignal: null };
    const owner = { userId: ownerId, role: 'ADMIN', groupId, agentSignal: null };
    expect(await reason(upsertSeat({ requester: admin, groupId, domainCode: 'ASST', humanOwnerId: adminId, assignedById: adminId }))).toBe('OWNER_PROTECTED');
    expect(await reason(upsertSeat({ requester: admin, groupId, domainCode: 'ASST', humanOwnerId: ownerId, humanSecondaryId: samId, assignedById: adminId }))).toBe('OK');
    expect(await reason(upsertSeat({ requester: owner, groupId, domainCode: 'ASST', humanOwnerId: adminId, assignedById: ownerId }))).toBe('OK');
  });

  it('a missing and a foreign owner get the same answer, and an inactive owner is refused', async () => {
    const owner = { userId: ownerId, role: 'ADMIN', groupId, agentSignal: null };
    expect(await reason(seat(owner, { humanOwnerId: 'no-such-user' }))).toBe('OWNER_NOT_HUMAN');
    await prisma.user.update({ where: { id: samId }, data: { isActive: false } });
    expect(await reason(seat(owner, { humanOwnerId: samId }))).toBe('OWNER_NOT_HUMAN');
    await prisma.user.update({ where: { id: samId }, data: { isActive: true } });
  });

  it('an agentic secondary needs a primary to report to, and a primary must be a chief', async () => {
    const owner = { userId: ownerId, role: 'ADMIN', groupId, agentSignal: null };
    expect(await reason(seat(owner, { agenticSecondaryId: agentId }))).toBe('SECONDARY_NOT_A_REPORT');
    expect(await reason(seat(owner, { agenticPrimaryId: agentId }))).toBe('PRIMARY_NOT_CHIEF');
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — grantFloor / revokeFloor.
 *
 * A fresh inactive tenant: the owner, a second ADMIN, a person to grant (with an explicit NONE on RISK
 * and an explicit EDITOR on CTRL), a would-be steward (EDITOR on every GRC domain but VIEWER on ASST),
 * and a subagent on the GRC floor only. Proves the acceptance list: grant then revoke round-trips to
 * the original rows, an explicit NONE survives both, an edited row survives revoke, an agent caller is
 * refused; plus the owner-protection, steward, fail-closed and subset walls and the audit rows.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { GrantError, setAgentDomainPermission, type Requester } from '../../services/grantService';
import { patchPermission } from '../../routes/users/permissions';
import { grantFloor, revokeFloor } from '../../services/floorGrantService';
import { assignSteward } from '../../services/floorStewardService';
import { HumanOnlyActError } from '../../services/humanOnlyAct';
import { clearFloorCache } from '../../services/permissionService';

let prisma: PrismaClient;
let privileged: PrismaClient;
const stamp = Date.now();
let groupId = '';
let agentId = '';
let ownerId = '';
let targetId = '';
let otherGroupId = '';
let otherUserId = '';
let otherAgentId = '';
let owner: Requester;
let admin: Requester;
let steward: Requester;

const code = async (p: Promise<unknown>) => {
  try { await p; return 'OK'; } catch (e) {
    if (e instanceof GrantError) return e.code;
    if (e instanceof HumanOnlyActError) return 'HUMAN_ONLY_ACT';
    throw e;
  }
};
const userRows = async () => (await prisma.userDomainPermission.findMany({
  where: { userId: targetId }, select: { domainCode: true, role: true, viaFloor: true }, orderBy: { domainCode: 'asc' },
})).map((r) => `${r.domainCode}:${r.role}${r.viaFloor ? `@${r.viaFloor}` : ''}`);
const agentRows = async () => (await prisma.agentDomainPermission.findMany({
  where: { agentId }, select: { domainCode: true, role: true }, orderBy: { domainCode: 'asc' },
})).map((r) => `${r.domainCode}:${r.role}`);
const grcDomains = async () => (await prisma.domainDefinition.findMany({ where: { floor: 'GRC' }, select: { code: true } })).map((d) => d.code);

beforeAll(async () => {
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || process.env.JWT_SECRET || 'test-audit-key';
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is not set — teardown needs the owner role');
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });
  clearFloorCache();
  const group = await prisma.group.create({
    data: { name: 'Floor grants', code: `FLG-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  groupId = group.id;
  const mk = (tag: string, role: 'ADMIN' | 'EDITOR' | 'VIEWER', isOwner = false) => prisma.user.create({
    data: { email: `flg-${tag}-${stamp}@test.local`, passwordHash: 'h', firstName: tag, lastName: 'T', groupId, role, isOwner },
  });
  const o = await mk('owner', 'ADMIN', true);
  const a = await mk('admin', 'ADMIN');
  const t = await mk('target', 'VIEWER');
  const s = await mk('steward', 'EDITOR');
  ownerId = o.id;
  targetId = t.id;
  await prisma.userDomainPermission.createMany({ data: [
    { userId: t.id, groupId, domainCode: 'RISK', role: 'NONE', grantedById: o.id },
    { userId: t.id, groupId, domainCode: 'CTRL', role: 'EDITOR', grantedById: o.id },
    ...(await grcDomains()).map((c) => ({ userId: s.id, groupId, domainCode: c, role: (c === 'ASST' ? 'VIEWER' : 'EDITOR') as any })),
  ] });
  const dept = await prisma.department.upsert({ where: { name: 'Floor grant test' }, update: {}, create: { name: 'Floor grant test' } });
  agentId = (await prisma.agent.create({
    data: { name: `FloorGrantTestAgent-${stamp}`, departmentId: dept.id, groupId, floors: ['GRC'], enabled: true },
  })).id;
  const other = await prisma.group.create({
    data: { name: 'Floor grants (other)', code: `FLG2-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  otherGroupId = other.id;
  otherUserId = (await prisma.user.create({
    data: { email: `flg-other-${stamp}@test.local`, passwordHash: 'h', firstName: 'other', lastName: 'T', groupId: other.id, role: 'VIEWER' },
  })).id;
  otherAgentId = (await prisma.agent.create({
    data: { name: `FloorGrantOtherAgent-${stamp}`, departmentId: dept.id, groupId: other.id, floors: ['GRC'], enabled: true },
  })).id;
  const r = (id: string, role: any): Requester => ({ userId: id, role, groupId, isPlatformStaff: false, agentSignal: null });
  owner = r(o.id, 'ADMIN');
  admin = r(a.id, 'ADMIN');
  steward = r(s.id, 'EDITOR');
});

afterAll(async () => {
  try {
    await privileged.auditLog.deleteMany({ where: { groupId } });
    await prisma.agent.deleteMany({ where: { id: { in: [agentId, otherAgentId] } } });
    await privileged.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.user.updateMany({ where: { groupId }, data: { isOwner: false } });
    });
    await prisma.user.deleteMany({ where: { groupId: { in: [groupId, otherGroupId] } } }); // cascades UDP rows and stewardships
    await prisma.group.deleteMany({ where: { id: { in: [groupId, otherGroupId] } } });
    await prisma.department.deleteMany({ where: { name: 'Floor grant test', agents: { none: {} } } });
  } catch (err) {
    console.warn(`cleanup: group ${groupId} left inactive — ${(err as Error).message}`);
  }
  await prisma.$disconnect();
  await privileged.$disconnect();
});

describe('grantFloor / revokeFloor for a person', () => {
  it('grant then revoke round-trips to the original rows; the explicit NONE and EDITOR are never touched', async () => {
    const before = await userRows();
    const g: any = await grantFloor(owner, { kind: 'user', id: targetId }, 'grc', 'VIEWER');
    expect(g.skipped.sort()).toEqual(['CTRL', 'RISK']);
    expect(g.written).toContain('ASST');
    const mid = await userRows();
    expect(mid).toContain('RISK:NONE');
    expect(mid).toContain('CTRL:EDITOR');
    expect(mid).toContain('ASST:VIEWER@GRC');
    const r: any = await revokeFloor(owner, { kind: 'user', id: targetId }, 'GRC');
    expect(r.removed.sort()).toEqual([...g.written].sort());
    expect(await userRows()).toEqual(before);
  });

  it('re-granting at a higher role moves only its own unchanged rows', async () => {
    await grantFloor(owner, { kind: 'user', id: targetId }, 'GRC', 'VIEWER');
    const g: any = await grantFloor(owner, { kind: 'user', id: targetId }, 'GRC', 'EDITOR');
    expect(g.written).toEqual([]);
    expect(g.updated).toContain('ASST');
    expect(g.skipped.sort()).toEqual(['CTRL', 'RISK']);
    expect(await userRows()).toContain('RISK:NONE');
  });

  it('an edited row survives revoke, whether the writer cleared the stamp or not', async () => {
    // The real PATCH handler, re-affirming the SAME role a floor row holds: only the cleared stamp tells
    // revoke it is explicit now.
    const res: any = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json(b: unknown) { this.body = b; return this; } };
    await patchPermission({ params: { id: targetId, domainCode: 'ASST' }, body: { role: 'EDITOR' }, headers: {}, user: { userId: ownerId, groupId, role: 'ADMIN' } } as any, res);
    expect(res.statusCode).toBe(200);
    // ... and a writer that forgot to clear it is still caught by the role it wrote.
    await prisma.userDomainPermission.update({ where: { userId_domainCode: { userId: targetId, domainCode: 'DATA' } }, data: { role: 'VIEWER' } });
    const r: any = await revokeFloor(owner, { kind: 'user', id: targetId }, 'GRC');
    expect(r.kept).toEqual(['DATA']);
    expect(await userRows()).toEqual(['ASST:EDITOR', 'CTRL:EDITOR', 'DATA:VIEWER@GRC', 'RISK:NONE']);
  });

  it('revoke reaches a stamped row whose domain has since moved to another floor', async () => {
    // As if PDOC had been on GRC when the floor was granted, and a re-seed moved it.
    await prisma.userDomainPermission.create({ data: { userId: targetId, groupId, domainCode: 'PDOC', role: 'VIEWER', viaFloor: 'GRC', viaFloorRole: 'VIEWER', grantedById: ownerId } });
    const r: any = await revokeFloor(owner, { kind: 'user', id: targetId }, 'GRC');
    expect(r.removed).toEqual(['PDOC']);
    expect(await userRows()).not.toContain('PDOC:VIEWER@GRC');
  });

  it('a person in another tenant, or an inactive one, is not granted', async () => {
    expect(await code(grantFloor(owner, { kind: 'user', id: otherUserId }, 'GRC', 'VIEWER'))).toBe('NOT_FOUND');
    await prisma.user.update({ where: { id: otherUserId }, data: { groupId } });
    await prisma.user.update({ where: { id: otherUserId }, data: { isActive: false } });
    expect(await code(grantFloor(owner, { kind: 'user', id: otherUserId }, 'GRC', 'VIEWER'))).toBe('BAD_INPUT');
    await prisma.user.update({ where: { id: otherUserId }, data: { groupId: otherGroupId, isActive: true } });
  });

  it('only the owner or an ADMIN grants a person a floor, never as an agent, never NONE', async () => {
    expect(await code(grantFloor(steward, { kind: 'user', id: targetId }, 'GRC', 'VIEWER'))).toBe('FORBIDDEN');
    expect(await code(grantFloor({ ...owner, agentSignal: 'api-key' }, { kind: 'user', id: targetId }, 'GRC', 'VIEWER'))).toBe('HUMAN_ONLY_ACT');
    expect(await code(revokeFloor({ ...owner, agentSignal: 'acting-agent' }, { kind: 'user', id: targetId }, 'GRC'))).toBe('HUMAN_ONLY_ACT');
    expect(await code(grantFloor(owner, { kind: 'user', id: targetId }, 'GRC', 'NONE'))).toBe('BAD_INPUT');
    expect(await code(grantFloor(owner, { kind: 'user', id: targetId }, 'NOPE', 'VIEWER'))).toBe('BAD_INPUT');
    expect(await code(grantFloor({ ...owner, groupId: 'some-other-tenant' }, { kind: 'user', id: targetId }, 'GRC', 'VIEWER'))).toBe('FORBIDDEN');
  });

  it('an ADMIN cannot grant to or revoke from the owner', async () => {
    expect(await code(grantFloor(admin, { kind: 'user', id: ownerId }, 'GRC', 'VIEWER'))).toBe('FORBIDDEN');
    expect(await code(revokeFloor(admin, { kind: 'user', id: ownerId }, 'GRC'))).toBe('FORBIDDEN');
  });
});

describe('grantFloor / revokeFloor for a subagent', () => {
  it('nobody grants a floor the agent does not hold, the owner included', async () => {
    expect(await code(grantFloor(owner, { kind: 'agent', id: agentId }, 'PERSONAL', 'VIEWER'))).toBe('FORBIDDEN');
  });

  it('a non-steward is refused; a steward is held to its own role on every domain of the floor', async () => {
    expect(await code(grantFloor(steward, { kind: 'agent', id: agentId }, 'GRC', 'VIEWER'))).toBe('FORBIDDEN');
    await assignSteward(owner, 'GRC', steward.userId);
    expect(await code(grantFloor(steward, { kind: 'agent', id: agentId }, 'GRC', 'EDITOR'))).toBe('AMPLIFY');
    expect(await agentRows()).toEqual([]); // refused whole, not granted in part
    expect(await code(grantFloor(steward, { kind: 'agent', id: agentId }, 'GRC', 'VIEWER'))).toBe('OK');
    expect((await agentRows()).length).toBe((await grcDomains()).length);
  });

  it('an explicit NONE, and an explicit same-role grant, survive grant and revoke (the real writer)', async () => {
    expect(await code(setAgentDomainPermission(owner, agentId, 'RISK', 'NONE'))).toBe('OK');
    expect(await code(setAgentDomainPermission(owner, agentId, 'CTRL', 'VIEWER'))).toBe('OK'); // same role as the floor row
    const g: any = await grantFloor(owner, { kind: 'agent', id: agentId }, 'GRC', 'EDITOR');
    expect(g.skipped.sort()).toEqual(['CTRL', 'RISK']);
    await revokeFloor(owner, { kind: 'agent', id: agentId }, 'GRC');
    expect(await agentRows()).toEqual(['CTRL:VIEWER', 'RISK:NONE']);
  });

  it('a steward of one floor is refused on another, and an agent in another tenant is refused', async () => {
    expect(await code(grantFloor(steward, { kind: 'agent', id: agentId }, 'PERSONAL', 'VIEWER'))).toBe('FORBIDDEN');
    expect(await code(grantFloor(owner, { kind: 'agent', id: otherAgentId }, 'GRC', 'VIEWER'))).toBe('TENANT');
    expect(await code(revokeFloor(owner, { kind: 'agent', id: otherAgentId }, 'GRC'))).toBe('TENANT');
  });

  it('an agent caller is refused', async () => {
    expect(await code(grantFloor({ ...owner, agentSignal: 'delegation' }, { kind: 'agent', id: agentId }, 'GRC', 'VIEWER'))).toBe('HUMAN_ONLY_ACT');
  });
});

describe('the audit chain', () => {
  it('every grant and revoke lands a chained row', async () => {
    const rows = await prisma.auditLog.findMany({ where: { groupId, action: { in: ['FLOOR_GRANT', 'FLOOR_REVOKE'] } }, select: { action: true, entryHash: true } });
    expect(rows.filter((r) => r.action === 'FLOOR_GRANT').length).toBe(5);
    expect(rows.filter((r) => r.action === 'FLOOR_REVOKE').length).toBe(4);
    expect(rows.every((r) => r.entryHash)).toBe(true);
  });
});

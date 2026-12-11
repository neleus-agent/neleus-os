/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — floor stewards and who may set a subagent's grant.
 *
 * A fresh inactive tenant: the owner (ADMIN), a would-be steward (EDITOR on RISK, VIEWER on CTRL), a
 * plain VIEWER, and a subagent on the GRC floor only. Catalogue floors: RISK and CTRL are GRC, PDOC is
 * PERSONAL. Proves an ordinary user never edits agent grants, a steward edits only on its own floor and
 * never above its own role, nobody grants on a floor the agent does not hold, and every refusal fails
 * closed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { setAgentDomainPermission, GrantError, type Requester } from '../../services/grantService';
import { assignSteward, revokeSteward } from '../../services/floorStewardService';
import { HumanOnlyActError } from '../../services/humanOnlyAct';
import { clearFloorCache } from '../../services/permissionService';

let prisma: PrismaClient;
let privileged: PrismaClient;
const stamp = Date.now();
let groupId = '';
let agentId = '';
let owner: Requester;
let steward: Requester;
let viewer: Requester;

const code = async (p: Promise<unknown>) => {
  try { await p; return 'OK'; } catch (e) {
    if (e instanceof GrantError) return e.code;
    if (e instanceof HumanOnlyActError) return 'HUMAN_ONLY_ACT';
    throw e;
  }
};

beforeAll(async () => {
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || process.env.JWT_SECRET || 'test-audit-key';
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is not set — teardown needs the owner role');
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });
  clearFloorCache();
  const group = await prisma.group.create({
    data: { name: 'Floor stewards', code: `STW-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  groupId = group.id;
  const mk = (tag: string, role: 'ADMIN' | 'EDITOR' | 'VIEWER', isOwner = false) => prisma.user.create({
    data: { email: `stw-${tag}-${stamp}@test.local`, passwordHash: 'h', firstName: tag, lastName: 'T', groupId, role, isOwner },
  });
  const o = await mk('owner', 'ADMIN', true);
  const s = await mk('steward', 'EDITOR');
  const v = await mk('viewer', 'VIEWER');
  await prisma.userDomainPermission.createMany({ data: [
    { userId: s.id, groupId, domainCode: 'RISK', role: 'EDITOR' },
    { userId: s.id, groupId, domainCode: 'CTRL', role: 'VIEWER' },
    { userId: v.id, groupId, domainCode: 'RISK', role: 'EDITOR' },
  ] });
  const dept = await prisma.department.upsert({ where: { name: 'Floor steward test' }, update: {}, create: { name: 'Floor steward test' } });
  agentId = (await prisma.agent.create({
    data: { name: `StewardTestAgent-${stamp}`, departmentId: dept.id, groupId, floors: ['GRC'], enabled: true },
  })).id;
  const r = (id: string, role: any): Requester => ({ userId: id, role, groupId, isPlatformStaff: false, agentSignal: null });
  owner = r(o.id, 'ADMIN');
  steward = r(s.id, 'EDITOR');
  viewer = r(v.id, 'VIEWER');
});

afterAll(async () => {
  try {
    await privileged.auditLog.deleteMany({ where: { groupId } });
    await prisma.agent.deleteMany({ where: { id: agentId } });
    // The owner flag cannot be cleared by any UPDATE (trigger, 20261021120000); teardown skips triggers
    // for this one statement on the owner connection, which the runtime role cannot do.
    await privileged.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.user.updateMany({ where: { groupId }, data: { isOwner: false } });
    });
    await prisma.user.deleteMany({ where: { groupId } }); // cascades UDP rows and stewardships
    await prisma.group.deleteMany({ where: { id: groupId } });
    await prisma.department.deleteMany({ where: { name: 'Floor steward test', agents: { none: {} } } });
  } catch (err) {
    console.warn(`cleanup: group ${groupId} left inactive — ${(err as Error).message}`);
  }
  await prisma.$disconnect();
  await privileged.$disconnect();
});

describe('who may set a subagent grant', () => {
  it('an ordinary user never can, even with EDITOR on the domain', async () => {
    expect(await code(setAgentDomainPermission(viewer, agentId, 'RISK', 'VIEWER'))).toBe('FORBIDDEN');
  });

  it('nor can a would-be steward before the stewardship exists', async () => {
    expect(await code(setAgentDomainPermission(steward, agentId, 'RISK', 'VIEWER'))).toBe('FORBIDDEN');
  });

  it('only the owner or an ADMIN assigns a steward, and not as an agent', async () => {
    expect(await code(assignSteward(viewer, 'GRC', steward.userId))).toBe('FORBIDDEN');
    expect(await code(assignSteward({ ...owner, agentSignal: 'api-key' }, 'GRC', steward.userId))).toBe('HUMAN_ONLY_ACT');
    expect(await code(assignSteward(owner, 'NOPE', steward.userId))).toBe('BAD_INPUT');
    expect(await code(assignSteward(owner, 'GRC', steward.userId))).toBe('OK');
    const row = await prisma.auditLog.findFirst({ where: { groupId, action: 'STEWARD_ASSIGN' } });
    expect(row?.entryHash).toBeTruthy();
  });

  it('a steward edits on its own floor, within its own role', async () => {
    expect(await code(setAgentDomainPermission(steward, agentId, 'RISK', 'EDITOR'))).toBe('OK');
    expect(await code(setAgentDomainPermission(steward, agentId, 'CTRL', 'EDITOR'))).toBe('AMPLIFY');
    expect(await code(setAgentDomainPermission(steward, agentId, 'CTRL', 'VIEWER'))).toBe('OK');
  });

  it('a steward is refused on another floor', async () => {
    expect(await code(setAgentDomainPermission(steward, agentId, 'PDOC', 'VIEWER'))).toBe('FORBIDDEN');
  });

  it('nobody grants on a floor the agent does not hold, the owner included', async () => {
    expect(await code(setAgentDomainPermission(owner, agentId, 'PDOC', 'VIEWER'))).toBe('FORBIDDEN');
  });

  it('fails closed on tenant and on agent context', async () => {
    expect(await code(setAgentDomainPermission({ ...owner, groupId: 'some-other-tenant' }, agentId, 'RISK', 'VIEWER'))).toBe('TENANT');
    expect(await code(setAgentDomainPermission({ ...owner, groupId: null }, agentId, 'RISK', 'VIEWER'))).toBe('TENANT');
    expect(await code(setAgentDomainPermission({ ...owner, agentSignal: 'acting-agent' }, agentId, 'RISK', 'VIEWER'))).toBe('HUMAN_ONLY_ACT');
  });

  it('a revoked steward is refused again, and the revoke is on the chain', async () => {
    expect(await code(revokeSteward(owner, 'GRC', steward.userId))).toBe('OK');
    expect(await code(setAgentDomainPermission(steward, agentId, 'RISK', 'VIEWER'))).toBe('FORBIDDEN');
    expect(await prisma.auditLog.count({ where: { groupId, action: 'STEWARD_REVOKE' } })).toBe(1);
  });
});

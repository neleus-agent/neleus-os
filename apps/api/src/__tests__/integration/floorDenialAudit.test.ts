/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — a floor grant, then a refusal outside it, then the refusal on the audit chain
 * (denials are audited).
 *
 * This joins two halves no other test joins: floorGrant.test.ts proves the grant rows and
 * canDomainPrincipals proves the decision, but neither grants a floor and then watches a write outside
 * it get refused, nor checks that the refusal is written to an audit chain. This one does both, through the
 * real write middleware (requireDomainWrite), for both principal kinds:
 *
 *   - a PERSON the owner floor-grants GRC at EDITOR: writes RISK, is refused 403 HUMAN_LOCK on a PERSONAL-floor domain;
 *   - a SUBAGENT on the GRC floor, floor-granted GRC at EDITOR, acting for the owner (an ADMIN, so Lock A
 *     is EDITOR everywhere and the agent is the only thing that can refuse): writes RISK, is refused 403
 *     AGENT_LOCK on a PERSONAL-floor domain even with a stray explicit EDITOR row there, because the floor wall
 *     clamps it.
 *
 * Each refusal leaves exactly one ACCESS_DENIED row on the tenant's system AuditLog, with the reason and
 * the acting agent, and the chain still verifies. The list-filter decision (domainReadableForFilter) writes
 * no row: a filter is scoping, not a refusal.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { type Requester } from '../../services/grantService';
import { grantFloor } from '../../services/floorGrantService';
import { clearFloorCache } from '../../services/permissionService';
import { verifySystemAuditChain } from '../../services/auditChain';
import { flushCoalescedDenials, denialAuditHealth } from '../../services/auditService';
import { requireDomainWrite, domainReadableForFilter, ACTING_AGENT_HEADER } from '../../routes/nodes/shared';

let prisma: PrismaClient;
let privileged: PrismaClient;
const stamp = Date.now();
let groupId = '';
let ownerId = '';
let personId = '';
let agentId = '';
let offFloorCode = '';
let owner: Requester;

function reqFor(userId: string, role: string, domainCode: string, agent?: string): Request {
  return {
    method: 'POST',
    originalUrl: `/api/nodes?domainCode=${domainCode}`,
    path: '/api/nodes',
    query: { domainCode },
    body: {},
    headers: agent ? { [ACTING_AGENT_HEADER]: agent } : {},
    user: { userId, groupId, role, email: `${role}@test.local` },
  } as unknown as Request;
}

/** Drive the real write middleware; report whether it called next() or answered, and with what. */
async function write(userId: string, role: string, domainCode: string, agent?: string) {
  const out: { status: number; body: any; passed: boolean } = { status: 200, body: undefined, passed: false };
  const res = {
    status(code: number) { out.status = code; return this; },
    json(body: any) { out.body = body; return this; },
  } as unknown as Response;
  await requireDomainWrite((r) => (r.query as any).domainCode)(reqFor(userId, role, domainCode, agent), res, () => { out.passed = true; });
  return out;
}

const denials = () => prisma.auditLog.findMany({
  where: { groupId, action: 'ACCESS_DENIED' }, orderBy: { seq: 'asc' },
  select: { userId: true, entityType: true, entityId: true, details: true },
});

beforeAll(async () => {
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || process.env.JWT_SECRET || 'test-audit-key';
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is not set — teardown needs the owner role');
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });
  clearFloorCache();
  const offFloor = (await prisma.domainDefinition.findMany({ where: { floor: 'PERSONAL' }, select: { code: true }, orderBy: { code: 'asc' } })).map((d) => d.code);
  if (!offFloor.length) throw new Error('no PERSONAL domain seeded — run seed-domains');
  offFloorCode = offFloor[0];

  const group = await prisma.group.create({
    data: { name: 'Floor denial audit', code: `FDA-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  groupId = group.id;
  const mk = (tag: string, role: 'ADMIN' | 'VIEWER', isOwner = false) => prisma.user.create({
    data: { email: `fda-${tag}-${stamp}@test.local`, passwordHash: 'h', firstName: tag, lastName: 'T', groupId, role, isOwner },
  });
  ownerId = (await mk('owner', 'ADMIN', true)).id;
  personId = (await mk('person', 'VIEWER')).id;
  const dept = await prisma.department.upsert({ where: { name: 'Floor denial audit test' }, update: {}, create: { name: 'Floor denial audit test' } });
  agentId = (await prisma.agent.create({
    data: { name: `FloorDenialAuditAgent-${stamp}`, departmentId: dept.id, groupId, floors: ['GRC'], enabled: true },
  })).id;
  // Lock 1: the owner may use the agent. A stray explicit EDITOR row OFF the agent's floor, which the wall must clamp.
  await prisma.userAgentGrant.create({ data: { userId: ownerId, agentId, groupId, grantedById: ownerId } });
  await prisma.agentDomainPermission.create({ data: { agentId, groupId, domainCode: offFloorCode, role: 'EDITOR', grantedById: ownerId } });
  owner = { userId: ownerId, role: 'ADMIN', groupId, isPlatformStaff: false, agentSignal: null };
});

afterAll(async () => {
  try {
    await privileged.auditLog.deleteMany({ where: { groupId } });
    await prisma.agent.deleteMany({ where: { id: agentId } });
    await privileged.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      await tx.user.updateMany({ where: { groupId }, data: { isOwner: false } });
    });
    await prisma.user.deleteMany({ where: { groupId } });
    await prisma.group.deleteMany({ where: { id: groupId } });
    await prisma.department.deleteMany({ where: { name: 'Floor denial audit test', agents: { none: {} } } });
  } catch (err) {
    console.warn(`cleanup: group ${groupId} left inactive — ${(err as Error).message}`);
  }
  await prisma.$disconnect();
  await privileged.$disconnect();
});

describe('owner grants a floor; a write outside it is refused and audited', () => {
  it('the owner floor-grants GRC at EDITOR to a person and to a subagent', async () => {
    const p: any = await grantFloor(owner, { kind: 'user', id: personId }, 'GRC', 'EDITOR');
    expect(p.written).toContain('RISK');
    const a: any = await grantFloor(owner, { kind: 'agent', id: agentId }, 'GRC', 'EDITOR');
    expect(a.written).toContain('RISK');
  });

  it('person: inside the floor passes, outside it is 403 HUMAN_LOCK with one audit row', async () => {
    const before = (await denials()).length;
    expect((await write(personId, 'VIEWER', 'RISK')).passed).toBe(true);
    expect((await denials()).length).toBe(before); // an allow writes no denial

    const out = await write(personId, 'VIEWER', offFloorCode);
    expect(out.passed).toBe(false);
    expect(out.status).toBe(403);
    expect(out.body.reason).toBe('HUMAN_LOCK');

    const rows = await denials();
    expect(rows.length).toBe(before + 1);
    const row = rows[rows.length - 1];
    expect(row.userId).toBe(personId);
    expect(row.entityType).toBe('Domain');
    expect(row.entityId).toBe(offFloorCode);
    expect(row.details).toMatchObject({ action: 'write', reason: 'HUMAN_LOCK', method: 'POST' });
    expect((row.details as any).actingAgentId).toBeUndefined();
  });

  it('subagent: inside its floor passes, outside it is 403 AGENT_LOCK despite an explicit row, with one audit row', async () => {
    const before = (await denials()).length;
    expect((await write(ownerId, 'ADMIN', 'RISK', agentId)).passed).toBe(true);
    // Control: the same owner human-direct may write the PERSONAL-floor domain, so the refusal below is the agent's.
    expect((await write(ownerId, 'ADMIN', offFloorCode)).passed).toBe(true);
    expect((await denials()).length).toBe(before);

    const out = await write(ownerId, 'ADMIN', offFloorCode, agentId);
    expect(out.passed).toBe(false);
    expect(out.status).toBe(403);
    expect(out.body.reason).toBe('AGENT_LOCK');

    const rows = await denials();
    expect(rows.length).toBe(before + 1);
    const row = rows[rows.length - 1];
    expect(row.userId).toBe(ownerId);
    expect(row.entityId).toBe(offFloorCode);
    expect(row.details).toMatchObject({ action: 'write', reason: 'AGENT_LOCK', actingAgentId: agentId });
  });

  it('a named agent that does not resolve is refused and recorded as claimed, never as the actor', async () => {
    const before = (await denials()).length;
    const out = await write(ownerId, 'ADMIN', 'RISK', 'NoSuchAgent-' + stamp);
    expect(out.status).toBe(403);
    const rows = await denials();
    expect(rows.length).toBe(before + 1);
    const d = rows[rows.length - 1].details as any;
    expect(d.reason).toBe('AGENT_DISABLED');
    expect(d.claimedAgentRef).toBe('NoSuchAgent-' + stamp);
    expect(d.actingAgentId).toBeUndefined();
  });

  it('the list-filter decision (media, report list) refuses quietly: no denial row', async () => {
    const before = (await denials()).length;
    expect(await domainReadableForFilter(reqFor(personId, 'VIEWER', 'RISK'), 'RISK')).toBe(true);
    expect(await domainReadableForFilter(reqFor(personId, 'VIEWER', offFloorCode), offFloorCode)).toBe(false);
    expect(await domainReadableForFilter(reqFor(ownerId, 'ADMIN', offFloorCode, agentId), offFloorCode)).toBe(false);
    expect((await denials()).length).toBe(before);
  });

  it('a refusal flood from one principal is capped per window and summarised, never dropped', async () => {
    // A fresh principal, so its window starts empty.
    const prober = (await prisma.user.create({
      data: { email: `fda-prober-${stamp}@test.local`, passwordHash: 'h', firstName: 'prober', lastName: 'T', groupId, role: 'VIEWER' },
    })).id;
    const mine = async () => (await denials()).filter((r) => r.userId === prober);
    for (let i = 0; i < 25; i++) expect((await write(prober, 'VIEWER', offFloorCode)).status).toBe(403); // every one still refused
    expect((await mine()).length).toBe(20); // the per-window cap
    await flushCoalescedDenials();
    const rows = await mine();
    expect(rows.length).toBe(21);
    expect(rows[20].details).toMatchObject({ reason: 'COALESCED', coalesced: 5, reasons: { HUMAN_LOCK: 5 }, domains: { [offFloorCode]: 5 } });
    expect(denialAuditHealth().lost).toBe(0);
  });

  it('the denial rows sit on an intact hash chain', async () => {
    const v = await verifySystemAuditChain(privileged, groupId);
    expect(v.ok).toBe(true);
    expect(v.checked).toBeGreaterThanOrEqual(26); // 2 FLOOR_GRANT + 3 ACCESS_DENIED + 21 from the flood
  });
});

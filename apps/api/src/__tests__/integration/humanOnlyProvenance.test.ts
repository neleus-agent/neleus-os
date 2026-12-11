/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — the human-only acts that would otherwise leave no trace.
 *
 * The rule for human-only acts is "audit and detect now, step-up later": every human-only act
 * lands an authority row with the request's user-agent and token id, and
 * scripts/check-human-only-provenance.mjs lists every one that did not come from the desktop shell. Two
 * acts are easy to miss on both halves: minting a close authorization also writes an AgentDelegation row,
 * and reviewing a proposal also updates the Proposal, so without their own authority row there is
 * nothing to read and nothing to detect.
 *
 * Drives both real handlers as a bare-Bearer script would (user-agent curl, a token id), then asserts the
 * chained row carries that provenance and that the REAL detector, run as a child process against the same
 * database, flags both acts.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { prisma as appPrisma } from '../../lib/prisma';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import type { Request, Response } from 'express';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { seedStatusConfigsForLayer, getFirstStatus } from '../../services/statusConfigService';
import * as nodeService from '../../services/nodeService';
import { setTestKey, TEST_MASTER_KEY } from '../helpers/testKeys';
import { asTenant } from '../helpers/rlsTest';
import { mintCloseAuthorizationHandler } from '../../routes/nodes/statusClose';
import proposalsRouter from '../../routes/proposals';
import { bulkDeactivate } from '../../routes/users/bulk';

let prisma: PrismaClient;
let privileged: PrismaClient;
const stamp = Date.now();
const startedAt = new Date(Date.now() - 1000);
const SCRIPT_UA = `curl/8.0-provenance-${stamp}`;
const ctx: { groupId?: string; adminId?: string; proposerId?: string; nodeId?: string; statusValue?: string; agentId?: string; proposalId?: string } = {};

function capture() {
  const out: { status: number; body: any } = { status: 200, body: undefined };
  const res = {
    status(code: number) { out.status = code; return this; },
    json(body: any) { out.body = body; return this; },
  } as unknown as Response;
  return { res, out };
}
/** A bare-Bearer request from a script: no shell user-agent, a token id, no agent signal. */
function scriptReq(extra: Record<string, unknown>): Request {
  return {
    method: 'POST', originalUrl: '/api/test', ip: '127.0.0.1',
    headers: { 'user-agent': SCRIPT_UA },
    user: { userId: ctx.adminId, groupId: ctx.groupId, role: 'ADMIN', email: 'admin@test.local', jti: `jti-${stamp}` },
    ...extra,
  } as unknown as Request;
}
const authorityRows = (action: string) => prisma.auditLog.findMany({
  where: { groupId: ctx.groupId, action }, select: { userId: true, userAgent: true, entityId: true, details: true },
});

beforeAll(async () => {
  setTestKey(TEST_MASTER_KEY);
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || process.env.JWT_SECRET || 'test-audit-key';
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is not set — teardown needs the owner role');
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });

  const group = await prisma.group.create({
    data: { name: 'Human-only provenance', code: `HOP-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  ctx.groupId = group.id;
  const mk = (tag: string, role: 'ADMIN' | 'EDITOR') => prisma.user.create({
    data: { email: `hop-${tag}-${stamp}@test.local`, passwordHash: 'h', firstName: tag, lastName: 'T', groupId: group.id, role },
  });
  ctx.adminId = (await mk('admin', 'ADMIN')).id;
  ctx.proposerId = (await mk('proposer', 'EDITOR')).id;

  const provision = async (code: string) => {
    const domainDef = await prisma.domainDefinition.findFirst({ where: { code } });
    if (!domainDef) throw new Error(`${code} domain not found — run seed-domains`);
    const domainConfig = await prisma.groupDomainConfig.create({
      data: { groupId: group.id, domainId: domainDef.id, isEnabled: true, goldenSource: 'OMNITREX' },
    });
    const layer = await prisma.groupLayerConfig.create({
      data: { groupDomainConfigId: domainConfig.id, level: 1, code: `HOP_${code}_L1_${stamp}`, singularLabel: 'Hop', pluralLabel: 'Hops', headLabel: 'Hop Head' },
    });
    await seedStatusConfigsForLayer(group.id, layer.id);
    return layer.id;
  };
  const orgLayer = await provision('ORG');
  const riskLayer = await provision('RISK');
  ctx.statusValue = (await getFirstStatus(group.id, riskLayer))!.value;
  // Non-ORG nodes must declare an owning org unit; an ORG node serves as it.
  const orgUnit = await asTenant(group.id, () => nodeService.createNode({
    name: 'Provenance org unit', groupId: group.id, domainCode: 'ORG', layerLevel: 1,
    groupLayerConfigId: orgLayer, createdById: ctx.adminId!,
  }));
  ctx.nodeId = (await asTenant(group.id, () => nodeService.createNode({
    name: 'Provenance target', groupId: group.id, domainCode: 'RISK', layerLevel: 1,
    groupLayerConfigId: riskLayer, createdById: ctx.adminId!, headId: ctx.adminId, orgUnitNodeId: orgUnit.id,
  }))).id;

  const dept = await prisma.department.upsert({ where: { name: 'Human-only provenance test' }, update: {}, create: { name: 'Human-only provenance test' } });
  ctx.agentId = (await prisma.agent.create({
    data: { name: `HopMainAgent-${stamp}`, departmentId: dept.id, groupId: group.id, floors: ['GRC'], enabled: true, isMainAgent: true },
  })).id;
  ctx.proposalId = (await prisma.proposal.create({
    data: { groupId: group.id, title: 'Provenance probe', changes: [], createdById: ctx.proposerId! },
  })).id;
});

afterAll(async () => {
  try {
    await privileged.auditLog.deleteMany({ where: { groupId: ctx.groupId } });
    await privileged.nodeAuditLog.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.proposal.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.agentDelegation.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.agent.deleteMany({ where: { id: ctx.agentId } });
    await asTenant(ctx.groupId!, () => prisma.node.deleteMany({ where: { groupId: ctx.groupId } }));
    await prisma.statusConfig.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.groupLayerConfig.deleteMany({ where: { groupDomainConfig: { groupId: ctx.groupId } } });
    await prisma.groupDomainConfig.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.user.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.group.deleteMany({ where: { id: ctx.groupId } });
    await prisma.department.deleteMany({ where: { name: 'Human-only provenance test', agents: { none: {} } } });
  } catch (err) {
    console.warn(`cleanup: group ${ctx.groupId} left inactive — ${(err as Error).message}`);
  }
  await prisma.$disconnect();
  await privileged.$disconnect();
});

describe('the two acts that left no trace now land a chained authority row', () => {
  it('minting a close authorization writes CLOSE_AUTHORIZATION_MINT with the script provenance', async () => {
    const { res, out } = capture();
    // In the tenant's RLS context, as the request middleware runs every handler.
    await asTenant(ctx.groupId!, () => mintCloseAuthorizationHandler(scriptReq({ params: { id: ctx.nodeId }, body: { statusValue: ctx.statusValue } }), res));
    expect(out.status).toBe(201);
    const rows = await authorityRows('CLOSE_AUTHORIZATION_MINT');
    expect(rows.length).toBe(1);
    expect(rows[0].userId).toBe(ctx.adminId);
    expect(rows[0].userAgent).toBe(SCRIPT_UA);
    expect(rows[0].entityId).toBe(ctx.nodeId);
    expect(rows[0].details).toMatchObject({ jti: `jti-${stamp}`, statusValue: ctx.statusValue, executorAgentId: ctx.agentId });
  });

  it('reviewing a proposal writes PROPOSAL_REVIEW with the script provenance', async () => {
    const layer: any = (proposalsRouter as any).stack.find((l: any) => l.route?.path === '/:id/review' && l.route.methods.patch);
    const { res, out } = capture();
    await layer.route.stack[0].handle(scriptReq({ method: 'PATCH', params: { id: ctx.proposalId }, body: { status: 'REJECTED' } }), res, () => {});
    expect(out.status).toBe(200);
    const rows = await authorityRows('PROPOSAL_REVIEW');
    expect(rows.length).toBe(1);
    expect(rows[0].userAgent).toBe(SCRIPT_UA);
    expect(rows[0].entityId).toBe(ctx.proposalId);
    expect(rows[0].details).toMatchObject({ jti: `jti-${stamp}`, status: 'REJECTED' });
  });

  it('a bulk standing act (deactivate) writes BULK_DEACTIVATE with each user\'s previous standing', async () => {
    const target = await prisma.user.create({
      data: { email: `hop-target-${stamp}@test.local`, passwordHash: 'h', firstName: 'target', lastName: 'T', groupId: ctx.groupId!, role: 'VIEWER' },
    });
    const { res, out } = capture();
    await bulkDeactivate(scriptReq({ body: { userIds: [target.id] } }), res as any);
    expect(out.status).toBe(200);
    expect(out.body.deactivated).toBe(1);
    const rows = await authorityRows('BULK_DEACTIVATE');
    expect(rows.length).toBe(1);
    expect(rows[0].userAgent).toBe(SCRIPT_UA);
    expect(rows[0].details).toMatchObject({ jti: `jti-${stamp}`, to: { isActive: false, statusValue: 'SUSPENDED' } });
    expect((rows[0].details as any).from).toEqual([expect.objectContaining({ id: target.id, isActive: true })]);
  });

  it('two concurrent reviews of one proposal: exactly one lands, exactly one row', async () => {
    const p = await prisma.proposal.create({ data: { groupId: ctx.groupId!, title: 'Race probe', changes: [], createdById: ctx.proposerId! } });
    const layer: any = (proposalsRouter as any).stack.find((l: any) => l.route?.path === '/:id/review' && l.route.methods.patch);
    const a = capture();
    const b = capture();
    // force the overlap. Both advisory PENDING reads are held on a two-party barrier,
    // so both reviews pass the advisory check and the guarded claim alone decides: one 200, one 409.
    const origFindFirst = appPrisma.proposal.findFirst.bind(appPrisma.proposal);
    let arrived = 0;
    let release!: () => void;
    const barrier = new Promise<void>((r) => { release = r; });
    const spy = vi.spyOn(appPrisma.proposal, 'findFirst').mockImplementation((async (args: any) => {
      const row = await origFindFirst(args);
      if (args?.where?.id === p.id) { if (++arrived === 2) release(); await barrier; }
      return row;
    }) as any);
    try {
      await Promise.all([
        layer.route.stack[0].handle(scriptReq({ method: 'PATCH', params: { id: p.id }, body: { status: 'APPROVED' } }), a.res, () => {}),
        layer.route.stack[0].handle(scriptReq({ method: 'PATCH', params: { id: p.id }, body: { status: 'REJECTED' } }), b.res, () => {}),
      ]);
    } finally {
      spy.mockRestore();
    }
    expect(arrived, 'both reviews must reach the advisory read for the race to be forced').toBe(2);
    const statuses = [a.out.status, b.out.status].sort();
    expect(statuses).toEqual([200, 409]);
    const rows = (await authorityRows('PROPOSAL_REVIEW')).filter((r) => r.entityId === p.id);
    expect(rows.length).toBe(1);
  });

  it('the real detector flags both acts as not from the desktop shell', () => {
    const script = path.resolve(__dirname, '../../../scripts/check-human-only-provenance.mjs');
    const r = spawnSync(process.execPath, [script, '--days', '1', '--since', startedAt.toISOString()], { encoding: 'utf8', env: process.env });
    const mine = (r.stdout || '').split('\n').filter((l) => l.includes(ctx.adminId!));
    expect(r.status).toBe(1); // at least one act to confirm
    expect(mine.some((l) => l.includes('CLOSE_AUTHORIZATION_MINT') && l.includes(`jti-${stamp}`))).toBe(true);
    expect(mine.some((l) => l.includes('PROPOSAL_REVIEW') && l.includes(`jti-${stamp}`))).toBe(true);
    expect(mine.some((l) => l.includes('BULK_DEACTIVATE') && l.includes(`jti-${stamp}`))).toBe(true);
  });
});

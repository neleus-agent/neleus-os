/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — the bulk status route holds the walls of the single-record route.
 *
 * Accepting a risk, accepting the risk of a finding and calling a control effective are human
 * decisions: a machine caller (an API key, an acting agent) may not move a record into them. The bulk
 * route must refuse every way of asking, and the stored status must not change:
 *  - `statusValue`, and the legacy name `clientStatus`;
 *  - an empty or null `statusValue` beside a `clientStatus` (the guards once read the first key and the
 *    write the second);
 *  - two different statuses in one body.
 * A status outside a record's own layer vocabulary is refused for every caller, as on the single-record
 * route, and a person's ordinary bulk status change still works.
 *
 * Drives the real handler against the database, in the tenant's row-security context.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Request, Response } from 'express';
import { PrismaClient, ExtensionType } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { seedStatusConfigsForLayer, getFirstStatus, getStatusConfigs } from '../../services/statusConfigService';
import * as nodeService from '../../services/nodeService';
import { setTestKey, TEST_MASTER_KEY } from '../helpers/testKeys';
import { asTenant } from '../helpers/rlsTest';
import { bulkUpdateHandler } from '../../routes/nodes/bulk';

let prisma: PrismaClient;
let privileged: PrismaClient;
const stamp = Date.now();
const ctx: { groupId?: string; adminId?: string; category?: string } = {};

/** The three human decisions: domain, record type, the decision status. */
const DECISIONS: Array<{ domain: string; type: ExtensionType; decision: string; nodeId?: string; first?: string; other?: string }> = [
  { domain: 'RISK', type: ExtensionType.RISK, decision: 'ACCEPTED' },
  { domain: 'FINDING', type: ExtensionType.FINDING, decision: 'RISK_ACCEPTED' },
  { domain: 'CTRL', type: ExtensionType.CONTROL, decision: 'EFFECTIVE' },
];

function capture() {
  const out: { status: number; body: any } = { status: 200, body: undefined };
  const res = {
    status(code: number) { out.status = code; return this; },
    json(body: any) { out.body = body; return this; },
  } as unknown as Response;
  return { res, out };
}
/** `machine`: an API-key caller, as an integration or a script would be. Otherwise a signed-in person. */
function bulkReq(nodeIds: string[], updates: unknown, machine: boolean): Request {
  return {
    method: 'PATCH', originalUrl: '/api/nodes/bulk', ip: '127.0.0.1', params: {},
    headers: machine ? { 'x-api-key': `bulk-walls-${stamp}`, 'user-agent': 'script' } : { 'user-agent': 'desktop' },
    user: { userId: ctx.adminId, groupId: ctx.groupId, role: 'ADMIN', email: 'admin@test.local' },
    body: { nodeIds, updates },
  } as unknown as Request;
}
async function bulk(nodeIds: string[], updates: unknown, machine: boolean) {
  const { res, out } = capture();
  await asTenant(ctx.groupId!, () => bulkUpdateHandler(bulkReq(nodeIds, updates, machine), res));
  return out;
}
const stored = async (id: string) =>
  (await asTenant(ctx.groupId!, () => prisma.node.findUnique({ where: { id }, select: { statusValue: true } })))?.statusValue;

beforeAll(async () => {
  setTestKey(TEST_MASTER_KEY);
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || process.env.JWT_SECRET || 'test-audit-key';
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is not set — teardown needs the owner role');
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });

  const group = await prisma.group.create({
    data: { name: 'Bulk status walls', code: `BSW-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  ctx.groupId = group.id;
  ctx.adminId = (await prisma.user.create({
    data: { email: `bsw-admin-${stamp}@test.local`, passwordHash: 'h', firstName: 'Admin', lastName: 'T', groupId: group.id, role: 'ADMIN' },
  })).id;

  const provision = async (code: string, type: ExtensionType | null) => {
    const domainDef = await prisma.domainDefinition.findFirst({ where: { code } });
    if (!domainDef) throw new Error(`${code} domain not found — run seed-domains`);
    const domainConfig = await prisma.groupDomainConfig.create({
      data: { groupId: group.id, domainId: domainDef.id, isEnabled: true, goldenSource: 'OMNITREX' },
    });
    const layer = await prisma.groupLayerConfig.create({
      data: { groupDomainConfigId: domainConfig.id, level: 1, code: `BSW_${code}_L1_${stamp}`, singularLabel: 'Bsw', pluralLabel: 'Bsws', headLabel: 'Bsw Head', extensionType: type },
    });
    await seedStatusConfigsForLayer(group.id, layer.id, type);
    return layer.id;
  };
  const orgLayer = await provision('ORG', null);
  const orgUnit = await asTenant(group.id, () => nodeService.createNode({
    name: 'Bulk walls org unit', groupId: group.id, domainCode: 'ORG', layerLevel: 1,
    groupLayerConfigId: orgLayer, createdById: ctx.adminId!,
  }));
  // The org unit's layer carries no record type: the generic vocabulary, which holds none of the decisions.
  ctx.category = orgUnit.id;

  for (const d of DECISIONS) {
    const layer = await provision(d.domain, d.type);
    const statuses = (await getStatusConfigs(group.id, layer)).map((s: { value: string }) => s.value);
    d.first = (await getFirstStatus(group.id, layer))!.value;
    d.other = statuses.find((v: string) => v !== d.first && v !== d.decision)!;
    expect(statuses).toContain(d.decision);
    d.nodeId = (await asTenant(group.id, () => nodeService.createNode({
      name: `Bulk walls ${d.domain}`, groupId: group.id, domainCode: d.domain, layerLevel: 1,
      groupLayerConfigId: layer, createdById: ctx.adminId!, headId: ctx.adminId, orgUnitNodeId: orgUnit.id,
    }))).id;
  }
});

afterAll(async () => {
  try {
    await privileged.auditLog.deleteMany({ where: { groupId: ctx.groupId } });
    await privileged.nodeAuditLog.deleteMany({ where: { groupId: ctx.groupId } });
    await asTenant(ctx.groupId!, () => prisma.node.deleteMany({ where: { groupId: ctx.groupId, orgUnitNodeId: { not: null } } }));
    await asTenant(ctx.groupId!, () => prisma.node.deleteMany({ where: { groupId: ctx.groupId } }));
    await prisma.statusConfig.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.groupLayerConfig.deleteMany({ where: { groupDomainConfig: { groupId: ctx.groupId } } });
    await prisma.groupDomainConfig.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.user.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.group.deleteMany({ where: { id: ctx.groupId } });
  } catch (err) {
    console.warn(`cleanup: group ${ctx.groupId} left inactive — ${(err as Error).message}`);
  }
  await prisma.$disconnect();
  await privileged.$disconnect();
});

describe('a machine caller cannot move a record into a human decision through the bulk route', () => {
  it.each(DECISIONS.map((d) => [d.domain, d] as const))('%s: every way of asking is refused and the status stays', async (_domain, d) => {
    const forms: Array<[string, Record<string, unknown>, number]> = [
      ['statusValue', { statusValue: d.decision }, 403],
      ['clientStatus', { clientStatus: d.decision }, 403],
      ['both names, same status', { statusValue: d.decision, clientStatus: d.decision }, 403],
      ['empty statusValue beside clientStatus', { statusValue: '', clientStatus: d.decision }, 400],
      ['null statusValue beside clientStatus', { statusValue: null, clientStatus: d.decision }, 400],
      ['empty clientStatus beside statusValue', { statusValue: d.decision, clientStatus: '' }, 400],
      ['two different statuses, decision second', { statusValue: d.first, clientStatus: d.decision }, 400],
      ['two different statuses, decision first', { statusValue: d.decision, clientStatus: d.first }, 400],
      ['a list', { statusValue: [d.decision] }, 400],
    ];
    for (const [name, updates, expected] of forms) {
      const out = await bulk([d.nodeId!], updates, true);
      expect(out.status, `${d.domain} ${name}: ${JSON.stringify(out.body)}`).toBe(expected);
      expect(await stored(d.nodeId!), `${d.domain} ${name}`).toBe(d.first);
    }
  });
});

describe('a status outside the layer vocabulary is refused for every caller', () => {
  it.each(DECISIONS.map((d) => [d.decision] as const))('%s is not a status of a layer without that record type', async (decision) => {
    const before = await stored(ctx.category!);
    for (const machine of [true, false]) {
      const out = await bulk([ctx.category!], { statusValue: decision }, machine);
      expect(out.status, JSON.stringify(out.body)).toBe(400);
      expect(out.body.error).toBe('Invalid status for this layer');
      expect(await stored(ctx.category!)).toBe(before);
    }
  });

  it('a batch across two layers changes nothing when one layer does not know the status', async () => {
    const risk = DECISIONS[0];
    const out = await bulk([risk.nodeId!, ctx.category!], { statusValue: risk.other }, false);
    // The generic vocabulary may share a name with the risk vocabulary; only assert when it does not.
    const categoryKnows = out.status === 200;
    if (!categoryKnows) {
      expect(out.status).toBe(400);
      expect(await stored(risk.nodeId!)).toBe(risk.first);
    } else {
      await bulk([risk.nodeId!], { statusValue: risk.first }, false);
    }
    const mixed = await bulk([risk.nodeId!, ctx.category!], { statusValue: risk.decision }, false);
    expect(mixed.status).toBe(400);
    expect(await stored(risk.nodeId!)).toBe(risk.first);
  });
});

describe('the owning organisation unit follows the single-record rules', () => {
  const unitOf = async (id: string) =>
    (await asTenant(ctx.groupId!, () => prisma.node.findUnique({ where: { id }, select: { orgUnitNodeId: true } })))?.orgUnitNodeId;

  it.each([
    ['cleared with an empty value', () => ''],
    ['cleared with null', () => null],
    ['an id that names no record', () => 'not-a-node-id'],
    ['a record that is not an organisation unit', () => DECISIONS[1].nodeId],
    ['a value that is not an id', () => 42],
  ])('refuses an organisation unit %s, for a machine and for a person', async (_name, value) => {
    const risk = DECISIONS[0];
    for (const machine of [true, false]) {
      const out = await bulk([risk.nodeId!], { orgUnitNodeId: value() }, machine);
      expect(out.status, JSON.stringify(out.body)).toBe(400);
      expect(await unitOf(risk.nodeId!)).toBe(ctx.category);
    }
  });

  it('accepts an active organisation unit of the tenant', async () => {
    const risk = DECISIONS[0];
    const out = await bulk([risk.nodeId!], { orgUnitNodeId: ctx.category }, false);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(await unitOf(risk.nodeId!)).toBe(ctx.category);
  });
});

describe('a person\'s ordinary bulk status change still works', () => {
  it('statusValue alone moves the record, under either name', async () => {
    const risk = DECISIONS[0];
    const out = await bulk([risk.nodeId!], { statusValue: risk.other }, false);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(out.body).toMatchObject({ success: true, updated: 1 });
    expect(await stored(risk.nodeId!)).toBe(risk.other);
    const back = await bulk([risk.nodeId!], { clientStatus: risk.first }, false);
    expect(back.status).toBe(200);
    expect(await stored(risk.nodeId!)).toBe(risk.first);
  });

  it('a body with no status changes the other fields and leaves the status', async () => {
    const risk = DECISIONS[0];
    const out = await bulk([risk.nodeId!], { headId: ctx.adminId }, false);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(await stored(risk.nodeId!)).toBe(risk.first);
  });
});

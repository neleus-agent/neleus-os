/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — a new record names an organisation unit that exists.
 *
 * A create whose orgUnitNodeId named no record reached the insert and came back as a database error
 * (a 500 carrying the database's own text). It is a mistake the caller can fix, so the service refuses it
 * as a validation error the route answers with 400: an id that names nothing, an id of another tenant, a
 * record that is not an organisation unit, and a value that is not an id at all.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { seedStatusConfigsForLayer } from '../../services/statusConfigService';
import * as nodeService from '../../services/nodeService';
import { NodeValidationError } from '../../services/node/crud';
import { setTestKey, TEST_MASTER_KEY } from '../helpers/testKeys';
import { asTenant } from '../helpers/rlsTest';

let prisma: PrismaClient;
let privileged: PrismaClient;
const stamp = Date.now();
type Tenant = { groupId: string; adminId: string; orgLayer: string; riskLayer: string; orgUnit: string };
const tenants: Tenant[] = [];

async function tenant(tag: string): Promise<Tenant> {
  const group = await prisma.group.create({
    data: { name: `Org unit check ${tag}`, code: `OUC-${tag}-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  const adminId = (await prisma.user.create({
    data: { email: `ouc-${tag}-${stamp}@test.local`, passwordHash: 'h', firstName: tag, lastName: 'T', groupId: group.id, role: 'ADMIN' },
  })).id;
  const provision = async (code: string) => {
    const domainDef = await prisma.domainDefinition.findFirst({ where: { code } });
    if (!domainDef) throw new Error(`${code} domain not found — run seed-domains`);
    const domainConfig = await prisma.groupDomainConfig.create({
      data: { groupId: group.id, domainId: domainDef.id, isEnabled: true, goldenSource: 'OMNITREX' },
    });
    const layer = await prisma.groupLayerConfig.create({
      data: { groupDomainConfigId: domainConfig.id, level: 1, code: `OUC_${code}_${tag}_${stamp}`, singularLabel: 'Ouc', pluralLabel: 'Oucs', headLabel: 'Ouc Head' },
    });
    await seedStatusConfigsForLayer(group.id, layer.id);
    return layer.id;
  };
  const orgLayer = await provision('ORG');
  const riskLayer = await provision('RISK');
  const orgUnit = (await asTenant(group.id, () => nodeService.createNode({
    name: `Org unit ${tag}`, groupId: group.id, domainCode: 'ORG', layerLevel: 1, groupLayerConfigId: orgLayer, createdById: adminId,
  }))).id;
  return { groupId: group.id, adminId, orgLayer, riskLayer, orgUnit };
}

const createRisk = (t: Tenant, orgUnitNodeId: unknown, name = 'Org unit check risk') =>
  asTenant(t.groupId, () => nodeService.createNode({
    name, groupId: t.groupId, domainCode: 'RISK', layerLevel: 1, groupLayerConfigId: t.riskLayer,
    createdById: t.adminId, headId: t.adminId, orgUnitNodeId: orgUnitNodeId as string,
  }));

beforeAll(async () => {
  setTestKey(TEST_MASTER_KEY);
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || process.env.JWT_SECRET || 'test-audit-key';
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is not set — teardown needs the owner role');
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });
  tenants.push(await tenant('A'), await tenant('B'));
});

afterAll(async () => {
  for (const t of tenants) {
    try {
      await privileged.auditLog.deleteMany({ where: { groupId: t.groupId } });
      await privileged.nodeAuditLog.deleteMany({ where: { groupId: t.groupId } });
      await asTenant(t.groupId, () => prisma.node.deleteMany({ where: { groupId: t.groupId, domainCode: { not: 'ORG' } } }));
      await asTenant(t.groupId, () => prisma.node.deleteMany({ where: { groupId: t.groupId } }));
      await prisma.statusConfig.deleteMany({ where: { groupId: t.groupId } });
      await prisma.groupLayerConfig.deleteMany({ where: { groupDomainConfig: { groupId: t.groupId } } });
      await prisma.groupDomainConfig.deleteMany({ where: { groupId: t.groupId } });
      await prisma.user.deleteMany({ where: { groupId: t.groupId } });
      await prisma.group.deleteMany({ where: { id: t.groupId } });
    } catch (err) {
      console.warn(`cleanup: group ${t.groupId} left inactive — ${(err as Error).message}`);
    }
  }
  await prisma.$disconnect();
  await privileged.$disconnect();
});

describe('createNode: the organisation unit a record names must exist in the tenant', () => {
  it('creates the record under an organisation unit of its own tenant', async () => {
    const [a] = tenants;
    const node = await createRisk(a, a.orgUnit);
    expect(node.orgUnitNodeId).toBe(a.orgUnit);
  });

  it.each([
    ['an id that names no record', () => 'not-a-node-id'],
    ['the organisation unit of another tenant', () => tenants[1].orgUnit],
    ['a value that is not an id', () => 42],
  ])('refuses %s as a validation error, not a database error', async (_name, value) => {
    const [a] = tenants;
    const refusal = await createRisk(a, value()).then(() => null, (e: unknown) => e);
    expect(refusal).toBeInstanceOf(NodeValidationError);
    expect((refusal as NodeValidationError).code).toBe('ORG_UNIT_NOT_FOUND');
    expect((refusal as Error).message).not.toMatch(/prisma|constraint|foreign key/i);
  });

  it('refuses a record that is not an organisation unit', async () => {
    const [a] = tenants;
    const risk = await createRisk(a, a.orgUnit, 'Org unit check parent risk');
    const refusal = await createRisk(a, risk.id).then(() => null, (e: unknown) => e);
    expect((refusal as NodeValidationError)?.code).toBe('ORG_UNIT_NOT_FOUND');
  });

  it('still asks for an organisation unit when none is named', async () => {
    const [a] = tenants;
    const refusal = await createRisk(a, undefined).then(() => null, (e: unknown) => e);
    expect((refusal as NodeValidationError)?.code).toBe('ORG_UNIT_REQUIRED');
  });
});

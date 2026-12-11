/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — Opaque omnitrexId prefix
 *
 * Verifies the confidentiality change: generated omnitrexIds use the group's opaque
 * `omnitrexIdPrefix` token, NOT the human `code`. Also pins the golden-source contract
 * (goldenSource=OMNITREX → sourceId is auto-set to the omnitrexId) so the backfill's
 * sourceId-lockstep step stays correct.
 *
 * Requires: DATABASE_URL set + seeded domains (ORG must exist).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../../lib/pgAdapter';
import { seedStatusConfigsForLayer } from '../../services/statusConfigService';
import * as nodeService from '../../services/nodeService';
import { generateOmnitrexId, generateTokenString } from '../../services/omnitrexIdService';
import { setTestKey, TEST_MASTER_KEY } from '../helpers/testKeys';
import { asTenant } from '../helpers/rlsTest';

let prisma: PrismaClient;
const stamp = Date.now();

const HUMAN_CODE = `PFX-${stamp}`;
// Deliberately different from the human code. Minted per run: omnitrexIdPrefix is UNIQUE,
// and a leaked group from a blocked teardown must not brick every later run.
const OPAQUE_TOKEN = generateTokenString();

let groupId: string;
let userId: string;
let layerId: string;
let domainCode: string;

beforeAll(async () => {
  setTestKey(TEST_MASTER_KEY);
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });

  const group = await prisma.group.create({
    data: {
      name: 'Prefix Test Group',
      code: HUMAN_CODE,
      omnitrexIdPrefix: OPAQUE_TOKEN,
      contactEmail: `prefix-${stamp}@test.local`,
      // isActive:false — teardown cannot always hard-delete (audit rows are immutable);
      // an inactive group never surfaces in the tenant picker if it leaks past cleanup.
      isActive: false,
    },
  });
  groupId = group.id;

  const user = await prisma.user.create({
    data: {
      email: `prefix-${stamp}@test.local`,
      passwordHash: 'test-hash',
      firstName: 'Prefix',
      lastName: 'Test',
      groupId,
      role: 'ADMIN',
    },
  });
  userId = user.id;

  const domainDef = await prisma.domainDefinition.findFirst({ where: { code: 'ORG' } });
  if (!domainDef) throw new Error('ORG domain not found — run seed');
  domainCode = domainDef.code;

  const domainConfig = await prisma.groupDomainConfig.create({
    data: { groupId, domainId: domainDef.id, isEnabled: true, goldenSource: 'OMNITREX' },
  });

  const layer = await prisma.groupLayerConfig.create({
    data: {
      groupDomainConfigId: domainConfig.id,
      level: 1,
      code: `PFX_L1`,
      singularLabel: 'Prefix Layer 1',
      pluralLabel: 'Prefix Layer 1s',
      headLabel: 'Prefix Head',
    },
  });
  layerId = layer.id;
  await seedStatusConfigsForLayer(groupId, layer.id);
});

afterAll(async () => {
  // Best-effort: NodeAuditLog rows are immutable at the DB level, so this
  // delete chain can be blocked by design. The group is created isActive:false, so
  // anything that survives cleanup stays out of the tenant picker.
  try {
    if (groupId) {
      // Both reach Node, which only the tenant's own context can see under RLS.
      await asTenant(groupId, async () => {
        await prisma.nodeAuditLog.deleteMany({ where: { node: { groupId } } });
        await prisma.node.deleteMany({ where: { groupId } });
      });
      await prisma.statusConfig.deleteMany({ where: { groupId } });
      await prisma.groupLayerConfig.deleteMany({ where: { groupDomainConfig: { groupId } } });
      await prisma.groupDomainConfig.deleteMany({ where: { groupId } });
      await prisma.sequenceCounter.deleteMany({ where: { groupId } });
      await prisma.layerSequenceCounter.deleteMany({ where: { groupId } });
      await prisma.user.deleteMany({ where: { groupId } });
      await prisma.group.deleteMany({ where: { id: groupId } });
    }
  } catch {
    console.warn(`afterAll: best-effort cleanup blocked (immutable audit rows) — group ${groupId} left inactive`);
  }
  await prisma.$disconnect();
});

describe('canonical generator (omnitrexIdService.generateOmnitrexId)', () => {
  it('uses the opaque token as the prefix, never the human code', async () => {
    const id = await generateOmnitrexId(groupId, 'RISK');
    expect(id.startsWith(`${OPAQUE_TOKEN}-`)).toBe(true);
    expect(id).not.toContain(HUMAN_CODE);
    expect(id).toMatch(new RegExp(`^${OPAQUE_TOKEN}-RISK-\\d{7}$`));
  });
});

describe('node generator + golden-source lockstep', () => {
  it('node omnitrexId uses the token, and sourceId == omnitrexId under OMNITREX golden source', async () => {
    const node = await asTenant(groupId, () => nodeService.createNode({
      name: 'Prefix ORG node',
      groupId,
      domainCode,
      layerLevel: 1,
      groupLayerConfigId: layerId,
      createdById: userId,
    }));
    expect(node.omnitrexId.startsWith(`${OPAQUE_TOKEN}-`)).toBe(true);
    expect(node.omnitrexId).not.toContain(HUMAN_CODE);
    // goldenSource=OMNITREX → sourceId mirrors omnitrexId (the invariant the backfill preserves)
    expect(node.sourceId).toBe(node.omnitrexId);
  });
});

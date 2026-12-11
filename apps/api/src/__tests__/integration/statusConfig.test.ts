/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — StatusConfig CRUD + Constraints
 *
 * Verifies:
 * 1. StatusConfig CRUD (create, read, delete, reorder)
 * 2. Constraints: unique value, delete blocked by usage count
 * 3. Seeding logic (idempotent, correct defaults)
 * 4. Multi-tenant isolation (group A's statuses not visible to group B)
 *
 * Requires: DATABASE_URL set in env.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../../lib/pgAdapter';
import {
  seedStatusConfigsForLayer,
  seedStatusConfigsForUsers,
  getStatusConfigs,
  validateStatusValue,
  getFirstStatus,
  createStatusConfig,
  updateStatusConfig,
  deleteStatusConfig,
  reorderStatusConfigs,
  DEFAULT_NODE_STATUSES,
  DEFAULT_USER_STATUSES,
  USER_SCOPE_KEY,
} from '../../services/statusConfigService';
import { setTestKey, TEST_MASTER_KEY } from '../helpers/testKeys';
import { asTenant } from '../helpers/rlsTest';

let prisma: PrismaClient;
let groupA: { id: string };
let groupB: { id: string };
let layerConfigA: { id: string };
let layerConfigB: { id: string };

beforeAll(async () => {
  setTestKey(TEST_MASTER_KEY);
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });

  // Create two test groups for isolation testing
  groupA = await prisma.group.create({
    data: {
      name: 'Status Test Group A',
      code: `STA-${Date.now()}`,
      contactEmail: 'statusa@test.local',
    },
  });

  groupB = await prisma.group.create({
    data: {
      name: 'Status Test Group B',
      code: `STB-${Date.now()}`,
      contactEmail: 'statusb@test.local',
    },
  });

  // Create domain configs + layer configs for group A
  const domainDef = await prisma.domainDefinition.findFirst({ where: { code: 'ORG' } });
  if (!domainDef) throw new Error('ORG domain definition not found — run seed first');

  const domainConfigA = await prisma.groupDomainConfig.create({
    data: {
      groupId: groupA.id,
      domainId: domainDef.id,
      isEnabled: true,
    },
  });

  layerConfigA = await prisma.groupLayerConfig.create({
    data: {
      groupDomainConfigId: domainConfigA.id,
      level: 1,
      code: 'TEST_L1',
      singularLabel: 'Test Layer 1',
      pluralLabel: 'Test Layer 1s',
      headLabel: 'Test Head',
    },
  });

  // Create a layer for group B
  const domainConfigB = await prisma.groupDomainConfig.create({
    data: {
      groupId: groupB.id,
      domainId: domainDef.id,
      isEnabled: true,
    },
  });

  layerConfigB = await prisma.groupLayerConfig.create({
    data: {
      groupDomainConfigId: domainConfigB.id,
      level: 1,
      code: 'TEST_L1B',
      singularLabel: 'Test Layer B',
      pluralLabel: 'Test Layer Bs',
      headLabel: 'Test Head B',
    },
  });
});

afterAll(async () => {
  // Cleanup test data
  await prisma.statusConfig.deleteMany({ where: { groupId: { in: [groupA.id, groupB.id] } } });
  await prisma.groupLayerConfig.deleteMany({ where: { id: { in: [layerConfigA.id, layerConfigB.id] } } });
  await prisma.groupDomainConfig.deleteMany({ where: { groupId: { in: [groupA.id, groupB.id] } } });
  await prisma.group.deleteMany({ where: { id: { in: [groupA.id, groupB.id] } } });
  await prisma.$disconnect();
});

describe('StatusConfig Seeding', () => {
  it('should seed default node statuses for a layer', async () => {
    await seedStatusConfigsForLayer(groupA.id, layerConfigA.id);

    const configs = await getStatusConfigs(groupA.id, layerConfigA.id);
    expect(configs).toHaveLength(DEFAULT_NODE_STATUSES.length);
    expect(configs[0].value).toBe('ACTIVE');
  });

  it('should seed default user statuses', async () => {
    await seedStatusConfigsForUsers(groupA.id);

    const configs = await getStatusConfigs(groupA.id, USER_SCOPE_KEY);
    expect(configs).toHaveLength(DEFAULT_USER_STATUSES.length);
    expect(configs[0].value).toBe('ACTIVE');
  });

  it('should be idempotent — re-run does not duplicate', async () => {
    await seedStatusConfigsForLayer(groupA.id, layerConfigA.id);
    await seedStatusConfigsForLayer(groupA.id, layerConfigA.id);

    const configs = await getStatusConfigs(groupA.id, layerConfigA.id);
    expect(configs).toHaveLength(DEFAULT_NODE_STATUSES.length);
  });
});

describe('StatusConfig Query Helpers', () => {
  it('getFirstStatus returns the first entry by sortOrder', async () => {
    const first = await getFirstStatus(groupA.id, layerConfigA.id);
    expect(first).not.toBeNull();
    expect(first!.value).toBe('ACTIVE');
    expect(first!.sortOrder).toBe(0);
  });

  it('validateStatusValue returns true for valid values', async () => {
    expect(await validateStatusValue(groupA.id, layerConfigA.id, 'ACTIVE')).toBe(true);
    expect(await validateStatusValue(groupA.id, layerConfigA.id, 'NONEXISTENT')).toBe(false);
  });
});

describe('StatusConfig CRUD', () => {
  let customId: string;

  it('creates a custom status', async () => {
    const config = await createStatusConfig({
      groupId: groupA.id,
      scopeKey: layerConfigA.id,
      groupLayerConfigId: layerConfigA.id,
      value: 'IN_REVIEW',
      label: 'In Review',
    });

    customId = config.id;
    expect(config.value).toBe('IN_REVIEW');
  });

  it('rejects invalid value format', async () => {
    await expect(
      createStatusConfig({
        groupId: groupA.id,
        scopeKey: layerConfigA.id,
        value: 'lower case bad',
        label: 'Bad',
      }),
    ).rejects.toThrow('UPPER_SNAKE_CASE');
  });

  it('rejects duplicate value for same scope', async () => {
    await expect(
      createStatusConfig({
        groupId: groupA.id,
        scopeKey: layerConfigA.id,
        value: 'IN_REVIEW',
        label: 'Duplicate',
      }),
    ).rejects.toThrow(); // Prisma P2002 unique constraint
  });

  it('updates label', async () => {
    const updated = await updateStatusConfig(customId, groupA.id, {
      label: 'Under Review',
    });
    expect(updated.label).toBe('Under Review');
  });

  it('deletes a status with no nodes using it', async () => {
    await deleteStatusConfig(customId, groupA.id);

    const configs = await getStatusConfigs(groupA.id, layerConfigA.id);
    expect(configs.find((c) => c.id === customId)).toBeUndefined();
  });

  it('blocks delete when nodes use the status', async () => {
    // Create a test user + node that uses the ACTIVE status
    const user = await prisma.user.create({
      data: {
        email: `delete-guard-${Date.now()}@test.local`,
        passwordHash: 'test-hash',
        firstName: 'Guard',
        lastName: 'Test',
        groupId: groupA.id,
        role: 'ADMIN',
      },
    });

    const domainDef = await prisma.domainDefinition.findFirst({ where: { code: 'ORG' } });
    const ts = Date.now();
    // Node is RLS-protected: the guard runs as the tenant, as it would inside a request.
    const node = await asTenant(groupA.id, () => prisma.node.create({
      data: {
        omnitrexId: `STA-TEST_L1-${ts}`,
        sourceId: `STA-TEST_L1-${ts}`,
        groupId: groupA.id,
        groupLayerConfigId: layerConfigA.id,
        domainCode: domainDef!.code,
        layerLevel: 1,
        layerCode: 'TEST_L1',
        name: 'Delete Guard Node',
        statusValue: 'ACTIVE',
        createdById: user.id,
        modifiedById: user.id,
      },
    }));

    const activeConfig = (await getStatusConfigs(groupA.id, layerConfigA.id)).find((c) => c.value === 'ACTIVE');
    await expect(asTenant(groupA.id, () => deleteStatusConfig(activeConfig!.id, groupA.id))).rejects.toThrow('Cannot delete');

    // Cleanup
    await asTenant(groupA.id, () => prisma.node.delete({ where: { id: node.id } }));
    await prisma.user.delete({ where: { id: user.id } });
  });
});

describe('StatusConfig Reorder', () => {
  it('reorders statuses by ID list', async () => {
    const configs = await getStatusConfigs(groupA.id, layerConfigA.id);
    const reversed = [...configs].reverse().map((c) => c.id);

    const reordered = await reorderStatusConfigs(groupA.id, layerConfigA.id, reversed);
    expect(reordered[0].id).toBe(reversed[0]);
    expect(reordered[reordered.length - 1].id).toBe(reversed[reversed.length - 1]);
  });
});

describe('Multi-tenant Isolation', () => {
  it('group B cannot see group A statuses', async () => {
    await seedStatusConfigsForLayer(groupB.id, layerConfigB.id);

    const configsA = await getStatusConfigs(groupA.id, layerConfigA.id);
    const configsB = await getStatusConfigs(groupB.id, layerConfigB.id);

    // Both have defaults but they are different records
    expect(configsA.length).toBeGreaterThan(0);
    expect(configsB.length).toBeGreaterThan(0);

    const idsA = new Set(configsA.map((c) => c.id));
    const idsB = new Set(configsB.map((c) => c.id));
    // No overlap in IDs
    for (const id of idsA) {
      expect(idsB.has(id)).toBe(false);
    }
  });
});

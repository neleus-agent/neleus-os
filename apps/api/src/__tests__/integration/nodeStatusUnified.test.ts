/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — Unified Node Status System
 *
 * Verifies:
 * 1. Node lifecycle: create with first-by-sortOrder → update status → archive → restore
 * 2. Custom status: admin creates custom status → node uses it
 * 3. Status via updateNode: statusValue set directly, not via extension dual-write
 * 4. Extension isolation: updateNodeExtension does not affect statusValue
 * 5. Layer-specific: two layers can have different custom statuses
 * 6. Archive: statusValue unchanged, only isActive=false
 *
 * Requires: DATABASE_URL set in env.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../../lib/pgAdapter';
import {
  seedStatusConfigsForLayer,
  createStatusConfig,
  getFirstStatus,
} from '../../services/statusConfigService';
import * as nodeService from '../../services/nodeService';
import { generateTokenString } from '../../services/omnitrexIdService';
import { setTestKey, TEST_MASTER_KEY } from '../helpers/testKeys';
import { asTenant, tenantPerTest } from '../helpers/rlsTest';

// Node is RLS-protected: every test runs as this suite's tenant, and the hooks'
// Node calls are wrapped in asTenant, as an admin request would run them.
tenantPerTest(() => testGroupId);

let prisma: PrismaClient;
let testGroupId: string;
let testUserId: string;
let layerConfigId: string;
let layerConfigId2: string;
let domainCode: string;

beforeAll(async () => {
  setTestKey(TEST_MASTER_KEY);
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });

  // Create test group
  const group = await prisma.group.create({
    data: {
      name: 'Node Status Test Group',
      code: `NST-${Date.now()}`,
      omnitrexIdPrefix: generateTokenString(),
      contactEmail: 'nodestatus@test.local',
      // isActive:false — teardown cannot always hard-delete (audit rows are immutable);
      // an inactive group never surfaces in the tenant picker if it leaks past cleanup.
      isActive: false,
    },
  });
  testGroupId = group.id;

  // Create test user
  const user = await prisma.user.create({
    data: {
      email: `nodestatus-${Date.now()}@test.local`,
      passwordHash: 'test-hash',
      firstName: 'Status',
      lastName: 'Test',
      groupId: testGroupId,
      role: 'ADMIN',
    },
  });
  testUserId = user.id;

  // Create domain + layer configs
  const domainDef = await prisma.domainDefinition.findFirst({ where: { code: 'ORG' } });
  if (!domainDef) throw new Error('ORG domain not found — run seed');
  domainCode = domainDef.code;

  const domainConfig = await prisma.groupDomainConfig.create({
    data: {
      groupId: testGroupId,
      domainId: domainDef.id,
      isEnabled: true,
      goldenSource: 'OMNITREX',
    },
  });

  const layer1 = await prisma.groupLayerConfig.create({
    data: {
      groupDomainConfigId: domainConfig.id,
      level: 1,
      code: 'NST_L1',
      singularLabel: 'NST Layer 1',
      pluralLabel: 'NST Layer 1s',
      headLabel: 'NST Head 1',
    },
  });
  layerConfigId = layer1.id;

  const layer2 = await prisma.groupLayerConfig.create({
    data: {
      groupDomainConfigId: domainConfig.id,
      level: 2,
      code: 'NST_L2',
      singularLabel: 'NST Layer 2',
      pluralLabel: 'NST Layer 2s',
      headLabel: 'NST Head 2',
    },
  });
  layerConfigId2 = layer2.id;

  // Seed default statuses for both layers
  await seedStatusConfigsForLayer(testGroupId, layerConfigId);
  await seedStatusConfigsForLayer(testGroupId, layerConfigId2);
});

afterAll(async () => {
  // Cleanup — order matters for FK constraints. Best-effort: NodeAuditLog rows are
  // immutable at the DB level, so this delete chain can be blocked by
  // design. The group is created isActive:false, so anything that survives cleanup
  // stays out of the tenant picker.
  try {
    await asTenant(testGroupId, () => prisma.nodeAuditLog.deleteMany({ where: { node: { groupId: testGroupId } } }));
    await asTenant(testGroupId, () => prisma.node.deleteMany({ where: { groupId: testGroupId } }));
    await prisma.statusConfig.deleteMany({ where: { groupId: testGroupId } });
    await prisma.groupLayerConfig.deleteMany({
      where: { id: { in: [layerConfigId, layerConfigId2] } },
    });
    await prisma.groupDomainConfig.deleteMany({ where: { groupId: testGroupId } });
    await prisma.user.deleteMany({ where: { id: testUserId } });
    await prisma.group.deleteMany({ where: { id: testGroupId } });
  } catch {
    console.warn(`afterAll: best-effort cleanup blocked (immutable audit rows) — group ${testGroupId} left inactive`);
  }
  await prisma.$disconnect();
});

describe('Node Status Lifecycle', () => {
  let nodeId: string;

  it('creates a node with first-by-sortOrder statusValue', async () => {
    const firstStatus = await getFirstStatus(testGroupId, layerConfigId);

    const node = await asTenant(testGroupId, () => nodeService.createNode({
      name: 'Status Test Node',
      groupId: testGroupId,
      domainCode,
      layerLevel: 1,
      groupLayerConfigId: layerConfigId,
      createdById: testUserId,
    }));

    nodeId = node.id;
    expect(node.statusValue).toBe(firstStatus!.value);
  });

  it('updates statusValue on a node', async () => {
    const updated = await asTenant(testGroupId, () => nodeService.updateNode(nodeId, {
      statusValue: 'DRAFT',
      modifiedById: testUserId,
    }));

    expect(updated.statusValue).toBe('DRAFT');
  });

  it('archives a node — keeps statusValue unchanged, sets isActive=false', async () => {
    // Set a known statusValue first
    await asTenant(testGroupId, () => nodeService.updateNode(nodeId, {
      statusValue: 'DRAFT',
      modifiedById: testUserId,
    }));

    const archived = await asTenant(testGroupId, () => nodeService.archiveNode(nodeId, testUserId));

    expect(archived.isActive).toBe(false);
    // statusValue should be unchanged — not switched to ARCHIVED
    expect(archived.statusValue).toBe('DRAFT');
  });

  it('restores a node — keeps its pre-archive status (still valid vocabulary) + isActive=true', async () => {
    // The rule: restore keeps the pre-archive statusValue when it is still valid
    // and not ARCHIVED; only otherwise does it fall back to the scope's first status. The archive test
    // above left this node at DRAFT, which is valid vocabulary, so DRAFT is what restore must keep
    // (not the scope's first status).
    const restored = await asTenant(testGroupId, () => nodeService.restoreNode(nodeId, testUserId));

    expect(restored.isActive).toBe(true);
    expect(restored.statusValue).toBe('DRAFT');
    const firstStatus = await getFirstStatus(testGroupId, layerConfigId);
    expect(firstStatus!.value).not.toBe('DRAFT'); // otherwise this test could not tell the two rules apart
  });
});

describe('Custom Status Usage', () => {
  let nodeId: string;

  it('admin creates custom status for layer 1', async () => {
    const custom = await createStatusConfig({
      groupId: testGroupId,
      scopeKey: layerConfigId,
      groupLayerConfigId: layerConfigId,
      value: 'UNDER_REVIEW',
      label: 'Under Review',
    });

    expect(custom.value).toBe('UNDER_REVIEW');
  });

  it('node can use custom status', async () => {
    const node = await asTenant(testGroupId, () => nodeService.createNode({
      name: 'Custom Status Node',
      groupId: testGroupId,
      domainCode,
      layerLevel: 1,
      groupLayerConfigId: layerConfigId,
      createdById: testUserId,
      statusValue: 'UNDER_REVIEW',
    }));

    nodeId = node.id;
    expect(node.statusValue).toBe('UNDER_REVIEW');
  });

  it('node filters work on statusValue', async () => {
    const result = await asTenant(testGroupId, () => nodeService.listNodes({
      groupId: testGroupId,
      clientStatus: ['UNDER_REVIEW'],
    }));

    const found = result.nodes.find((n: any) => n.id === nodeId);
    expect(found).toBeDefined();
  });
});

describe('Layer-Specific Statuses', () => {
  it('layer 2 can have a different custom status than layer 1', async () => {
    const custom = await createStatusConfig({
      groupId: testGroupId,
      scopeKey: layerConfigId2,
      groupLayerConfigId: layerConfigId2,
      value: 'PENDING_APPROVAL',
      label: 'Pending Approval',
    });

    expect(custom.scopeKey).toBe(layerConfigId2);

    // Verify it doesn't appear in layer 1's configs
    const layer1Configs = await import('../../services/statusConfigService').then((m) =>
      m.getStatusConfigs(testGroupId, layerConfigId),
    );
    expect(layer1Configs.find((c) => c.value === 'PENDING_APPROVAL')).toBeUndefined();
  });
});

describe('Status set via updateNode (no dual-write)', () => {
  it('statusValue is set directly via updateNode, not via extension', async () => {
    // Create a node — gets default statusValue from first status config
    const node = await asTenant(testGroupId, () => nodeService.createNode({
      name: 'Direct Status Node',
      groupId: testGroupId,
      domainCode,
      layerLevel: 1,
      groupLayerConfigId: layerConfigId,
      createdById: testUserId,
    }));

    // Update statusValue directly on the node (DRAFT is a valid default status)
    await asTenant(testGroupId, () => nodeService.updateNode(node.id, { statusValue: 'DRAFT', modifiedById: testUserId }));
    const afterUpdate = await asTenant(testGroupId, () => prisma.node.findUnique({ where: { id: node.id } }));
    expect(afterUpdate?.statusValue).toBe('DRAFT');

    // Updating extension data should NOT change statusValue
    await asTenant(testGroupId, () => nodeService.updateNodeExtension(node.id, 'PROJECT' as any, {
      budget: 50000,
    }));
    const afterExtension = await asTenant(testGroupId, () => prisma.node.findUnique({ where: { id: node.id } }));
    expect(afterExtension?.statusValue).toBe('DRAFT');
  });
});

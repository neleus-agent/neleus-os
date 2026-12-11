/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The two-tenant fixture the RLS suites run on, so they need nothing from the database but its seeded domain
 * definitions: a fresh install and a long-lived one give them the same case.
 *
 *   tenant A: an ORG node (the org unit), a node in D1 and a node in D2 (two non-ORG domains), a link D2 -> D1,
 *             and four satellite rows (Node<Kind>Info) on the D2 node;
 *   tenant B: one ORG node.
 *
 * Both groups are created inactive. cleanup() removes what it can; immutable audit rows can keep a group.
 */
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../../lib/pgAdapter';
import { seedStatusConfigsForLayer } from '../../services/statusConfigService';
import * as nodeService from '../../services/nodeService';
import { generateTokenString } from '../../services/omnitrexIdService';
import { setTestKey, TEST_MASTER_KEY } from './testKeys';
import { asTenant } from './rlsTest';

export const D1 = 'RISK';
export const D2 = 'CTRL';

export interface RlsFixture {
  A: { group: string; d1: string; d2: string; target: string; source: string; org: string; allIds: string[] };
  B: { group: string; node: string };
  link: { sourceNodeId: string; targetNodeId: string; linkType: string; groupId: string };
  cleanup(): Promise<void>;
}

export async function createRlsFixture(label: string): Promise<RlsFixture> {
  setTestKey(TEST_MASTER_KEY);
  const prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  const stamp = `${label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const groups: string[] = [];

  async function tenant(name: string, domains: string[]) {
    const group = await prisma.group.create({
      data: { name, code: `${name}-${stamp}`.toUpperCase(), omnitrexIdPrefix: generateTokenString(), contactEmail: `${name}-${stamp}@test.local`.toLowerCase(), isActive: false },
    });
    groups.push(group.id);
    const admin = await prisma.user.create({
      data: { email: `${name}-admin-${stamp}@test.local`.toLowerCase(), passwordHash: 'test-hash', firstName: 'RLS', lastName: 'Admin', groupId: group.id, role: 'ADMIN' },
    });
    const layers: Record<string, string> = {};
    for (const code of domains) {
      const def = await prisma.domainDefinition.findFirst({ where: { code } });
      if (!def) throw new Error(`${code} domain not found: run the seed`);
      const cfg = await prisma.groupDomainConfig.create({ data: { groupId: group.id, domainId: def.id, isEnabled: true, goldenSource: 'OMNITREX' } });
      const layer = await prisma.groupLayerConfig.create({
        data: { groupDomainConfigId: cfg.id, level: 1, code: `RLS_${code}_L1`, singularLabel: `${code} item`, pluralLabel: `${code} items`, headLabel: `${code} head` },
      });
      await seedStatusConfigsForLayer(group.id, layer.id);
      layers[code] = layer.id;
    }
    const node = (domainCode: string, nodeName: string, orgUnitNodeId?: string) => asTenant(group.id, () => nodeService.createNode({
      name: nodeName, groupId: group.id, domainCode, layerLevel: 1, groupLayerConfigId: layers[domainCode], createdById: admin.id,
      ...(orgUnitNodeId ? { orgUnitNodeId } : {}),
    }));
    return { group: group.id, admin: admin.id, node };
  }

  const a = await tenant('rls-a', ['ORG', D1, D2]);
  const org = await a.node('ORG', 'RLS org unit');
  const target = await a.node(D1, 'RLS target in D1', org.id);
  const source = await a.node(D2, 'RLS source in D2', org.id);
  await asTenant(a.group, async () => {
    await prisma.nodeLink.create({ data: { sourceNodeId: source.id, targetNodeId: target.id, linkType: 'RELATES_TO', createdById: a.admin } });
    // Satellite rows on the D2 node: the ring test needs rows in more than three ring tables.
    const where = { nodeId: source.id };
    await prisma.nodeRiskInfo.upsert({ where, create: where, update: {} });
    await prisma.nodeControlInfo.upsert({ where, create: where, update: {} });
    await prisma.nodeProcessInfo.upsert({ where, create: where, update: {} });
    await prisma.nodeAssetInfo.upsert({ where, create: where, update: {} });
  });
  const b = await tenant('rls-b', ['ORG']);
  const bNode = await b.node('ORG', 'RLS tenant B node');

  const ids = await asTenant(a.group, () => prisma.node.findMany({ where: { groupId: a.group }, select: { id: true } }));
  return {
    A: { group: a.group, d1: D1, d2: D2, target: target.id, source: source.id, org: org.id, allIds: ids.map((n) => n.id) },
    B: { group: b.group, node: bNode.id },
    link: { sourceNodeId: source.id, targetNodeId: target.id, linkType: 'RELATES_TO', groupId: a.group },
    async cleanup() {
      for (const g of groups) {
        try {
          await asTenant(g, () => prisma.nodeLink.deleteMany({ where: { sourceNode: { groupId: g } } }));
          await asTenant(g, () => prisma.nodeAuditLog.deleteMany({ where: { node: { groupId: g } } }));
          await asTenant(g, () => prisma.node.deleteMany({ where: { groupId: g } }));
          await prisma.statusConfig.deleteMany({ where: { groupId: g } });
          await prisma.groupLayerConfig.deleteMany({ where: { groupDomainConfig: { groupId: g } } });
          await prisma.groupDomainConfig.deleteMany({ where: { groupId: g } });
          await prisma.user.deleteMany({ where: { groupId: g } });
          await prisma.group.deleteMany({ where: { id: g } });
        } catch {
          console.warn(`rlsFixture: best-effort cleanup blocked (immutable audit rows): group ${g} left inactive`);
        }
      }
      await prisma.$disconnect();
    },
  };
}

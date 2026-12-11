/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Create the install's organisation unit (called by tools/setup/neleus-setup.mjs).
 *
 *   SETUP_OWNER_EMAIL=<owner> SETUP_ORG_NAME=<--org> DATABASE_URL=<owner-role url> npx tsx prisma/setup-org-unit.ts
 *
 * Every record outside the ORG domain belongs to an organisation unit (an ORG record). A fresh install has
 * none, so nothing could be recorded, by the owner or an agent, until someone made one by hand. This step
 * makes one from --org, at the ORG domain's root layer as the tenant has it switched on (the lowest enabled
 * level, the same rule the API uses for a root node), with the owner as its head, through the ordinary node
 * service, so it gets its id, its status and its audit row like any other record.
 *
 * Idempotent: a tenant that already holds any ORG record is left alone (the owner may have made their own).
 */
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../src/lib/pgAdapter';
import { loadExtensions } from '../src/extensions';
import nodeService from '../src/services/nodeService';
import { normaliseEmail } from '../src/utils/email';

const prisma = new PrismaClient({ adapter: pgAdapter() });

async function main() {
  loadExtensions();
  const email = normaliseEmail(process.env.SETUP_OWNER_EMAIL);
  const name = process.env.SETUP_ORG_NAME?.trim();
  if (!email) throw new Error('set SETUP_OWNER_EMAIL (the owner setup created)');
  if (!name) throw new Error('set SETUP_ORG_NAME (the --org name)');
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true, groupId: true } });
  if (!user?.groupId) throw new Error(`no user ${email} with a tenant: run the owner step first`);

  const existing = await prisma.node.findFirst({
    where: { groupId: user.groupId, domainCode: 'ORG' },
    orderBy: [{ layerLevel: 'asc' }, { createdAt: 'asc' }],
    select: { omnitrexId: true, name: true, layerCode: true },
  });
  if (existing) {
    console.log(`  org unit: kept ${existing.omnitrexId} "${existing.name}" (${existing.layerCode})`);
    return;
  }

  const domain = await prisma.domainDefinition.findUnique({ where: { code: 'ORG' }, select: { id: true } });
  if (!domain) throw new Error('the ORG domain is not defined: run the reference-data step first');
  const config = await prisma.groupDomainConfig.findUnique({
    where: { groupId_domainId: { groupId: user.groupId, domainId: domain.id } },
    include: { layerConfigs: { where: { isEnabled: true }, orderBy: { level: 'asc' }, take: 1 } },
  });
  const root = config?.layerConfigs[0];
  if (!root) throw new Error('the tenant has no ORG layer switched on: run the domains step first');

  const node = await nodeService.createNode({
    groupId: user.groupId,
    groupLayerConfigId: root.id,
    domainCode: 'ORG',
    layerLevel: root.level,
    name,
    sourceSystem: 'neleus-setup',
    sourceId: 'org-unit',
    headId: user.id,
    createdById: user.id,
  });
  console.log(`  org unit: created ${node.omnitrexId} "${node.name}" (${root.code})`);
}

main()
  .catch((e) => { console.error('setup-org-unit failed:', e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); });

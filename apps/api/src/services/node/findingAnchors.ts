/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Where a FINDING node lands in a tenant: the FINDING domain's layers and an ORG unit to anchor it. Core, because
 * every writer of findings needs it, and a module reaches it through the plugin-sdk.
 */
import prisma from '../../lib/prisma';

export interface LayerCfg {
  id: string;
  level: number;
}

/** Resolve the FINDING domain's FCAT (category) + FIND (record) layer configs for a group. */
export async function resolveFindingLayers(groupId: string): Promise<{ fcat?: LayerCfg; find: LayerCfg }> {
  const rows = await prisma.groupLayerConfig.findMany({
    where: { groupDomainConfig: { groupId, domain: { code: 'FINDING' } } },
    select: { id: true, level: true, code: true },
  });
  const byCode: Record<string, LayerCfg> = {};
  for (const r of rows) byCode[r.code] = { id: r.id, level: r.level };
  if (!byCode.FIND) {
    throw new Error(
      'FINDING domain is not enabled for this group (no FIND layer). Enable it before writing findings.'
    );
  }
  return { fcat: byCode.FCAT, find: byCode.FIND };
}

/** An ORG unit node to anchor non-ORG nodes (createNode requires orgUnitNodeId). */
export async function resolveOrgUnit(groupId: string): Promise<string> {
  const org = await prisma.node.findFirst({
    where: { groupId, domainCode: 'ORG', groupLayerConfig: { code: { in: ['DEPT', 'ENTY', 'HOLD'] } } },
    select: { id: true },
    orderBy: { omnitrexId: 'asc' },
  });
  if (!org) throw new Error('No ORG unit node found in the group to anchor FINDING nodes.');
  return org.id;
}

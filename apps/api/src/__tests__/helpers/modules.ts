/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Switch modules on for a test tenant. A module is off for a tenant with no GroupModuleConfig row, so a suite
 * that exercises one enables it for its own group first. The ModuleDefinition row is a catalogue row, upserted
 * once; the tenant's config row goes with the group (onDelete: Cascade).
 */
import type { PrismaClient } from '@prisma/client';

export async function enableModulesFor(db: PrismaClient, groupId: string, codes: string[]): Promise<void> {
  for (const code of codes) {
    // Suites run in parallel, so on an empty database two of them can race to create the same catalogue row: the
    // loser's upsert fails on the unique code, and the row it wanted is then there to read.
    const def = await db.moduleDefinition.upsert({
      where: { code },
      update: {},
      create: { code, name: code, category: 'OPERATIONS', requiredDomains: [], requiredModules: [] },
    }).catch(async (e: { code?: string }) => {
      if (e?.code !== 'P2002') throw e;
      return db.moduleDefinition.findUniqueOrThrow({ where: { code } });
    });
    await db.groupModuleConfig.upsert({
      where: { groupId_moduleId: { groupId, moduleId: def.id } },
      update: { isEnabled: true },
      create: { groupId, moduleId: def.id, isEnabled: true },
    });
  }
}

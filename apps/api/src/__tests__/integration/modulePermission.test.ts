/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — per-user module permission enforcement.
 *
 * `UserModulePermission` is stored and settable; `checkExplicitModulePermission`
 * is what enforces it: it returns the verdict for an EXPLICIT row, or null when the
 * user has no override (so wiring it never restricts users who were never given one).
 *
 * Requires: DATABASE_URL set.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { checkExplicitModulePermission, setUserModulePermission } from '../../services/moduleService';

let prisma: PrismaClient;
const stamp = Date.now();
let groupId: string;
const users: Record<string, string> = {};

async function mkUser(label: string): Promise<string> {
  const u = await prisma.user.create({
    data: {
      email: `mod-${label}-${stamp}@test.local`,
      passwordHash: 'test-hash',
      firstName: 'Mod',
      lastName: label,
      groupId,
      role: 'EDITOR',
    },
  });
  return u.id;
}

beforeAll(async () => {
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  const group = await prisma.group.create({
    data: { name: 'ModPerm Test', code: `MP-${stamp}`, omnitrexIdPrefix: generateTokenString() },
  });
  groupId = group.id;
  users.none = await mkUser('none');
  users.viewer = await mkUser('viewer');
  users.editor = await mkUser('editor');
  users.noRow = await mkUser('norow');

  await setUserModulePermission(users.none, 'MODULE_A', groupId, 'NONE');
  await setUserModulePermission(users.viewer, 'MODULE_A', groupId, 'VIEWER');
  await setUserModulePermission(users.editor, 'MODULE_A', groupId, 'EDITOR');
});

afterAll(async () => {
  if (groupId) {
    // A module permission change writes a chained audit row. Audit rows are append-only for
    // the app role, so teardown removes them on the owner connection, as auditChain.test.ts does.
    if (process.env.MIGRATION_DATABASE_URL) {
      const privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });
      await privileged.auditLog.deleteMany({ where: { groupId } });
      await privileged.$disconnect();
    }
    await prisma.userModulePermission.deleteMany({ where: { groupId } });
    await prisma.user.deleteMany({ where: { groupId } });
    await prisma.group.deleteMany({ where: { id: groupId } });
  }
  await prisma.$disconnect();
});

describe('checkExplicitModulePermission', () => {
  it('returns null when the user has NO explicit row (no behavior change for them)', async () => {
    expect(await checkExplicitModulePermission(users.noRow, 'MODULE_A', 'read')).toBeNull();
    expect(await checkExplicitModulePermission(users.noRow, 'MODULE_A', 'write')).toBeNull();
  });

  it('NONE denies every action', async () => {
    expect(await checkExplicitModulePermission(users.none, 'MODULE_A', 'read')).toBe(false);
    expect(await checkExplicitModulePermission(users.none, 'MODULE_A', 'write')).toBe(false);
    expect(await checkExplicitModulePermission(users.none, 'MODULE_A', 'admin')).toBe(false);
  });

  it('VIEWER allows read but denies write/admin', async () => {
    expect(await checkExplicitModulePermission(users.viewer, 'MODULE_A', 'read')).toBe(true);
    expect(await checkExplicitModulePermission(users.viewer, 'MODULE_A', 'write')).toBe(false);
    expect(await checkExplicitModulePermission(users.viewer, 'MODULE_A', 'admin')).toBe(false);
  });

  it('EDITOR allows read + write but denies admin', async () => {
    expect(await checkExplicitModulePermission(users.editor, 'MODULE_A', 'read')).toBe(true);
    expect(await checkExplicitModulePermission(users.editor, 'MODULE_A', 'write')).toBe(true);
    expect(await checkExplicitModulePermission(users.editor, 'MODULE_A', 'admin')).toBe(false);
  });

  it('is scoped per module — a MODULE_A row says nothing about MODULE_B', async () => {
    expect(await checkExplicitModulePermission(users.none, 'MODULE_B', 'read')).toBeNull();
  });
});

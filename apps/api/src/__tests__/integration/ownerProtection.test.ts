/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — the OWNER.
 *
 * A fresh inactive tenant with a real owner, an ADMIN and a VIEWER. Proves the control
 * (authorityService.ownerRefusal) refuses every act owner protection forbids and allows the ones it permits,
 * and that the SQL backstop under it refuses too and maps to 409, not a 500.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { ownerRefusal, ownerConstraintRefusal } from '../../services/authorityService';

let prisma: PrismaClient;
let privileged: PrismaClient;
const stamp = Date.now();
let groupId = '';
let ownerId = '';
let adminId = '';
let viewerId = '';

beforeAll(async () => {
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is not set — teardown needs the owner role');
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });
  const group = await prisma.group.create({
    data: { name: 'Owner protection', code: `OWN-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  groupId = group.id;
  const mk = (tag: string, role: 'ADMIN' | 'VIEWER', isOwner = false) => prisma.user.create({
    data: { email: `own-${tag}-${stamp}@test.local`, passwordHash: 'h', firstName: tag, lastName: 'T', groupId, role, isOwner },
  });
  ownerId = (await mk('owner', 'ADMIN', true)).id;
  adminId = (await mk('admin', 'ADMIN')).id;
  viewerId = (await mk('viewer', 'VIEWER')).id;
});

afterAll(async () => {
  try {
    // The owner row is undeletable by design; teardown clears the flag first, explicitly, in test code only.
    // The owner flag cannot be cleared by any UPDATE (trigger, 20261021120000); teardown skips triggers
    // for this one statement on the owner connection, which the runtime role cannot do.
    await privileged.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = replica");
      await tx.user.updateMany({ where: { groupId }, data: { isOwner: false } });
    });
    await prisma.user.deleteMany({ where: { groupId } });
    await prisma.group.deleteMany({ where: { id: groupId } });
  } catch (err) {
    console.warn(`cleanup: group ${groupId} left inactive — ${(err as Error).message}`);
  }
  await prisma.$disconnect();
  await privileged.$disconnect();
});

describe('the control refuses what owner protection forbids', () => {
  it.each([
    ['an ADMIN demoting the owner', () => ownerRefusal(adminId, { targetIds: [ownerId], newRole: 'EDITOR' }), 'OWNER_PROTECTED'],
    ['an ADMIN deactivating / terminating / deleting the owner', () => ownerRefusal(adminId, { targetIds: [ownerId] }), 'OWNER_PROTECTED'],
    ['a bulk act that includes the owner', () => ownerRefusal(adminId, { targetIds: [viewerId, ownerId] }), 'OWNER_PROTECTED'],
    ['the owner demoting itself (transfer is v0.1)', () => ownerRefusal(ownerId, { targetIds: [ownerId], newRole: 'VIEWER' }), 'OWNER_PROTECTED'],
    ['an ADMIN creating an ADMIN', () => ownerRefusal(adminId, { creatingRole: 'ADMIN' }), 'OWNER_ONLY'],
    ['an ADMIN promoting a VIEWER to ADMIN', () => ownerRefusal(adminId, { targetIds: [viewerId], newRole: 'ADMIN' }), 'OWNER_ONLY'],
    ['an ADMIN demoting another ADMIN', () => ownerRefusal(viewerId, { targetIds: [adminId], newRole: 'VIEWER' }), 'OWNER_ONLY'],
  ])('refuses %s', async (_label, fn, reason) => {
    expect(await fn()).toMatchObject({ status: 403, reason });
  });

  it.each([
    ['the owner making an ADMIN', () => ownerRefusal(ownerId, { targetIds: [viewerId], newRole: 'ADMIN' })],
    ['the owner unmaking an ADMIN', () => ownerRefusal(ownerId, { targetIds: [adminId], newRole: 'EDITOR' })],
    ['an ADMIN changing a VIEWER to EDITOR', () => ownerRefusal(adminId, { targetIds: [viewerId], newRole: 'EDITOR' })],
    ['an ADMIN deactivating a VIEWER', () => ownerRefusal(adminId, { targetIds: [viewerId] })],
    ['a malformed target list (left to the handler)', () => ownerRefusal(adminId, { targetIds: 'abc' as any })],
  ])('allows %s', async (_label, fn) => {
    expect(await fn()).toBeNull();
  });
});

describe('the SQL backstop under it', () => {
  const res = () => { const r: any = {}; r.status = (c: number) => { r.code = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };

  it('refuses demoting the owner and maps to 409 OWNER_PROTECTED', async () => {
    const err = await prisma.user.update({ where: { id: ownerId }, data: { role: 'EDITOR' } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    const r = res();
    expect(ownerConstraintRefusal(err, r)).toBe(true);
    expect(r.code).toBe(409);
    expect(r.body).toMatchObject({ reason: 'OWNER_PROTECTED' });
  });

  it('refuses deleting the owner (trigger) and maps to 409', async () => {
    const err = await prisma.user.delete({ where: { id: ownerId } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(ownerConstraintRefusal(err, res())).toBe(true);
  });

  it('refuses clearing the owner flag and maps to 409', async () => {
    const err = await prisma.user.update({ where: { id: ownerId }, data: { isOwner: false } }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(ownerConstraintRefusal(err, res())).toBe(true);
  });

  it('does not swallow an unrelated error', () => {
    expect(ownerConstraintRefusal(new Error('connection reset'), res())).toBe(false);
  });
});

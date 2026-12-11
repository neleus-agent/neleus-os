/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — audit hash-chain tamper-evidence.
 *
 * A fresh group = a fresh chain. We write chained entries, confirm verify passes,
 * then prove that editing a value (bad-hash) and deleting a row (broken-link) are
 * both detected. Requires DATABASE_URL + AUDIT_CHAIN_KEY/JWT_SECRET set.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THE TAMPER STEPS USE A SECOND CONNECTION.
 *
 * The app connects as `neleus_app`, which holds INSERT+SELECT and nothing else on `NodeAuditLog`
 * (audit rows are immutable for the app role). So the app client cannot perform the tamper these
 * tests exist to detect: a tamper-evidence proof that cannot tamper is an inert control, and it
 * reads as a red test (`permission denied for table NodeAuditLog`) rather than as a dark one.
 *
 * The tamper therefore runs as `MIGRATION_DATABASE_URL`'s owner role, which is also the HONEST threat
 * model: hash-chaining exists for the actor who reaches the database directly, because the actor
 * who cannot write the table needs no chain to stop them. Both halves are asserted — the app
 * role is REFUSED, and the privileged tamper IS DETECTED — so neither can rot into the other.
 *
 * ⚠ THE SAME HOLDS FOR THE SYSTEM TRAIL. `AuditLog` — the SYSTEM audit trail, where user creation,
 * permission changes and terminations land — must grant `neleus_app` INSERT+SELECT only, exactly as
 * `NodeAuditLog` does. A system test that tampers through the app client and passes is THE ALARM: it
 * passes only when the control its sibling has is missing. Migration
 * 20260731120000_audit_append_only_system_trail sets the grant, and the assertion below refuses the
 * mutation rather than documenting it.
 *
 * The grants, as measured on the database:
 *   NodeAuditLog       · neleus_app → INSERT, SELECT
 *   AuditLog           · neleus_app → INSERT, SELECT
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { createNodeAuditLog, createSystemAuditLog, type AuditLogContext } from '../../services/auditService';
import { verifyNodeAuditChain, verifySystemAuditChain } from '../../services/auditChain';

let prisma: PrismaClient;
/**
 * The owner-role connection used ONLY to perform tampers. Never used to read a verification result:
 * the verifier must always be handed the ordinary app client, or the test would be proving something
 * about a connection no request ever uses.
 */
let privileged: PrismaClient;
const stamp = Date.now();

/**
 * Absent MIGRATION_DATABASE_URL there is no way to tamper at all, and the tamper assertions would
 * pass vacuously. Refused loudly instead — the same rule the CI harness applies to its own
 * non-hermetic checks: a check that quietly skips itself is the inert control this suite exists to
 * prevent.
 */
const TAMPER_URL = process.env.MIGRATION_DATABASE_URL;

beforeAll(() => {
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || process.env.JWT_SECRET || 'test-audit-key';
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  if (!TAMPER_URL) {
    throw new Error(
      'MIGRATION_DATABASE_URL is not set — the tamper steps cannot run, and passing without them would '
      + 'assert nothing. Set it (the owner role) or exclude this file deliberately, never silently.'
    );
  }
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: TAMPER_URL }), log: [] });
});

afterAll(async () => {
  await prisma.$disconnect();
  await privileged?.$disconnect();
});

async function freshTenant(tag: string): Promise<AuditLogContext> {
  const group = await prisma.group.create({
    // isActive:false — teardown cannot always hard-delete (audit rows are immutable);
    // an inactive group never surfaces in the tenant picker if it leaks past cleanup.
    data: { name: `Audit ${tag}`, code: `AUD-${tag}-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  const user = await prisma.user.create({
    data: { email: `audit-${tag}-${stamp}@test.local`, passwordHash: 'h', firstName: 'A', lastName: tag, groupId: group.id, role: 'ADMIN' },
  });
  return { userId: user.id, groupId: group.id };
}

async function cleanup(groupId: string) {
  // Audit rows are append-only for the APP role by design, on both trails — so teardown deletes them on
  // the owner connection instead of asking for a grant the runtime must never hold. An orphan tenant
  // left behind by a blocked teardown is never evidence that the clamp is wrong, only that teardown
  // used the wrong connection. Never relax the grant to make a test tidy up.
  // The group is created isActive:false, so anything that still survives stays out of the tenant picker.
  try {
    await privileged.nodeAuditLog.deleteMany({ where: { groupId } });
    await privileged.auditLog.deleteMany({ where: { groupId } });
    await prisma.user.deleteMany({ where: { groupId } });
    await prisma.group.deleteMany({ where: { id: groupId } });
  } catch (err) {
    console.warn(`cleanup: group ${groupId} left inactive — ${(err as Error).message}`);
  }
}

describe('node audit chain', () => {
  it('verifies a clean chain, then detects an edited value (bad-hash)', async () => {
    const ctx = await freshTenant('n1');
    try {
      await createNodeAuditLog(null, 'CREATED', ctx, 'name', null, 'Alpha');
      await createNodeAuditLog(null, 'UPDATED', ctx, 'name', 'Alpha', 'Beta');
      await createNodeAuditLog(null, 'UPDATED', ctx, 'status', 'LIVE', 'ARCHIVED');

      const clean = await verifyNodeAuditChain(prisma, ctx.groupId);
      expect(clean.ok).toBe(true);
      expect(clean.checked).toBe(3);

      const middle = (await prisma.nodeAuditLog.findMany({
        where: { groupId: ctx.groupId }, orderBy: { createdAt: 'asc' }, select: { id: true },
      }))[1];

      // FIRST CONTROL — the app role cannot rewrite an audit row at all. Asserted as a
      // REFUSAL, because that is the only way to notice the day the grant is widened: a chain that is
      // merely tamper-EVIDENT still lets the application forge history and be caught later, while this
      // stops it happening. Testing the allowed path would prove nothing about either.
      await expect(
        prisma.nodeAuditLog.update({ where: { id: middle.id }, data: { newValue: JSON.stringify('Forged') } })
      ).rejects.toThrow(/permission denied/i);

      // SECOND CONTROL — and for the actor the chain actually exists for, who has the table anyway,
      // the forgery is DETECTED. Tampered privileged, verified through the ordinary app client.
      await privileged.nodeAuditLog.update({ where: { id: middle.id }, data: { newValue: JSON.stringify('Forged') } });

      const tampered = await verifyNodeAuditChain(prisma, ctx.groupId);
      expect(tampered.ok).toBe(false);
      expect(tampered.brokenAt?.reason).toBe('bad-hash');
      expect(tampered.brokenAt?.id).toBe(middle.id);
    } finally {
      await cleanup(ctx.groupId);
    }
  });

  it('detects a deleted row (broken-link)', async () => {
    const ctx = await freshTenant('n2');
    try {
      await createNodeAuditLog(null, 'CREATED', ctx, 'name', null, 'One');
      await createNodeAuditLog(null, 'UPDATED', ctx, 'name', 'One', 'Two');
      await createNodeAuditLog(null, 'UPDATED', ctx, 'name', 'Two', 'Three');

      const ids = (await prisma.nodeAuditLog.findMany({
        where: { groupId: ctx.groupId }, orderBy: { createdAt: 'asc' }, select: { id: true },
      })).map((r) => r.id);

      // Same two controls, on the delete arm. A DELETE grant would be worse than an UPDATE one: a
      // removed row leaves no forged value to hash-check, only a gap.
      await expect(prisma.nodeAuditLog.delete({ where: { id: ids[1] } })).rejects.toThrow(/permission denied/i);
      await privileged.nodeAuditLog.delete({ where: { id: ids[1] } }); // remove the middle link

      const res = await verifyNodeAuditChain(prisma, ctx.groupId);
      expect(res.ok).toBe(false);
      expect(res.brokenAt?.reason).toBe('broken-link');
    } finally {
      await cleanup(ctx.groupId);
    }
  });
});

describe('system audit chain', () => {
  it('refuses an app-role rewrite or delete of a system audit row', async () => {
    // A GREEN TAMPER THROUGH THE APP CLIENT WOULD BE THE ALARM. If `AuditLog` granted neleus_app
    // UPDATE or DELETE where `NodeAuditLog` grants neither, a tamper performed through the app client
    // would be permitted rather than detected. `AuditLog` is where user creation, permission changes and
    // terminations land, so it is if anything the more sensitive of the two.
    //
    // Asserted as a REFUSAL on both arms, for the same reason the node-chain tests are: it is the
    // only form that notices the day the grant widens back. A chain that is merely tamper-EVIDENT still
    // lets the application forge history and be caught afterwards; this stops it being written.
    const ctx = await freshTenant('s0');
    try {
      await createSystemAuditLog('CREATE_USER', ctx, 'User', 'u-0', { email: 'a@b.c', role: 'VIEWER' });
      const row = (await prisma.auditLog.findMany({
        where: { groupId: ctx.groupId }, orderBy: { createdAt: 'asc' }, select: { id: true },
      }))[0];
      await expect(
        prisma.auditLog.update({ where: { id: row.id }, data: { action: 'DELETE_USER' } })
      ).rejects.toThrow(/permission denied/i);
      await expect(
        prisma.auditLog.delete({ where: { id: row.id } })
      ).rejects.toThrow(/permission denied/i);
    } finally {
      await cleanup(ctx.groupId);
    }
  });

  it('verifies a clean chain incl. JSON details, then detects tampering', async () => {
    const ctx = await freshTenant('s1');
    try {
      await createSystemAuditLog('CREATE_USER', ctx, 'User', 'u-1', { email: 'x@y.z', role: 'EDITOR' });
      await createSystemAuditLog('UPDATE_USER', ctx, 'User', 'u-1', { field: 'role', from: 'EDITOR', to: 'ADMIN' });

      const clean = await verifySystemAuditChain(prisma, ctx.groupId);
      expect(clean.ok).toBe(true);
      expect(clean.checked).toBe(2);

      const first = (await prisma.auditLog.findMany({
        where: { groupId: ctx.groupId }, orderBy: { createdAt: 'asc' }, select: { id: true },
      }))[0];
      // Tampered PRIVILEGED, deliberately: the app role is refused (the test above). The chain
      // property under test is "a direct-database forgery is detected", so it is tested by the
      // route a direct-database actor would take.
      await privileged.auditLog.update({ where: { id: first.id }, data: { action: 'DELETE_USER' } });

      const tampered = await verifySystemAuditChain(prisma, ctx.groupId);
      expect(tampered.ok).toBe(false);
      expect(tampered.brokenAt?.reason).toBe('bad-hash');
    } finally {
      await cleanup(ctx.groupId);
    }
  });
});

describe('forgery drill — every way to forge a chain row is refused', () => {
  it('detects a planted NULL-hash row (unchained-row) while tolerating genuine legacy rows', async () => {
    const ctx = await freshTenant('g2a');
    try {
      // Genuine legacy shape: unchained rows BEFORE the chain's first signed row (forward-only
      // design). Planted via the owner role because the app has never legitimately written a
      // NULL-hash row since chaining shipped.
      await privileged.nodeAuditLog.create({
        data: { groupId: ctx.groupId, userId: ctx.userId, action: 'CREATED', aiGenerated: false },
      });
      await createNodeAuditLog(null, 'CREATED', ctx, 'name', null, 'Alpha');
      await createNodeAuditLog(null, 'UPDATED', ctx, 'name', 'Alpha', 'Beta');

      const clean = await verifyNodeAuditChain(prisma, ctx.groupId);
      expect(clean.ok).toBe(true);
      expect(clean.checked).toBe(2);
      expect(clean.skippedLegacy).toBe(1); // reported, never silent

      // THE HOLE: if a NULL-hash row planted AFTER the chain started were skipped silently, an
      // attacker with row-write could grow history the verifier blessed. seq is
      // DB-assigned, so a post-chain NULL row cannot be legacy. Must FAIL.
      const planted = await privileged.nodeAuditLog.create({
        data: { groupId: ctx.groupId, userId: ctx.userId, action: 'UPDATED', aiGenerated: false },
      });
      const tampered = await verifyNodeAuditChain(prisma, ctx.groupId);
      expect(tampered.ok).toBe(false);
      expect(tampered.brokenAt?.reason).toBe('unchained-row');
      expect(tampered.brokenAt?.id).toBe(planted.id);
    } finally {
      await cleanup(ctx.groupId);
    }
  });

  it('verifies across a key rotation via the retired keyring — and fails when the old key is dropped', async () => {
    const ctx = await freshTenant('g2b');
    const savedKey = process.env.AUDIT_CHAIN_KEY;
    const savedRetired = process.env.AUDIT_CHAIN_KEYS_RETIRED;
    try {
      process.env.AUDIT_CHAIN_KEY = 'era-one-key';
      delete process.env.AUDIT_CHAIN_KEYS_RETIRED;
      await createNodeAuditLog(null, 'CREATED', ctx, 'name', null, 'One');
      await createNodeAuditLog(null, 'UPDATED', ctx, 'name', 'One', 'Two');

      // Rotation: fresh current key, old value retired. New rows sign under the new key and chain
      // onto the old tip (prevHash is a stored column — linkage is key-independent).
      process.env.AUDIT_CHAIN_KEY = 'era-two-key';
      process.env.AUDIT_CHAIN_KEYS_RETIRED = 'era-one-key';
      await createNodeAuditLog(null, 'UPDATED', ctx, 'name', 'Two', 'Three');

      const across = await verifyNodeAuditChain(prisma, ctx.groupId);
      expect(across.ok).toBe(true);
      expect(across.checked).toBe(3);

      // Polarity control: the keyring must be LOAD-BEARING. Drop the retired key and the old
      // segment must stop verifying — otherwise the rotation test above proves nothing.
      delete process.env.AUDIT_CHAIN_KEYS_RETIRED;
      const dropped = await verifyNodeAuditChain(prisma, ctx.groupId);
      expect(dropped.ok).toBe(false);
      expect(dropped.brokenAt?.reason).toBe('bad-hash');
    } finally {
      if (savedKey === undefined) delete process.env.AUDIT_CHAIN_KEY; else process.env.AUDIT_CHAIN_KEY = savedKey;
      if (savedRetired === undefined) delete process.env.AUDIT_CHAIN_KEYS_RETIRED; else process.env.AUDIT_CHAIN_KEYS_RETIRED = savedRetired;
      await cleanup(ctx.groupId);
    }
  });
});

describe('concurrency (per-chain advisory lock + seq ordering)', () => {
  it('keeps a single chain intact under concurrent appends — no fork', async () => {
    const ctx = await freshTenant('c1');
    const N = 25;
    try {
      // Fire N appends to the SAME chain concurrently. Without the per-chain
      // advisory lock these race on the tip and fork (broken-link); with it,
      // they serialize and the chain verifies clean. seq (not createdAt) is the
      // authoritative order, so near-identical timestamps cannot misorder verify.
      await Promise.all(
        Array.from({ length: N }, (_, i) =>
          createNodeAuditLog(null, 'UPDATED', ctx, 'name', `v${i}`, `v${i + 1}`),
        ),
      );

      const res = await verifyNodeAuditChain(prisma, ctx.groupId);
      expect(res.ok).toBe(true);
      expect(res.checked).toBe(N);

      // seq must be strictly increasing in chain order (sanity on the new column).
      const rows = await prisma.nodeAuditLog.findMany({
        where: { groupId: ctx.groupId }, orderBy: { seq: 'asc' }, select: { seq: true },
      });
      for (let i = 1; i < rows.length; i++) expect(rows[i].seq).toBeGreaterThan(rows[i - 1].seq);
    } finally {
      await cleanup(ctx.groupId);
    }
  });
});

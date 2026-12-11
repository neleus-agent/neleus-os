/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Tip-anchor drill, refusal-shaped. The chain verifier is BLIND to tail truncation
 * and whole-chain deletion (a shorter or absent chain re-verifies clean); the signed anchors are the
 * control that notices. Every case here first proves the chain verifier alone stays green after the
 * tamper — the blindness is the reason the anchor exists, so it is asserted, not assumed — then
 * proves the anchor pass goes red.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { createNodeAuditLog, type AuditLogContext } from '../../services/auditService';
import { verifyNodeAuditChain } from '../../services/auditChain';
import { checkAndAdvanceAnchors } from '../../services/auditChainAnchors';

let prisma: PrismaClient;
let privileged: PrismaClient;
const stamp = Date.now();
let anchorFile: string;

const TAMPER_URL = process.env.MIGRATION_DATABASE_URL;

beforeAll(() => {
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || 'anchor-test-key';
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  if (!TAMPER_URL) {
    throw new Error('MIGRATION_DATABASE_URL is not set — the tamper steps cannot run; set it or exclude this file deliberately, never silently.');
  }
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: TAMPER_URL }), log: [] });
});

beforeEach(() => {
  // A fresh anchor file per test: the anchor store is stateful by design, and cross-test residue
  // would let one case's anchors mask another's regression.
  anchorFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'audit-anchors-')), 'anchors.json');
  process.env.AUDIT_CHAIN_ANCHOR_PATH = anchorFile;
});

afterAll(async () => {
  delete process.env.AUDIT_CHAIN_ANCHOR_PATH;
  await prisma.$disconnect();
  await privileged?.$disconnect();
});

async function freshTenant(tag: string): Promise<AuditLogContext> {
  const group = await prisma.group.create({
    data: { name: `Anchor ${tag}`, code: `ANC-${tag}-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  const user = await prisma.user.create({
    data: { email: `anchor-${tag}-${stamp}@test.local`, passwordHash: 'h', firstName: 'A', lastName: tag, groupId: group.id, role: 'ADMIN' },
  });
  return { userId: user.id, groupId: group.id };
}

async function cleanup(groupId: string) {
  try {
    await privileged.nodeAuditLog.deleteMany({ where: { groupId } });
    await privileged.auditLog.deleteMany({ where: { groupId } });
    await prisma.user.deleteMany({ where: { groupId } });
    await prisma.group.deleteMany({ where: { id: groupId } });
  } catch (err) {
    console.warn(`cleanup: group ${groupId} left inactive — ${(err as Error).message}`);
  }
}

const scopeFailures = (r: Awaited<ReturnType<typeof checkAndAdvanceAnchors>>, groupId: string) =>
  r.failures.filter((f) => f.scope === `node:${groupId}`);

describe('audit-chain tip anchors', () => {
  it('detects tail truncation the chain verifier is blind to (anchor-mismatch)', async () => {
    const ctx = await freshTenant('t1');
    try {
      await createNodeAuditLog(null, 'CREATED', ctx, 'name', null, 'One');
      await createNodeAuditLog(null, 'UPDATED', ctx, 'name', 'One', 'Two');
      await createNodeAuditLog(null, 'UPDATED', ctx, 'name', 'Two', 'Three');

      // Sweep 1: clean verify + anchors advance onto the tip.
      expect((await verifyNodeAuditChain(prisma, ctx.groupId)).ok).toBe(true);
      const first = await checkAndAdvanceAnchors(prisma);
      expect(scopeFailures(first, ctx.groupId)).toEqual([]);
      expect(first.advanced).toBeGreaterThan(0);

      // The attack: delete the TAIL row (no key needed — this is the forgery the HMAC cannot see).
      const tip = await privileged.nodeAuditLog.findFirst({
        where: { groupId: ctx.groupId }, orderBy: { seq: 'desc' }, select: { id: true },
      });
      await privileged.nodeAuditLog.delete({ where: { id: tip!.id } });

      // BLINDNESS ASSERTED: the truncated chain still verifies clean — this is exactly why anchors exist.
      expect((await verifyNodeAuditChain(prisma, ctx.groupId)).ok).toBe(true);

      // DETECTION: the anchored tip row is gone → anchor-mismatch, and the anchor must NOT advance.
      const second = await checkAndAdvanceAnchors(prisma);
      expect(scopeFailures(second, ctx.groupId).map((f) => f.reason)).toEqual(['anchor-mismatch']);
      const third = await checkAndAdvanceAnchors(prisma); // still failing — no silent self-heal
      expect(scopeFailures(third, ctx.groupId).map((f) => f.reason)).toEqual(['anchor-mismatch']);
    } finally {
      await cleanup(ctx.groupId);
    }
  });

  it('detects whole-chain deletion (chain-vanished)', async () => {
    const ctx = await freshTenant('t2');
    try {
      await createNodeAuditLog(null, 'CREATED', ctx, 'name', null, 'Only');
      await checkAndAdvanceAnchors(prisma);

      await privileged.nodeAuditLog.deleteMany({ where: { groupId: ctx.groupId } });

      // Blindness asserted: an empty chain "verifies" (nothing to walk)…
      const walked = await verifyNodeAuditChain(prisma, ctx.groupId);
      expect(walked.ok).toBe(true);
      expect(walked.checked).toBe(0);
      // …and the anchor is what remembers the chain existed.
      const r = await checkAndAdvanceAnchors(prisma);
      expect(scopeFailures(r, ctx.groupId).map((f) => f.reason)).toEqual(['chain-vanished']);
    } finally {
      await cleanup(ctx.groupId);
    }
  });

  it('refuses a hand-edited anchor file (bad-anchor-sig) — the anchor store is not writable without the key', async () => {
    const ctx = await freshTenant('t3');
    try {
      await createNodeAuditLog(null, 'CREATED', ctx, 'name', null, 'One');
      await createNodeAuditLog(null, 'UPDATED', ctx, 'name', 'One', 'Two');
      await checkAndAdvanceAnchors(prisma);

      // The attack: rewrite the anchor to bless a shorter chain (what a truncating attacker would
      // need to do next). Without AUDIT_CHAIN_KEY the signature cannot be recomputed.
      const file = JSON.parse(fs.readFileSync(anchorFile, 'utf8'));
      const scope = `node:${ctx.groupId}`;
      file.anchors[scope].tipSeq = file.anchors[scope].tipSeq - 1;
      fs.writeFileSync(anchorFile, JSON.stringify(file));

      const r = await checkAndAdvanceAnchors(prisma);
      expect(scopeFailures(r, ctx.groupId).map((f) => f.reason)).toEqual(['bad-anchor-sig']);
    } finally {
      await cleanup(ctx.groupId);
    }
  });

  it('freezes the anchor of a chain whose verify failed (doNotAdvance) instead of re-anchoring a tampered tip', async () => {
    const ctx = await freshTenant('t4');
    try {
      await createNodeAuditLog(null, 'CREATED', ctx, 'name', null, 'One');
      await checkAndAdvanceAnchors(prisma);
      const before = JSON.parse(fs.readFileSync(anchorFile, 'utf8')).anchors[`node:${ctx.groupId}`];

      await createNodeAuditLog(null, 'UPDATED', ctx, 'name', 'One', 'Two');
      // The sweep found this chain broken (simulated via doNotAdvance, exactly how runAuditChainSweep
      // wires it) — the anchor must stay at the last KNOWN-GOOD tip as evidence.
      const r = await checkAndAdvanceAnchors(prisma, new Set([`node:${ctx.groupId}`]));
      expect(scopeFailures(r, ctx.groupId)).toEqual([]);
      const after = JSON.parse(fs.readFileSync(anchorFile, 'utf8')).anchors[`node:${ctx.groupId}`];
      expect(after).toEqual(before);
    } finally {
      await cleanup(ctx.groupId);
    }
  });
});

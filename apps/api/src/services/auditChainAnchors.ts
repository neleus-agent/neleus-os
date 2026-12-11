/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Audit-chain tip anchors — the truncation detector the hash chain cannot be.
 *
 * A hash chain proves no row INSIDE it was edited, deleted or reordered — but a chain whose TAIL is
 * deleted, or a chain deleted WHOLE, re-verifies perfectly: the verifier just sees a shorter (or no)
 * chain. Detection needs memory of where the tip used to be, held somewhere the DB writer cannot
 * reach and signed with a key the DB writer does not hold. This module records, per chain, the
 * highest verified tip {seq, entryHash} in a SIGNED file OUTSIDE the database
 * (apps/api/var/audit-chain-anchors.json, override AUDIT_CHAIN_ANCHOR_PATH); the nightly sweep then
 * fails any chain that no longer contains its anchored tip.
 *
 * Threat model, stated honestly (same as the chain itself): tamper-EVIDENT against an adversary
 * without AUDIT_CHAIN_KEY — a DB-only attacker cannot truncate unnoticed (the anchored row vanishes)
 * and cannot rewrite the anchor file (no key → no valid sig). An adversary holding both the box and
 * the key defeats this by construction; closing that needs an off-box key vault, not this file.
 *
 * Operator re-anchor (a LEGITIMATE reset, e.g. an intentional purge): delete the scope's entry from
 * the anchor file by hand — the next sweep re-anchors the current tip. Deliberately manual: the
 * sweep itself must never "fix" a regression it was built to report.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Prisma, PrismaClient } from '@prisma/client';
import { extensionAuditChains } from './auditChain';

type Db = PrismaClient | Prisma.TransactionClient;

const SYSTEM_CHAIN = '_system';

// apps/api/var/ — resolves identically from src/services (ts-node-dev) and dist/services (tsc build):
// two levels up is the package root either way. Env override for tests and packaged deployments.
function anchorPath(): string {
  return process.env.AUDIT_CHAIN_ANCHOR_PATH || path.resolve(__dirname, '..', '..', 'var', 'audit-chain-anchors.json');
}

function keyring(): string[] {
  const current = process.env.AUDIT_CHAIN_KEY;
  if (!current) throw new Error('AUDIT_CHAIN_KEY must be set for audit anchoring');
  const retired = (process.env.AUDIT_CHAIN_KEYS_RETIRED || '').split(',').map((s) => s.trim()).filter(Boolean);
  return [current, ...retired];
}

export interface AnchorEntry { tipSeq: number; tipHash: string; at: string; sig: string }
interface AnchorFile { v: 1; anchors: Record<string, AnchorEntry> }

const sigMsg = (scope: string, tipSeq: number, tipHash: string) => `${scope}|${tipSeq}|${tipHash}`;

function signAnchor(scope: string, tipSeq: number, tipHash: string): string {
  return crypto.createHmac('sha256', keyring()[0]).update(sigMsg(scope, tipSeq, tipHash)).digest('hex');
}

function anchorSigValid(scope: string, e: AnchorEntry): boolean {
  const given = Buffer.from(e.sig, 'hex');
  return keyring().some((k) => {
    const mac = crypto.createHmac('sha256', k).update(sigMsg(scope, e.tipSeq, e.tipHash)).digest();
    return mac.length === given.length && crypto.timingSafeEqual(mac, given);
  });
}

function loadAnchorFile(): AnchorFile {
  try {
    const parsed = JSON.parse(fs.readFileSync(anchorPath(), 'utf8'));
    if (parsed?.v === 1 && parsed.anchors && typeof parsed.anchors === 'object') return parsed as AnchorFile;
  } catch { /* absent or unreadable → start empty (first run) */ }
  return { v: 1, anchors: {} };
}

function saveAnchorFile(f: AnchorFile): void {
  const p = anchorPath();
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(f, null, 2));
  fs.renameSync(tmp, p); // atomic-enough on one volume — a crash never leaves a half-written anchor file
}

/** A live chain's identity + verified tip, as enumerated from the audit tables themselves. */
interface LiveChain { scope: string; tipSeq: number; tipHash: string; hasRowAtAnchor: (a: AnchorEntry) => Promise<boolean> }

// Enumerate from the AUDIT TABLES, not the Group/Instance registries: a deleted group with surviving
// audit rows still has a chain to anchor, and a chain whose rows were ALL deleted must be noticed by
// the anchor side precisely because enumeration no longer returns it.
async function liveChains(db: Db): Promise<Map<string, LiveChain>> {
  const out = new Map<string, LiveChain>();

  const nodeGroups = await (db as PrismaClient).nodeAuditLog.findMany({
    where: { entryHash: { not: null } }, distinct: ['groupId'], select: { groupId: true },
  });
  for (const { groupId } of nodeGroups) {
    const tip = await (db as PrismaClient).nodeAuditLog.findFirst({
      where: { groupId, entryHash: { not: null } }, orderBy: { seq: 'desc' }, select: { seq: true, entryHash: true },
    });
    if (!tip?.entryHash) continue;
    out.set(`node:${groupId}`, {
      scope: `node:${groupId}`, tipSeq: Number(tip.seq), tipHash: tip.entryHash,
      hasRowAtAnchor: async (a) => !!(await (db as PrismaClient).nodeAuditLog.findFirst({
        where: { groupId, seq: a.tipSeq, entryHash: a.tipHash }, select: { id: true },
      })),
    });
  }

  const sysGroups = await (db as PrismaClient).auditLog.findMany({
    where: { entryHash: { not: null } }, distinct: ['groupId'], select: { groupId: true },
  });
  for (const { groupId } of sysGroups) {
    const tip = await (db as PrismaClient).auditLog.findFirst({
      where: { groupId, entryHash: { not: null } }, orderBy: { seq: 'desc' }, select: { seq: true, entryHash: true },
    });
    if (!tip?.entryHash) continue;
    const scope = `system:${groupId ?? SYSTEM_CHAIN}`;
    out.set(scope, {
      scope, tipSeq: Number(tip.seq), tipHash: tip.entryHash,
      hasRowAtAnchor: async (a) => !!(await (db as PrismaClient).auditLog.findFirst({
        where: { groupId, seq: a.tipSeq, entryHash: a.tipHash }, select: { id: true },
      })),
    });
  }

  for (const chain of extensionAuditChains()) {
    for (const id of await chain.chainedScopes(db)) {
      const tip = await chain.tip(db, id);
      if (!tip) continue;
      const scope = `${chain.kind}:${id}`;
      out.set(scope, {
        scope, tipSeq: tip.seq, tipHash: tip.entryHash,
        hasRowAtAnchor: (a) => chain.hasRow(db, id, a.tipSeq, a.tipHash),
      });
    }
  }

  return out;
}

export interface AnchorCheckReport {
  anchorsChecked: number;
  advanced: number;
  failures: Array<{ scope: string; reason: 'chain-vanished' | 'anchor-mismatch' | 'bad-anchor-sig' }>;
}

/**
 * Check every recorded anchor against the live chains, then advance anchors to the current tips.
 * `doNotAdvance` — scopes whose chain verify FAILED this sweep: their anchors are frozen as evidence
 * of the last known-good tip rather than silently re-anchored onto a tampered chain.
 */
export async function checkAndAdvanceAnchors(db: Db, doNotAdvance: Set<string> = new Set()): Promise<AnchorCheckReport> {
  const report: AnchorCheckReport = { anchorsChecked: 0, advanced: 0, failures: [] };
  const file = loadAnchorFile();
  const live = await liveChains(db);

  for (const [scope, entry] of Object.entries(file.anchors)) {
    report.anchorsChecked++;
    if (!anchorSigValid(scope, entry)) {
      report.failures.push({ scope, reason: 'bad-anchor-sig' });
      continue;
    }
    const chain = live.get(scope);
    if (!chain) {
      report.failures.push({ scope, reason: 'chain-vanished' });
      continue;
    }
    // The anchored row must still exist, byte-identical, in its chain. Covers tail truncation
    // (row gone), rewrite-under-wrong-key (hash differs) and seq regression in one check.
    if (!(await chain.hasRowAtAnchor(entry))) {
      report.failures.push({ scope, reason: 'anchor-mismatch' });
      continue;
    }
  }

  const failed = new Set(report.failures.map((f) => f.scope));
  for (const [scope, chain] of live) {
    if (failed.has(scope) || doNotAdvance.has(scope)) continue;
    const prev = file.anchors[scope];
    if (prev && prev.tipSeq === chain.tipSeq && prev.tipHash === chain.tipHash) continue; // unchanged
    file.anchors[scope] = {
      tipSeq: chain.tipSeq, tipHash: chain.tipHash,
      at: new Date().toISOString(),
      sig: signAnchor(scope, chain.tipSeq, chain.tipHash),
    };
    report.advanced++;
  }
  if (report.advanced > 0) saveAnchorFile(file);

  return report;
}

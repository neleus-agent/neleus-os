/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Audit hash-chain — tamper-evidence for the audit trail.
 *
 * Every new audit entry stores `entryHash = HMAC(serverKey, prevHash | canonicalPayload)`,
 * where `prevHash` is the previous entry's `entryHash` in the same chain (or the GENESIS
 * marker for the first). Editing, deleting, or reordering any historical row breaks the
 * recomputed chain — detectable by `verify*AuditChain`. Forward-only: legacy rows keep
 * null hashes; the chain begins at the first entry written after this ships (no retro-sign).
 *
 * Chains are scoped per tenant: NodeAuditLog per `groupId`, the system AuditLog per
 * `groupId ?? "_system"`. Key = AUDIT_CHAIN_KEY (a DEDICATED key, never falling back to
 * JWT_SECRET). It MUST be set; the code fails closed if it is not.
 *
 * Ordering + concurrency: the chain is ordered and verified by a DB-assigned autoincrement
 * `seq` (not (createdAt, id) — createdAt is set pre-insert in JS and cuid is not insertion-
 * monotonic, so neither is faithful to commit order). The tip-read + insert run inside a
 * transaction holding a per-chain `pg_advisory_xact_lock` (acquireChainLock, called from
 * auditService.ts), so two writers racing on the SAME chain serialize instead of forking.
 */
import crypto from 'crypto';
import type { Prisma, PrismaClient } from '@prisma/client';

export const GENESIS = 'GENESIS';
const SYSTEM_CHAIN = '_system';

type Db = PrismaClient | Prisma.TransactionClient;

function auditKey(): string {
  // AUDIT_CHAIN_KEY is decoupled from JWT_SECRET — the tamper-evidence key never silently
  // borrows the JWT signing key. Fail CLOSED if unset: a missing key must never degrade the chain
  // to an unsigned/JWT-signed state.
  const k = process.env.AUDIT_CHAIN_KEY;
  if (!k) throw new Error('AUDIT_CHAIN_KEY must be set for audit chaining');
  return k;
}

// VALUE-rotation without a schema migration. Verification accepts a
// KEYRING — the current key plus AUDIT_CHAIN_KEYS_RETIRED (comma-separated, newest first) — while
// writes always sign with the current key alone. Chain LINKAGE is key-independent (prevHash is a
// stored column), so a chain whose old segment was signed under a retired key and whose new segment
// is signed under the current key verifies end-to-end with no per-row key id. Rotation = mint a new
// current key and push the old value onto the front of AUDIT_CHAIN_KEYS_RETIRED (apps/api/.env.example). Honest
// limit: a retired key's holder can still forge rows that CLAIM to be from
// that key's era — retiring a key caps the damage forward, it cannot restore integrity backward.
function auditKeyring(): string[] {
  const retired = (process.env.AUDIT_CHAIN_KEYS_RETIRED || '')
    .split(',').map((s) => s.trim()).filter(Boolean);
  return [auditKey(), ...retired];
}

/** True when entryHash is a valid HMAC over (prevHash | payload) under ANY keyring member. */
export function entryHashValid(prevHash: string, payload: Record<string, unknown>, entryHash: string): boolean {
  const msg = prevHash + '|' + stableStringify(payload);
  const given = Buffer.from(entryHash, 'hex');
  return auditKeyring().some((k) => {
    const mac = crypto.createHmac('sha256', k).update(msg).digest();
    return mac.length === given.length && crypto.timingSafeEqual(mac, given);
  });
}

// ── Per-chain serialization (advisory lock) ───────────────────────────────────
// Two concurrent appends to the same chain could both read the same tip and link
// to it (a fork). A per-chain pg_advisory_xact_lock makes the tip-read+insert
// atomic per chain. The lock is held until the surrounding transaction ends, so
// acquireChainLock MUST be called inside a transaction (see auditService.ts).
// Namespaces keep the chain types from colliding in the lock keyspace; an extension chain registers its own.
const LOCK_NS: Record<string, number> = { node: 1001, system: 1002, agentSpec: 1004 };

/** 32-bit signed hash of a chain scope string (pg_advisory_xact_lock takes int4 pairs). */
export function chainLockKey(scope: string): number {
  let h = 0;
  for (let i = 0; i < scope.length; i++) h = (Math.imul(31, h) + scope.charCodeAt(i)) | 0;
  return h;
}

/** Acquire the per-chain advisory lock. No-op-safe to call repeatedly within one tx. */
export async function acquireChainLock(db: Db, chain: string, scope: string): Promise<void> {
  const ns = LOCK_NS[chain];
  if (ns === undefined) throw new Error(`unknown audit chain "${chain}"`);
  await db.$executeRaw`SELECT pg_advisory_xact_lock(${ns}, ${chainLockKey(scope)})`;
}

/** Deterministic stringify — keys sorted at every level — so the hash is reproducible. */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const obj = v as Record<string, unknown>;
  return '{' + Object.keys(obj).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}';
}

export function computeEntryHash(prevHash: string, payload: Record<string, unknown>): string {
  return crypto.createHmac('sha256', auditKey()).update(prevHash + '|' + stableStringify(payload)).digest('hex');
}

// ── Canonical payloads (identical between write and verify) ───────────────────

export interface NodeAuditRow {
  nodeId: string | null; groupId: string; userId: string; apiKeyId: string | null;
  action: string; fieldName: string | null; oldValue: string | null; newValue: string | null;
  ipAddress: string | null; userAgent: string | null;
  aiGenerated: boolean; aiModel: string | null; aiSessionId: string | null; createdAt: Date;
  // OmniVault dual-principal provenance (invariant #5). Optional so pre-OmniVault callers are unchanged.
  agentId?: string | null; onBehalfOfUserId?: string | null;
  // Evidence engine — PLAINTEXT content hash anchored as a canonical chain field on evidence rows
  // (ATTACHED/CHECKIN/SUPERSEDE). Optional + omit-when-null so every non-evidence row is byte-identical.
  contentSha256?: string | null;
}

export function nodeAuditPayload(r: NodeAuditRow): Record<string, unknown> {
  // MUTABLE-FK POINTERS ARE DELIBERATELY EXCLUDED from the canonical string. `nodeId` and `apiKeyId` are
  // nullable FKs with onDelete: SetNull — deleting the node (audit is meant to SURVIVE node deletion) or
  // rotating the API key flips them to null AFTER the row is written, which would silently mutate the
  // hashed content and break tamper-evidence for no legitimate reason. They are pointers, not content, so
  // the chain binds everything EXCEPT them.
  const payload: Record<string, unknown> = {
    groupId: r.groupId, userId: r.userId,
    action: r.action, fieldName: r.fieldName ?? null, oldValue: r.oldValue ?? null, newValue: r.newValue ?? null,
    ipAddress: r.ipAddress ?? null, userAgent: r.userAgent ?? null,
    aiGenerated: r.aiGenerated, aiModel: r.aiModel ?? null, aiSessionId: r.aiSessionId ?? null,
    createdAt: r.createdAt.toISOString(),
  };
  // The dual PRINCIPALS stay bound — they are provenance content, not pointers, and authorship must be
  // tamper-evident. OMIT-WHEN-NULL: a human-direct write produces the same string with or without these,
  // so mixing agent + human rows in one chain is fine. (Hardening TODO: agentId/onBehalfOfUserId are still
  // SetNull FKs — make them immutable refs so a rare agent/user hard-delete can't break the chain either.)
  if (r.agentId) payload.agentId = r.agentId;
  if (r.onBehalfOfUserId) payload.onBehalfOfUserId = r.onBehalfOfUserId;
  // Anchor the plaintext content hash on evidence rows. SAME omit-when-null discipline as the
  // principals above — a non-evidence row (contentSha256 null/absent) produces the identical canonical
  // string it would without this field, so rows written before it existed still verify.
  if (r.contentSha256) payload.contentSha256 = r.contentSha256;
  return payload;
}

export interface SystemAuditRow {
  groupId: string | null; userId: string | null; action: string;
  entityType: string | null; entityId: string | null; details: unknown;
  ipAddress: string | null; userAgent: string | null; createdAt: Date;
}

export function systemAuditPayload(r: SystemAuditRow): Record<string, unknown> {
  return {
    groupId: r.groupId ?? null, userId: r.userId ?? null, action: r.action,
    entityType: r.entityType ?? null, entityId: r.entityId ?? null, details: r.details ?? null,
    ipAddress: r.ipAddress ?? null, userAgent: r.userAgent ?? null, createdAt: r.createdAt.toISOString(),
  };
}

// ── Agent spec versions ─────────────────────────
// Chained per agent. Every content column is bound, including the JSON snapshots and provenance, so
// editing what a version says it was (or where absorbed content came from) breaks the chain. `agentId`
// is bound too: the FK is onDelete: Restrict, so it cannot be flipped to null after the row is written.
export interface AgentSpecRow {
  agentId: string; version: number;
  personaPath: string | null; personaSha256: string | null;
  knowledgeSha256: string; knowledgeFiles: number;
  specSha256: string; spec: unknown;
  grantsSha256: string; grants: unknown;
  reason: string; provenance: unknown; actor: string; createdAt: Date;
}

export function agentSpecPayload(r: AgentSpecRow): Record<string, unknown> {
  return {
    agentId: r.agentId, version: r.version,
    personaPath: r.personaPath ?? null, personaSha256: r.personaSha256 ?? null,
    knowledgeSha256: r.knowledgeSha256, knowledgeFiles: r.knowledgeFiles,
    specSha256: r.specSha256, spec: r.spec ?? null,
    grantsSha256: r.grantsSha256, grants: r.grants ?? null,
    reason: r.reason, provenance: r.provenance ?? null, actor: r.actor,
    createdAt: r.createdAt.toISOString(),
  };
}

// ── Link a new entry onto the tip of its chain ───────────────────────────────

export async function linkNodeAudit(db: Db, row: NodeAuditRow): Promise<{ prevHash: string; entryHash: string }> {
  const tip = await db.nodeAuditLog.findFirst({
    where: { groupId: row.groupId, entryHash: { not: null } },
    orderBy: { seq: 'desc' },
    select: { entryHash: true },
  });
  const prevHash = tip?.entryHash ?? GENESIS;
  return { prevHash, entryHash: computeEntryHash(prevHash, nodeAuditPayload(row)) };
}

export async function linkSystemAudit(db: Db, row: SystemAuditRow): Promise<{ prevHash: string; entryHash: string }> {
  const tip = await db.auditLog.findFirst({
    where: { groupId: row.groupId ?? null, entryHash: { not: null } },
    orderBy: { seq: 'desc' },
    select: { entryHash: true },
  });
  const prevHash = tip?.entryHash ?? GENESIS;
  return { prevHash, entryHash: computeEntryHash(prevHash, systemAuditPayload(row)) };
}

/** Agent spec chains are scoped per `agentId` (one immutable history per agent). */
export async function linkAgentSpec(db: Db, row: AgentSpecRow): Promise<{ prevHash: string; entryHash: string }> {
  const tip = await db.agentSpecVersion.findFirst({
    where: { agentId: row.agentId, entryHash: { not: null } },
    orderBy: { seq: 'desc' },
    select: { entryHash: true },
  });
  const prevHash = tip?.entryHash ?? GENESIS;
  return { prevHash, entryHash: computeEntryHash(prevHash, agentSpecPayload(row)) };
}

// ── Verification ─────────────────────────────────────────────────────────────

export interface ChainVerifyResult {
  ok: boolean;
  checked: number;
  /**
   * Legacy pre-chaining rows tolerated BEFORE the first chained row (forward-only design). Reported,
   * never silent: a verifier that hides what it skipped is how "ok:true" overstates its own coverage.
   */
  skippedLegacy: number;
  /** First break, if any. */
  brokenAt?: { id: string; reason: 'bad-hash' | 'broken-link' | 'unchained-row' | 'exception-count' };
  /**
   * EVERY break. A walk that stops at the first one lets a single early defect leave
   * the rest of the chain unverified and any later tamper masked behind it.
   */
  breaks: Array<{ id: string; reason: 'bad-hash' | 'broken-link' | 'unchained-row' | 'exception-count' }>;
  /** Rows accepted only through a pinned exception (registerChainExceptions). Reported, never silent. */
  excepted: number;
}

/**
 * Pinned exceptions: rows of ONE node chain whose hash fails for a characterised non-tamper reason, pinned by id
 * AND stored entryHash, so the exception covers exactly those bytes and nothing written later. The core ships
 * none; an installation that has accepted one registers it. The pins apply to the node chain of the named tenant
 * only, and that chain must accept exactly as many rows as are pinned: a pinned id+hash appended to any other
 * chain is an ordinary bad-hash, and one appended to this chain moves the count and fails it.
 */
const chainExceptions = new Map<string, ReadonlyMap<string, string>>();
export function registerChainExceptions(groupId: string, pins: ReadonlyMap<string, string>): void {
  chainExceptions.set(groupId, pins);
}

/**
 * An alternate canonical image for SYSTEM chain rows that an older build signed over different bytes than it
 * stored. The core ships none: a fresh install's rows are all signed by this build. An installation whose history
 * holds such rows registers the image for exactly those rows (narrowed by action and date), and it is tried only
 * when the direct image fails.
 */
export type SystemLegacyImage = (r: SystemAuditRow) => Record<string, unknown> | null;
let systemLegacyImage: SystemLegacyImage | null = null;
export function registerSystemLegacyImage(image: SystemLegacyImage | null): void {
  systemLegacyImage = image;
}

/**
 * Walk the chained entries in order; recompute each hash and confirm linkage.
 * `legacyPayloadOf` (optional) supplies an ALTERNATE canonical image for rows whose stored bytes
 * were rewritten by a supervised data migration without re-signing. Tried only when the direct image
 * fails; null = no alternate.
 */
export function walkChain(
  rows: Array<{ id: string; prevHash: string | null; entryHash: string | null }>,
  payloadOf: (row: any) => Record<string, unknown>,
  legacyPayloadOf?: (row: any) => Record<string, unknown> | null,
  exceptions?: ReadonlyMap<string, string>,
): ChainVerifyResult {
  let expectedPrev = GENESIS;
  let checked = 0;
  let skippedLegacy = 0;
  let excepted = 0;
  let chainStarted = false;
  const breaks: ChainVerifyResult['breaks'] = [];
  for (const row of rows) {
    if (row.entryHash === null) {
      // An unconditional skip would let an attacker with row-write insert
      // NULL-hash rows the verifier silently blesses. The forward-only design only ever produces
      // NULL hashes BEFORE the chain's first signed row (legacy backlog); once the chain has started,
      // seq is DB-assigned autoincrement, so a later NULL row cannot be legacy — it is a planted,
      // unsigned entry and the chain is NOT intact.
      if (chainStarted) { breaks.push({ id: row.id, reason: 'unchained-row' }); continue; }
      skippedLegacy++;
      continue;
    }
    chainStarted = true;
    checked++;
    // After a break the walk carries on from the row's STORED hash, so each later row is still
    // checked against its own neighbour and a second break is reported, not hidden.
    if ((row.prevHash ?? GENESIS) !== expectedPrev) {
      breaks.push({ id: row.id, reason: 'broken-link' });
    } else if (!entryHashValid(row.prevHash ?? GENESIS, payloadOf(row), row.entryHash)) {
      // Keyring verify: valid under the current OR a retired key — see auditKeyring().
      // One more chance — the pre-rename byte image, when the row carries a renamed value.
      const legacy = legacyPayloadOf?.(row) ?? null;
      if (!legacy || !entryHashValid(row.prevHash ?? GENESIS, legacy, row.entryHash)) {
        if (exceptions?.get(row.id) === row.entryHash) excepted++;
        else breaks.push({ id: row.id, reason: 'bad-hash' });
      }
    }
    expectedPrev = row.entryHash;
  }
  return breaks.length
    ? { ok: false, checked, skippedLegacy, brokenAt: breaks[0], breaks, excepted }
    : { ok: true, checked, skippedLegacy, breaks, excepted };
}

export async function verifyNodeAuditChain(db: Db, groupId: string): Promise<ChainVerifyResult> {
  const rows = await db.nodeAuditLog.findMany({
    where: { groupId },
    orderBy: { seq: 'asc' },
  });
  const pins = chainExceptions.get(groupId);
  if (!pins) return walkChain(rows, (r) => nodeAuditPayload(r as NodeAuditRow));
  const res = walkChain(rows, (r) => nodeAuditPayload(r as NodeAuditRow), undefined, pins);
  if (res.excepted === pins.size) return res;
  const breaks = [...res.breaks, { id: groupId, reason: 'exception-count' as const }];
  return { ...res, ok: false, brokenAt: breaks[0], breaks };
}

export async function verifySystemAuditChain(db: Db, groupId: string | null): Promise<ChainVerifyResult> {
  const rows = await db.auditLog.findMany({
    where: { groupId },
    orderBy: { seq: 'asc' },
  });
  return walkChain(rows, (r) => systemAuditPayload(r as SystemAuditRow), (r) => (systemLegacyImage ? systemLegacyImage(r as SystemAuditRow) : null));
}

export async function verifyAgentSpecChain(db: Db, agentId: string): Promise<ChainVerifyResult> {
  const rows = await db.agentSpecVersion.findMany({
    where: { agentId },
    orderBy: { seq: 'asc' },
  });
  return walkChain(rows, (r) => agentSpecPayload(r as AgentSpecRow));
}

// ── Scheduled integrity sweep ─────────────────────────────────────────────────

/**
 * A chain an extension owns (its own audit table, its own scope). The core sweep walks it with the same
 * rules as its own chains and the anchor store remembers its tips; the core never names its table.
 */
export interface ExtensionAuditChain {
  /** Chain kind, also the advisory-lock name and the prefix of its anchor scopes. */
  kind: string;
  /** Advisory-lock namespace (pg_advisory_xact_lock key 1). Unique per kind. */
  lockNamespace: number;
  /** Every scope that has a chain. */
  scopes(db: Db): Promise<string[]>;
  verify(db: Db, scope: string): Promise<ChainVerifyResult>;
  /** The highest chained row of a scope, or null. */
  tip(db: Db, scope: string): Promise<{ seq: number; entryHash: string } | null>;
  /** True when the scope still holds a row with exactly this seq and hash. */
  hasRow(db: Db, scope: string, seq: number, entryHash: string): Promise<boolean>;
  /** Scopes that have at least one chained row, read from the audit table itself. */
  chainedScopes(db: Db): Promise<string[]>;
}
const extensionChains: ExtensionAuditChain[] = [];
export function registerAuditChain(chain: ExtensionAuditChain): void {
  if (LOCK_NS[chain.kind] !== undefined) throw new Error(`audit chain "${chain.kind}" is already registered`);
  if (Object.values(LOCK_NS).includes(chain.lockNamespace)) throw new Error(`audit chain lock namespace ${chain.lockNamespace} is taken`);
  LOCK_NS[chain.kind] = chain.lockNamespace;
  extensionChains.push(chain);
}
export function extensionAuditChains(): readonly ExtensionAuditChain[] {
  return extensionChains;
}

export interface ChainVerifyReport {
  groupsChecked: number;
  /** Chains walked per extension chain kind. */
  extensionChecked: Record<string, number>;
  agentsChecked: number;
  /** Rows accepted through a pinned exception, summed over every chain. */
  excepted: number;
  /** One per BROKEN chain (empty = all chains intact). */
  failures: Array<{ chain: string; scope: string; result: ChainVerifyResult }>;
}

/**
 * Verify every chain in the database: the cross-system AuditLog, then each group's
 * node + system chains, then every chain an installed extension registered. Read-only; intended for a
 * scheduled detective sweep that surfaces tampering between writes.
 */
export async function verifyAllAuditChains(db: Db): Promise<ChainVerifyReport> {
  const report: ChainVerifyReport = { groupsChecked: 0, extensionChecked: {}, agentsChecked: 0, excepted: 0, failures: [] };

  const sysNull = await verifySystemAuditChain(db, null);
  report.excepted += sysNull.excepted;
  if (!sysNull.ok) report.failures.push({ chain: 'system', scope: SYSTEM_CHAIN, result: sysNull });

  const groups = await db.group.findMany({ select: { id: true } });
  for (const g of groups) {
    report.groupsChecked++;
    const node = await verifyNodeAuditChain(db, g.id);
    report.excepted += node.excepted;
    if (!node.ok) report.failures.push({ chain: 'node', scope: g.id, result: node });
    const sys = await verifySystemAuditChain(db, g.id);
    report.excepted += sys.excepted;
    if (!sys.ok) report.failures.push({ chain: 'system', scope: g.id, result: sys });
  }

  for (const chain of extensionChains) {
    report.extensionChecked[chain.kind] = 0;
    for (const scope of await chain.scopes(db)) {
      report.extensionChecked[chain.kind]++;
      const r = await chain.verify(db, scope);
      report.excepted += r.excepted;
      if (!r.ok) report.failures.push({ chain: chain.kind, scope, result: r });
    }
  }

  const specAgents = await db.agentSpecVersion.findMany({ distinct: ['agentId'], select: { agentId: true } });
  for (const { agentId } of specAgents) {
    report.agentsChecked++;
    const s = await verifyAgentSpecChain(db, agentId);
    if (!s.ok) report.failures.push({ chain: 'agentSpec', scope: agentId, result: s });
  }

  return report;
}

export { SYSTEM_CHAIN };

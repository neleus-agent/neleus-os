/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Audit Service
 * Centralized audit logging for node operations and system-level actions.
 * Extracted from nodeService.ts for reuse across all write paths.
 */

import { NodeAuditAction, Prisma } from '@prisma/client';
import { createPrismaClient } from '../lib/prismaFactory';
import { Request } from 'express';
import { effectiveAiContext } from '../middleware/aiContextMiddleware';
import { NODE_AUDITED_FIELDS } from './node/fieldRegistry';
import {
  linkNodeAudit, linkSystemAudit, acquireChainLock,
  type NodeAuditRow, type SystemAuditRow,
} from './auditChain';

const prisma = createPrismaClient();

type PrismaTransactionClient = Prisma.TransactionClient;

// ============================================
// TYPES
// ============================================

export interface AuditLogContext {
  userId: string;
  groupId: string;
  apiKeyId?: string;
  ipAddress?: string;
  userAgent?: string;
  aiGenerated?: boolean;
  aiModel?: string;
  aiSessionId?: string;
  // OmniVault dual-principal provenance (set by the two-lock gate when an agent acts). `userId` stays
  // the accountable human for back-compat; `agentId` is the authoring agent; `onBehalfOfUserId` echoes
  // the human the agent acted for. All undefined on direct human writes → identical audit rows.
  agentId?: string;
  onBehalfOfUserId?: string;
  /** The access token's id. */
  jti?: string;
}

/** The request provenance an AUTHORITY write carries onto its chained audit row. The user-agent
 *  and token id are what let a human-only act done over a bare Bearer lane be told apart from one done
 *  in the desktop shell (the stance: audit and detect, with no step-up challenge). */
export type AuthorityAuditCtx = Pick<AuditLogContext, 'ipAddress' | 'userAgent' | 'jti' | 'apiKeyId' | 'agentId'>;

export function authorityAuditCtx(req: Request): AuthorityAuditCtx {
  if (!req?.headers) return {}; // a synthetic request (tests, internal callers) carries no provenance
  const c = extractAuditContext(req);
  return { ipAddress: c.ipAddress, userAgent: c.userAgent, jti: c.jti, apiKeyId: c.apiKeyId, agentId: c.agentId };
}

// ============================================
// HELPERS
// ============================================

/**
 * Build AuditLogContext from an Express Request.
 * Extracts userId, groupId, apiKeyId, ipAddress, userAgent from req.user and headers.
 */
export function extractAuditContext(req: Request): AuditLogContext {
  const user = (req as any).user;
  // AI provenance: machine-ness is DERIVED (API key / acting agent — effectiveAiContext);
  // the X-AI-* headers only add model/session detail.
  const ai = effectiveAiContext(req);
  return {
    userId: user?.userId || '',
    groupId: user?.groupId || '',
    // The key id lives on req.apiKey (apiKeyMiddleware), not on req.user — a
    // `user?.apiKeyId` read is always undefined and would silently drop the key from audit rows.
    apiKeyId: (req as any).apiKey?.id || undefined,
    // req.ip only: the forwarded header counts solely through `trust proxy`, since a caller can write anything in it.
    ipAddress: req.ip || undefined,
    userAgent: req.headers['user-agent'] || undefined,
    aiGenerated: ai.aiGenerated || undefined,
    aiModel: ai.aiModel,
    aiSessionId: ai.aiSessionId,
    // Dual principals minted by the two-lock gate (requireDomainRead/Write). Undefined unless an agent
    // acted, so direct human writes are byte-identical.
    agentId: req.actingAgentId,
    onBehalfOfUserId: req.onBehalfOfUserId,
    jti: user?.jti || undefined,
  };
}

// ============================================
// NODE AUDIT LOGGING
// ============================================

/**
 * BigInt reaches this function, and JSON.stringify THROWS on one.
 *
 * NodeAttachment.fileSize is a BigInt, and `res.json` knows about it
 * (server.ts's `json replacer`), but an audit payload is stringified HERE, before any response
 * exists. Three callers hand `created.fileSize` straight into `newValue` — the ATTACHED row
 * on an attachment upload, the freeze row in nodeWorkingDocService, the supersede row in
 * evidenceLifecycleService — so without this replacer every attachment upload throws a 500 whose
 * message is "Do not know how to serialize a BigInt", from inside a transaction that has already
 * created the row.
 *
 * Handled HERE rather than at the three call sites on purpose: this is the one choke point every audit
 * payload passes through, and a fourth caller would otherwise rediscover it. Same
 * conversion and the same reasoning as server.ts: Number() is lossless below 2^53 (9 PB), and a byte
 * count is a number to every consumer, not a string.
 */
export const auditJsonReplacer = (_key: string, value: unknown) => (typeof value === 'bigint' ? Number(value) : value);

/**
 * Create an audit log entry for a node action.
 * Accepts an optional transaction client for use inside $transaction blocks.
 */
export async function createNodeAuditLog(
  nodeId: string | null,
  action: NodeAuditAction,
  context: AuditLogContext,
  fieldName?: string,
  oldValue?: any,
  newValue?: any,
  tx?: PrismaTransactionClient,
  // Optional evidence-row extras. `contentSha256` is anchored as a CANONICAL chain field (not just
  // inside newValue) on ATTACHED/CHECKIN/SUPERSEDE rows. Trailing/optional → every existing caller is
  // byte-identical (undefined → null → omit-when-null in nodeAuditPayload).
  opts?: { contentSha256?: string | null }
) {
  const createdAt = new Date();
  const oldValueStr = oldValue !== undefined ? JSON.stringify(oldValue, auditJsonReplacer) : null;
  const newValueStr = newValue !== undefined ? JSON.stringify(newValue, auditJsonReplacer) : null;
  const contentSha256 = opts?.contentSha256 ?? null;
  const row: NodeAuditRow = {
    nodeId: nodeId ?? null,
    groupId: context.groupId,
    userId: context.userId,
    apiKeyId: context.apiKeyId || null,
    action,
    fieldName: fieldName ?? null,
    oldValue: oldValueStr,
    newValue: newValueStr,
    ipAddress: context.ipAddress ?? null,
    userAgent: context.userAgent ?? null,
    aiGenerated: context.aiGenerated ?? false,
    aiModel: context.aiModel ?? null,
    aiSessionId: context.aiSessionId ?? null,
    createdAt,
    agentId: context.agentId ?? null,
    onBehalfOfUserId: context.onBehalfOfUserId ?? null,
    contentSha256,
  };
  // Lock the chain, read the tip, and insert — atomically per chain.
  // When a caller tx is supplied the lock rides on it; otherwise we
  // open a short transaction so the advisory lock has something to hold onto.
  const write = async (txn: PrismaTransactionClient) => {
    await acquireChainLock(txn, 'node', row.groupId);
    const { prevHash, entryHash } = await linkNodeAudit(txn, row);
    await txn.nodeAuditLog.create({
      data: {
        nodeId: nodeId ?? undefined,
        groupId: context.groupId,
        userId: context.userId,
        apiKeyId: context.apiKeyId || null,
        action,
        fieldName: fieldName ?? undefined,
        oldValue: oldValueStr,
        newValue: newValueStr,
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
        aiGenerated: context.aiGenerated ?? false,
        aiModel: context.aiModel ?? null,
        aiSessionId: context.aiSessionId ?? null,
        agentId: context.agentId ?? null,
        onBehalfOfUserId: context.onBehalfOfUserId ?? null,
        contentSha256,
        createdAt,
        prevHash,
        entryHash,
      },
    });
  };
  if (tx) await write(tx);
  else await prisma.$transaction(write);
}

/**
 * Detect changes between old and new node values and log each changed field.
 */
export async function logNodeChanges(
  nodeId: string,
  oldData: Record<string, any>,
  newData: Record<string, any>,
  context: AuditLogContext,
  tx?: PrismaTransactionClient
) {
  // The tracked-field list is never hand-copied here — it comes from the one
  // canonical registry so it cannot drift from the route body-allowlist or the comparison select.
  for (const field of NODE_AUDITED_FIELDS) {
    if (newData[field] !== undefined && oldData[field] !== newData[field]) {
      await createNodeAuditLog(
        nodeId,
        'UPDATED',
        context,
        field,
        oldData[field],
        newData[field],
        tx
      );
    }
  }
}

// ============================================
// SYSTEM (NON-NODE) AUDIT LOGGING
// ============================================

/**
 * Create a system-level audit log entry (generic AuditLog table).
 * Used for user CRUD, config changes, API key lifecycle, etc.
 */
export async function createSystemAuditLog(
  action: string,
  context: { userId: string; groupId?: string; ipAddress?: string; userAgent?: string; jti?: string; apiKeyId?: string; agentId?: string },
  entityType?: string,
  entityId?: string,
  details?: Record<string, any>,
  tx?: PrismaTransactionClient
) {
  const createdAt = new Date();
  // Provenance merged into details only when present, so a caller that passes none writes a byte-identical row.
  const prov = Object.fromEntries(Object.entries({ jti: context.jti, apiKeyId: context.apiKeyId, actingAgentId: context.agentId }).filter(([, v]) => v));
  if (Object.keys(prov).length) details = { ...(details ?? {}), ...prov };
  // Hash what jsonb will hold, not the JS object: a Date hashes as "{}" (stableStringify sees no own
  // keys) while jsonb stores its ISO string, which would make every DELEGATION_MINT row unverifiable
  // from birth. The round trip also drops undefined values, as the stored row does.
  if (details) details = JSON.parse(JSON.stringify(details));
  const row: SystemAuditRow = {
    groupId: context.groupId || null,
    userId: context.userId,
    action,
    entityType: entityType ?? null,
    entityId: entityId ?? null,
    details: details ?? null,
    ipAddress: context.ipAddress ?? null,
    userAgent: context.userAgent ?? null,
    createdAt,
  };
  const write = async (txn: PrismaTransactionClient) => {
    await acquireChainLock(txn, 'system', row.groupId ?? '_system');
    const { prevHash, entryHash } = await linkSystemAudit(txn, row);
    await txn.auditLog.create({
      data: {
        groupId: context.groupId || null,
        userId: context.userId,
        action,
        entityType,
        entityId,
        details: details || undefined,
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
        createdAt,
        prevHash,
        entryHash,
      },
    });
  };
  if (tx) await write(tx);
  else await prisma.$transaction(write);
}

/**
 * A two-lock or floor-wall REFUSAL, written to the tenant's chained system AuditLog.
 * Denials are audited, not only successes: without this a refusal leaves
 * no trace anywhere, and an agent probing outside its floor is invisible after the 403.
 *
 * `userId` is the human the decision was evaluated for; `agentId` the acting agent when one resolved.
 * Callers invoke it only where a decision becomes a REFUSAL, never where a per-domain decision filters a
 * listing (resolveReadableDomainCodes, the media list), or every list read would write rows.
 *
 * Never throws: the caller is already refusing, and a failed audit write must not turn a 403 into a 500.
 * The failure is logged loudly and counted (denialAuditHealth, surfaced on /api/health) instead.
 *
 * A refusal flood must not serialize the tenant's whole system chain. Each principal (tenant,
 * human, agent) gets DENIAL_ROWS_PER_WINDOW rows per window; beyond that the refusals are counted and
 * tallied, and ONE summary row (details.coalesced) is written when the window closes. Nothing is dropped
 * silently: every refusal is either its own row or counted in a summary. Per process (the API is one).
 */
type DenialContext = { userId: string; groupId?: string | null; agentId?: string; ipAddress?: string; userAgent?: string; jti?: string; apiKeyId?: string };
type Denial = { action: 'read' | 'write'; domainCode: string; reason?: string; targetNodeId?: string | null; method?: string; path?: string; claimedAgentRef?: string; extra?: Record<string, unknown> };
const DENIAL_WINDOW_MS = 60_000;
const DENIAL_ROWS_PER_WINDOW = 20;
type DenialWindow = {
  start: number; written: number; suppressed: number;
  reasons: Record<string, number>; domains: Record<string, number>;
  last?: { context: DenialContext; denial: Denial }; timer?: ReturnType<typeof setTimeout>;
};
const denialWindows = new Map<string, DenialWindow>();
let denialAuditLost = 0;

/** Denial rows that failed to write since boot. Any value above 0 is lost evidence: alert on it. */
export function denialAuditHealth(): { lost: number } {
  return { lost: denialAuditLost };
}

const tally = (m: Record<string, number>, k: string) => {
  if (k in m || Object.keys(m).length < 20) m[k] = (m[k] ?? 0) + 1;
  else m['(other)'] = (m['(other)'] ?? 0) + 1;
};

async function flushDenialWindow(key: string, w: DenialWindow): Promise<void> {
  if (w.timer) clearTimeout(w.timer);
  if (denialWindows.get(key) === w) denialWindows.delete(key);
  if (!w.suppressed || !w.last) return;
  await writeDenialRow(w.last.context, {
    ...w.last.denial,
    reason: 'COALESCED',
    extra: {
      coalesced: w.suppressed, windowStart: new Date(w.start).toISOString(),
      windowEnd: new Date(w.start + DENIAL_WINDOW_MS).toISOString(), reasons: w.reasons, domains: w.domains,
    },
  });
}

/** Write every pending summary row now (tests, graceful shutdown). */
export async function flushCoalescedDenials(): Promise<void> {
  await Promise.all([...denialWindows.entries()].map(([k, w]) => flushDenialWindow(k, w)));
}

export async function auditAccessDenied(context: DenialContext, denial: Denial): Promise<void> {
  const now = Date.now();
  const key = `${context.groupId ?? '_system'}|${context.userId}|${context.agentId ?? ''}`;
  let w = denialWindows.get(key);
  if (w && now - w.start >= DENIAL_WINDOW_MS) { await flushDenialWindow(key, w); w = undefined; }
  if (!w) {
    // Bound the map: a window that never overflowed holds nothing to flush once it has expired.
    if (denialWindows.size > 5_000) {
      for (const [k, v] of denialWindows) if (!v.suppressed && now - v.start >= DENIAL_WINDOW_MS) denialWindows.delete(k);
    }
    w = { start: now, written: 0, suppressed: 0, reasons: {}, domains: {} };
    denialWindows.set(key, w);
  }
  if (w.written < DENIAL_ROWS_PER_WINDOW) {
    w.written++;
    return writeDenialRow(context, denial);
  }
  w.suppressed++;
  tally(w.reasons, String(denial.reason ?? 'DENIED').slice(0, 64));
  tally(w.domains, String(denial.domainCode).slice(0, 64));
  w.last = { context, denial };
  if (!w.timer) {
    const win = w;
    win.timer = setTimeout(() => { void flushDenialWindow(key, win); }, Math.max(0, w.start + DENIAL_WINDOW_MS - now));
    win.timer.unref?.();
  }
}

async function writeDenialRow(context: DenialContext, denial: Denial): Promise<void> {
  try {
    // Caller-controlled strings are capped before they enter the HMAC chain.
    const cap = (v: string | undefined, n: number) => (v == null ? v : String(v).slice(0, n));
    const details = Object.fromEntries(Object.entries({
      action: denial.action,
      reason: cap(denial.reason ?? 'DENIED', 64),
      targetNodeId: denial.targetNodeId ?? undefined,
      method: cap(denial.method, 16),
      path: cap(denial.path, 512),
      claimedAgentRef: cap(denial.claimedAgentRef, 64),
      ...(denial.extra ?? {}),
    }).filter(([, v]) => v !== undefined && v !== null && v !== ''));
    await createSystemAuditLog('ACCESS_DENIED', { ...context, userAgent: cap(context.userAgent, 256), groupId: context.groupId ?? undefined },
      'Domain', cap(denial.domainCode, 64), details);
  } catch (err) {
    denialAuditLost++;
    console.error(`[audit] ACCESS_DENIED row NOT written (${denial.action} ${denial.domainCode} ${denial.reason ?? ''}):`, err instanceof Error ? err.message : err);
  }
}

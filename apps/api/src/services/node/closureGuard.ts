/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * closureGuard.ts — the closure-act guard.
 *
 * ONE RULE: a status row flagged `requiresClosureAct`, or named by the code floor
 * statusConstants.HUMAN_DECISION_BY_EXTENSION_TYPE, may not be reached by a machine PATCH.
 *
 * The estate already refuses three narrower versions of this (routes/nodes/crud.ts): RUN/PLCY
 * governance flips, terminal-state exits, and recordClass reclassification. Each was hand-written for
 * its own case and keyed on a hardcoded layer or value list. This one is keyed on DATA — the flag on
 * the StatusConfig row, so a tenant that renames a ceremonial status, or adds a new ceremonial
 * state, gets the guard with it, and nothing here needs editing.
 *
 * THREE WAYS PAST IT, ALL OF THEM HONEST:
 *   1. HUMAN-DIRECT — no acting agent, no derived machine context. The human is the ceremony.
 *   2. A STATUS-CLOSE TOKEN — a human minted a single-use authorization bound to exactly this
 *      (node, status) at POST /nodes/:id/close-authorization. Presented on the PATCH, it is verified
 *      and CONSUMED here, exactly as executeCloseHandler consumes it, so it cannot be replayed.
 *   3. The dedicated routes themselves (/close, /closure-act), which never come through this guard.
 *
 * EXTRA WALLS: an installed extension may register a status gate (registerStatusGate) in front of one status.
 * A gate judges the record's state and binds every principal, human included.
 */
import crypto from 'crypto';
import type { Request } from 'express';
import { createPrismaClient } from '../../lib/prismaFactory';
import { agentSignal } from '../humanOnlyAct';
import { isHumanDecisionForType, isHumanTerminalStatus } from './statusConstants';

const prisma = createPrismaClient();

export const STATUS_REQUIRES_CLOSURE_ACT = 'STATUS_REQUIRES_CLOSURE_ACT';

/** The refusal body a route returns verbatim with status 403. */
export interface ClosureRefusal {
  error: string;
  /** STATUS_REQUIRES_CLOSURE_ACT, or the code of the status gate that refused. */
  code: string;
  message: string;
  nodeId: string;
  statusValue: string;
  /** Set by a status gate: the checks that are not met. */
  failing?: string[];
  pips?: Record<string, { ok: boolean; detail: string }>;
}

/**
 * A status gate: an extra wall in front of ONE status, evaluated for every principal (human included),
 * because it judges the record's state, not who is asking. An installed extension registers one; the core
 * ships none. It returns the refusal fields, or null when the transition may proceed.
 */
export type StatusGate = (nodeId: string) => Promise<Pick<ClosureRefusal, 'error' | 'code' | 'message' | 'failing' | 'pips'> | null>;
const statusGates = new Map<string, StatusGate[]>();
export function registerStatusGate(statusValue: string, gate: StatusGate): void {
  statusGates.set(statusValue, [...(statusGates.get(statusValue) ?? []), gate]);
}

const sha256 = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');

/**
 * The mint-to-close binding, byte-identical to routes/nodes/statusClose.ts's `closeBinding`. A PATCH
 * never carries a ceremonial act (that is what /close is for), so only the act-less form is accepted
 * here — an act-bearing token stays bound to the route that can record the ceremony.
 */
const closeBinding = (nodeId: string, statusValue: string): string => `status-close:${nodeId}:${statusValue}`;

/**
 * Is this request human-direct?
 *
 * Uses the estate's derived signal rather than the raw header alone: an API-key caller
 * is a machine by construction, and `req.actingAgentId` is stamped by the two-lock door. Naming an
 * agent in X-Acting-Agent-Id is therefore sufficient to be refused, but not necessary — which is the
 * strictly safer direction and matches how recordClass's human-only guard already reads the request.
 */
export function isHumanDirect(req: Request): boolean {
  // One copy of the rule: humanOnlyAct.agentSignal.
  return !agentSignal(req);
}

/**
 * Does this (tenant, layer-scope, value) name a status that requires a closure act?
 * scopeKey is the GroupLayerConfig id for nodes — the same key StatusConfig is stored under.
 */
export async function statusRequiresClosureAct(
  groupId: string,
  scopeKey: string | null,
  value: string | null | undefined,
): Promise<boolean> {
  if (!value || !scopeKey) return false;
  const row = await prisma.statusConfig.findUnique({
    where: { groupId_scopeKey_value: { groupId, scopeKey, value } },
    select: { requiresClosureAct: true },
  });
  if (row?.requiresClosureAct) return true;
  // The code floor (statusConstants.HUMAN_DECISION_BY_EXTENSION_TYPE), independent of the tenant's rows.
  const layer = await prisma.groupLayerConfig.findUnique({
    where: { id: scopeKey },
    select: { extensionType: true },
  });
  return isHumanDecisionForType(layer?.extensionType, value);
}

/**
 * Verify AND consume a status-close token for exactly this (node, status).
 *
 * Consumption is deliberate. The token's whole security property is single-use; a guard that merely
 * CHECKS one would let an agent flip the same node to the same ceremonial status forever off one
 * human decision. Same guarded updateMany as executeCloseHandler, so a concurrent double-use loses
 * the race rather than both winning.
 */
export async function consumeStatusCloseToken(
  rawToken: unknown,
  nodeId: string,
  statusValue: string,
  groupId: string,
): Promise<boolean> {
  if (typeof rawToken !== 'string' || !rawToken.trim()) return false;

  const row = await prisma.agentDelegation.findUnique({
    where: { tokenHash: sha256(rawToken.trim()) },
    select: { id: true, userId: true, createdById: true, groupId: true, expiresAt: true, revokedAt: true, reason: true },
  });
  if (!row) return false;
  if (row.createdById !== row.userId) return false; // only the authorizing human's own close-authorization counts
  if (row.revokedAt) return false;
  if (row.expiresAt.getTime() <= Date.now()) return false;
  if (row.groupId !== groupId) return false;
  if (row.reason !== closeBinding(nodeId, statusValue)) return false;

  const consumed = await prisma.agentDelegation.updateMany({
    where: { id: row.id, revokedAt: null },
    data: { revokedAt: new Date(), useCount: { increment: 1 }, lastUsedAt: new Date() },
  });
  return consumed.count === 1;
}

export interface ClosureGuardInput {
  req: Request;
  nodeId: string;
  groupId: string;
  /** The node's GroupLayerConfig id — the StatusConfig scope key. */
  scopeKey: string | null;
  /** The status this write is moving the node INTO; undefined when the write does not touch status. */
  newStatus: string | null | undefined;
  /** The node's current status — an idempotent same-status write is not a transition. */
  currentStatus: string | null;
  /** The status-close token from the request body, when one was sent. */
  authorizationToken?: unknown;
}

/**
 * The guard. Returns a refusal body to hand back with 403, or null when the write may proceed.
 *
 * Order matters: a registered status gate is evaluated even when the caller is human-direct,
 * because the gate is about the RECORD, not about who is asking. The
 * closure-act check is about who is asking, and is skipped for a human.
 */
export async function closureActRefusal(input: ClosureGuardInput): Promise<ClosureRefusal | null> {
  const { req, nodeId, groupId, scopeKey, newStatus, currentStatus } = input;

  // Not a status transition at all.
  if (!newStatus || newStatus === currentStatus) return null;

  if (!(await statusRequiresClosureAct(groupId, scopeKey, newStatus))) return null;

  // ── Registered status gates. They apply to every principal, human included. ──────────────────
  for (const gate of statusGates.get(newStatus) ?? []) {
    const refusal = await gate(nodeId);
    if (refusal) return { ...refusal, nodeId, statusValue: newStatus };
  }

  // ── The principal wall. ──────────────────────────────────────────────────────────────────────
  if (isHumanDirect(req)) return null;

  if (await consumeStatusCloseToken(input.authorizationToken, nodeId, newStatus, groupId)) return null;

  return {
    error: 'This status requires a closure act',
    code: STATUS_REQUIRES_CLOSURE_ACT,
    message:
      `"${newStatus}" is a human decision, not a field. Record it human-direct (POST /nodes/${nodeId}/closure-act), ` +
      `or present a status-close authorization token minted by a human (POST /nodes/${nodeId}/close-authorization, ` +
      `then POST /nodes/${nodeId}/close or send it as authorizationToken on this PATCH).`,
    nodeId,
    statusValue: newStatus,
  };
}

/**
 * The same wall for a CREATE. A machine caller may not mint a node already sitting in a human-owned
 * terminal status (CLOSED, RISK_ACCEPTED, DELETED) or in a status its StatusConfig row marks as a
 * human decision: creating it there is the same decision as moving it there. No status-close token can
 * apply (there is no node to bind it to yet), so the agent creates at an ordinary status and a human
 * closes it afterwards. A human-direct create is unchanged, as on PATCH.
 * Returns a refusal body to hand back with 403, or null when the create may proceed.
 */
export async function createStatusRefusal(input: {
  req: Request;
  groupId: string;
  /** The layer's GroupLayerConfig id, the StatusConfig scope key. */
  scopeKey: string | null;
  statusValue: string | null | undefined;
}): Promise<Omit<ClosureRefusal, 'nodeId'> | null> {
  const { req, groupId, scopeKey, statusValue } = input;
  if (!statusValue || isHumanDirect(req)) return null;
  if (!isHumanTerminalStatus(statusValue) && !(await statusRequiresClosureAct(groupId, scopeKey, statusValue))) return null;
  return {
    error: 'This status requires a closure act',
    code: STATUS_REQUIRES_CLOSURE_ACT,
    message:
      `"${statusValue}" is a human decision, not a field. An agent may not create a node in it: create it at an ` +
      'ordinary status, then have a human record the decision (POST /nodes/:id/closure-act) or mint a status-close ' +
      'authorization (POST /nodes/:id/close-authorization, then POST /nodes/:id/close).',
    statusValue,
  };
}

export default {
  closureActRefusal,
  createStatusRefusal,
  statusRequiresClosureAct,
  consumeStatusCloseToken,
  isHumanDirect,
  STATUS_REQUIRES_CLOSURE_ACT,
};

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * DelegationService — OmniVault autonomous-agent authority.
 *
 * An autonomous run has no human in the loop, yet the two-lock gate still needs an accountable human
 * so it can compute MIN(responsibleHuman, agent). A DELEGATION is a short-lived, revocable credential,
 * minted by an authorised human, that binds an agent to a responsible user for a bounded window. It is
 * NOT authority in itself — it only names the (human, agent) pair the gate then evaluates; the agent
 * can still only NARROW the responsible human's role, never exceed it (deny-by-default throughout).
 *
 * Invariants:
 *  - The raw token is returned ONCE at mint; only its sha256 hash is persisted.
 *  - Minting is authorised: caller must be the agent's owner, an ADMIN, or hold a re-shareable grant.
 *  - You cannot delegate authority a human lacks: the responsible user must be the owner or hold an
 *    active grant for the agent (Lock 1) — else the delegation is refused at mint.
 *  - Same-tenant only (the "another department" clause). Self-expiring; revocable.
 */
import { createHash, randomBytes } from 'crypto';
import { Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { hasActiveGrant, isGrantActive, type HumanPrincipal, type ActingAgent, type SensitivityTier } from './permissionService';
import { verifierBinding } from './evidenceLifecycleService';
import { createSystemAuditLog, type AuthorityAuditCtx } from './auditService';

export const DELEGATION_HEADER = 'x-delegation-token';
export const DEFAULT_TTL_SECONDS = 900;   // 15 min
export const MIN_TTL_SECONDS = 60;
export const MAX_TTL_SECONDS = 3600;       // hard cap — 1 hour; delegations are short-lived by design

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export type DelegationDeny =
  | 'AGENT_NOT_FOUND' | 'AGENT_DISABLED' | 'TENANT' | 'NO_RESPONSIBLE_HUMAN'
  | 'NOT_AUTHORIZED' | 'RESPONSIBLE_NO_GRANT' | 'INVALID' | 'EXPIRED' | 'REVOKED'
  // The generic mint path rejects reserved evidence-verify:* reasons — only the dedicated
  // verifier-side act (mintVerifierAttestation) may produce an attestation token.
  | 'RESERVED_REASON'
  // an operation-bound token (status-close:* / evidence-verify:*) presented on the
  // GENERIC domain path — bound tokens authorize exactly their one operation on their dedicated
  // route, never general domain writes.
  | 'SCOPE_BOUND'
  // the token names a different responsible human than the one the request
  // authenticated as — a delegation may never substitute identities across principals.
  | 'HUMAN_MISMATCH';

/** Reasons the GENERIC mint path must refuse: each is minted only by its dedicated act (the verifier-side attestation
 *  mint, the human's close authorization), which proves who is authorizing. */
const RESERVED_REASON_RE = /^(evidence-verify|status-close):/i;

/**
 * Reasons that BIND a token to one operation. These are single-use credentials whose
 * scope check + atomic consume live on their DEDICATED routes (statusClose closeBinding /
 * assertVerifierAttestation). The generic resolver must refuse them: honouring one there would grant
 * a general domain write with neither the binding compare nor the consume.
 */
const SCOPE_BOUND_REASON_RE = /^(evidence-verify|status-close):/i;

export interface MintCaller {
  userId: string;
  role: Role;
  groupId: string | null;
  isPlatformStaff?: boolean;
  /** Request provenance for the chained audit row. */
  audit?: AuthorityAuditCtx;
}
export interface MintInput {
  caller: MintCaller;
  agentId: string;
  responsibleUserId?: string; // defaults to the agent's humanOwner
  ttlSeconds?: number;
  reason?: string;
}
export type MintResult =
  | { ok: true; id: string; token: string; agentId: string; userId: string; expiresAt: Date }
  | { ok: false; deny: DelegationDeny };

/** Whether `caller` may mint a delegation for this agent (owner / ADMIN / active re-shareable grant). */
async function callerMayDelegate(caller: MintCaller, agent: { humanOwnerId: string | null; id: string }): Promise<boolean> {
  if (caller.role === 'ADMIN') return true;
  if (agent.humanOwnerId && agent.humanOwnerId === caller.userId) return true;
  const grant = await prisma.userAgentGrant.findUnique({
    where: { userId_agentId: { userId: caller.userId, agentId: agent.id } },
    select: { revokedAt: true, approvalRequired: true, approvedAt: true, canReshare: true },
  });
  return !!grant && grant.canReshare && isGrantActive(grant);
}

/**
 * Whether the responsible human is entitled to use this agent — an ACTIVE grant (Lock 1), the SAME
 * predicate the gate enforces. Deliberately NOT short-circuited by ownership: the gate requires a
 * grant for everyone (owners get an explicit self-grant at onboarding), so minting on ownership alone
 * would produce a token the gate then rejects with NO_GRANT. Mint ⇔ gate must agree.
 */
async function responsibleMayUse(responsibleUserId: string, agent: { humanOwnerId: string | null; id: string }): Promise<boolean> {
  return hasActiveGrant(responsibleUserId, agent.id);
}

/**
 * Low-level primitive: create the AgentDelegation row + its one-time raw token. Performs NO authorization —
 * every caller MUST have already run its own authz. Shared by mintDelegation and mintVerifierAttestation.
 */
async function issueDelegationToken(params: {
  agentId: string;
  groupId: string;
  responsibleUserId: string;
  ttlSeconds?: number;
  reason: string | null;
  createdById: string;
}): Promise<{ id: string; token: string; expiresAt: Date }> {
  const ttl = Math.min(MAX_TTL_SECONDS, Math.max(MIN_TTL_SECONDS, Math.floor(params.ttlSeconds ?? DEFAULT_TTL_SECONDS)));
  const token = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + ttl * 1000);
  const row = await prisma.agentDelegation.create({
    data: {
      agentId: params.agentId,
      userId: params.responsibleUserId,
      groupId: params.groupId,
      tokenHash: sha256(token),
      expiresAt,
      reason: params.reason,
      createdById: params.createdById,
    },
    select: { id: true },
  });
  return { id: row.id, token, expiresAt };
}

export async function mintDelegation(input: MintInput): Promise<MintResult> {
  // The GENERIC mint path must never produce a verifier-attestation token. A free-text
  // `evidence-verify:<ACTION>:<id>` reason here would let an agent's own human owner forge the "independent"
  // verifier's attestation (callerMayDelegate lets the owner mint). Those reasons are reserved for the
  // dedicated verifier-side act (mintVerifierAttestation), which proves the caller IS the verifier agent.
  // The same holds for `status-close:<id>:<status>`: here the body names the responsible human, so a member with a
  // re-shareable grant could mint a close recorded as another human's decision. Only close-authorization mints it.
  if (input.reason && RESERVED_REASON_RE.test(input.reason.trim())) {
    return { ok: false, deny: 'RESERVED_REASON' };
  }

  const agent = await prisma.agent.findUnique({
    where: { id: input.agentId },
    select: { id: true, groupId: true, enabled: true, humanOwnerId: true },
  });
  if (!agent) return { ok: false, deny: 'AGENT_NOT_FOUND' };
  if (!agent.enabled) return { ok: false, deny: 'AGENT_DISABLED' };
  if (!input.caller.isPlatformStaff && (agent.groupId == null || agent.groupId !== input.caller.groupId)) {
    return { ok: false, deny: 'TENANT' };
  }

  const responsibleUserId = input.responsibleUserId ?? agent.humanOwnerId ?? undefined;
  if (!responsibleUserId) return { ok: false, deny: 'NO_RESPONSIBLE_HUMAN' };

  if (!(await callerMayDelegate(input.caller, agent))) return { ok: false, deny: 'NOT_AUTHORIZED' };

  // The responsible human must be same-tenant AND entitled to use the agent (can't delegate what they lack).
  const responsible = await prisma.user.findUnique({ where: { id: responsibleUserId }, select: { groupId: true } });
  if (!responsible || (agent.groupId != null && responsible.groupId !== agent.groupId)) return { ok: false, deny: 'TENANT' };
  if (!(await responsibleMayUse(responsibleUserId, agent))) return { ok: false, deny: 'RESPONSIBLE_NO_GRANT' };

  const { id, token, expiresAt } = await issueDelegationToken({
    agentId: agent.id,
    groupId: agent.groupId!,
    responsibleUserId,
    ttlSeconds: input.ttlSeconds,
    reason: input.reason ?? null,
    createdById: input.caller.userId,
  });
  // The token itself never reaches the audit row; its id, holder and expiry do.
  await createSystemAuditLog('DELEGATION_MINT', { userId: input.caller.userId, groupId: agent.groupId!, ...input.caller.audit },
    'AgentDelegation', id, { agentId: agent.id, responsibleUserId, reason: input.reason ?? null, expiresAt });
  return { ok: true, id, token, agentId: agent.id, userId: responsibleUserId, expiresAt };
}

export interface VerifierAttestationInput {
  caller: MintCaller;
  /** The agent whose attestation is being minted (Lock B, the independent verifier). */
  verifierAgentId: string;
  /** The acting-agent id resolved SERVER-SIDE from the request's acting-agent header. MUST equal
   *  verifierAgentId — independence at mint: only the verifier agent's OWN context may mint its attestation,
   *  never a proposer/owner acting directly or as a different agent. */
  actingAgentId: string | null;
  action: 'SUPERSEDE' | 'PRUNE' | 'SHRED';
  attachmentId: string;
  ttlSeconds?: number;
}

/**
 * The DEDICATED, verifier-only mint act — the ONLY path that may produce an
 * `evidence-verify:<ACTION>:<id>` attestation token (the generic mintDelegation refuses them). This is where
 * a real machine-verification result would be recorded; today it minimally requires the caller to BE the
 * verifier agent's context:
 *   • actingAgentId (resolved server-side from the acting-agent header) MUST equal verifierAgentId, so a
 *     proposer or a solo human owner acting directly cannot mint the "independent" verifier's token; and
 *   • the caller must actually hold an active grant to operate the verifier agent (hasActiveGrant) — a bare
 *     header alone is not enough.
 * The token is single-use — consumed (revoked) by assertVerifierAttestation at supersede/prune/shred.
 */
export async function mintVerifierAttestation(input: VerifierAttestationInput): Promise<MintResult> {
  if (!input.actingAgentId || input.actingAgentId !== input.verifierAgentId) {
    return { ok: false, deny: 'NOT_AUTHORIZED' };
  }
  const agent = await prisma.agent.findUnique({
    where: { id: input.verifierAgentId },
    select: { id: true, groupId: true, enabled: true },
  });
  if (!agent) return { ok: false, deny: 'AGENT_NOT_FOUND' };
  if (!agent.enabled) return { ok: false, deny: 'AGENT_DISABLED' };
  if (!input.caller.isPlatformStaff && (agent.groupId == null || agent.groupId !== input.caller.groupId)) {
    return { ok: false, deny: 'TENANT' };
  }
  // The caller must be entitled to operate the verifier agent (same predicate the gate enforces).
  if (!(await hasActiveGrant(input.caller.userId, agent.id))) {
    return { ok: false, deny: 'RESPONSIBLE_NO_GRANT' };
  }

  const { id, token, expiresAt } = await issueDelegationToken({
    agentId: agent.id,
    groupId: agent.groupId!,
    responsibleUserId: input.caller.userId,
    ttlSeconds: input.ttlSeconds,
    reason: verifierBinding(input.action, input.attachmentId),
    createdById: input.caller.userId,
  });
  await createSystemAuditLog('DELEGATION_MINT', { userId: input.caller.userId, groupId: agent.groupId!, ...input.caller.audit },
    'AgentDelegation', id, { agentId: agent.id, attestation: input.action, attachmentId: input.attachmentId, expiresAt });
  return { ok: true, id, token, agentId: agent.id, userId: input.caller.userId, expiresAt };
}

export type ResolveResult =
  | null // no delegation presented
  | { ok: false; deny: DelegationDeny }
  | { ok: true; delegationId: string; human: HumanPrincipal; agent: ActingAgent };

/**
 * Resolve a raw delegation token into the (human, agent) pair the gate evaluates. Returns null when no
 * token was presented (caller uses the normal identity path). Never throws on a bad token — a missing/
 * expired/revoked token denies. Bumps usage counters as a side effect (fire-and-forget).
 *
 * hardening — the resolver, not any single route, owns the invariants:
 *  - `reason` is read: an operation-bound token (status-close:* / evidence-verify:*) is refused here
 *    outright — its scope compare + atomic consume live only on its dedicated route.
 *  - `authenticatedUserId` (when the request also authenticated a principal) must equal the token's
 *    responsible human — a delegation names a pair, it does not substitute identities.
 */
export async function resolveDelegation(
  rawToken: string | undefined,
  authenticatedUserId?: string,
): Promise<ResolveResult> {
  const token = rawToken?.trim();
  if (!token) return null;
  const row = await prisma.agentDelegation.findUnique({
    where: { tokenHash: sha256(token) },
    select: { id: true, agentId: true, userId: true, groupId: true, expiresAt: true, revokedAt: true, reason: true },
  });
  if (!row) return { ok: false, deny: 'INVALID' };
  if (row.revokedAt) return { ok: false, deny: 'REVOKED' };
  if (row.expiresAt.getTime() <= Date.now()) return { ok: false, deny: 'EXPIRED' };
  if (row.reason && SCOPE_BOUND_REASON_RE.test(row.reason.trim())) return { ok: false, deny: 'SCOPE_BOUND' };
  if (authenticatedUserId && authenticatedUserId !== row.userId) return { ok: false, deny: 'HUMAN_MISMATCH' };

  const [agent, user] = await Promise.all([
    prisma.agent.findUnique({ where: { id: row.agentId }, select: { id: true, groupId: true, enabled: true, maxClearanceTier: true, floors: true, isMainAgent: true } }),
    prisma.user.findUnique({ where: { id: row.userId }, select: { id: true, groupId: true, role: true, maxClearanceTier: true, orgUnitScopeNodeId: true } }),
  ]);
  if (!agent || !agent.enabled) return { ok: false, deny: 'AGENT_DISABLED' };
  if (!user) return { ok: false, deny: 'INVALID' };

  // Fire-and-forget usage bump — telemetry, deliberately non-blocking (generic delegations are
  // window-scoped, not single-use; the single-use tokens are refused above). Failure is logged, not
  // swallowed: a silently dead counter would fake "unused" in the delegation list.
  prisma.agentDelegation.update({ where: { id: row.id }, data: { useCount: { increment: 1 }, lastUsedAt: new Date() } })
    .catch((e) => console.warn(`[delegation] useCount bump failed for ${row.id}: ${e?.message ?? e}`));

  return {
    ok: true,
    delegationId: row.id,
    human: {
      userId: user.id,
      groupId: user.groupId,
      role: user.role,
      isPlatformStaff: false,
      orgUnitScopeNodeId: user.orgUnitScopeNodeId ?? null,
      maxClearanceTier: (user.maxClearanceTier as SensitivityTier) ?? 'MEDIUM',
    },
    agent: {
      id: agent.id,
      groupId: agent.groupId,
      enabled: agent.enabled,
      maxClearanceTier: (agent.maxClearanceTier as SensitivityTier) ?? 'MEDIUM',
      floors: agent.floors,
      isMain: agent.isMainAgent,
    },
  };
}

/** Soft-revoke a delegation. Owner-of-agent, ADMIN, or the minter may revoke. */
export async function revokeDelegation(id: string, caller: MintCaller): Promise<{ ok: boolean; deny?: DelegationDeny }> {
  const row = await prisma.agentDelegation.findUnique({
    where: { id },
    select: { id: true, createdById: true, revokedAt: true, agent: { select: { humanOwnerId: true, groupId: true } } },
  });
  if (!row) return { ok: false, deny: 'INVALID' };
  if (!caller.isPlatformStaff && row.agent.groupId !== caller.groupId) return { ok: false, deny: 'TENANT' };
  const allowed = caller.role === 'ADMIN' || row.createdById === caller.userId || row.agent.humanOwnerId === caller.userId;
  if (!allowed) return { ok: false, deny: 'NOT_AUTHORIZED' };
  if (!row.revokedAt) {
    await prisma.$transaction(async (tx) => {
      await tx.agentDelegation.update({ where: { id }, data: { revokedAt: new Date() } });
      await createSystemAuditLog('DELEGATION_REVOKE', { userId: caller.userId, groupId: row.agent.groupId ?? undefined, ...caller.audit },
        'AgentDelegation', id, {}, tx);
    });
  }
  return { ok: true };
}

/** List a group's delegations (optionally filtered by agent), newest first. Never returns the token. */
export async function listDelegations(groupId: string, agentId?: string) {
  return prisma.agentDelegation.findMany({
    where: { groupId, ...(agentId ? { agentId } : {}) },
    orderBy: { createdAt: 'desc' },
    select: { id: true, agentId: true, userId: true, expiresAt: true, revokedAt: true, reason: true, createdById: true, lastUsedAt: true, useCount: true, createdAt: true },
  });
}

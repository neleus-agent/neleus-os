/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Mint-to-close: agent-executed status closure with durable HUMAN attribution.
 *
 * The problem this closes: with OMNIVAULT_TWO_LOCK off, an agent-executed statusValue flip lands a
 * NodeAuditLog row with aiGenerated=true and NO human field set — indistinguishable from an agent
 * closing a finding at will. Flipping as a raw human credential instead MISattributes the
 * act to a person who never touched it. Neither record is honest.
 *
 * The mechanism (two steps, one human decision per closure):
 *   1. MINT  — a HUMAN, authenticated and holding domain-write on the node, mints a single-use,
 *              operation-bound authorization token for ONE (node, targetStatus). reason binds it:
 *              `status-close:<nodeId>:<statusValue>`.
 *   2. EXECUTE — an agent presents that token to flip the status. The resulting audit row carries
 *              onBehalfOfUserId = the authorizing human AND agentId = the executing agent, aiGenerated
 *              true. The DECISION is attributed to the human, the EXECUTION to the agent — per item, in
 *              the durable record.
 *
 * Guardrails: the token binds exactly one node + one status; it is single-use (revoked on first
 * successful execution, so it cannot be replayed for a second close); it is short-lived; and both mint
 * and execute require the authorizing human to hold domain-write. Both routes go through
 * the two-lock door — mint via authorizeDomain (Lock B, MACHINE_UNATTRIBUTED, acting-agent validation,
 * accountable-human threading), execute via can() on the TOKEN's stored (human, agent) pair, since the
 * mint decision is what execute re-verifies, not the request's own principal. These are
 * governance-sensitive writes, so Lock A alone is not enough for them.
 *
 * The token is stored as an AgentDelegation (tokenHash + expiresAt + reason + userId + agentId +
 * revokedAt) — no schema change. The raw token is returned ONCE at mint; only its sha256 is persisted.
 */
import crypto from 'crypto';
import { Request, Response } from 'express';
import nodeService from '../../services/nodeService';
import { extractAuditContext, createNodeAuditLog, auditAccessDenied, createSystemAuditLog, authorityAuditCtx } from '../../services/auditService';
import { refuseHumanOnly } from '../../services/humanOnlyAct';
import { prisma, getAuthUser, checkDomainPermission, authorizeDomain } from './shared';
import { denyHiddenNode } from './readGate';
import { can } from '../../services/permissionService';
import { FEATURES } from '../../config/constants';
import { staffAccess } from '../../config/capabilities';

const CLOSE_TTL_SECONDS = 900; // 15 min — closures are decided then executed promptly
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 3600; // hard cap — 1 hour

/**
 * Closure acts: an optional ceremonial act recorded ALONGSIDE the status flip as
 * its own NodeAuditLog row. The act is part of the token binding, so the human's mint decision
 * covers the act itself — an executor cannot add, drop, or swap the ceremony.
 */
const CLOSURE_ACTS = ['APPROVED', 'SIGNED', 'RATIFIED'] as const;
type ClosureAct = (typeof CLOSURE_ACTS)[number];

const sha256 = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');
/**
 * The single-operation binding: a token authorizes EXACTLY this node → this status (and, when a
 * closure act was minted, exactly that act). The act-less format is unchanged for compatibility.
 */
const closeBinding = (nodeId: string, statusValue: string, act?: ClosureAct): string =>
  act ? `status-close:${nodeId}:${statusValue}:${act}` : `status-close:${nodeId}:${statusValue}`;

/**
 * POST /api/nodes/:id/close-authorization
 * HUMAN mints a single-use authorization token for one specific (node, targetStatus) close.
 * Body: { statusValue: string, act?: ClosureAct (one of CLOSURE_ACTS), executorAgentId?: string, ttlSeconds?: number }
 */
export async function mintCloseAuthorizationHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) return res.status(401).json({ error: 'Authentication required' });

    const { id } = req.params;
    const { statusValue, act, executorAgentId, ttlSeconds } = req.body ?? {};
    if (typeof statusValue !== 'string' || !statusValue) {
      return res.status(400).json({ error: 'statusValue (the target status) is required' });
    }
    if (act !== undefined && !CLOSURE_ACTS.includes(act)) {
      return res.status(400).json({ error: `act must be one of ${CLOSURE_ACTS.join(', ')}` });
    }

    // EVERY mint is a human decision. The token names a human as
    // the authorizer, so an agent minting one is attribution forgery, routine close or not; refusing
    // only act-bearing mints would let an agent mint a routine close and execute it itself.
    // The agent may still EXECUTE a human's mint (POST /close), and still closes a fixed FINDING by direct
    // PATCH, honestly stamped as agent work (finding closure is not human-only).
    if (refuseHumanOnly(req, res, 'GOVERNED_CLOSE')) return;

    // The node must be in the caller's tenant (404, never disclose foreign nodes).
    const node = await prisma.node.findFirst({
      where: { id, groupId: user.groupId },
      select: { id: true, domainCode: true, omnitrexId: true, statusValue: true, orgUnitNodeId: true },
    });
    if (!node) return res.status(404).json({ error: 'Node not found' });
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    if (await denyHiddenNode(req, res, user.groupId, node)) return;

    // The authorizing human must actually hold domain-write — you cannot authorize what you cannot do.
    // Through the two-lock DOOR, not Lock A alone — a machine-lane mint needs agent
    // attribution (MACHINE_UNATTRIBUTED), a named agent is validated + Lock-B-checked, and the target
    // is threaded for the accountable-human gate and tenancy like every other governed write.
    const authz = await authorizeDomain(req, 'write', node.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({ error: 'Access denied', message: `You cannot authorize status changes in ${node.domainCode}`, ...(authz.reason ? { reason: authz.reason } : {}) });
    }

    // Resolve the executing agent (default: the tenant's main agent, by its flag and never its
    // name). Must be an enabled same-tenant agent.
    let agentId: string | null = typeof executorAgentId === 'string' && executorAgentId ? executorAgentId : null;
    if (agentId) {
      const a = await prisma.agent.findFirst({ where: { id: agentId, groupId: user.groupId, enabled: true }, select: { id: true } });
      if (!a) return res.status(400).json({ error: 'executorAgentId is not an enabled agent in this tenant' });
    } else {
      const main = await prisma.agent.findFirst({ where: { isMainAgent: true, groupId: user.groupId, enabled: true }, select: { id: true } });
      agentId = main?.id ?? null;
    }
    if (!agentId) return res.status(400).json({ error: 'No executor agent available; supply executorAgentId' });

    const ttl = Math.min(MAX_TTL_SECONDS, Math.max(MIN_TTL_SECONDS, Math.floor(ttlSeconds ?? CLOSE_TTL_SECONDS)));
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + ttl * 1000);
    // The mint is a human-only act (GOVERNED_CLOSE), so it lands a chained authority row with the request
    // provenance (user-agent, token id) the provenance detector reads. Same
    // transaction as the delegation: an authority that exists always has its record.
    await prisma.$transaction(async (tx) => {
      const delegation = await tx.agentDelegation.create({
        data: {
          agentId,
          userId: user.userId, // the authorizing human — stamped as onBehalfOfUserId on execute
          groupId: user.groupId,
          tokenHash: sha256(token),
          expiresAt,
          reason: closeBinding(id, statusValue, act),
          createdById: user.userId,
        },
        select: { id: true },
      });
      await createSystemAuditLog('CLOSE_AUTHORIZATION_MINT', { userId: user.userId, groupId: user.groupId, ...authorityAuditCtx(req) },
        'Node', id, { statusValue, ...(act ? { act } : {}), executorAgentId: agentId, delegationId: delegation.id, expiresAt: expiresAt.toISOString() }, tx);
    });

    return res.status(201).json({
      token,
      nodeId: id,
      omnitrexId: node.omnitrexId,
      statusValue,
      ...(act ? { act } : {}),
      executorAgentId: agentId,
      expiresAt,
    });
  } catch (error) {
    console.error('Error minting close authorization:', error);
    return res.status(500).json({ error: 'Failed to mint close authorization' });
  }
}

/**
 * POST /api/nodes/:id/close
 * Execute the status flip under a mint-to-close authorization token. The audit row attributes the
 * decision to the authorizing human (onBehalfOfUserId) and the execution to the agent (agentId).
 * Body: { statusValue: string, authorizationToken: string, act?: ClosureAct (one of CLOSURE_ACTS) }
 */
export async function executeCloseHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) return res.status(401).json({ error: 'Authentication required' });

    const { id } = req.params;
    const { statusValue, authorizationToken, act } = req.body ?? {};
    if (typeof statusValue !== 'string' || !statusValue) {
      return res.status(400).json({ error: 'statusValue (the target status) is required' });
    }
    if (act !== undefined && !CLOSURE_ACTS.includes(act)) {
      return res.status(400).json({ error: `act must be one of ${CLOSURE_ACTS.join(', ')}` });
    }
    if (typeof authorizationToken !== 'string' || !authorizationToken.trim()) {
      return res.status(400).json({ error: 'authorizationToken is required (mint one at POST /nodes/:id/close-authorization)' });
    }

    const node = await prisma.node.findFirst({
      where: { id, groupId: user.groupId },
      select: { id: true, domainCode: true, groupId: true, statusValue: true, orgUnitNodeId: true },
    });
    if (!node) return res.status(404).json({ error: 'Node not found' });
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    if (await denyHiddenNode(req, res, user.groupId, node)) return;

    const row = await prisma.agentDelegation.findUnique({
      where: { tokenHash: sha256(authorizationToken.trim()) },
      select: { id: true, agentId: true, userId: true, createdById: true, groupId: true, expiresAt: true, revokedAt: true, reason: true },
    });
    if (!row) return res.status(403).json({ error: 'Authorization token is unknown or forged', reason: 'INVALID' });
    // A close is the authorizing human's own act: close-authorization stamps the minter as the token's human. A row
    // minted by anyone else for that human is not their decision, whatever its reason says.
    if (row.createdById !== row.userId) return res.status(403).json({ error: 'Authorization token was not minted by its authorizing human', reason: 'INVALID' });
    if (row.revokedAt) return res.status(403).json({ error: 'Authorization token was already used or revoked', reason: 'CONSUMED' });
    if (row.expiresAt.getTime() <= Date.now()) return res.status(403).json({ error: 'Authorization token has expired', reason: 'EXPIRED' });
    if (row.groupId !== user.groupId || row.groupId !== node.groupId) {
      return res.status(403).json({ error: 'Authorization token is cross-tenant', reason: 'TENANT' });
    }
    // The token must be bound to EXACTLY this node, this target status, and (when minted with one)
    // this closure act — no re-purposing, no adding/dropping/swapping the ceremony at execute time.
    if (row.reason !== closeBinding(id, statusValue, act)) {
      return res.status(403).json({ error: 'Authorization token is not bound to this node + status + act', reason: 'UNBOUND' });
    }

    // The authorizing human must still be live and hold domain-write at execution time (defense in depth).
    const human = await prisma.user.findUnique({
      where: { id: row.userId },
      select: { id: true, groupId: true, role: true, isActive: true, isPlatformStaff: true, orgUnitScopeNodeId: true },
    });
    // Every two-lock-class refusal of the token's pair is audited, with the user who PRESENTED the token
    // recorded too: the row's userId is the token's human, which need not be the caller.
    const refuse = async (reason: string, error: string, agentId?: string) => {
      const ctx = extractAuditContext(req);
      await auditAccessDenied(
        { userId: human?.id ?? row.userId, groupId: node.groupId, agentId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId },
        { action: 'write', domainCode: node.domainCode, reason, targetNodeId: id, method: req.method, path: (req.originalUrl ?? '').split('?')[0], extra: { presenterUserId: user.userId } },
      );
      return res.status(403).json({ error, reason });
    };
    if (!human || !human.isActive) return refuse('HUMAN_INACTIVE', 'Authorizing human is not active');
    if (!human.groupId || human.groupId !== node.groupId) {
      return refuse('TENANT', 'Authorizing human is not in this tenant');
    }
    // The execute re-check is the TWO-LOCK for the token's bound pair, not Lock A on the
    // human alone: role = MIN(authorizing human, executing agent), the accountable-human gate on the
    // target, tenancy threaded.
    // The principal here is deliberately the TOKEN's stored human — the mint decision is what execute
    // re-verifies — so this calls can() directly rather than authorizeDomain(req), whose principal
    // would be whatever the executing caller sent. Flag-off mirrors the door's legacy branch exactly.
    if (!FEATURES.OMNIVAULT_TWO_LOCK) {
      const allowed = await checkDomainPermission(human.id, human.groupId, human.role, node.domainCode, 'write');
      if (!allowed) return refuse('HUMAN_NO_WRITE', 'Authorizing human no longer has domain-write');
    } else {
      let executingAgent = null;
      if (row.agentId) {
        const a = await prisma.agent.findFirst({ where: { id: row.agentId }, select: { id: true, groupId: true, enabled: true, floors: true, isMainAgent: true } });
        if (!a || !a.enabled) return refuse('AGENT_DISABLED', 'Executing agent is no longer enabled', row.agentId);
        executingAgent = { id: a.id, groupId: a.groupId, enabled: a.enabled, floors: a.floors, isMain: a.isMainAgent };
      }
      const decision = await can({
        human: { userId: human.id, groupId: human.groupId, role: human.role, isPlatformStaff: staffAccess(human.isPlatformStaff), orgUnitScopeNodeId: human.orgUnitScopeNodeId ?? null },
        agent: executingAgent,
        domainCode: node.domainCode,
        action: 'write',
        targetNodeId: id,
        nodeGroupId: node.groupId,
      });
      if (!decision.allow) {
        return refuse(decision.reason ?? 'HUMAN_NO_WRITE', 'The authorized pair no longer holds domain-write (two-lock)', executingAgent?.id);
      }
    }

    // SINGLE-USE: consume atomically before the flip. The guarded updateMany (revokedAt: null) makes a
    // concurrent double-execute lose the race — count !== 1 means someone already consumed it.
    const consumed = await prisma.agentDelegation.updateMany({
      where: { id: row.id, revokedAt: null },
      data: { revokedAt: new Date(), useCount: { increment: 1 }, lastUsedAt: new Date() },
    });
    if (consumed.count !== 1) return res.status(409).json({ error: 'Authorization token was already consumed', reason: 'CONSUMED' });

    // Execute the flip. onBehalfOfUserId + agentId land on the audit row: decision → human, execution →
    // agent, aiGenerated true. This is the honest, per-operation-authorized record mint-to-close exists for.
    const ctx = extractAuditContext(req);
    const oldStatus = node.statusValue; // captured BEFORE the flip — the act row records the transition
    const updated = await nodeService.updateNode(id, {
      statusValue,
      modifiedById: human.id,
      onBehalfOfUserId: human.id,
      agentId: row.agentId ?? undefined,
      aiGenerated: true,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });

    // Closure act: ONE additional audit row recording the ceremonial act the human
    // minted (one of CLOSURE_ACTS). Same dual attribution as the flip row: decision → human
    // (userId + onBehalfOfUserId), execution → agent (agentId, aiGenerated true).
    if (act) {
      await createNodeAuditLog(
        id,
        act,
        {
          userId: human.id,
          groupId: node.groupId,
          agentId: row.agentId ?? undefined,
          onBehalfOfUserId: human.id,
          aiGenerated: true,
          ipAddress: ctx.ipAddress,
          userAgent: ctx.userAgent,
          apiKeyId: req.apiKey?.id,
          aiModel: req.aiContext?.aiModel,
          aiSessionId: req.aiContext?.aiSessionId,
        },
        'statusValue',
        oldStatus,
        statusValue
      );
    }

    return res.json({
      node: updated,
      statusValue,
      ...(act ? { act } : {}),
      authorizedByUserId: human.id,
      executedByAgentId: row.agentId,
    });
  } catch (error: any) {
    console.error('Error executing close:', error);
    return res.status(500).json({ error: error?.message || 'Failed to execute close' });
  }
}

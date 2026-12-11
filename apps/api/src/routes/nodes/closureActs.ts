/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Human-DIRECT closure act: the accountable human records a
 * closure ceremony (one of CLOSURE_ACTS) against a node THEMSELVES, no agent in the loop.
 *
 * This is the sibling of mint-to-close (statusClose.ts): where mint-to-close produces an
 * agent-executed act with dual attribution (aiGenerated=true + onBehalfOfUserId), this path
 * produces a purely human record — aiGenerated=false, no agentId. Any agent signal on the
 * request (two-lock acting agent OR the voluntary X-AI-* headers) is refused: an agent that
 * wants a ceremony must go through mint-to-close, where a human mints the authorization.
 *
 * NOTE (honesty): with OMNIVAULT_TWO_LOCK off the only agent signal is the voluntary X-AI-*
 * header set — this refusal is an honest-agent gate, not adversarially fail-closed, unless the
 * flag is on and req.actingAgentId is stamped by the gate itself.
 */
import { Request, Response } from 'express';
import nodeService from '../../services/nodeService';
import { extractAuditContext, createNodeAuditLog } from '../../services/auditService';
import { prisma, getAuthUser, authorizeDomain } from './shared';
import { denyHiddenNode } from './readGate';
import { agentSignal } from '../../services/humanOnlyAct';

const CLOSURE_ACTS = ['APPROVED', 'SIGNED', 'RATIFIED'] as const;
type ClosureAct = (typeof CLOSURE_ACTS)[number];

/**
 * POST /api/nodes/:id/closure-act
 * Body: { act: ClosureAct (one of CLOSURE_ACTS), statusValue?: string }
 * Records the act as a NodeAuditLog row (aiGenerated=false, no agent), optionally flipping the
 * node's statusValue in the same request (e.g. SIGNED + statusValue=SIGNED for a policy).
 */
export async function humanClosureActHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) return res.status(401).json({ error: 'Authentication required' });

    // HUMAN-ONLY: any agent signal is refused. Agents record ceremonies via mint-to-close
    // (POST /nodes/:id/close-authorization + /close), where a human authorizes per operation.
    // Machine-ness is DERIVED (effectiveAiContext): an API-key caller is a machine by
    // construction, so "human-direct" is provable by auth lane (interactive JWT).
    // The raw header is tested too: req.actingAgentId is stamped by the enforceDomain
    // middleware, which this dedicated route does not sit behind, so on its own the first clause could
    // never fire (an inert refusal). A JWT caller NAMING an agent is an agent-attributed ceremony and
    // must go through mint-to-close like any other.
    // One copy of the rule: humanOnlyAct.agentSignal.
    if (agentSignal(req)) {
      return res.status(403).json({
        error: 'Closure acts are human-direct only',
        message: 'An agent must use mint-to-close (POST /nodes/:id/close-authorization + POST /nodes/:id/close with act) so a human authorizes the ceremony per operation.',
      });
    }

    const { id } = req.params;
    const { act, statusValue } = req.body ?? {};
    if (!CLOSURE_ACTS.includes(act)) {
      return res.status(400).json({ error: `act must be one of ${CLOSURE_ACTS.join(', ')}` });
    }
    if (statusValue !== undefined && (typeof statusValue !== 'string' || !statusValue)) {
      return res.status(400).json({ error: 'statusValue, when supplied, must be a non-empty string' });
    }

    // The node must be in the caller's tenant (404, never disclose foreign nodes).
    const node = await prisma.node.findFirst({
      where: { id, groupId: user.groupId },
      select: { id: true, domainCode: true, groupId: true, statusValue: true, omnitrexId: true, orgUnitNodeId: true },
    });
    if (!node) return res.status(404).json({ error: 'Node not found' });
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    if (await denyHiddenNode(req, res, user.groupId, node)) return;

    // Through the two-lock door. This route is human-direct by the refusal above, so Lock B
    // and the accountable-human gate are inert here by construction; what the door adds is the tenancy threading and one gate
    // whose refusals cannot drift from the rest of the estate's writes.
    const authz = await authorizeDomain(req, 'write', node.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({ error: 'Access denied', message: `You cannot record closure acts in ${node.domainCode}`, ...(authz.reason ? { reason: authz.reason } : {}) });
    }

    const ctx = extractAuditContext(req);
    const oldStatus = node.statusValue;
    let updated = null;
    if (statusValue !== undefined && statusValue !== oldStatus) {
      updated = await nodeService.updateNode(id, {
        statusValue,
        modifiedById: user.userId,
        apiKeyId: req.apiKey?.id,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      });
    }

    // The act row: purely human — aiGenerated=false, no agentId, no onBehalfOfUserId.
    await createNodeAuditLog(
      id,
      act as ClosureAct,
      {
        userId: user.userId,
        groupId: node.groupId,
        apiKeyId: req.apiKey?.id,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        aiGenerated: false,
      },
      'statusValue',
      oldStatus,
      statusValue !== undefined ? statusValue : oldStatus
    );

    return res.status(200).json({
      nodeId: id,
      omnitrexId: node.omnitrexId,
      act,
      statusValue: statusValue !== undefined ? statusValue : oldStatus,
      recordedByUserId: user.userId,
      ...(updated ? { node: updated } : {}),
    });
  } catch (error: any) {
    console.error('Error recording closure act:', error);
    return res.status(500).json({ error: error?.message || 'Failed to record closure act' });
  }
}

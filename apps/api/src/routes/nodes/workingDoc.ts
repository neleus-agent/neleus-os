/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — working-document handlers
 * The MUTABLE living working document per node: get / checkout / checkin.
 * The immutable evidence half lives in ./attachments.ts (NodeAttachment); do not conflate.
 */

import { Request, Response } from 'express';
import { extractAuditContext } from '../../services/auditService';
import {
  getWorkingDoc,
  checkoutWorkingDoc,
  checkinWorkingDoc,
  freezeWorkingDoc,
  loadWorkingDocNode,
  WorkingDocError,
  type WorkingDocPrincipals,
} from '../../services/nodeWorkingDocService';
import { getAuthUser, authorizeDomain, denyUnreadableDomain, type AuthUser } from './shared';
import { denyHiddenNode } from './readGate';
import { refuseNodeWrite } from './writeGate';

/** Map a typed WorkingDocError onto its HTTP status. */
function workingDocErrorStatus(reason: WorkingDocError['reason']): number {
  switch (reason) {
    case 'NODE_NOT_FOUND':
      return 404;
    case 'FORBIDDEN':
      return 403;
    case 'CHECKOUT_CONFLICT':
    case 'NOTHING_TO_FREEZE':
      return 409;
    default:
      return 500;
  }
}

/**
 * Build the dual-principal identity for a working-doc mutation from the request. `req.actingAgentId` /
 * `req.onBehalfOfUserId` are minted by authorizeWorkingDocWrite (below) via the two-lock choke point, so an
 * agent-authored check-in badges the acting agent rather than being forced human-direct.
 *
 * The WRITE handlers authorize through authorizeDomain, exactly like
 * attachments.ts, so this surface enforces the same two-lock intersection its siblings do when
 * OMNIVAULT_TWO_LOCK is ON, and reduces to the plain human domain-permission check while the flag is OFF.
 */
function buildPrincipals(req: Request, user: AuthUser): WorkingDocPrincipals {
  return {
    human: { userId: user.userId, groupId: user.groupId, role: user.role },
    agentId: req.actingAgentId ?? null,
    context: extractAuditContext(req),
  };
}

/**
 * Authorize a working-doc WRITE through the two-lock choke point (authorizeDomain), exactly as
 * the sibling attachment routes do (attachments.ts). It:
 *   1. loads the node tenant-scoped (the groupId gate in loadWorkingDocNode), so a
 *      foreign-tenant / missing node → 404 (thrown, mapped by the caller's WorkingDocError catch);
 *      any recordClass may carry a working doc;
 *   2. runs authorizeDomain(req,'write',node.domainCode,id) — threading the node id so the
 *      accountable-human gate fires for an agent-initiated write when OMNIVAULT_TWO_LOCK is ON;
 *      flag-OFF this short-circuits to the plain checkDomainPermission result;
 *   3. on allow, carries the minted dual principals onto req so the CHECKIN/ATTACHED audit row attributes
 *      the acting agent + accountable human.
 * Returns the loaded node on allow; on DENY it writes the 403 and returns null (caller must return).
 */
async function authorizeWorkingDocWrite(
  req: Request,
  res: Response,
  user: AuthUser,
  id: string
): Promise<{ domainCode: string } | null> {
  const node = await loadWorkingDocNode(id, user.groupId);
  // Walls and org-unit write scope (./writeGate) before the domain decision: checkout and freeze echo
  // the body, so a hidden node is a 404 here as on the read. No proposal action carries a working doc,
  // so no maker-checker.
  if (await refuseNodeWrite(req, res, user.groupId, [node], { makerChecker: false })) return null;
  const authz = await authorizeDomain(req, 'write', node.domainCode, id);
  if (!authz.allow) {
    res.status(403).json({
      error: 'Access denied',
      message: `You do not have permission to modify working documents in ${node.domainCode} domain`,
      ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
    });
    return null;
  }
  if (authz.actingAgentId) { req.actingAgentId = authz.actingAgentId; req.onBehalfOfUserId = authz.onBehalfOfUserId; }
  return node;
}

export async function getWorkingDocHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const { id } = req.params;
    // the working doc IS the governed body. Its write twin is gated
    // (authorizeWorkingDocWrite above); without this read gate a principal refused the domain on the
    // list route could still fetch the document text. loadWorkingDocNode is tenant-scoped and throws
    // a WorkingDocError the catch below maps, so a foreign id never reaches the gate.
    const node = await loadWorkingDocNode(id, user.groupId);
    if (await denyHiddenNode(req, res, user.groupId, node)) return;
    if (await denyUnreadableDomain(req, res, node.domainCode)) return;

    const doc = await getWorkingDoc(id, user.groupId);
    return res.json({ workingDoc: doc });
  } catch (error) {
    if (error instanceof WorkingDocError) {
      return res.status(workingDocErrorStatus(error.reason)).json({ error: error.message, reason: error.reason });
    }
    console.error('Error fetching working doc:', error);
    return res.status(500).json({ error: 'Failed to fetch working document' });
  }
}

export async function checkoutWorkingDocHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const { id } = req.params;
    if (!(await authorizeWorkingDocWrite(req, res, user, id))) return;
    const doc = await checkoutWorkingDoc(id, buildPrincipals(req, user));
    return res.json({ workingDoc: doc });
  } catch (error) {
    if (error instanceof WorkingDocError) {
      return res.status(workingDocErrorStatus(error.reason)).json({ error: error.message, reason: error.reason });
    }
    console.error('Error checking out working doc:', error);
    return res.status(500).json({ error: 'Failed to check out working document' });
  }
}

export async function checkinWorkingDocHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const { id } = req.params;
    const { body } = req.body ?? {};
    if (typeof body !== 'string') {
      return res.status(400).json({ error: 'Request body must include a string "body" (the markdown)' });
    }
    if (!(await authorizeWorkingDocWrite(req, res, user, id))) return;
    const doc = await checkinWorkingDoc(id, body, buildPrincipals(req, user));
    return res.json({ workingDoc: doc });
  } catch (error) {
    if (error instanceof WorkingDocError) {
      return res.status(workingDocErrorStatus(error.reason)).json({ error: error.message, reason: error.reason });
    }
    console.error('Error checking in working doc:', error);
    return res.status(500).json({ error: 'Failed to check in working document' });
  }
}

export async function freezeWorkingDocHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const { id } = req.params;
    if (!(await authorizeWorkingDocWrite(req, res, user, id))) return;
    const { attachment, workingDoc } = await freezeWorkingDoc(id, buildPrincipals(req, user));
    return res.status(201).json({ attachment, workingDoc });
  } catch (error) {
    if (error instanceof WorkingDocError) {
      return res.status(workingDocErrorStatus(error.reason)).json({ error: error.message, reason: error.reason });
    }
    console.error('Error freezing working doc:', error);
    return res.status(500).json({ error: 'Failed to freeze working document' });
  }
}

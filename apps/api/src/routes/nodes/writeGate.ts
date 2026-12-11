/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * writeGate.ts: the gates every direct write to EXISTING nodes runs, the same set PATCH /api/nodes/:id
 * applies, so no route (bulk, import, links, move, extension, attachments, working doc) is a way around
 * them:
 *   1. the read walls (./readGate): a node on the private floor or outside the caller's org units is a 404;
 *   2. the org-unit WRITE scope (the caller's own unit, narrower than the holding read view): 403;
 *   3. maker-checker (services/makerChecker.ts), for the writes a proposal can carry instead: 403.
 * All or nothing: one refused node refuses the whole request, before anything is written. The domain
 * decision (authorizeDomain) stays with each route, after these.
 */
import type { Request, Response } from 'express';
import { prisma, getAuthInfo, resolveOrgUnitScope } from './shared';
import { nodeReadScope, nodeVisible, type ScopedNode } from './readGate';
import { nodeInOrgScope } from './orgScope';
import { makerCheckerRequired, MAKER_CHECKER_REFUSAL } from '../../services/makerChecker';

export const ORG_SCOPE_WRITE_DENIED = {
  error: 'Access denied',
  message: 'Node is outside your organizational unit scope',
} as const;

/** Is every node inside the caller's org-unit WRITE scope? (isNodeInOrgScope's rule, for many nodes.) */
export async function nodesInWriteScope(req: Request, nodes: ScopedNode[]): Promise<boolean> {
  const { orgUnitScopeNodeId } = getAuthInfo(req);
  if (!orgUnitScopeNodeId) return true; // unscoped: the whole tenant
  const allowed = await resolveOrgUnitScope(orgUnitScopeNodeId);
  return nodes.every((n) => nodeInOrgScope({
    allowed,
    nodeId: n.id,
    nodeOrgUnitId: n.orgUnitNodeId,
    isOrgNode: n.domainCode === 'ORG',
  }));
}

/**
 * Run the gates for these nodes. `makerChecker` is true for a write a proposal can carry (update, archive,
 * restore, move, extension, links); a route with no proposal equivalent passes false. True when the
 * refusal has been sent and the route must return.
 */
export async function refuseNodeWrite(
  req: Request,
  res: Response,
  groupId: string,
  nodes: ScopedNode[],
  opts: { makerChecker: boolean },
): Promise<boolean> {
  const scope = await nodeReadScope(req, groupId);
  if (nodes.some((n) => !nodeVisible(scope, n))) {
    res.status(404).json({ error: 'Node not found' });
    return true;
  }
  if (!(await nodesInWriteScope(req, nodes))) {
    res.status(403).json(ORG_SCOPE_WRITE_DENIED);
    return true;
  }
  if (opts.makerChecker && (await makerCheckerRequired(groupId))) {
    res.status(403).json(MAKER_CHECKER_REFUSAL);
    return true;
  }
  return false;
}

/**
 * The people a node write names (headId, assigneeId, delegateId) must be users of the caller's tenant.
 * The foreign key alone admits any tenant's user, whose name and e-mail the answer would then echo back,
 * and who would count as the node's accountable human. Null clears a field and is not checked. True when
 * the 400 has been sent.
 */
export async function refuseForeignUsers(res: Response, groupId: string, ids: unknown[]): Promise<boolean> {
  const wanted = [...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0))];
  if (wanted.length === 0) return false;
  // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (checks caller-supplied user ids for tenant membership; returns ids only, never a roster)
  const found = await prisma.user.findMany({ where: { id: { in: wanted }, groupId }, select: { id: true } });
  if (found.length === wanted.length) return false;
  res.status(400).json({ error: 'Unknown user', message: 'headId, assigneeId and delegateId must name a user of this tenant' });
  return true;
}

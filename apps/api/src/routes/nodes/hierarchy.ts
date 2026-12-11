/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — hierarchy handlers
 * Move a node, and read its ancestors / children / descendants.
 */

import { Request, Response } from 'express';
import nodeService from '../../services/nodeService';
import { extractAuditContext } from '../../services/auditService';
import { privateFloorExclusion, floorRequesterFrom } from '../../services/node/privateFloor';
import { nullSafeNot } from '../../utils/nullSafeNot';
import { resolveAuthorisedSet } from '../../services/search/authorisedSet';
import {
  prisma,
  getAuthUser,
  authorizeDomain,
  getAuthInfo,
  resolveOrgUnitScope,
  resolveReadableDomainCodes,
  denyUnreadableDomain,
} from './shared';
import { nodeReadScope, nodeVisible, denyHiddenNode, denyHiddenTargets } from './readGate';
import { refuseNodeWrite } from './writeGate';

export async function moveNodeHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;

    // Fetch node to get domain code for permission check
    const existingNode = await nodeService.getNodeById(id, user.groupId);
    if (!existingNode) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    // The gates of PATCH /api/nodes/:id: walls, org-unit write scope, maker-checker (./writeGate).
    if (await refuseNodeWrite(req, res, user.groupId, [existingNode], { makerChecker: true })) return;
    // Nor under a destination parent the caller cannot read.
    if (await denyHiddenTargets(req, res, user.groupId, [req.body?.newParentId])) return;

    // Authorize through the two-lock choke point (the accountable-human gate fires for agent writes; flag-off equivalent).
    const authz = await authorizeDomain(req, 'write', existingNode.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to move ${existingNode.domainCode} domain data`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) { req.actingAgentId = authz.actingAgentId; req.onBehalfOfUserId = authz.onBehalfOfUserId; }

    const { newParentId } = req.body;
    const node = await nodeService.moveNode(id, newParentId, user.userId, extractAuditContext(req));
    res.json({ node });
  } catch (error: any) {
    console.error('Error moving node:', error);
    const msg = error.message || 'Failed to move node';
    if (msg.includes('Invalid hierarchy') || msg.includes('Parent node not found') || msg.includes('circular reference')) {
      return res.status(400).json({ error: msg });
    }
    res.status(500).json({ error: msg });
  }
}

export async function ancestorsHandler(req: Request, res: Response) {
  try {
    const { id } = req.params;

    // validate the root node is in the caller's tenant before walking ancestors —
    // otherwise the ancestor chain (node names/ids) leaks cross-tenant. 404 = existence-hiding.
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const root = await nodeService.getNodeById(id, user.groupId);
    if (!root) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The same walls as GET /:id: private floor and org unit (404), then the domain read gate.
    const scope = await nodeReadScope(req, user.groupId);
    if (!nodeVisible(scope, root)) {
      return res.status(404).json({ error: 'Node not found' });
    }
    if (await denyUnreadableDomain(req, res, root.domainCode)) return;

    // An ancestor the caller could not read by id is left out of the chain, not named.
    const chain = await nodeService.getNodeAncestors(id);
    const readable = await resolveReadableDomainCodes(req);
    // eslint-disable-next-line no-restricted-syntax -- gated via the private-floor wall (nodeVisible below)
    const facts = chain.length ? await prisma.node.findMany({
      where: { id: { in: chain.map((a) => a.id) }, groupId: user.groupId },
      select: { id: true, domainCode: true, orgUnitNodeId: true },
    }) : [];
    const shown = new Set(facts
      .filter((n) => (!readable || readable.includes(n.domainCode)) && nodeVisible(scope, n))
      .map((n) => n.id));
    const ancestors = chain.filter((a) => shown.has(a.id));
    res.json({ ancestors });
  } catch (error) {
    console.error('Error fetching ancestors:', error);
    res.status(500).json({ error: 'Failed to fetch ancestors' });
  }
}

export async function childrenHandler(req: Request, res: Response) {
  try {
    const { groupId, orgUnitScopeNodeId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { id } = req.params;
    const { limit = '50', cursor, includePeopleOverlay, includeExtension } = req.query;

    // Resolve org-unit scope for this user
    const orgUnitScopeNodeIds = await resolveOrgUnitScope(orgUnitScopeNodeId);

    // Exclude the private-floor (Personal) subtree unless the caller is authorized.
    // childrenHandler funnels through listNodes → buildNodeWhereClause, so thread it there.
    const excludeNodeIds = await privateFloorExclusion(floorRequesterFrom(req), groupId);

    // the children of a readable node are not automatically readable — a child can sit
    // in a domain the caller has no grant on, and this route names no domainCode at all.
    const readableDomainCodes = await resolveReadableDomainCodes(req);

    const result = await nodeService.listNodes({
      groupId,
      parentId: id,
      limit: parseInt(limit as string),
      cursor: cursor as string | undefined,
      includeExtension: includeExtension === 'true',
      orgUnitScopeNodeIds,
      excludeNodeIds,
      readableDomainCodes,
    });

    // Enrich with member counts when requested (for org chart overlay)
    if (includePeopleOverlay === 'true' && result.nodes.length > 0) {
      const nodeIds = result.nodes.map((n: any) => n.id);
      const memberCounts = await prisma.user.groupBy({
        by: ['departmentNodeId'],
        where: {
          departmentNodeId: { in: nodeIds },
          groupId,
          isActive: true,
          isPlatformStaff: false,
          // statusValue is nullable and usually NULL — a bare { not } would zero
          // every member count in the org-chart people overlay.
          ...nullSafeNot('statusValue', 'TERMINATED'),
        },
        _count: true,
      });

      const countMap = new Map(
        memberCounts.map((mc) => [mc.departmentNodeId, mc._count])
      );

      result.nodes = result.nodes.map((n: any) => ({
        ...n,
        memberCount: countMap.get(n.id) || 0,
      }));
    }

    res.json(result);
  } catch (error) {
    console.error('Error fetching children:', error);
    res.status(500).json({ error: 'Failed to fetch children' });
  }
}

export async function descendantsHandler(req: Request, res: Response) {
  try {
    const { id } = req.params;
    const { maxDepth = '10' } = req.query;

    // validate the root node is in the caller's tenant before walking descendants —
    // otherwise the descendant id set leaks cross-tenant. 404 = existence-hiding on mismatch.
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const root = await nodeService.getNodeById(id, user.groupId);
    if (!root) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The anchor's walls, as on /:id/ancestors: private floor and org unit (404), then the domain
    // read gate (403).
    if (await denyHiddenNode(req, res, user.groupId, root)) return;
    if (await denyUnreadableDomain(req, res, root.domainCode)) return;

    // The walk moves only inside the caller's authorised set (tenant, org scope,
    // the private floor, domain read grants), so a descendant reachable only THROUGH a hidden
    // node is absent, not merely the hidden node itself. Archived intermediates still pass (walk by
    // permission); getNodeDescendants keeps its own isActive default for what it returns.
    const { orgUnitScopeNodeId } = getAuthInfo(req);
    const authorised = await resolveAuthorisedSet({
      groupId: user.groupId,
      orgUnitScopeNodeIds: await resolveOrgUnitScope(orgUnitScopeNodeId),
      excludeNodeIds: await privateFloorExclusion(floorRequesterFrom(req), user.groupId),
      readableDomainCodes: await resolveReadableDomainCodes(req),
      includeDeleted: true,
    });
    if (!authorised.has(id)) {
      return res.status(404).json({ error: 'Node not found' });
    }

    const descendantIds = await nodeService.getNodeDescendants(
      id,
      parseInt(maxDepth as string),
      authorised.has
    );

    res.json({ descendantIds, count: descendantIds.length });
  } catch (error) {
    console.error('Error fetching descendants:', error);
    res.status(500).json({ error: 'Failed to fetch descendants' });
  }
}

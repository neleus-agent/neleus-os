/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Graph Routes
 * Returns all nodes and edges the caller may read, for graph consumers.
 */

import { Router, Request, Response } from 'express';
import { createPrismaClient } from '../lib/prismaFactory';
import { authenticateJwtOrApiKey } from '../middleware/apiKeyMiddleware';
import { privateFloorExclusion, floorRequesterFrom } from '../services/node/privateFloor';
import { nullSafeNot } from '../utils/nullSafeNot';
import { denyUnreadableDomain, resolveReadableDomainCodes } from './nodes/shared';

const router = Router();
const prisma = createPrismaClient();

// All graph routes require authentication
router.use(authenticateJwtOrApiKey);

/**
 * Without a domain-read wall the graph router is an unlocked door beside the locked list door:
 * on the SAME analytics-read lane, the SAME principal gets a 403
 * from /api/nodes?domainCode=FINDING and a full FIND dump from /api/graph?domains=FINDING.
 * Inconsistent walls are worse than either behaviour alone: whichever door answers
 * becomes "the truth", and the agent computing whole-vault statistics can be silently truncated
 * or silently over-served depending on which door it happened to call.
 *
 * ONE wall, the list door's exact semantics, asked from the same source (authorizeDomain via
 * routes/nodes/shared.ts — the single place the rule lives, so when the
 * agent read lock tightens, every graph door inherits it in the same breath):
 *   - a NAMED unreadable domain refuses 403 loudly, the list door's message shape;
 *   - an unnamed call INTERSECTS with the caller's readable set (undefined = unrestricted;
 *     an EMPTY readable set means "may read nothing" and must yield an EMPTY result —
 *     never a silent fallback to everything).
 *
 * Returns null when a 403 has been sent (caller returns immediately); otherwise the domain
 * scope to apply (undefined = no restriction).
 */
export async function domainReadScope(
  req: Request,
  res: Response,
  named: string[] | undefined
): Promise<string[] | undefined | null> {
  if (named && named.length > 0) {
    for (const d of named) {
      if (await denyUnreadableDomain(req, res, d)) return null;
    }
    return named;
  }
  return resolveReadableDomainCodes(req);
}

interface AuthUser {
  userId: string;
  groupId: string;
  role: string;
}

export function getAuthUser(req: Request): AuthUser | null {
  const user = (req as any).user;
  if (!user?.userId || !user?.groupId) return null;
  return {
    userId: user.userId,
    groupId: user.groupId,
    role: user.role || 'VIEWER',
  };
}

/**
 * GET /api/graph
 * Returns all nodes + hierarchy edges + link edges for the user's group
 *
 * Query params:
 * - domains: comma-separated domain codes (e.g., "ORG,ASST,PROC")
 * - status: comma-separated statuses (e.g., "LIVE,PLANNED")
 * - includeHierarchy: "true"/"false" (default: true)
 * - includeLinks: "true"/"false" (default: true)
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const {
      domains,
      status,
      includeHierarchy = 'true',
      includeLinks = 'true',
      includeUsers = 'false',
    } = req.query;

    // Build node filter
    const nodeWhere: any = {
      groupId: user.groupId,
      isActive: true,
    };

    // the one wall (named → 403 on any unreadable domain; unnamed → intersect with
    // the readable set; empty readable set → `in: []` → zero rows, never a fallback to all).
    const domainList = domains
      ? (domains as string).split(',').map(d => d.trim().toUpperCase())
      : undefined;
    const scope = await domainReadScope(req, res, domainList);
    if (scope === null) return;
    if (scope) nodeWhere.domainCode = { in: scope };

    if (status) {
      const statusList = (status as string).split(',').map(s => s.trim());
      nodeWhere.statusValue = { in: statusList };
    }

    // Exclude the private-floor (Personal) subtree from the Command Viewer graph +
    // its member overlay unless the requester is authorized (same wall as listNodes/listPrincipals).
    const excludeNodeIds = await privateFloorExclusion(
      floorRequesterFrom(req),
      user.groupId,
    );
    const excludeSet = new Set(excludeNodeIds);
    if (excludeNodeIds.length) nodeWhere.id = { notIn: excludeNodeIds };

    // Query 1: All nodes (lightweight — only fields needed for graph)
    // eslint-disable-next-line no-restricted-syntax -- gated via privateFloorExclusion (nodeWhere.id notIn excludeNodeIds, set above)
    const nodes = await prisma.node.findMany({
      where: nodeWhere,
      select: {
        id: true,
        name: true,
        omnitrexId: true,
        domainCode: true,
        layerLevel: true,
        statusValue: true,
        parentId: true,
        headId: true,
        assigneeId: true,
        delegateId: true,
        groupLayerConfig: {
          select: { code: true, singularLabel: true },
        },
        _count: {
          select: {
            linksAsA: true,
            linksAsB: true,
            children: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });

    const nodeIds = new Set(nodes.map(n => n.id));

    // Build hierarchy edges from parentId (no extra query needed)
    const hierarchyEdges: { id: string; sourceId: string; targetId: string; type: 'hierarchy' }[] = [];
    if (includeHierarchy === 'true') {
      for (const node of nodes) {
        if (node.parentId && nodeIds.has(node.parentId)) {
          hierarchyEdges.push({
            id: `h-${node.parentId}-${node.id}`,
            sourceId: node.parentId,
            targetId: node.id,
            type: 'hierarchy',
          });
        }
      }
    }

    // Query 2: All links between the returned nodes
    let linkEdges: { id: string; sourceId: string; targetId: string; linkType: string }[] = [];
    if (includeLinks === 'true' && nodeIds.size > 0) {
      const nodeIdArray = Array.from(nodeIds);
      const links = await prisma.nodeLink.findMany({
        where: {
          sourceNodeId: { in: nodeIdArray },
          targetNodeId: { in: nodeIdArray },
        },
        select: {
          id: true,
          sourceNodeId: true,
          targetNodeId: true,
          linkType: true,
        },
      });

      linkEdges = links.map(l => ({
        id: l.id,
        sourceId: l.sourceNodeId,
        targetId: l.targetNodeId,
        linkType: l.linkType,
      }));
    }

    // Query 3: Users (optional — for Central Command Viewer user overlay)
    let graphUsers: any[] = [];
    const userEdges: { userId: string; nodeId: string; type: 'member' | 'head' | 'assignee' | 'delegate' }[] = [];

    if (includeUsers === 'true') {
      // eslint-disable-next-line no-restricted-syntax -- gated via privateFloorExclusion (excludeSet filter on departmentNodeId, applied below)
      const users = await prisma.user.findMany({
        where: {
          groupId: user.groupId,
          isPlatformStaff: false,
          isActive: true,
          // ⚠ NULL must pass. `statusValue <> 'TERMINATED'` evaluates to NULL (not TRUE) for the
          // NULL rows — and a user commonly carries statusValue=NULL — so a bare `not`
          // filter would silently return ZERO users here (the failure users/listings.ts
          // documents). NULL means "no employment status recorded", which is not TERMINATED.
          ...nullSafeNot('statusValue', 'TERMINATED'),
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          role: true,
          employmentType: true,
          statusValue: true,
          departmentNodeId: true,
          avatarUrl: true,
          jobTitle: true,
        },
      });

      // Drop Personal-cell members from the graph overlay (in-memory so null-dept users stay).
      const visibleUsers = excludeSet.size ? users.filter(u => !u.departmentNodeId || !excludeSet.has(u.departmentNodeId)) : users;

      graphUsers = visibleUsers.map(u => ({
        id: u.id,
        firstName: u.firstName,
        lastName: u.lastName,
        email: u.email,
        role: u.role,
        employmentType: u.employmentType,
        statusValue: u.statusValue,
        departmentNodeId: u.departmentNodeId,
        avatarUrl: u.avatarUrl,
        jobTitle: u.jobTitle,
      }));

      // Build user edges
      for (const u of visibleUsers) {
        // Member edge: user belongs to a team/dept node
        if (u.departmentNodeId && nodeIds.has(u.departmentNodeId)) {
          userEdges.push({ userId: u.id, nodeId: u.departmentNodeId, type: 'member' });
        }
      }

      // Head edges: from node.headId
      for (const n of nodes) {
        if (n.headId) {
          userEdges.push({ userId: n.headId, nodeId: n.id, type: 'head' });
        }
      }

      // Assignee edges: from node.assigneeId
      for (const n of nodes) {
        if (n.assigneeId) {
          userEdges.push({ userId: n.assigneeId, nodeId: n.id, type: 'assignee' });
        }
      }

      // Delegate edges: from node.delegateId
      for (const n of nodes) {
        if (n.delegateId) {
          userEdges.push({ userId: n.delegateId, nodeId: n.id, type: 'delegate' });
        }
      }

      // Head/assignee/delegate edges are built from node fields that may still point
      // at a Personal-cell user filtered out of graphUsers — drop those dangling edges.
      const visibleUserIds = new Set(visibleUsers.map(u => u.id));
      const kept = userEdges.filter(e => visibleUserIds.has(e.userId));
      userEdges.length = 0;
      userEdges.push(...kept);
    }

    // Build summary
    const nodesByDomain: Record<string, number> = {};
    const nodesByStatus: Record<string, number> = {};
    for (const node of nodes) {
      nodesByDomain[node.domainCode] = (nodesByDomain[node.domainCode] || 0) + 1;
      const sv = node.statusValue ?? 'UNKNOWN';
      nodesByStatus[sv] = (nodesByStatus[sv] || 0) + 1;
    }

    // Transform nodes for response (flatten _count)
    const responseNodes: any[] = nodes.map(n => ({
      id: n.id,
      name: n.name,
      omnitrexId: n.omnitrexId,
      domainCode: n.domainCode,
      layerLevel: n.layerLevel,
      layerCode: n.groupLayerConfig?.code || null,
      layerName: n.groupLayerConfig?.singularLabel || null,
      statusValue: n.statusValue,
      parentId: n.parentId,
      linkCount: n._count.linksAsA + n._count.linksAsB,
      childCount: n._count.children,
    }));

    // --- Virtual Group Root Node ---
    // Synthesize a virtual node representing the client's company/group
    // that acts as the parent of all root-level ORG Holdings
    const hasOrgNodes = nodes.some(n => n.domainCode === 'ORG');
    if (hasOrgNodes) {
      const group = await prisma.group.findUnique({
        where: { id: user.groupId },
        select: {
          id: true,
          name: true,
          code: true,
          description: true,
          primaryContact: true,
          contactEmail: true,
          contactPhone: true,
          streetAddress: true,
          postalCode: true,
          city: true,
          country: true,
          logoUrl: true,
          vatNumber: true,
          registrationNumber: true,
          leiCode: true,
          jurisdiction: true,
          regulatoryBody: true,
          incorporationDate: true,
          isSubsidiary: true,
          parentCompanyName: true,
        },
      });

      if (group) {
        const groupRootId = `group-root-${group.id}`;

        // Find root ORG Holdings — nodes at the minimum ORG layer level with no parent
        const orgNodes = nodes.filter(n => n.domainCode === 'ORG');
        const minOrgLevel = Math.min(...orgNodes.map(n => n.layerLevel));
        const rootHoldings = orgNodes.filter(n => n.layerLevel === minOrgLevel && !n.parentId);

        // Build virtual node
        const virtualNode = {
          id: groupRootId,
          name: group.name,
          omnitrexId: group.code,
          domainCode: 'ORG',
          layerLevel: 0,
          layerCode: 'GROUP',
          layerName: 'Group',
          statusValue: 'ACTIVE',
          parentId: null,
          linkCount: 0,
          childCount: rootHoldings.length,
          isVirtual: true,
          groupInfo: {
            description: group.description,
            primaryContact: group.primaryContact,
            contactEmail: group.contactEmail,
            contactPhone: group.contactPhone,
            streetAddress: group.streetAddress,
            postalCode: group.postalCode,
            city: group.city,
            country: group.country,
            logoUrl: group.logoUrl,
            vatNumber: group.vatNumber,
            registrationNumber: group.registrationNumber,
            leiCode: group.leiCode,
            jurisdiction: group.jurisdiction,
            regulatoryBody: group.regulatoryBody,
            incorporationDate: group.incorporationDate,
            isSubsidiary: group.isSubsidiary,
            parentCompanyName: group.parentCompanyName,
          },
        };

        // Prepend virtual node
        responseNodes.unshift(virtualNode);

        // Build synthetic hierarchy edges from group root to each root holding
        for (const holding of rootHoldings) {
          hierarchyEdges.push({
            id: `h-${groupRootId}-${holding.id}`,
            sourceId: groupRootId,
            targetId: holding.id,
            type: 'hierarchy',
          });
        }

        // Adjust summary
        nodesByDomain['ORG'] = (nodesByDomain['ORG'] || 0) + 1;
        // virtual overlay nodes wear StatusConfig canon, never phantom vocabulary.
        nodesByStatus['ACTIVE'] = (nodesByStatus['ACTIVE'] || 0) + 1;
      }
    }

    res.json({
      nodes: responseNodes,
      hierarchyEdges,
      linkEdges,
      ...(includeUsers === 'true' && { users: graphUsers, userEdges }),
      summary: {
        totalNodes: responseNodes.length,
        totalHierarchyEdges: hierarchyEdges.length,
        totalLinkEdges: linkEdges.length,
        totalUsers: graphUsers.length,
        nodesByDomain,
        nodesByStatus,
      },
    });
  } catch (error: any) {
    console.error('Error fetching graph data:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch graph data' });
  }
});

export default router;

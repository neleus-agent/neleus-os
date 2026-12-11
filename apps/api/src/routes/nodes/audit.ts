/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — audit handlers
 * Per-node audit log plus recent group-wide activity feed.
 */

import { Request, Response } from 'express';
import { Prisma, NodeAuditAction } from '@prisma/client';
import nodeService from '../../services/nodeService';
import { privateFloorExclusion, floorRequesterFrom } from '../../services/node/privateFloor';
import { prisma, getAuthUser, denyUnreadableDomain, resolveReadableDomainCodes } from './shared';
import { denyHiddenNode } from './readGate';

/**
 * The read gate for a NodeAuditLog listing that is not tied to one node (the recent-activity feed,
 * a user's audit trail, a user's activity panel). Auth alone is not a read gate: an audit row carries
 * the field values. Rows survive only when their node sits in a domain the caller may read
 * (`resolveReadableDomainCodes`, which asks the two-lock decision) and outside the private floor.
 * A non-ADMIN caller also loses rows whose node was deleted: their domain can no longer be verified,
 * the same rule the estate feed applies. Returns a where fragment to AND into the caller's own clause.
 */
export async function nodeAuditReadWhere(req: Request, groupId: string): Promise<Prisma.NodeAuditLogWhereInput> {
  const readable = await resolveReadableDomainCodes(req);
  const excluded = await privateFloorExclusion(floorRequesterFrom(req), groupId);
  const where: Prisma.NodeAuditLogWhereInput = {};
  if (readable) where.node = { domainCode: { in: readable } };
  if (excluded.length) where.nodeId = { not: null, notIn: excluded };
  else if (getAuthUser(req)?.role !== 'ADMIN') where.nodeId = { not: null };
  return where;
}

/** A `limit` query parameter as a page size: a number between 1 and `max`, else the default. */
export function clampLimit(raw: unknown, fallback: number, max = 100): number {
  return Math.min(Math.max(parseInt(String(raw), 10) || fallback, 1), max);
}

export async function auditLogHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) return res.status(401).json({ error: 'Authentication required' });

    const { id } = req.params;
    const { limit = '50', cursor, action } = req.query;

    // TENANT: `getNodeAuditLog` filters on nodeId alone — it takes no groupId. Without this lookup the
    // route would return another tenant's audit rows (groupId + userId included) to any authenticated
    // caller holding the id, while GET /api/nodes/:id correctly 404s for the same node.
    // Resolve the node in the caller's tenant
    // first; a foreign or absent node is a 404 either way, so existence is not disclosed.
    const node = await prisma.node.findFirst({
      where: { id, groupId: user.groupId },
      select: { id: true, domainCode: true, orgUnitNodeId: true },
    });
    if (!node) return res.status(404).json({ error: 'Node not found' });
    if (await denyHiddenNode(req, res, user.groupId, node)) return;
    // DOMAIN: auth alone is not a read gate — the audit trail carries the field values.
    if (await denyUnreadableDomain(req, res, node.domainCode)) return;

    const result = await nodeService.getNodeAuditLog({
      nodeId: id,
      limit: Math.min(parseInt(limit as string), 100),
      cursor: cursor as string | undefined,
      action: action as any,
    });

    res.json(result);
  } catch (error) {
    console.error('Error fetching audit log:', error);
    res.status(500).json({ error: 'Failed to fetch audit log' });
  }
}

/**
 * GET /api/nodes/audit/estate — the estate-wide audit trail (global Audit page).
 *
 * Read-only view over NodeAuditLog with filters (domain, action, aiGenerated) + offset
 * pagination, ordered by `seq` desc (the chain's own commit order — see auditChain.ts).
 *
 * Permission posture (deny-by-default, mirrors the node-list read lock):
 *  - ADMIN → all domains in their group.
 *  - Others → ONLY domains where they hold a VIEWER/EDITOR UserDomainPermission; a requested
 *    domain outside that set is a 403, no grants at all is an empty page. Rows whose node was
 *    deleted (nodeId=null) are excluded for them — the domain can no longer be verified.
 *  - The private-floor (Personal) wall applies exactly as on listNodes/graph; when a
 *    wall applies, deleted-node rows are also withheld (their floor can't be verified — fail closed).
 */
export async function estateAuditLogHandler(req: Request, res: Response) {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { limit = '50', offset = '0', domain, action, aiGenerated, from, to } = req.query;
    const take = Math.min(Math.max(parseInt(limit as string, 10) || 50, 1), 100);
    const skip = Math.max(parseInt(offset as string, 10) || 0, 0);

    let actionFilter: NodeAuditAction | undefined;
    if (action) {
      if (!Object.values(NodeAuditAction).includes(action as NodeAuditAction)) {
        return res.status(400).json({ error: `Unknown action '${action}'` });
      }
      actionFilter = action as NodeAuditAction;
    }

    // Server-side createdAt date range. A garbage date is a 400,
    // NEVER silently ignored — a filter the caller believes is applied but isn't would make this
    // tamper-evident trail lie by omission.
    const parseDateParam = (value: unknown): Date | undefined | null => {
      if (value === undefined) return undefined;
      const d = new Date(String(value));
      return isNaN(d.getTime()) ? null : d;
    };
    const fromDate = parseDateParam(from);
    if (fromDate === null) {
      return res.status(400).json({ error: `Invalid 'from' date '${from}' — pass an ISO date` });
    }
    const toDate = parseDateParam(to);
    if (toDate === null) {
      return res.status(400).json({ error: `Invalid 'to' date '${to}' — pass an ISO date` });
    }

    const where: Prisma.NodeAuditLogWhereInput = { groupId: authUser.groupId };
    if (actionFilter) where.action = actionFilter;
    if (aiGenerated === 'true') where.aiGenerated = true;
    else if (aiGenerated === 'false') where.aiGenerated = false;
    if (fromDate || toDate) {
      where.createdAt = { ...(fromDate && { gte: fromDate }), ...(toDate && { lte: toDate }) };
    }

    const domainFilter = (domain as string | undefined)?.toUpperCase();
    // The domains this caller may read, two-lock aware (an acting agent narrows an ADMIN's view; null = all).
    const readable = await resolveReadableDomainCodes(req);
    if (domainFilter && readable && !readable.includes(domainFilter)) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to view ${domainFilter} domain data`,
      });
    }
    if (readable && readable.length === 0) {
      return res.json({ entries: [], total: 0, limit: take, offset: skip, hasNextPage: false });
    }
    if (domainFilter) where.node = { domainCode: domainFilter };
    else if (readable) where.node = { domainCode: { in: readable } };

    // The Personal-floor enumeration wall holds on the estate feed too. When an
    // exclusion applies, `not: null` also drops deleted-node rows (their floor is unverifiable).
    const excludeNodeIds = await privateFloorExclusion(
      floorRequesterFrom(req),
      authUser.groupId,
    );
    if (excludeNodeIds.length) {
      where.nodeId = { not: null, notIn: excludeNodeIds };
    }

    const [total, entries] = await Promise.all([
      prisma.nodeAuditLog.count({ where }),
      prisma.nodeAuditLog.findMany({
        where,
        take,
        skip,
        orderBy: { seq: 'desc' },
        select: {
          id: true,
          action: true,
          fieldName: true,
          createdAt: true,
          oldValue: true,
          newValue: true,
          aiGenerated: true,
          aiModel: true,
          contentSha256: true,
          entryHash: true,
          seq: true,
          user: { select: { id: true, firstName: true, lastName: true } },
          agent: { select: { id: true, name: true } },
          onBehalfOfUser: { select: { id: true, firstName: true, lastName: true } },
          node: { select: { id: true, name: true, omnitrexId: true, domainCode: true, layerLevel: true } },
        },
      }),
    ]);

    res.json({ entries, total, limit: take, offset: skip, hasNextPage: skip + entries.length < total });
  } catch (error) {
    console.error('Error fetching estate audit log:', error);
    res.status(500).json({ error: 'Failed to fetch estate audit log' });
  }
}

export async function recentActivityHandler(req: Request, res: Response) {
  try {
    const authUser = getAuthUser(req);
    if (!authUser) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { limit = '10' } = req.query;

    const entries = await prisma.nodeAuditLog.findMany({
      where: {
        // Filter by the audit row's OWN retained groupId, not the node relation. Using `node: {…}`
        // silently dropped rows whose node was deleted (nodeId → null), hiding legitimate history from
        // the activity feed. The row keeps groupId even after its node is gone (audit survives deletion).
        groupId: authUser.groupId,
        // Domain read and the private floor, as on every other audit listing. For an unrestricted
        // ADMIN this adds nothing, so deleted-node rows still show for them.
        ...(await nodeAuditReadWhere(req, authUser.groupId)),
      },
      take: clampLimit(limit, 10),
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        action: true,
        fieldName: true,
        createdAt: true,
        user: {
          select: { id: true, firstName: true, lastName: true },
        },
        node: {
          select: { id: true, name: true, omnitrexId: true, domainCode: true, layerLevel: true },
        },
      },
    });

    res.json({ entries });
  } catch (error) {
    console.error('Error fetching recent activity:', error);
    res.status(500).json({ error: 'Failed to fetch recent activity' });
  }
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

import { Request, Response } from 'express';
import { Role } from '@prisma/client';
import { createNodeAuditLog, createSystemAuditLog, extractAuditContext } from '../../services/auditService';
import { prisma, getAuthInfo } from './shared';
import { refuseOwnerAct, ownerConstraintRefusal } from '../../services/authorityService';

/**
 * A human-only bulk standing act, on the chained trail: the update and
 * its authority row in ONE transaction, the row carrying each user's previous values and the request
 * provenance (user-agent, token id) the human-only provenance detector reads. Bulk
 * change-status, assign-department, deactivate and reactivate all write their audit row through here.
 */
async function auditedBulkUpdate(
  req: Request,
  groupId: string,
  action: string,
  userIds: string[],
  data: Record<string, unknown>,
  fields: Array<'statusValue' | 'departmentNodeId' | 'isActive'>,
) {
  const where = { id: { in: userIds }, groupId, isPlatformStaff: false };
  return prisma.$transaction(async (tx) => {
    const select = Object.fromEntries([['id', true], ...fields.map((f) => [f, true])]);
    // Lock the target rows first: under READ COMMITTED a write landing between the
    // snapshot and the updateMany would otherwise be missing from the audit row's 'from'.
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ANY(${userIds}::text[]) AND "groupId" = ${groupId} AND "isPlatformStaff" = false FOR UPDATE`;
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (the explicit caller-supplied userIds being written, snapshotted only into the audit row's 'from', never returned)
    const before = await tx.user.findMany({ where, select: select as any });
    const r = await tx.user.updateMany({ where, data: data as any });
    const ctx = extractAuditContext(req);
    await createSystemAuditLog(action, { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId, agentId: ctx.agentId },
      'User', undefined, { to: data, from: before }, tx);
    return r;
  });
}

export async function bulkReassign(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { fromNodeId, toNodeId, userIds } = req.body;

    if (!fromNodeId || !toNodeId) {
      return res.status(400).json({ error: 'fromNodeId and toNodeId are required' });
    }

    // Verify both nodes exist and belong to the group
    const [fromNode, toNode] = await Promise.all([
      prisma.node.findFirst({ where: { id: fromNodeId, groupId }, select: { id: true, name: true } }),
      prisma.node.findFirst({ where: { id: toNodeId, groupId }, select: { id: true, name: true } }),
    ]);

    if (!fromNode) return res.status(404).json({ error: 'Source team not found' });
    if (!toNode) return res.status(404).json({ error: 'Target team not found' });

    // Build where clause
    const where: any = {
      groupId,
      departmentNodeId: fromNodeId,
      isPlatformStaff: false,
    };

    if (userIds && Array.isArray(userIds) && userIds.length > 0) {
      if (userIds.length > 200) return res.status(400).json({ error: 'Cannot process more than 200 users at once' });
      where.id = { in: userIds };
    }

    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (ids of the users being moved, never returned)
    const ids = (await prisma.user.findMany({ where, select: { id: true }, take: 201 })).map((u) => u.id);
    if (ids.length > 200) return res.status(400).json({ error: 'Cannot process more than 200 users at once' });
    // The same audited write as the other bulk user routes: one system audit row with from and to.
    const result = await auditedBulkUpdate(req, groupId, 'BULK_REASSIGN', ids, { departmentNodeId: toNodeId }, ['departmentNodeId']);

    res.json({
      success: true,
      moved: result.count,
      from: fromNode.name,
      to: toNode.name,
    });
  } catch (error: any) {
    console.error('Error in bulk reassignment:', error);
    res.status(500).json({ error: error.message || 'Failed to reassign users' });
  }
}

export async function bulkChangeRole(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { targetIds: req.body?.userIds, newRole: req.body?.role })) return; // owner protection
    const { groupId, userId: currentUserId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { userIds, role } = req.body;

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ error: 'userIds must be a non-empty array' });
    }
    if (userIds.length > 200) {
      return res.status(400).json({ error: 'Cannot process more than 200 users at once' });
    }

    const validRoles: Role[] = ['ADMIN', 'EDITOR', 'VIEWER'];
    if (!role || !validRoles.includes(role)) {
      return res.status(400).json({ error: 'role must be one of: ADMIN, EDITOR, VIEWER' });
    }

    // Cannot change own role
    if (userIds.includes(currentUserId)) {
      return res.status(400).json({ error: 'Cannot change your own role' });
    }

    const where = { id: { in: userIds }, groupId, isPlatformStaff: false };
    const result = await prisma.$transaction(async (tx) => {
      // Reads only the caller-named ids' previous roles, in the caller's own tenant, for the audit row;
      // nothing here is returned to the caller, so it cannot enumerate the Personal cell.
      // eslint-disable-next-line no-restricted-syntax
      const before = await tx.user.findMany({ where, select: { id: true, role: true } });
      const r = await tx.user.updateMany({ where, data: { role: role as Role } });
      // Every role change on the chained trail, with each user's previous role.
      const ctx = extractAuditContext(req);
      await createSystemAuditLog('BULK_CHANGE_ROLE', { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId, agentId: ctx.agentId },
        'User', undefined, { to: role, from: before.map((u) => ({ id: u.id, role: u.role })) }, tx);
      return r;
    });

    res.json({ success: true, updated: result.count });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error in bulk change-role:', error);
    res.status(500).json({ error: error.message || 'Failed to change roles' });
  }
}

export async function bulkChangeStatus(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { targetIds: req.body?.userIds })) return; // owner protection
    const { groupId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { userIds, employmentStatus } = req.body;

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ error: 'userIds must be a non-empty array' });
    }
    if (userIds.length > 200) {
      return res.status(400).json({ error: 'Cannot process more than 200 users at once' });
    }

    const validStatuses: string[] = ['ACTIVE', 'ON_LEAVE', 'SUSPENDED', 'TERMINATED', 'PROBATION'];
    if (!employmentStatus || !validStatuses.includes(employmentStatus)) {
      return res.status(400).json({ error: 'employmentStatus must be a valid status value' });
    }

    const result = await auditedBulkUpdate(req, groupId, 'BULK_CHANGE_STATUS', userIds, { statusValue: employmentStatus as string }, ['statusValue']);

    res.json({ success: true, updated: result.count });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error in bulk change-status:', error);
    res.status(500).json({ error: error.message || 'Failed to change employment status' });
  }
}

export async function bulkAssignDepartment(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { targetIds: req.body?.userIds })) return; // owner protection
    const { groupId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { userIds, departmentNodeId } = req.body;

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ error: 'userIds must be a non-empty array' });
    }
    if (userIds.length > 200) {
      return res.status(400).json({ error: 'Cannot process more than 200 users at once' });
    }

    // If departmentNodeId is provided (not null), verify the node exists and belongs to the group
    if (departmentNodeId !== null && departmentNodeId !== undefined) {
      const node = await prisma.node.findFirst({
        where: { id: departmentNodeId, groupId },
        select: { id: true },
      });
      if (!node) {
        return res.status(404).json({ error: 'Department node not found' });
      }
    }

    const result = await auditedBulkUpdate(req, groupId, 'BULK_ASSIGN_DEPARTMENT', userIds, { departmentNodeId: departmentNodeId ?? null }, ['departmentNodeId']);

    res.json({ success: true, updated: result.count });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error in bulk assign-department:', error);
    res.status(500).json({ error: error.message || 'Failed to assign department' });
  }
}

export async function bulkDeactivate(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { targetIds: req.body?.userIds })) return; // owner protection
    const { groupId, userId: currentUserId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { userIds } = req.body;

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ error: 'userIds must be a non-empty array' });
    }
    if (userIds.length > 200) {
      return res.status(400).json({ error: 'Cannot process more than 200 users at once' });
    }

    // Cannot deactivate self
    if (userIds.includes(currentUserId)) {
      return res.status(400).json({ error: 'Cannot deactivate your own account' });
    }

    const result = await auditedBulkUpdate(req, groupId, 'BULK_DEACTIVATE', userIds, { isActive: false, statusValue: 'SUSPENDED' }, ['isActive', 'statusValue']);

    res.json({ success: true, deactivated: result.count });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error in bulk deactivate:', error);
    res.status(500).json({ error: error.message || 'Failed to deactivate users' });
  }
}

export async function bulkReactivate(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { userIds } = req.body;

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ error: 'userIds must be a non-empty array' });
    }
    if (userIds.length > 200) {
      return res.status(400).json({ error: 'Cannot process more than 200 users at once' });
    }

    const result = await auditedBulkUpdate(req, groupId, 'BULK_REACTIVATE', userIds, { isActive: true, statusValue: 'ACTIVE', deletionScheduledAt: null }, ['isActive', 'statusValue']); // reactivation cancels a requested account deletion

    res.json({ success: true, reactivated: result.count });
  } catch (error: any) {
    console.error('Error in bulk reactivate:', error);
    res.status(500).json({ error: error.message || 'Failed to reactivate users' });
  }
}

/**
 * The users among `userIds` who appear in an audit trail: as the actor of a system audit row, or as the actor or
 * the accountable human of a node audit row. Those rows are hash-chained with the user id in them, so the user
 * they name has to stay.
 */
export async function usersInAuditTrail(userIds: string[]): Promise<string[]> {
  if (!userIds.length) return [];
  const [system, node, onBehalf] = await Promise.all([
    prisma.auditLog.findMany({ where: { userId: { in: userIds } }, distinct: ['userId'], select: { userId: true } }),
    prisma.nodeAuditLog.findMany({ where: { userId: { in: userIds } }, distinct: ['userId'], select: { userId: true } }),
    prisma.nodeAuditLog.findMany({ where: { onBehalfOfUserId: { in: userIds } }, distinct: ['onBehalfOfUserId'], select: { onBehalfOfUserId: true } }),
  ]);
  const named = new Set<string | null>([...system.map((r) => r.userId), ...node.map((r) => r.userId), ...onBehalf.map((r) => r.onBehalfOfUserId)]);
  return userIds.filter((id) => named.has(id));
}

export async function bulkPermanentDelete(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { targetIds: req.body?.userIds })) return; // owner protection
    const { groupId, userId: currentUserId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { userIds, confirmation } = req.body;

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({ error: 'userIds must be a non-empty array' });
    }
    if (userIds.length > 200) {
      return res.status(400).json({ error: 'Cannot process more than 200 users at once' });
    }

    if (confirmation !== 'DELETE') {
      return res.status(400).json({ error: 'Confirmation must be the string "DELETE"' });
    }

    // Cannot delete self
    if (userIds.includes(currentUserId)) {
      return res.status(400).json({ error: 'Cannot delete your own account' });
    }

    const whereUsers = {
      id: { in: userIds },
      groupId,
      isPlatformStaff: false,
    };

    // The audit trail must keep who did what, so an account that appears in it is never deleted, only
    // deactivated. Checked for the accounts this call would delete, before anything is changed.
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (the caller-supplied userIds being deleted, narrowed to this tenant; ids only)
    const targetIds = (await prisma.user.findMany({ where: whereUsers, select: { id: true } })).map((u) => u.id);
    const kept = await usersInAuditTrail(targetIds);
    if (kept.length) {
      return res.status(409).json({
        error: `${kept.length === 1 ? 'This account appears' : `${kept.length} of these accounts appear`} in the audit trail, which must keep who did what, so ${kept.length === 1 ? 'it' : 'they'} cannot be deleted permanently. Deactivate ${kept.length === 1 ? 'the account' : 'those accounts'} instead. No account was deleted.`,
        reason: 'IN_AUDIT_TRAIL',
        userIds: kept,
      });
    }

    const ctx = extractAuditContext(req);

    const result = await prisma.$transaction(async (tx) => {
      // Fetch affected nodes before clearing references
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (nodes filtered by explicit headId in the caller-supplied userIds being deleted, not a roster)
      const headNodes = await tx.node.findMany({
        where: { headId: { in: userIds }, groupId },
        select: { id: true, headId: true },
      });
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (nodes filtered by explicit assigneeId in the caller-supplied userIds being deleted, not a roster)
      const assigneeNodes = await tx.node.findMany({
        where: { assigneeId: { in: userIds }, groupId },
        select: { id: true, assigneeId: true },
      });

      // Clear headId references on nodes for these users
      await tx.node.updateMany({
        where: { headId: { in: userIds }, groupId },
        data: { headId: null },
      });

      // Clear assigneeId references on nodes for these users
      await tx.node.updateMany({
        where: { assigneeId: { in: userIds }, groupId },
        data: { assigneeId: null },
      });

      // Audit: log node field clears
      for (const n of headNodes) {
        await createNodeAuditLog(n.id, 'UPDATED', { ...ctx, groupId: groupId! }, 'headId', n.headId, null, tx);
      }
      for (const n of assigneeNodes) {
        await createNodeAuditLog(n.id, 'UPDATED', { ...ctx, groupId: groupId! }, 'assigneeId', n.assigneeId, null, tx);
      }

      // Delete domain permissions for these users: only users of this tenant (the table has no RLS).
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (the caller-supplied userIds being deleted, narrowed to this tenant; ids only, never returned)
      const ownIds = (await tx.user.findMany({ where: whereUsers, select: { id: true } })).map((u) => u.id);
      await tx.userDomainPermission.deleteMany({
        where: { userId: { in: ownIds } },
      });

      // Audit: system audit for each deleted user
      for (const uid of ownIds) {
        await createSystemAuditLog('DELETE_USER', { userId: ctx.userId, groupId: groupId!, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId, agentId: ctx.agentId }, 'User', uid, undefined, tx);
      }

      // Delete the users
      const deleted = await tx.user.deleteMany({
        where: whereUsers,
      });

      return deleted;
    });

    res.json({ success: true, deleted: result.count });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error in bulk permanent delete:', error);
    res.status(500).json({ error: error.message || 'Failed to delete users' });
  }
}

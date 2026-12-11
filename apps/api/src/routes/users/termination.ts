/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

import { Request, Response } from 'express';
import { dispatchEvent } from '../../services/domainEvents';
import { filterPrivateFloorMembers, floorRequesterFrom } from '../../services/node/privateFloor';
import { prisma, getAuthInfo, refuseForeignRefs } from './shared';
import { nodeReadScope, nodeVisible } from '../nodes/readGate';
import { resolveReadableDomainCodes } from '../nodes/shared';
import { createSystemAuditLog, authorityAuditCtx } from '../../services/auditService';
import { refuseOwnerAct, ownerConstraintRefusal } from '../../services/authorityService';
import { nodeAuditReadWhere, clampLimit } from '../nodes/audit';

export async function terminationPreview(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    const { id } = req.params;

    const existingUser = await prisma.user.findFirst({
      where: { id, groupId, isPlatformStaff: false },
      select: { id: true, firstName: true, lastName: true },
    });

    if (!existingUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    const gid = groupId!;

    const [headOfAll, assigneeOfAll] = await Promise.all([
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (nodes filtered by explicit headId = the single user being terminated, not a roster)
      prisma.node.findMany({
        where: { headId: id, groupId: gid },
        select: { id: true, name: true, omnitrexId: true, domainCode: true, orgUnitNodeId: true },
      }),
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (nodes filtered by explicit assigneeId = the single user being terminated, not a roster)
      prisma.node.findMany({
        where: { assigneeId: id, groupId: gid },
        select: { id: true, name: true, omnitrexId: true, domainCode: true, orgUnitNodeId: true },
      }),
    ]);

    // The preview names nodes, so it shows only the ones the caller may read: the read walls and the
    // domains the caller (and an acting agent) may read.
    const [scope, readable] = await Promise.all([nodeReadScope(req, gid), resolveReadableDomainCodes(req)]);
    const visible = (n: { id: string; domainCode: string; orgUnitNodeId: string | null }) =>
      nodeVisible(scope, n) && (!readable || readable.includes(n.domainCode));
    const strip = ({ orgUnitNodeId: _o, ...n }: { orgUnitNodeId: string | null } & Record<string, unknown>) => n;
    const headOf = headOfAll.filter(visible).map(strip);
    const assigneeOf = assigneeOfAll.filter(visible).map(strip);

    // Scan extension fields for user references
    const extensionRoles: { nodeId: string; nodeName: string; omnitrexId: string; domainCode: string; fieldName: string; extensionType: string }[] = [];

    const extensionChecks = [
      { model: 'nodeAssetInfo', fields: ['assetOwnerId', 'technicalOwnerId', 'dataOwnerId', 'personnelUserId', 'backupPersonId', 'ictRiskOwner', 'aiOversightResponsible'], type: 'ASSET' },
      { model: 'nodeControlInfo', fields: ['controlOwnerId', 'controlOperatorId', 'testerId', 'remediationOwnerId'], type: 'CONTROL' },
      { model: 'nodeProcessInfo', fields: ['dpoUserId'], type: 'PROCESS' },
      { model: 'nodeRiskInfo', fields: ['acceptedById'], type: 'RISK' },
      { model: 'nodeProjectInfo', fields: ['complianceLead'], type: 'PROJECT' },
      { model: 'nodePolicyInfo', fields: ['policyAuthor', 'policyApprover'], type: 'POLICY' },
    ];

    for (const check of extensionChecks) {
      for (const field of check.fields) {
        const where: any = { [field]: id };
        const results = await (prisma as any)[check.model].findMany({
          where,
          select: { nodeId: true, node: { select: { name: true, omnitrexId: true, domainCode: true, orgUnitNodeId: true, groupId: true } } },
        });
        for (const result of results) {
          if (result.node.groupId !== gid || !visible({ id: result.nodeId, domainCode: result.node.domainCode, orgUnitNodeId: result.node.orgUnitNodeId })) continue;
          extensionRoles.push({
            nodeId: result.nodeId,
            nodeName: result.node.name,
            omnitrexId: result.node.omnitrexId,
            domainCode: result.node.domainCode,
            fieldName: field,
            extensionType: check.type,
          });
        }
      }
    }

    const totalAffected = headOf.length + assigneeOf.length + extensionRoles.length;

    res.json({
      user: { id: existingUser.id, firstName: existingUser.firstName, lastName: existingUser.lastName },
      headOf,
      assigneeOf,
      extensionRoles,
      totalAffected,
    });
  } catch (error: any) {
    console.error('Error fetching termination preview:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch termination preview' });
  }
}

export async function terminateUser(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { targetIds: [req.params.id] })) return; // owner protection
    const { groupId, userId: currentUserId } = getAuthInfo(req);
    const { id } = req.params;
    const { reason, effectiveDate, notes, reassignments } = req.body;

    if (id === currentUserId) {
      return res.status(400).json({ error: 'Cannot terminate your own account' });
    }

    const existingUser = await prisma.user.findFirst({
      where: { id, groupId, isPlatformStaff: false },
    });

    if (!existingUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Parse optional reassignments
    const reassignmentMap = new Map<string, { nodeId: string; field: string; newUserId: string }>();
    if (reassignments && Array.isArray(reassignments)) {
      for (const r of reassignments) {
        if (r.nodeId && r.field && r.newUserId) {
          reassignmentMap.set(`${r.nodeId}:${r.field}`, r);
        }
      }
    }

    // The replacement people and the nodes they take over must be this tenant's.
    const named = [...reassignmentMap.values()];
    if (await refuseForeignRefs(res, groupId!, { userIds: named.map((r) => r.newUserId), nodeIds: named.map((r) => r.nodeId) })) return;

    // Find all affected nodes
    const gid = groupId!;
    const [headNodes, assigneeNodes] = await Promise.all([
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (nodes filtered by explicit headId = the single user being terminated, not a roster)
      prisma.node.findMany({
        where: { headId: id, groupId: gid },
        select: { id: true, name: true, omnitrexId: true, domainCode: true },
      }),
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (nodes filtered by explicit assigneeId = the single user being terminated, not a roster)
      prisma.node.findMany({
        where: { assigneeId: id, groupId: gid },
        select: { id: true, name: true, omnitrexId: true, domainCode: true },
      }),
    ]);

    // Scan extension fields for user references
    const extensionRoles: { nodeId: string; nodeName: string; domainCode: string; fieldName: string; extensionType: string }[] = [];

    // Check all extension tables for this user ID
    const extensionChecks = [
      { model: 'nodeAssetInfo', fields: ['assetOwnerId', 'technicalOwnerId', 'dataOwnerId', 'personnelUserId', 'backupPersonId', 'ictRiskOwner', 'aiOversightResponsible'], type: 'ASSET' },
      { model: 'nodeControlInfo', fields: ['controlOwnerId', 'controlOperatorId', 'testerId', 'remediationOwnerId'], type: 'CONTROL' },
      { model: 'nodeProcessInfo', fields: ['dpoUserId'], type: 'PROCESS' },
      { model: 'nodeRiskInfo', fields: ['acceptedById'], type: 'RISK' },
      { model: 'nodeProjectInfo', fields: ['complianceLead'], type: 'PROJECT' },
      { model: 'nodePolicyInfo', fields: ['policyAuthor', 'policyApprover'], type: 'POLICY' },
    ];

    for (const check of extensionChecks) {
      for (const field of check.fields) {
        const where: any = { [field]: id };
        const results = await (prisma as any)[check.model].findMany({
          where,
          select: { nodeId: true, node: { select: { name: true, domainCode: true } } },
        });
        for (const result of results) {
          extensionRoles.push({
            nodeId: result.nodeId,
            nodeName: result.node.name,
            domainCode: result.node.domainCode,
            fieldName: field,
            extensionType: check.type,
          });
        }
      }
    }

    let reassignedCount = 0;
    let clearedCount = 0;

    // Execute termination in a transaction
    await prisma.$transaction(async (tx) => {
      // Step 1: Apply reassignments first
      for (const [_key, reassignment] of reassignmentMap) {
        const { nodeId, field, newUserId } = reassignment;

        if (field === 'headId') {
          await tx.node.update({
            where: { id: nodeId },
            data: { headId: newUserId },
          });
          reassignedCount++;
        } else if (field === 'assigneeId') {
          await tx.node.update({
            where: { id: nodeId },
            data: { assigneeId: newUserId },
          });
          reassignedCount++;
        } else {
          // Extension field reassignment
          const check = extensionChecks.find((c) =>
            c.fields.includes(field)
          );
          if (check) {
            await (tx as any)[check.model].updateMany({
              where: { nodeId, [field]: id },
              data: { [field]: newUserId },
            });
            reassignedCount++;
          }
        }
      }

      // Step 2: Clear remaining unreassigned headId references
      const reassignedHeadNodeIds = new Set(
        [...reassignmentMap.values()]
          .filter((r) => r.field === 'headId')
          .map((r) => r.nodeId)
      );
      const unreassignedHeadNodes = headNodes.filter((n) => !reassignedHeadNodeIds.has(n.id));
      if (unreassignedHeadNodes.length > 0) {
        await tx.node.updateMany({
          where: { id: { in: unreassignedHeadNodes.map((n) => n.id) }, groupId: gid },
          data: { headId: null },
        });
        clearedCount += unreassignedHeadNodes.length;
      }

      // Step 3: Clear remaining unreassigned assigneeId references
      const reassignedAssigneeNodeIds = new Set(
        [...reassignmentMap.values()]
          .filter((r) => r.field === 'assigneeId')
          .map((r) => r.nodeId)
      );
      const unreassignedAssigneeNodes = assigneeNodes.filter((n) => !reassignedAssigneeNodeIds.has(n.id));
      if (unreassignedAssigneeNodes.length > 0) {
        await tx.node.updateMany({
          where: { id: { in: unreassignedAssigneeNodes.map((n) => n.id) }, groupId: gid },
          data: { assigneeId: null },
        });
        clearedCount += unreassignedAssigneeNodes.length;
      }

      // Step 4: Clear remaining unreassigned extension field references
      for (const check of extensionChecks) {
        for (const field of check.fields) {
          const reassignedForField = [...reassignmentMap.values()].filter(
            (r) => r.field === field
          );
          const reassignedNodeIds = new Set(reassignedForField.map((r) => r.nodeId));

          // Get nodes that still have this user referenced and weren't reassigned
          const remaining = extensionRoles.filter(
            (er) => er.fieldName === field && !reassignedNodeIds.has(er.nodeId)
          );

          if (remaining.length > 0) {
            await (tx as any)[check.model].updateMany({
              where: { [field]: id, nodeId: { in: remaining.map((r) => r.nodeId) } },
              data: { [field]: null },
            });
            clearedCount += remaining.length;
          }
        }
      }

      // Step 5: Update user status
      await tx.user.update({
        where: { id },
        data: {
          statusValue: 'TERMINATED',
          isActive: false,
          terminatedAt: effectiveDate ? new Date(effectiveDate) : new Date(),
          terminationReason: reason || null,
        },
      });

      // Step 6: Create audit log — through the chained writer. A raw
      // tx.auditLog.create carries no groupId and no hash link, so a termination would sit OUTSIDE the chain.
      await createSystemAuditLog('TERMINATE_USER', { userId: currentUserId!, groupId: groupId ?? undefined, ...authorityAuditCtx(req) }, 'User', id, {
        reason,
        notes,
        reassignedCount,
        clearedCount,
        headNodesAffected: headNodes.length,
        assigneeNodesAffected: assigneeNodes.length,
        extensionRolesAffected: extensionRoles.length,
        reassignments: reassignments || [],
      }, tx as any);
    });

    // Announce the domain event
    if (groupId) {
      dispatchEvent(groupId, 'user.deactivated', {
        id: existingUser.id,
        email: existingUser.email,
        firstName: existingUser.firstName,
        lastName: existingUser.lastName,
        terminatedAt: effectiveDate || new Date().toISOString(),
        reason,
      });
    }

    res.json({
      success: true,
      affectedNodes: {
        head: headNodes,
        assignee: assigneeNodes,
        extensionRoles,
      },
      summary: {
        reassignedCount,
        clearedCount,
        totalAffected: headNodes.length + assigneeNodes.length + extensionRoles.length,
      },
    });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error terminating user:', error);
    res.status(500).json({ error: error.message || 'Failed to terminate user' });
  }
}

export async function getUserAuditLog(req: Request, res: Response) {
  try {
    const { groupId, userId, role } = getAuthInfo(req);
    const { id } = req.params;
    const { limit = '20', cursor } = req.query;
    const take = clampLimit(limit, 20);

    // A user's trail is theirs and the tenant ADMIN's to read, nobody else's.
    const isAdmin = role === 'ADMIN';
    if (!isAdmin && userId !== id) {
      return res.status(403).json({ error: 'Access denied', message: 'You may read only your own audit log' });
    }

    // Verify user belongs to this group
    const user = await prisma.user.findFirst({
      where: { id, groupId, isPlatformStaff: false },
      select: { id: true },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // System AuditLog rows (details, ipAddress) are ADMIN-only, as on /api/audit-logs/system.
    const entries = !isAdmin ? [] : await prisma.auditLog.findMany({
      where: { userId: id, groupId },
      take,
      cursor: cursor ? { id: cursor as string } : undefined,
      skip: cursor ? 1 : 0,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        action: true,
        entityType: true,
        entityId: true,
        details: true,
        ipAddress: true,
        createdAt: true,
      },
    });

    // Also get node-level audit entries by this user, through the same domain-read gate and
    // private-floor wall as every other audit listing: the rows carry the field values.
    const nodeEntries = await prisma.nodeAuditLog.findMany({
      where: { userId: id, groupId: groupId!, ...(await nodeAuditReadWhere(req, groupId!)) },
      take,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        action: true,
        fieldName: true,
        oldValue: true,
        newValue: true,
        apiKeyId: true,
        createdAt: true,
        node: {
          select: { id: true, name: true, omnitrexId: true, domainCode: true },
        },
      },
    });

    res.json({ entries, nodeEntries });
  } catch (error) {
    console.error('Error fetching user audit log:', error);
    res.status(500).json({ error: 'Failed to fetch audit log' });
  }
}

export async function getUsersByDepartment(req: Request, res: Response) {
  try {
    const user = (req as any).user;
    const groupId = user?.groupId;
    if (!groupId) return res.status(400).json({ error: 'Group context required' });

    const { nodeId } = req.params;
    const { role, jobTitle } = req.query;

    const where: any = {
      groupId,
      departmentNodeId: nodeId,
      isActive: true,
    };
    if (role) where.role = role;
    if (jobTitle) where.jobTitle = { contains: jobTitle as string, mode: 'insensitive' };

    // eslint-disable-next-line no-restricted-syntax -- gated via filterPrivateFloorMembers (roster is by-department; the Personal cell is dropped below)
    const users = await prisma.user.findMany({
      where,
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        jobTitle: true,
        employeeId: true,
        departmentNodeId: true,
      },
      orderBy: { lastName: 'asc' },
    });

    // This endpoint is not admin-gated and filters by an arbitrary departmentNodeId, so an
    // unauthorized caller could enumerate the Personal cell's members — drop them unless authorized.
    const visibleUsers = await filterPrivateFloorMembers(
      floorRequesterFrom(req),
      groupId,
      users,
    );

    res.json({ success: true, data: visibleUsers, total: visibleUsers.length });
  } catch (error) {
    console.error('Error fetching users by department:', error);
    res.status(500).json({ error: 'Failed to fetch users by department' });
  }
}

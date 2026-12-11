/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

import { Request, Response } from 'express';
import { DomainRole } from '@prisma/client';
import { createSystemAuditLog, extractAuditContext } from '../../services/auditService';
import { prisma, getAuthInfo } from './shared';
import { refuseOwnerAct, ownerConstraintRefusal } from '../../services/authorityService';
import { filterPrivateFloorMembers, floorRequesterFrom } from '../../services/node/privateFloor';

export async function getPermissions(req: Request, res: Response) {
  try {
    const { groupId, userId, role } = getAuthInfo(req);
    const { id } = req.params;

    // A user's grants are theirs and the tenant ADMIN's to read, as on the audit log.
    if (role !== 'ADMIN' && userId !== id) {
      return res.status(403).json({ error: 'Access denied', message: 'You may read only your own permissions' });
    }
    // The roster's member wall, as on GET /api/users/:id: a Personal-cell member the caller may not see
    // is a 404 (it admits a human-direct ADMIN, not one acting through an agent without the floor).
    if (userId !== id) {
      const target = await prisma.user.findFirst({
        where: { id, groupId: groupId!, isPlatformStaff: false },
        select: { departmentNodeId: true },
      });
      if (!target || !(await filterPrivateFloorMembers(floorRequesterFrom(req), groupId!, [target])).length) {
        return res.status(404).json({ error: 'User not found' });
      }
    }

    const permissions = await prisma.userDomainPermission.findMany({
      where: { userId: id, groupId: groupId! },
      orderBy: { domainCode: 'asc' },
    });

    res.json({ permissions });
  } catch (error) {
    console.error('Error fetching permissions:', error);
    res.status(500).json({ error: 'Failed to fetch permissions' });
  }
}

export async function putPermissions(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { targetIds: [req.params.id] })) return; // owner protection
    const { groupId, userId: grantedById } = getAuthInfo(req);
    const { id } = req.params;
    const { permissions } = req.body; // Array of { domainCode, role }

    if (!Array.isArray(permissions)) {
      return res.status(400).json({ error: 'permissions array required' });
    }

    // Verify user belongs to this group
    const user = await prisma.user.findFirst({
      where: { id, groupId, isPlatformStaff: false },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Full replace: wipe, then write every supplied entry. A domain OMITTED from the array is left
    // UNSET (no row) — that is how you clear one. A domain supplied as NONE is stored as an explicit
    // DENY row. See the NONE-is-a-row note on patchPermission below for why the two differ.
    await prisma.userDomainPermission.deleteMany({
      where: { userId: id, groupId: groupId! },
    });

    const created = [];
    for (const perm of permissions) {
      if (perm.role) {
        const newPerm = await prisma.userDomainPermission.create({
          data: {
            userId: id,
            domainCode: perm.domainCode,
            role: perm.role as DomainRole,
            groupId: groupId!,
            grantedById,
          },
        });
        created.push(newPerm);
      }
    }

    // Audit: system log for permission update
    const ctx = extractAuditContext(req);
    await createSystemAuditLog('UPDATE_PERMISSION', { userId: ctx.userId, groupId: groupId!, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId, agentId: ctx.agentId }, 'UserDomainPermission', id, { permissions: permissions.map((p: any) => ({ domainCode: p.domainCode, role: p.role })) });

    res.json({ permissions: created });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error updating permissions:', error);
    res.status(500).json({ error: error.message || 'Failed to update permissions' });
  }
}

/**
 * Set ONE domain role for one human (Lock A).
 *
 * NONE IS A ROW, NOT A DELETE. Answering `role: 'NONE'` by deleting the
 * row would make "explicitly denied" and "never granted" the same state in the data. Both resolve NONE
 * through `humanDomainRole`, so that looks equivalent — it is not, for two reasons:
 *
 *   1. The seat resolver answers on ROW ABSENCE. Deleting the row on NONE would therefore hand a seated
 *      human EDITOR: denying them would silently ESCALATE them.
 *   2. A deny that leaves no trace is not auditable. `grantedById` on a NONE row is the record of who
 *      revoked the access and when — deleting it discards that.
 *
 * To CLEAR a domain back to unset (so a seat may answer again), omit it from `PUT /:id/permissions`.
 * The agent side stores NONE the same way (grantService.setAgentDomainPermission upserts it),
 * so the two locks share one convention.
 */
export async function patchPermission(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { targetIds: [req.params.id] })) return; // owner protection
    const { groupId, userId: grantedById } = getAuthInfo(req);
    const { id, domainCode } = req.params;
    const { role } = req.body;

    if (!role) {
      return res.status(400).json({ error: 'role is required' });
    }
    if (!['NONE', 'VIEWER', 'EDITOR'].includes(role)) {
      return res.status(400).json({ error: `invalid role ${role}` });
    }

    // Same-tenant predicate as putPermissions — `userId_domainCode` is not tenant-keyed, so without
    // this an admin could patch a user outside their own tenant by id.
    const user = await prisma.user.findFirst({
      where: { id, groupId, isPlatformStaff: false },
    });
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const permission = await prisma.userDomainPermission.upsert({
      where: {
        userId_domainCode: { userId: id, domainCode },
      },
      update: {
        role: role as DomainRole,
        grantedById,
        viaFloor: null, // an explicit write: revokeFloor never removes it
        viaFloorRole: null,
      },
      create: {
        userId: id,
        domainCode,
        role: role as DomainRole,
        groupId: groupId!,
        grantedById,
      },
    });

    // Audit, as putPermissions does: a single-domain grant is the same human-only act
    // (without a row here the provenance detector could not see it).
    const ctx = extractAuditContext(req);
    await createSystemAuditLog('UPDATE_PERMISSION', { userId: ctx.userId, groupId: groupId!, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId, agentId: ctx.agentId }, 'UserDomainPermission', id, { permissions: [{ domainCode, role }] });

    res.json({ permission });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error updating permission:', error);
    res.status(500).json({ error: error.message || 'Failed to update permission' });
  }
}

export async function resolveUsers(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    const { ids } = req.body;

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'ids array is required' });
    }

    // Limit batch size
    const limitedIds = ids.slice(0, 100);

    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (resolves a caller-supplied user ids list by explicit id, not a roster)
    const users = await prisma.user.findMany({
      where: {
        id: { in: limitedIds },
        groupId,
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        avatarUrl: true,
        role: true,
        jobTitle: true,
        statusValue: true,
      },
    });

    const usersMap: Record<string, any> = {};
    for (const user of users) {
      usersMap[user.id] = user;
    }

    res.json({ users: usersMap });
  } catch (error) {
    console.error('Error resolving users:', error);
    res.status(500).json({ error: 'Failed to resolve users' });
  }
}

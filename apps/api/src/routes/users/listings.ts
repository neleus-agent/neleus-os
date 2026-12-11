/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

import { Request, Response } from 'express';
import { EmploymentType, Role } from '@prisma/client';
import { prisma, getAuthInfo } from './shared';
import { filterPrivateFloorMembers, floorRequesterFrom, privateFloorExclusion } from '../../services/node/privateFloor';
import { nullSafeNot } from '../../utils/nullSafeNot';
import { resolveReadableDomainCodes } from '../nodes/shared';
import { nodeAuditReadWhere } from '../nodes/audit';

export async function listUsers(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    // Requester for the private-floor (Personal) member wall.
    const floorRequester = floorRequesterFrom(req);

    const {
      search,
      role,
      isActive,
      departmentNodeId,
      employmentStatus,
      employmentType,
      excludeTerminated = 'true',
      limit = '50',
      cursor,
      page,
      pageSize,
      sortBy = 'lastName',
      sortOrder = 'asc',
    } = req.query;

    const where: any = {
      groupId,
      isPlatformStaff: false,
    };

    if (excludeTerminated === 'true' && !employmentStatus) {
      // ⚠ A BARE NOT-EQUALS HERE HIDES EVERY USER WITH NO STATUS. `statusValue` is nullable and often
      // NULL; `statusValue <> 'TERMINATED'` evaluates to NULL rather than TRUE for those rows, and SQL
      // keeps only rows where the predicate is TRUE — so the default listing would return `users: []` and
      // `totalCount: 0` while /users/stats/overview (a different query) reports real numbers.
      //
      // The failure mode is the dangerous one: an empty list reads as "there is nobody", not as "the
      // filter is broken". Nothing errors, nothing is logged, and the page looks fine.
      //
      // NULL means "no employment status recorded", which is emphatically not TERMINATED, so it must
      // pass. Composed under AND so it cannot collide with the `search` OR further down.
      // The null-safe shape lives in ONE helper, used by every
      // not-equals filter on a nullable column in this file and its siblings.
      where.AND = [
        ...(where.AND ?? []),
        nullSafeNot('statusValue', 'TERMINATED'),
      ];
    }

    if (employmentStatus) {
      where.statusValue = employmentStatus as string;
    }

    if (employmentType) {
      where.employmentType = employmentType as EmploymentType;
    }

    if (search) {
      where.OR = [
        { firstName: { contains: search as string, mode: 'insensitive' } },
        { lastName: { contains: search as string, mode: 'insensitive' } },
        { email: { contains: search as string, mode: 'insensitive' } },
        { employeeId: { contains: search as string, mode: 'insensitive' } },
        { jobTitle: { contains: search as string, mode: 'insensitive' } },
      ];
    }

    if (role) {
      where.role = role as Role;
    }

    if (isActive !== undefined) {
      where.isActive = isActive === 'true';
    }

    if (departmentNodeId) {
      where.departmentNodeId = departmentNodeId as string;
    }

    // Validate sortBy against allowed fields ('employmentStatus' maps to the unified statusValue)
    const allowedSortFields = ['lastName', 'firstName', 'email', 'role', 'jobTitle', 'statusValue', 'lastLoginAt', 'createdAt'];
    const requestedSortBy = (sortBy as string) === 'employmentStatus' ? 'statusValue' : (sortBy as string);
    const safeSortBy = allowedSortFields.includes(requestedSortBy) ? requestedSortBy : 'lastName';

    const userSelect = {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      role: true,
      isActive: true,
      employeeId: true,
      jobTitle: true,
      phone: true,
      avatarUrl: true,
      createdAt: true,
      lastLoginAt: true,
      departmentNodeId: true,
      statusValue: true,
      employmentType: true,
      startDate: true,
      workLocation: true,
      managerId: true,
      manager: {
        select: { id: true, firstName: true, lastName: true, email: true },
      },
      domainPermissions: {
        select: {
          id: true,
          domainCode: true,
          role: true,
        },
      },
    };

    // Page-based pagination (preferred for table UI)
    if (page) {
      const pageNum = Math.max(1, parseInt(page as string));
      const size = Math.min(200, Math.max(1, parseInt(pageSize as string) || 50));

      const [users, totalCount] = await Promise.all([
        // eslint-disable-next-line no-restricted-syntax -- gated via filterPrivateFloorMembers (applied to the roster below)
        prisma.user.findMany({
          where,
          take: size,
          skip: (pageNum - 1) * size,
          orderBy: { [safeSortBy]: sortOrder },
          select: userSelect,
        }),
        prisma.user.count({ where }),
      ]);

      const visibleUsers = await filterPrivateFloorMembers(floorRequester, groupId, users);
      return res.json({
        users: visibleUsers,
        totalCount,
        page: pageNum,
        pageSize: size,
        totalPages: Math.ceil(totalCount / size),
      });
    }

    // Cursor-based pagination (legacy support)
    // eslint-disable-next-line no-restricted-syntax -- gated via filterPrivateFloorMembers (applied to the roster below)
    const users = await prisma.user.findMany({
      where,
      take: parseInt(limit as string) + 1,
      cursor: cursor ? { id: cursor as string } : undefined,
      skip: cursor ? 1 : 0,
      orderBy: { [safeSortBy]: sortOrder },
      select: userSelect,
    });

    const hasNextPage = users.length > parseInt(limit as string);
    if (hasNextPage) {
      users.pop();
    }

    const nextCursor = hasNextPage ? users[users.length - 1].id : null;
    const visibleUsers = await filterPrivateFloorMembers(floorRequester, groupId, users);

    res.json({
      users: visibleUsers,
      nextCursor,
      hasNextPage,
    });
  } catch (error) {
    console.error('Error listing users:', error);
    res.status(500).json({ error: 'Failed to list users' });
  }
}

export async function listAuditLogs(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const {
      userId: filterUserId,
      apiKeyId: filterApiKeyId,
      action: filterAction,
      nodeId: filterNodeId,
      dateFrom,
      dateTo,
      limit = '50',
      cursor,
    } = req.query;

    const where: any = {
      groupId, // Use direct groupId column (works for orphaned audit entries too)
    };

    if (filterUserId) where.userId = filterUserId as string;
    if (filterApiKeyId) where.apiKeyId = filterApiKeyId as string;
    if (filterAction) where.action = filterAction as string;
    if (filterNodeId) where.nodeId = filterNodeId as string;
    if (dateFrom || dateTo) {
      where.createdAt = {};
      if (dateFrom) where.createdAt.gte = new Date(dateFrom as string);
      if (dateTo) where.createdAt.lte = new Date(dateTo as string);
    }

    // The same read filter every node audit view applies: readable domains and the private floor.
    const scoped = { AND: [where, await nodeAuditReadWhere(req, groupId)] };
    const [entries, totalCount] = await Promise.all([
      prisma.nodeAuditLog.findMany({
        where: scoped,
        take: parseInt(limit as string) + 1,
        cursor: cursor ? { id: cursor as string } : undefined,
        skip: cursor ? 1 : 0,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          action: true,
          fieldName: true,
          oldValue: true,
          newValue: true,
          apiKeyId: true,
          createdAt: true,
          ipAddress: true,
          userAgent: true,
          user: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
          node: {
            select: { id: true, name: true, omnitrexId: true, domainCode: true },
          },
          apiKey: {
            select: { id: true, name: true, keyPrefix: true },
          },
        },
      }),
      prisma.nodeAuditLog.count({ where: scoped }),
    ]);

    const hasNextPage = entries.length > parseInt(limit as string);
    if (hasNextPage) {
      entries.pop();
    }

    res.json({
      entries,
      totalCount,
      nextCursor: hasNextPage ? entries[entries.length - 1].id : null,
      hasNextPage,
    });
  } catch (error) {
    console.error('Error fetching audit logs:', error);
    res.status(500).json({ error: 'Failed to fetch audit logs' });
  }
}

export async function listFloating(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (departmentNodeId: null — floating users only, which by definition have no department cell)
    const users = await prisma.user.findMany({
      where: {
        groupId,
        isPlatformStaff: false,
        departmentNodeId: null,
        // statusValue is nullable and usually NULL — a bare { not } would hide those users.
        ...nullSafeNot('statusValue', 'TERMINATED'),
        isActive: true,
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        jobTitle: true,
        statusValue: true,
      },
      orderBy: { lastName: 'asc' },
    });

    res.json({ count: users.length, users });
  } catch (error) {
    console.error('Error fetching floating users:', error);
    res.status(500).json({ error: 'Failed to fetch floating users' });
  }
}

export async function getMyTeam(req: Request, res: Response) {
  try {
    const { groupId, userId } = getAuthInfo(req);
    if (!groupId || !userId) {
      return res.status(400).json({ error: 'Authentication required' });
    }

    const currentUser = await prisma.user.findFirst({
      where: { id: userId, groupId },
      select: {
        id: true,
        departmentNodeId: true,
        managerId: true,
        manager: {
          select: { id: true, firstName: true, lastName: true, email: true, role: true, jobTitle: true, avatarUrl: true, statusValue: true },
        },
        directReports: {
          where: { isActive: true, ...nullSafeNot('statusValue', 'TERMINATED') },
          select: { id: true, firstName: true, lastName: true, email: true, role: true, jobTitle: true, avatarUrl: true, statusValue: true },
          orderBy: { lastName: 'asc' },
        },
      },
    });

    if (!currentUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (!currentUser.departmentNodeId) {
      return res.json({ isUnassigned: true, team: null, head: null, members: [], ancestorPath: [], manager: currentUser.manager, directReports: currentUser.directReports });
    }

    // Get team node info
    const teamNode = await prisma.node.findUnique({
      where: { id: currentUser.departmentNodeId },
      select: {
        id: true,
        name: true,
        omnitrexId: true,
        domainCode: true,
        layerLevel: true,
        headId: true,
        head: {
          select: { id: true, firstName: true, lastName: true, email: true, role: true, jobTitle: true, avatarUrl: true, statusValue: true },
        },
      },
    });

    // Get all team members
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (scoped to the requester's OWN departmentNodeId — their own team, which they are a member of)
    const members = await prisma.user.findMany({
      where: {
        groupId,
        departmentNodeId: currentUser.departmentNodeId,
        isActive: true,
        ...nullSafeNot('statusValue', 'TERMINATED'),
        isPlatformStaff: false,
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        role: true,
        jobTitle: true,
        avatarUrl: true,
        statusValue: true,
        employmentType: true,
      },
      orderBy: { lastName: 'asc' },
    });

    // Get ancestor path for breadcrumb (excludes the team node itself to avoid duplication)
    const ancestorPath: { id: string; name: string }[] = [];
    if (teamNode) {
      // Start from the parent of the team node, not the team node itself
      let currentNodeId: string | null = await prisma.node.findUnique({
        where: { id: teamNode.id },
        select: { parentId: true },
      }).then(n => n?.parentId || null);

      const visited = new Set<string>();
      while (currentNodeId && !visited.has(currentNodeId)) {
        visited.add(currentNodeId);
        const ancestorNode: { id: string; name: string; parentId: string | null } | null = await prisma.node.findUnique({
          where: { id: currentNodeId },
          select: { id: true, name: true, parentId: true },
        });
        if (ancestorNode) {
          ancestorPath.unshift({ id: ancestorNode.id, name: ancestorNode.name });
          currentNodeId = ancestorNode.parentId;
        } else {
          break;
        }
      }
    }

    res.json({
      isUnassigned: false,
      team: teamNode ? { id: teamNode.id, name: teamNode.name, omnitrexId: teamNode.omnitrexId, domainCode: teamNode.domainCode, layerLevel: teamNode.layerLevel } : null,
      head: teamNode?.head || null,
      members,
      ancestorPath,
      manager: currentUser.manager,
      directReports: currentUser.directReports,
    });
  } catch (error) {
    console.error('Error fetching my team:', error);
    res.status(500).json({ error: 'Failed to fetch team data' });
  }
}

export async function getStatsOverview(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const [total, active, admins, editors, viewers] = await Promise.all([
      prisma.user.count({ where: { groupId, isPlatformStaff: false } }),
      prisma.user.count({ where: { groupId, isPlatformStaff: false, isActive: true } }),
      prisma.user.count({ where: { groupId, isPlatformStaff: false, role: 'ADMIN' } }),
      prisma.user.count({ where: { groupId, isPlatformStaff: false, role: 'EDITOR' } }),
      prisma.user.count({ where: { groupId, isPlatformStaff: false, role: 'VIEWER' } }),
    ]);

    res.json({
      total,
      active,
      inactive: total - active,
      byRole: { admins, editors, viewers },
    });
  } catch (error) {
    console.error('Error fetching user stats:', error);
    res.status(500).json({ error: 'Failed to fetch user stats' });
  }
}

export async function getUserActivity(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { id } = req.params;

    // The same read gate as the node listings: domains the caller may read, minus the private
    // floor. The node table is RLS-filtered by domain, but RLS always admits ORG, which is where the
    // Personal department lives, so the floor has to be applied here.
    const [readable, excluded, auditScope] = await Promise.all([
      resolveReadableDomainCodes(req),
      privateFloorExclusion(floorRequesterFrom(req), groupId),
      nodeAuditReadWhere(req, groupId),
    ]);
    const nodeScope = {
      ...(readable ? { domainCode: { in: readable } } : {}),
      ...(excluded.length ? { id: { notIn: excluded } } : {}),
    };

    // The roster's member wall, as on GET /users/:id: a Personal-cell member the caller may not see
    // is a 404, not an activity panel. The user themself always passes.
    const { userId } = getAuthInfo(req);
    if (userId !== id && excluded.length) {
      const target = await prisma.user.findFirst({
        where: { id, groupId, isPlatformStaff: false },
        select: { departmentNodeId: true },
      });
      if (target?.departmentNodeId && excluded.includes(target.departmentNodeId)) {
        return res.status(404).json({ error: 'User not found' });
      }
    }

    const [headOfNodes, assignedNodes, recentAuditEntries] = await Promise.all([
      // Nodes where user is head
      // eslint-disable-next-line no-restricted-syntax -- gated via privateFloorExclusion (nodeScope above)
      prisma.node.findMany({
        where: { groupId, headId: id, ...nullSafeNot('statusValue', 'INACTIVE'), ...nodeScope },
        select: {
          id: true,
          name: true,
          omnitrexId: true,
          domainCode: true,
          statusValue: true,
        },
        orderBy: { name: 'asc' },
        take: 50,
      }),
      // Nodes where user is assignee
      // eslint-disable-next-line no-restricted-syntax -- gated via privateFloorExclusion (nodeScope above)
      prisma.node.findMany({
        where: { groupId, assigneeId: id, ...nullSafeNot('statusValue', 'INACTIVE'), ...nodeScope },
        select: {
          id: true,
          name: true,
          omnitrexId: true,
          domainCode: true,
          statusValue: true,
        },
        orderBy: { name: 'asc' },
        take: 50,
      }),
      // Recent audit log entries
      prisma.nodeAuditLog.findMany({
        where: { userId: id, node: { groupId }, AND: [auditScope] },
        select: {
          id: true,
          action: true,
          fieldName: true,
          oldValue: true,
          newValue: true,
          createdAt: true,
          node: {
            select: { id: true, name: true, omnitrexId: true, domainCode: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
    ]);

    res.json({
      headOfNodes,
      assignedNodes,
      recentAuditEntries,
    });
  } catch (error) {
    console.error('Error fetching user activity:', error);
    res.status(500).json({ error: 'Failed to fetch user activity' });
  }
}

/** Fields GET /api/users/:id returns only to the user themself or an ADMIN. The list and export
 *  routes never return them. */
const HR_FIELDS = [
  'maxClearanceTier',
  'terminatedAt',
  'terminationReason',
  'leaveStartDate',
  'leaveEndDate',
  'leaveType',
  'emergencyContactName',
  'emergencyContactPhone',
  'emergencyContactRelation',
] as const;

function withoutHrFields<T extends Record<string, unknown>>(user: T): Omit<T, (typeof HR_FIELDS)[number]> {
  const copy: Record<string, unknown> = { ...user };
  for (const f of HR_FIELDS) delete copy[f];
  return copy as Omit<T, (typeof HR_FIELDS)[number]>;
}

export async function getUser(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    const { id } = req.params;

    const user = await prisma.user.findFirst({
      where: {
        id,
        groupId,
        isPlatformStaff: false,
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        maxClearanceTier: true,
        isActive: true,
        emailVerified: true,
        employeeId: true,
        jobTitle: true,
        phone: true,
        avatarUrl: true,
        // Employment details
        startDate: true,
        employmentType: true,
        workLocation: true,
        departmentNodeId: true,
        statusValue: true,
        terminatedAt: true,
        terminationReason: true,
        leaveStartDate: true,
        leaveEndDate: true,
        leaveType: true,
        // Emergency contact
        emergencyContactName: true,
        emergencyContactPhone: true,
        emergencyContactRelation: true,
        // Timestamps
        createdAt: true,
        updatedAt: true,
        lastLoginAt: true,
        manager: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        domainPermissions: {
          select: {
            id: true,
            domainCode: true,
            role: true,
            createdAt: true,
          },
        },
      },
    });

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // The HR block (termination, leave, emergency contact, clearance ceiling) is the user's own and
    // the tenant ADMIN's to read. Anyone else gets the roster view GET /api/users gives, under the
    // same private-floor member wall: a Personal-cell member the roster hides is a 404 here too. The
    // wall runs for an ADMIN as well: it admits a human-direct ADMIN, not one acting through an agent
    // that lacks the PERSONAL floor.
    const { userId, role } = getAuthInfo(req);
    if (userId !== id && !(await filterPrivateFloorMembers(floorRequesterFrom(req), groupId!, [user])).length) {
      return res.status(404).json({ error: 'User not found' });
    }
    const privileged = role === 'ADMIN' || userId === id;
    const shown = privileged ? user : withoutHrFields(user);

    // Resolve department node name if present
    let department: { id: string; name: string } | null = null;
    if (user.departmentNodeId) {
      const node = await prisma.node.findUnique({
        where: { id: user.departmentNodeId },
        select: { id: true, name: true },
      });
      if (node) {
        department = node;
      }
    }

    res.json({ user: { ...shown, department } });
  } catch (error) {
    console.error('Error fetching user:', error);
    res.status(500).json({ error: 'Failed to fetch user' });
  }
}

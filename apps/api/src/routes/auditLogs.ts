/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Audit Log Routes
 * API endpoints for querying system-level audit logs (generic AuditLog table).
 */

import { Router, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { createPrismaClient } from '../lib/prismaFactory';
import { authenticate } from '../middleware/authMiddleware';

const router = Router();
const prisma = createPrismaClient();

// All audit log routes require authentication
router.use(authenticate);

/**
 * GET /api/audit-logs/system
 * Query system audit logs with filters, scoped to user's group.
 */
router.get('/system', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // Only ADMIN can view system audit logs
    if (user.role !== 'ADMIN') {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const {
      action,
      entityType,
      userId,
      dateFrom,
      dateTo,
      limit = '50',
      cursor,
    } = req.query;

    const take = Math.min(parseInt(limit as string) || 50, 200);

    const where: Prisma.AuditLogWhereInput = {
      groupId: user.groupId,
    };

    if (action) where.action = action as string;
    if (entityType) where.entityType = entityType as string;
    if (userId) where.userId = userId as string;
    if (dateFrom || dateTo) {
      where.createdAt = {};
      if (dateFrom) where.createdAt.gte = new Date(dateFrom as string);
      if (dateTo) where.createdAt.lte = new Date(dateTo as string);
    }

    const entries = await prisma.auditLog.findMany({
      where,
      take: take + 1,
      ...(cursor && { cursor: { id: cursor as string }, skip: 1 }),
      orderBy: { createdAt: 'desc' },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });

    const hasNextPage = entries.length > take;
    if (hasNextPage) entries.pop();

    res.json({
      entries,
      nextCursor: hasNextPage ? entries[entries.length - 1]?.id : null,
      hasNextPage,
    });
  } catch (error: any) {
    console.error('Error fetching system audit logs:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch audit logs' });
  }
});

export default router;

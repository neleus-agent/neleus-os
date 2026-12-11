/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

/**
 * StatusConfig Routes
 * Admin API for managing configurable entity lifecycle statuses.
 */

import { Router, Request, Response } from 'express';
import { createPrismaClient } from '../lib/prismaFactory';
import { authenticate } from '../middleware/authMiddleware';
import {
  getStatusConfigs,
  getAggregatedStatusValues,
  createStatusConfig,
  updateStatusConfig,
  deleteStatusConfig,
  reorderStatusConfigs,
  USER_SCOPE_KEY,
} from '../services/statusConfigService';
import { createSystemAuditLog, extractAuditContext } from '../services/auditService';

const router = Router();
const prisma = createPrismaClient();

// All status-config routes require authentication
router.use(authenticate);

// ============================================
// HELPERS
// ============================================

function requireAdmin(req: Request, res: Response): string | null {
  const user = (req as any).user;
  if (!user?.groupId) {
    res.status(401).json({ error: 'Unauthorized' });
    return null;
  }
  if (user.role !== 'ADMIN') {
    res.status(403).json({ error: 'Admin access required' });
    return null;
  }
  return user.groupId;
}

// ============================================
// ROUTES
// ============================================

/**
 * GET /api/status-configs/aggregate?scopeKeys=X,Y,Z
 * Aggregated (deduplicated) statuses across multiple scopes — for cross-domain search filters.
 */
router.get('/aggregate', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });

    const { scopeKeys } = req.query;
    if (!scopeKeys || typeof scopeKeys !== 'string') {
      return res.status(400).json({ error: 'scopeKeys query parameter is required (comma-separated)' });
    }

    const keys = scopeKeys.split(',').map((k) => k.trim()).filter(Boolean);
    if (keys.length === 0) {
      return res.status(400).json({ error: 'At least one scopeKey is required' });
    }

    const statuses = await getAggregatedStatusValues(user.groupId, keys);
    res.json({ statuses });
  } catch (error: any) {
    console.error('Error fetching aggregated statuses:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch aggregated statuses' });
  }
});

/**
 * GET /api/status-configs?scopeKey=X
 * List status configs for a scope (ordered by sortOrder), enriched with nodeCount.
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });

    const { scopeKey } = req.query;
    if (!scopeKey || typeof scopeKey !== 'string') {
      return res.status(400).json({ error: 'scopeKey query parameter is required' });
    }

    const configs = await getStatusConfigs(user.groupId, scopeKey);

    // Enrich with usage count
    const enriched = await Promise.all(configs.map(async (c) => {
      const nodeCount = scopeKey === USER_SCOPE_KEY
        ? await prisma.user.count({ where: { groupId: user.groupId, statusValue: c.value } })
        : await prisma.node.count({ where: { groupId: user.groupId, statusValue: c.value, groupLayerConfigId: c.groupLayerConfigId ?? undefined } });
      return { ...c, nodeCount };
    }));

    res.json({ statusConfigs: enriched });
  } catch (error: any) {
    console.error('Error listing status configs:', error);
    res.status(500).json({ error: error.message || 'Failed to list status configs' });
  }
});

/**
 * POST /api/status-configs
 * Create a custom status config.
 */
router.post('/', async (req: Request, res: Response) => {
  try {
    const groupId = requireAdmin(req, res);
    if (!groupId) return;

    const { scopeKey, groupLayerConfigId, value, label, description, sortOrder, colorKey } = req.body;

    if (!scopeKey || !value || !label) {
      return res.status(400).json({ error: 'scopeKey, value, and label are required' });
    }

    const config = await createStatusConfig({
      groupId,
      scopeKey,
      groupLayerConfigId: groupLayerConfigId ?? null,
      value,
      label,
      description,
      sortOrder,
      colorKey,
    });

    const ctx = extractAuditContext(req);
    await createSystemAuditLog('CREATE_STATUS', { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, 'StatusConfig', config.id, { scopeKey, value, label });

    res.status(201).json({ statusConfig: config });
  } catch (error: any) {
    console.error('Error creating status config:', error);
    if (error.code === 'P2002') {
      return res.status(409).json({ error: `Status value "${req.body.value}" already exists for this scope` });
    }
    res.status(400).json({ error: error.message || 'Failed to create status config' });
  }
});

/**
 * PATCH /api/status-configs/:id
 * Update a status config (label, description, sortOrder only).
 */
router.patch('/:id', async (req: Request, res: Response) => {
  try {
    const groupId = requireAdmin(req, res);
    if (!groupId) return;

    const { label, description, sortOrder, colorKey } = req.body;

    const config = await updateStatusConfig(req.params.id, groupId, {
      label,
      description,
      sortOrder,
      colorKey,
    });

    const ctx = extractAuditContext(req);
    await createSystemAuditLog('UPDATE_STATUS', { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, 'StatusConfig', req.params.id, { label, description, sortOrder });

    res.json({ statusConfig: config });
  } catch (error: any) {
    console.error('Error updating status config:', error);
    res.status(400).json({ error: error.message || 'Failed to update status config' });
  }
});

/**
 * DELETE /api/status-configs/:id
 * Delete a status config (409 if in use).
 */
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const groupId = requireAdmin(req, res);
    if (!groupId) return;

    await deleteStatusConfig(req.params.id, groupId);

    const ctx = extractAuditContext(req);
    await createSystemAuditLog('DELETE_STATUS', { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, 'StatusConfig', req.params.id);

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error deleting status config:', error);
    const status = (error as any).status === 409 ? 409 : 400;
    res.status(status).json({ error: error.message || 'Failed to delete status config' });
  }
});

/**
 * POST /api/status-configs/reorder
 * Bulk reorder statuses for a scope.
 */
router.post('/reorder', async (req: Request, res: Response) => {
  try {
    const groupId = requireAdmin(req, res);
    if (!groupId) return;

    const { scopeKey, orderedIds } = req.body;
    if (!scopeKey || !Array.isArray(orderedIds)) {
      return res.status(400).json({ error: 'scopeKey and orderedIds[] are required' });
    }

    const configs = await reorderStatusConfigs(groupId, scopeKey, orderedIds);

    const ctx = extractAuditContext(req);
    await createSystemAuditLog('REORDER_STATUSES', { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, 'StatusConfig', undefined, { scopeKey, orderedIds });

    res.json({ statusConfigs: configs });
  } catch (error: any) {
    console.error('Error reordering status configs:', error);
    res.status(400).json({ error: error.message || 'Failed to reorder status configs' });
  }
});

export default router;

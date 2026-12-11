/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Router } from 'express';
import { authenticateJwtOrApiKey } from '../middleware/apiKeyMiddleware';
import { requireAdmin } from '../middleware/authMiddleware';
import { humanOnly } from '../services/humanOnlyAct';
import { refuseOwnerAct } from '../services/authorityService';
import { authorityAuditCtx } from '../services/auditService';
import {
  listModuleDefinitions,
  listGroupModules,
  enableModule,
  disableModule,
  updateModuleSettings,
  listUserModulePermissions,
  setUserModulePermission,
} from '../services/moduleService';
import { successResponse, errorResponse, createdResponse } from '../utils/apiResponse';
import { registeredModules } from '../config/moduleRegistry';
import type { ModuleRole } from '@prisma/client';

const router = Router();

// All routes require authentication
router.use(authenticateJwtOrApiKey);

// ============================================
// MODULE DEFINITIONS (read-only)
// ============================================

/** GET /api/modules/definitions — List all available module definitions */
router.get('/definitions', async (_req, res) => {
  try {
    const modules = await listModuleDefinitions();
    return successResponse(res, modules);
  } catch (err: any) {
    console.error('[modules] definitions failed:', err); // database text stays in the log, not in the response
    return errorResponse(res, 'Failed to list the module definitions');
  }
});

// ============================================
// GROUP MODULE CONFIG
// ============================================

/** GET /api/modules — List modules configured for the user's group */
router.get('/', async (req, res) => {
  const groupId = (req as any).user?.groupId;
  if (!groupId) return errorResponse(res, 'Group context required', 400);

  try {
    const configs = await listGroupModules(groupId);
    return successResponse(res, configs);
  } catch (err: any) {
    console.error('[modules] list failed:', err); // database text stays in the log, not in the response
    return errorResponse(res, 'Failed to list the modules of this group');
  }
});

/** POST /api/modules/:code/enable — Enable a module for the group */
router.post('/:code/enable', humanOnly('GRANT_OR_SEAT'), requireAdmin, async (req, res) => {
  const groupId = (req as any).user?.groupId;
  if (!groupId) return errorResponse(res, 'Group context required', 400);
  // A module can be switched on only where it is installed. Its code is not part of the core.
  if (!registeredModules().some((m) => m.code === req.params.code)) return errorResponse(res, `Module ${req.params.code} is not installed`, 404);

  try {
    const config = await enableModule(groupId, req.params.code, req.body.settings);
    return createdResponse(res, config, `Module ${req.params.code} enabled`);
  } catch (err: any) {
    return errorResponse(res, err.message, 400);
  }
});

/** POST /api/modules/:code/disable — Disable a module for the group */
router.post('/:code/disable', humanOnly('GRANT_OR_SEAT'), requireAdmin, async (req, res) => {
  const groupId = (req as any).user?.groupId;
  if (!groupId) return errorResponse(res, 'Group context required', 400);

  try {
    await disableModule(groupId, req.params.code);
    return successResponse(res, null, `Module ${req.params.code} disabled`);
  } catch (err: any) {
    return errorResponse(res, err.message, 400);
  }
});

/** PATCH /api/modules/:code/settings — Update module settings */
router.patch('/:code/settings', humanOnly('GRANT_OR_SEAT'), requireAdmin, async (req, res) => {
  const groupId = (req as any).user?.groupId;
  if (!groupId) return errorResponse(res, 'Group context required', 400);

  try {
    const config = await updateModuleSettings(groupId, req.params.code, req.body);
    return successResponse(res, config);
  } catch (err: any) {
    return errorResponse(res, err.message, 400);
  }
});

// ============================================
// MODULE PERMISSIONS
// ============================================

/** GET /api/modules/permissions/:userId — List module permissions for a user (an ADMIN only: who holds what) */
router.get('/permissions/:userId', requireAdmin, async (req, res) => {
  const groupId = (req as any).user?.groupId;
  if (!groupId) return errorResponse(res, 'Group context required', 400);

  try {
    const permissions = await listUserModulePermissions(req.params.userId, groupId);
    return successResponse(res, permissions);
  } catch (err: any) {
    return errorResponse(res, err.message);
  }
});

/** PUT /api/modules/permissions/:userId/:moduleCode — Set module permission for a user */
// A module permission feeds requireModulePermission (each extension's module gate), so
// it is a grant: human-only, owner-protected, tenant-scoped and on the chained trail.
router.put('/permissions/:userId/:moduleCode', humanOnly('GRANT_OR_SEAT'), requireAdmin, async (req, res) => {
  const groupId = (req as any).user?.groupId;
  const grantedById = (req as any).user?.userId;
  if (!groupId) return errorResponse(res, 'Group context required', 400);
  if (await refuseOwnerAct(res, grantedById ?? null, { targetIds: [req.params.userId] })) return;

  const { role } = req.body as { role: ModuleRole };
  if (!role) return errorResponse(res, 'role is required', 400);

  try {
    const permission = await setUserModulePermission(
      req.params.userId,
      req.params.moduleCode,
      groupId,
      role,
      grantedById,
      authorityAuditCtx(req),
    );
    return successResponse(res, permission);
  } catch (err: any) {
    return errorResponse(res, err.message, 400);
  }
});

export default router;

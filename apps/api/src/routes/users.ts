/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * User Management Routes
 * API endpoints for managing users and their domain permissions
 * Supports both JWT and API key authentication
 */

import { Router } from 'express';
import { authenticateJwtOrApiKey, requireScope } from '../middleware/apiKeyMiddleware';
import { requireAdmin } from './users/shared';
import {
  listUsers,
  listAuditLogs,
  listFloating,
  getMyTeam,
  getStatsOverview,
  getUserActivity,
  getUser,
} from './users/listings';
import {
  createUser,
  updateUser,
  deactivateUser,
  reactivateUser,
} from './users/crud';
import {
  getPermissions,
  putPermissions,
  patchPermission,
  resolveUsers,
} from './users/permissions';
import {
  bulkReassign,
  bulkChangeRole,
  bulkChangeStatus,
  bulkAssignDepartment,
  bulkDeactivate,
  bulkReactivate,
  bulkPermanentDelete,
} from './users/bulk';
import {
  importUsers,
} from './users/importExport';
import {
  terminationPreview,
  terminateUser,
  getUserAuditLog,
  getUsersByDepartment,
} from './users/termination';
import { humanOnly, refuseHumanOnly } from '../services/humanOnlyAct';
import { touchesStanding } from '../services/authorityService';

// A PATCH that touches a user's standing (authorityService.STANDING_FIELDS) is a human-only act;
// one that fixes a phone number is not.
const standingFieldsHumanOnly = Object.assign((req: any, res: any, next: () => void) => {
  if (touchesStanding(req.body) && refuseHumanOnly(req, res, 'GRANT_OR_SEAT')) return;
  next();
}, { humanOnlyAct: 'GRANT_OR_SEAT' as const });

const router = Router();

// All routes require authentication (JWT or API key)
router.use(authenticateJwtOrApiKey);

// ============================================
// USER CRUD
// ============================================

/**
 * GET /api/users
 * List all users in the group with pagination and search
 * Requires: users:read scope for API keys
 */
router.get('/', requireScope('users:read'), listUsers);

// ============================================
// LITERAL GET ROUTES (must be before /:id)
// ============================================

/**
 * GET /api/users/audit-logs
 * Admin endpoint: list all NodeAuditLog entries with filters
 * Requires: ADMIN role
 */
router.get('/audit-logs', requireAdmin, requireScope('audit:read'), listAuditLogs);

/**
 * GET /api/users/floating
 * Get users without a team assignment (departmentNodeId IS NULL and not terminated)
 */
router.get('/floating', requireScope('users:read'), listFloating);

/**
 * GET /api/users/my-team
 * Get current user's team information
 */
router.get('/my-team', requireScope('users:read'), getMyTeam);

/**
 * GET /api/users/stats/overview
 * Get user statistics for the group
 */
router.get('/stats/overview', requireScope('users:read'), getStatsOverview);

/**
 * GET /api/users/:id/activity
 * Get user activity summary: owned nodes, assigned nodes, recent changes, pending reviews
 * NOTE: This must be before /:id to avoid route conflict
 */
router.get('/:id/activity', requireScope('users:read'), getUserActivity);

// ============================================
// PARAMETRIC GET ROUTES
// ============================================

/**
 * GET /api/users/:id
 * Get a single user with full details
 * Requires: users:read scope for API keys
 */
router.get('/:id', requireScope('users:read'), getUser);

/**
 * POST /api/users
 * Create a new user (invite)
 * Requires: users:write scope for API keys, admin role
 */
router.post('/', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, createUser);

/**
 * PATCH /api/users/:id
 * Update a user's details
 * Requires: users:write scope for API keys, admin role
 */
router.patch('/:id', requireScope('users:write'), standingFieldsHumanOnly, requireAdmin, updateUser);

/**
 * DELETE /api/users/:id
 * Deactivate a user (soft delete)
 * Requires: users:write scope for API keys, admin role
 */
router.delete('/:id', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, deactivateUser);

/**
 * POST /api/users/:id/reactivate
 * Reactivate a deactivated user
 * Requires: users:write scope for API keys, admin role
 */
router.post('/:id/reactivate', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, reactivateUser);

// ============================================
// DOMAIN PERMISSIONS
// ============================================

/**
 * GET /api/users/:id/permissions
 * Get all domain permissions for a user
 * Requires: users:read scope for API keys
 */
router.get('/:id/permissions', requireScope('users:read'), getPermissions);

/**
 * PUT /api/users/:id/permissions
 * Update all domain permissions for a user (replaces existing)
 * Requires: users:write scope for API keys, admin role
 */
router.put('/:id/permissions', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, putPermissions);

/**
 * PATCH /api/users/:id/permissions/:domainCode
 * Update a single domain permission
 * Requires: users:write scope for API keys, admin role
 */
router.patch('/:id/permissions/:domainCode', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, patchPermission);


// ============================================
// LITERAL POST ROUTES (before parametric /:id routes)
// ============================================

/**
 * POST /api/users/resolve
 * Batch resolve user IDs to summary info
 */
router.post('/resolve', requireScope('users:read'), resolveUsers);

/**
 * POST /api/users/bulk-reassign
 * Move users from one team to another
 */
router.post('/bulk-reassign', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, bulkReassign);

/**
 * POST /api/users/bulk/change-role
 * Bulk change role for selected users
 * Requires: users:write scope, admin role
 */
router.post('/bulk/change-role', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, bulkChangeRole);

/**
 * POST /api/users/bulk/change-status
 * Bulk change employment status for selected users
 * Requires: users:write scope, admin role
 */
router.post('/bulk/change-status', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, bulkChangeStatus);

/**
 * POST /api/users/bulk/assign-department
 * Bulk assign department for selected users
 * Requires: users:write scope, admin role
 */
router.post('/bulk/assign-department', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, bulkAssignDepartment);

/**
 * POST /api/users/bulk/deactivate
 * Bulk deactivate selected users
 * Requires: users:write scope, admin role
 */
router.post('/bulk/deactivate', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, bulkDeactivate);

/**
 * POST /api/users/bulk/reactivate
 * Bulk reactivate selected users
 * Requires: users:write scope, admin role
 */
router.post('/bulk/reactivate', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, bulkReactivate);

/**
 * DELETE /api/users/bulk/permanent
 * Bulk permanently delete selected users
 * Requires: users:write scope, admin role
 */
router.delete('/bulk/permanent', requireScope('users:write'), humanOnly('DELETE'), requireAdmin, bulkPermanentDelete);

/**
 * POST /api/users/import
 * Bulk import users from CSV data
 * Supports CREATE, UPDATE, and UPSERT modes
 * Requires: users:write scope, admin access
 */
router.post('/import', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, importUsers);

// ============================================
// PARAMETRIC POST ROUTES
// ============================================

/**
 * GET /api/users/:id/termination-preview
 * Preview what would be affected by terminating a user
 * Returns all nodes where this user holds a role
 */
router.get('/:id/termination-preview', requireScope('users:read'), requireAdmin, terminationPreview);

/**
 * POST /api/users/:id/terminate
 * Terminate a user — sets status, clears all node references
 */
router.post('/:id/terminate', requireScope('users:write'), humanOnly('GRANT_OR_SEAT'), requireAdmin, terminateUser);



// ============================================
// USER AUDIT LOG
// ============================================

/**
 * GET /api/users/:id/audit-log
 * Get audit log entries for a specific user
 * Requires: users:read scope for API keys
 */
router.get('/:id/audit-log', requireScope('users:read'), getUserAuditLog);

// ============================================
// BY-DEPARTMENT ENDPOINT
// ============================================

/**
 * GET /api/users/by-department/:nodeId
 *
 * Find users assigned to an ORG domain node (department).
 * Leverages User.departmentNodeId.
 */
router.get('/by-department/:nodeId', authenticateJwtOrApiKey, getUsersByDepartment);

export default router;

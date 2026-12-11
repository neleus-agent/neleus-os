/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response } from 'express';
import * as usageService from '../services/usageService';
import { successResponse, errorResponse } from '../utils/apiResponse';
import { ROLES } from '../config/constants';

function parseDateRange(req: Request): { from: Date; to: Date } {
  const now = new Date();
  const periodParam = (req.query.period as string) || '7d';

  let daysBack = 7;
  if (periodParam === '24h') daysBack = 1;
  else if (periodParam === '7d') daysBack = 7;
  else if (periodParam === '30d') daysBack = 30;
  else if (periodParam === '90d') daysBack = 90;

  const from = new Date(now);
  from.setDate(from.getDate() - daysBack);
  from.setHours(0, 0, 0, 0);

  return { from, to: now };
}

/**
 * GET /api/api-keys/usage
 * Get aggregated usage stats for all keys in the group. ADMIN only: it covers every member's keys.
 */
export async function getGroupUsage(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user?.groupId) {
      errorResponse(res, 'Group membership required', 403);
      return;
    }
    if (req.user.role !== ROLES.ADMIN) {
      errorResponse(res, 'Admin access required', 403);
      return;
    }

    const range = parseDateRange(req);
    const stats = await usageService.getGroupUsageStats(req.user.groupId, range);

    successResponse(res, { usage: stats });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to get usage stats';
    errorResponse(res, message);
  }
}

/**
 * GET /api/api-keys/:id/usage
 * Get usage stats for a specific API key. Readable by the key's owner, or by an ADMIN of the key's
 * tenant. A key of another tenant, or of another member for a non-admin, answers 404 like a missing one.
 */
export async function getKeyUsage(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user?.groupId) {
      errorResponse(res, 'Group membership required', 403);
      return;
    }

    const { id } = req.params;
    const ownerId = await usageService.keyOwnerInGroup(id, req.user.groupId);
    if (!ownerId || (ownerId !== req.user.userId && req.user.role !== ROLES.ADMIN)) {
      errorResponse(res, 'API key not found', 404);
      return;
    }
    const range = parseDateRange(req);
    const stats = await usageService.getUsageStats(id, range);

    successResponse(res, { usage: stats });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to get key usage';
    errorResponse(res, message);
  }
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { floorRequesterFrom } from '../services/node/privateFloor';
import { Router, Request, Response, NextFunction } from 'express';
import { authenticate } from '../middleware/authMiddleware';
import { userSearchService } from '../services/userSearchService';

const router = Router();

// All client routes require authentication
router.use(authenticate);

// Helper to get user's groupId from the authenticated user
function getClientGroupId(req: Request): string {
  return req.user!.groupId!;
}

// Middleware to ensure user has a groupId
function requireClientUser(req: Request, res: Response, next: NextFunction) {
  const groupId = req.user?.groupId;
  if (!groupId) {
    return res.status(403).json({
      success: false,
      error: 'Client users must belong to a group',
    });
  }
  next();
}

// Apply to all routes
router.use(requireClientUser);

// ============================================
// USER SEARCH (for UserSelector component)
// ============================================

// Search users with pagination
router.get('/users/search', async (req: Request, res: Response) => {
  try {
    const groupId = getClientGroupId(req);
    const { q, cursor, limit } = req.query;

    const result = await userSearchService.searchUsers(groupId, {
      query: q as string,
      cursor: cursor as string,
      limit: limit ? parseInt(limit as string) : undefined,
      // Gate Personal-cell members out of the UserSelector search.
      requester: floorRequesterFrom(req),
    });

    res.json({
      success: true,
      data: result,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to search users',
    });
  }
});

export default router;

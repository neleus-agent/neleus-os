/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response } from 'express';
import { prisma } from '../lib/prisma';
import { successResponse, errorResponse } from '../utils/apiResponse';
import { PreferenceType } from '@prisma/client';

/**
 * GET /api/preferences/:key
 * Get a preference by key for the current user
 */
export async function getPreference(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    const { key } = req.params;

    const preference = await prisma.userPreference.findUnique({
      where: {
        userId_preferenceKey: {
          userId: req.user.userId,
          preferenceKey: key,
        },
      },
    });

    if (!preference) {
      // Return null data (not 404) - this is expected for new tables
      successResponse(res, { preference: null });
      return;
    }

    successResponse(res, { preference });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to get preference';
    errorResponse(res, message);
  }
}

/**
 * PUT /api/preferences/:key
 * Create or update a preference for the current user
 */
export async function setPreference(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    const { key } = req.params;
    const { data, preferenceType } = req.body;

    if (!data || typeof data !== 'object') {
      errorResponse(res, 'Preference data is required and must be an object', 400);
      return;
    }

    // Validate preferenceType if provided
    const type = preferenceType as PreferenceType | undefined;
    if (type && !Object.values(PreferenceType).includes(type)) {
      errorResponse(res, `Invalid preferenceType. Must be one of: ${Object.values(PreferenceType).join(', ')}`, 400);
      return;
    }

    const preference = await prisma.userPreference.upsert({
      where: {
        userId_preferenceKey: {
          userId: req.user.userId,
          preferenceKey: key,
        },
      },
      create: {
        userId: req.user.userId,
        preferenceKey: key,
        preferenceType: type || PreferenceType.TABLE_VIEW,
        data,
      },
      update: {
        data,
        preferenceType: type,
      },
    });

    successResponse(res, { preference }, 'Preference saved');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to save preference';
    errorResponse(res, message);
  }
}

/**
 * DELETE /api/preferences/:key
 * Delete a preference for the current user
 */
export async function deletePreference(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    const { key } = req.params;

    await prisma.userPreference.deleteMany({
      where: {
        userId: req.user.userId,
        preferenceKey: key,
      },
    });

    successResponse(res, null, 'Preference deleted');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete preference';
    errorResponse(res, message);
  }
}

/**
 * GET /api/preferences
 * List all preferences for the current user (optionally filtered by type)
 */
export async function listPreferences(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    const { type } = req.query;

    const preferences = await prisma.userPreference.findMany({
      where: {
        userId: req.user.userId,
        ...(type ? { preferenceType: type as PreferenceType } : {}),
      },
      orderBy: { updatedAt: 'desc' },
    });

    successResponse(res, { preferences });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to list preferences';
    errorResponse(res, message);
  }
}

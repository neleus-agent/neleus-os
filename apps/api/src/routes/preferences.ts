/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Router } from 'express';
import * as preferenceController from '../controllers/preferenceController';
import { authenticate } from '../middleware/authMiddleware';

const router = Router();

// All preference routes require authentication
router.use(authenticate);

// List all preferences (optionally filter by type)
router.get('/', preferenceController.listPreferences);

// Get a specific preference by key
router.get('/:key', preferenceController.getPreference);

// Create or update a preference
router.put('/:key', preferenceController.setPreference);

// Delete a preference
router.delete('/:key', preferenceController.deletePreference);

export default router;

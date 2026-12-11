/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Router } from 'express';
import * as apiKeyController from '../controllers/apiKeyController';
import * as usageController from '../controllers/usageController';
import { authenticate } from '../middleware/authMiddleware';
import { validateBody } from '../middleware/validateRequest';
import { humanOnly } from '../services/humanOnlyAct';
import {
  createApiKeySchema,
  updateApiKeySchema,
} from '../validators/apiKeyValidator';

const router = Router();

// All API key routes require authentication
router.use(authenticate);

// Get available scopes (for UI dropdown)
router.get('/scopes', apiKeyController.getScopes);

// Usage endpoints (must come before /:id routes)
router.get('/usage', usageController.getGroupUsage);

// List all API keys for current user
router.get('/', apiKeyController.listApiKeys);

// Create new API key
// Minting or widening a credential is a grant. Human-only, like revoking it.
router.post(
  '/',
  humanOnly('GRANT_OR_SEAT'),
  validateBody(createApiKeySchema),
  apiKeyController.createApiKey
);

// Get specific API key
router.get('/:id', apiKeyController.getApiKey);

// Per-key usage
router.get('/:id/usage', usageController.getKeyUsage);

// Update API key (name, scopes, agentType, description)
router.patch(
  '/:id',
  humanOnly('GRANT_OR_SEAT'),
  validateBody(updateApiKeySchema),
  apiKeyController.updateApiKey
);

// Revoke API key
router.delete('/:id', apiKeyController.revokeApiKey);

export default router;

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response } from 'express';
import * as apiKeyService from '../services/apiKeyService';
import { successResponse, errorResponse, createdResponse } from '../utils/apiResponse';
import type { CreateApiKeyInput, UpdateApiKeyInput } from '../services/apiKeyService';
import { createSystemAuditLog, extractAuditContext } from '../services/auditService';

/**
 * POST /api/api-keys
 * Create a new API key
 */
export async function createApiKey(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    if (!req.user.groupId) {
      errorResponse(res, 'Group membership required', 403);
      return;
    }

    const input = req.body as CreateApiKeyInput;
    // A key can never exceed its creator, and machine scopes are never granted over HTTP.
    apiKeyService.assertHumanMayGrant(input.scopes ?? [], req.user.role);
    const result = await apiKeyService.createApiKey(
      req.user.userId,
      req.user.groupId,
      input
    );

    // Audit: API key creation
    const ctx = extractAuditContext(req);
    await createSystemAuditLog('CREATE_API_KEY', { userId: ctx.userId, groupId: req.user.groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId }, 'ApiKey', result.apiKey.id, { name: input.name });

    // Return the plain text key only on creation
    createdResponse(res, {
      apiKey: result.apiKey,
      key: result.plainTextKey,
      message: 'Store this key securely - it will not be shown again',
    }, 'API key created successfully');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to create API key';
    errorResponse(res, message, error instanceof apiKeyService.ApiKeyScopeError ? 403 : undefined);
  }
}

/**
 * GET /api/api-keys
 * List all API keys for the current user
 */
export async function listApiKeys(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    if (!req.user.groupId) {
      errorResponse(res, 'Group membership required', 403);
      return;
    }

    const keys = await apiKeyService.listApiKeys(req.user.userId, req.user.groupId);

    successResponse(res, { apiKeys: keys });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to list API keys';
    errorResponse(res, message);
  }
}

/**
 * GET /api/api-keys/:id
 * Get a specific API key
 */
export async function getApiKey(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    if (!req.user.groupId) {
      errorResponse(res, 'Group membership required', 403);
      return;
    }

    const { id } = req.params;
    const key = await apiKeyService.getApiKey(id, req.user.userId, req.user.groupId);

    if (!key) {
      errorResponse(res, 'API key not found', 404);
      return;
    }

    successResponse(res, { apiKey: key });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to get API key';
    errorResponse(res, message);
  }
}

/**
 * PATCH /api/api-keys/:id
 * Update an API key (name and scopes)
 */
export async function updateApiKey(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    if (!req.user.groupId) {
      errorResponse(res, 'Group membership required', 403);
      return;
    }

    const { id } = req.params;
    const input = req.body as UpdateApiKeyInput;
    if (input?.scopes) apiKeyService.assertHumanMayGrant(input.scopes, req.user.role);

    const key = await apiKeyService.updateApiKey(
      id,
      req.user.userId,
      req.user.groupId,
      input
    );

    // Audit: API key update. Widening a key's scopes is a grant, and grants are human-only, so the
    // human-only detector must see it.
    const ctx = extractAuditContext(req);
    await createSystemAuditLog('UPDATE_API_KEY', { userId: ctx.userId, groupId: req.user.groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId }, 'ApiKey', id, { changes: Object.keys(input ?? {}), ...(input?.scopes ? { scopes: input.scopes } : {}) });

    successResponse(res, { apiKey: key }, 'API key updated');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to update API key';
    errorResponse(res, message, error instanceof apiKeyService.ApiKeyScopeError ? 403 : undefined);
  }
}

/**
 * DELETE /api/api-keys/:id
 * Revoke an API key
 */
export async function revokeApiKey(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    if (!req.user.groupId) {
      errorResponse(res, 'Group membership required', 403);
      return;
    }

    const { id } = req.params;
    await apiKeyService.revokeApiKey(id, req.user.userId, req.user.groupId);

    // Audit: API key revocation
    const ctx = extractAuditContext(req);
    await createSystemAuditLog('REVOKE_API_KEY', { userId: ctx.userId, groupId: req.user.groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId }, 'ApiKey', id);

    successResponse(res, null, 'API key revoked');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to revoke API key';
    errorResponse(res, message);
  }
}

/**
 * GET /api/api-keys/scopes
 * Get available API key scopes
 */
export async function getScopes(_req: Request, res: Response): Promise<void> {
  // Machine scopes are not grantable over the API, so the picker never offers them.
  const scopes = apiKeyService.API_KEY_SCOPES.filter(scope => !apiKeyService.MACHINE_SCOPES.includes(scope)).map(scope => ({
    value: scope,
    label: formatScopeLabel(scope),
    description: getScopeDescription(scope),
  }));

  successResponse(res, { scopes });
}

function formatScopeLabel(scope: string): string {
  const [resource, action] = scope.split(':');
  return `${action.charAt(0).toUpperCase() + action.slice(1)} ${resource.charAt(0).toUpperCase() + resource.slice(1)}`;
}

function getScopeDescription(scope: string): string {
  const descriptions: Record<string, string> = {
    'nodes:read': 'Read node data (view nodes, search, list)',
    'nodes:write': 'Create, update, and delete nodes',
    'status:write': 'Update node status (LIVE, PLANNED, etc.)',
    'links:read': 'Read cross-domain links between nodes',
    'links:write': 'Create and delete links between nodes',
    'audit:read': 'Read audit trail for nodes',
    'users:read': 'List and view platform users',
    'users:write': 'Create, update, and deactivate users',
  };
  return descriptions[scope] || scope;
}

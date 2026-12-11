/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response, NextFunction } from 'express';
import { validateApiKey, type ApiKeyScope } from '../services/apiKeyService';
import { unauthorizedResponse, forbiddenResponse } from '../utils/apiResponse';
import { prisma } from '../lib/prisma';
import type { Role } from '../config/constants';
import { establishRlsContext } from './rlsContextMiddleware';
import { staffAccess } from '../config/capabilities';
import { rememberApiKey, forgetApiKey } from './rateLimiter';
import { apiKeyScopeVerdict } from './apiKeyScopeGate';

// Extend Express Request to include API key info
declare global {
  namespace Express {
    interface Request {
      apiKey?: {
        id: string;
        scopes: string[];
        userId: string;
        groupId: string;
      };
    }
  }
}

/**
 * machine-key calls must NAME the tenant they act in; silence is not the key owner's tenant.
 *
 * A default to the key owner's group would make a machine-key caller (the chat lane) act in that
 * group no matter which tenant the app was logged into — reads would search it, writes would land in
 * it, and nothing anywhere would have DECIDED that. So there is no default:
 * an API-key-authenticated request must carry `X-Acting-Group-Id`, either the key's own groupId or the
 * literal sentinel `key-tenant` ("the key's home tenant, deliberately"). A key is tenant-BOUND — a
 * value naming any other group refuses; acting in another tenant is the forwarded-session-JWT path,
 * where the tenant is server-verified from the token, never from a header.
 *
 * Missing  → 403 TENANT_CONTEXT_REQUIRED (a loud refusal, never a silent default)
 * Mismatch → 403 TENANT_MISMATCH        (a machine key cannot act cross-tenant by assertion)
 */
export const ACTING_GROUP_HEADER = 'x-acting-group-id';
export const ACTING_GROUP_KEY_TENANT = 'key-tenant';

/**
 * Middleware to authenticate requests using API key
 * Checks for X-API-Key header or Authorization: ApiKey <key>
 */
export async function authenticateApiKey(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  // Check for API key in headers
  let apiKey = req.headers['x-api-key'] as string | undefined;

  // Fallback to Authorization header with ApiKey prefix
  if (!apiKey) {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('ApiKey ')) {
      apiKey = authHeader.substring(7);
    }
  }

  if (!apiKey) {
    unauthorizedResponse(res, 'API key required');
    return;
  }

  // Validate the API key
  const result = await validateApiKey(apiKey);

  if (!result) {
    forgetApiKey(apiKey); // a key that is refused has no bucket of its own in the rate limiter any more
    unauthorizedResponse(res, 'Invalid or expired API key');
    return;
  }

  // refuse a machine-key call that names no acting tenant (see the header constants above).
  const actingGroup = String(req.headers[ACTING_GROUP_HEADER] ?? '').trim();
  if (!actingGroup) {
    res.status(403).json({
      error: 'Acting tenant required',
      message: `Machine-key calls must name the tenant they act in: set ${ACTING_GROUP_HEADER} to the key's groupId or the literal "${ACTING_GROUP_KEY_TENANT}". To act in another tenant, forward that session's Bearer token instead.`,
      reason: 'TENANT_CONTEXT_REQUIRED',
    });
    return;
  }
  if (actingGroup !== ACTING_GROUP_KEY_TENANT && actingGroup !== result.groupId) {
    res.status(403).json({
      error: 'Acting tenant mismatch',
      message: 'A machine key is tenant-bound: it cannot act in another tenant by header assertion. Forward that session\'s Bearer token instead.',
      reason: 'TENANT_MISMATCH',
    });
    return;
  }

  // Fetch user data to populate req.user (for backward compatibility)
  const user = await prisma.user.findUnique({
    where: { id: result.userId },
    select: {
      id: true,
      email: true,
      role: true,
      isPlatformStaff: true,
      groupId: true,
      orgUnitScopeNodeId: true,
      isActive: true,
    },
  });

  if (!user || !user.isActive) {
    unauthorizedResponse(res, 'User account is inactive');
    return;
  }

  // The RLS tenant is the user's; a key bound to a different tenant than its owner would make the
  // two disagree, so such a key is refused.
  if (user.groupId !== result.groupId) {
    unauthorizedResponse(res, 'API key tenant does not match its owner');
    return;
  }

  // The scope gate (apiKeyScopeGate.ts): default deny, keyed by mount and method, so a router that forgets
  // its own scope check cannot hand a read-only key a write.
  const verdict = apiKeyScopeVerdict(req, result.scopes);
  if (!verdict.ok) {
    if (verdict.reason === 'API_KEY_SCOPE') {
      res.status(403).json({ error: `Missing required scope: ${verdict.missing.join(', ')}`, reason: verdict.reason, missing: verdict.missing });
    } else {
      res.status(403).json({ error: 'This route does not accept an API key', reason: verdict.reason });
    }
    return;
  }

  // From here on the rate limiters count this key as its own caller, not by its address.
  rememberApiKey(apiKey, result.id);

  // Set up the request with API key info
  req.apiKey = {
    id: result.id,
    scopes: result.scopes,
    userId: result.userId,
    groupId: result.groupId,
  };

  // Also set req.user for backward compatibility with existing middleware
  req.user = {
    userId: user.id,
    email: user.email,
    role: user.role as Role,
    isPlatformStaff: staffAccess(user.isPlatformStaff),
    groupId: user.groupId,
    orgUnitScopeNodeId: user.orgUnitScopeNodeId,
    type: 'access',
  };

  establishRlsContext(req, next);
}

/**
 * Middleware that accepts either JWT or API key authentication
 * Tries JWT first, falls back to API key
 */
export async function authenticateJwtOrApiKey(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;

  // Check if it's a Bearer token (JWT)
  if (authHeader && authHeader.startsWith('Bearer ')) {
    // Import and use the regular JWT authenticate
    const { authenticate } = await import('./authMiddleware');
    return authenticate(req, res, next);
  }

  // Try API key authentication
  return authenticateApiKey(req, res, next);
}

/**
 * Middleware to require specific API key scopes
 * Use this after authenticateApiKey or authenticateJwtOrApiKey
 */
export function requireScope(...requiredScopes: ApiKeyScope[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    // If authenticated via JWT (req.user but no req.apiKey), allow all access
    // JWTs represent full user sessions with all permissions
    if (req.user && !req.apiKey) {
      next();
      return;
    }

    // If authenticated via API key, check scopes
    if (!req.apiKey) {
      unauthorizedResponse(res, 'Authentication required');
      return;
    }

    const userScopes = req.apiKey.scopes;
    const hasAllScopes = requiredScopes.every(scope => userScopes.includes(scope));

    if (!hasAllScopes) {
      const missing = requiredScopes.filter(scope => !userScopes.includes(scope));
      forbiddenResponse(res, `Missing required scopes: ${missing.join(', ')}`);
      return;
    }

    next();
  };
}

/**
 * Middleware to require any of the specified scopes (OR logic)
 */
export function requireAnyScope(...requiredScopes: ApiKeyScope[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    // JWT auth bypasses scope checks
    if (req.user && !req.apiKey) {
      next();
      return;
    }

    if (!req.apiKey) {
      unauthorizedResponse(res, 'Authentication required');
      return;
    }

    const userScopes = req.apiKey.scopes;
    const hasAnyScope = requiredScopes.some(scope => userScopes.includes(scope));

    if (!hasAnyScope) {
      forbiddenResponse(res, `Requires one of: ${requiredScopes.join(', ')}`);
      return;
    }

    next();
  };
}

/**
 * Helper to check if current request has a specific scope
 */
export function hasScope(req: Request, scope: ApiKeyScope): boolean {
  // JWT auth has all scopes
  if (req.user && !req.apiKey) {
    return true;
  }

  return req.apiKey?.scopes.includes(scope) ?? false;
}

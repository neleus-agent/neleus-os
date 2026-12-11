/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response, NextFunction } from 'express';
import { verifyAccessToken, type AccessTokenPayload } from '../utils/jwt';
import { unauthorizedResponse, forbiddenResponse } from '../utils/apiResponse';
import { ROLES, type Role } from '../config/constants';
import { establishRlsContext } from './rlsContextMiddleware';
import { staffAccess } from '../config/capabilities';
import { prisma } from '../lib/prisma';

/** Methods that only read. Every other method re-reads the caller's role from the database. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Extend Express Request to include user
declare global {
  namespace Express {
    interface Request {
      user?: AccessTokenPayload;
    }
  }
}

/**
 * Middleware to authenticate requests using JWT
 */
export function authenticate(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    unauthorizedResponse(res, 'No token provided');
    return;
  }

  const token = authHeader.substring(7);

  try {
    const payload = verifyAccessToken(token);
    // A token's staff claim counts only when this installation enables staff access (staffAccess), so a
    // token minted elsewhere cannot carry it in.
    req.user = { ...payload, isPlatformStaff: staffAccess(payload.isPlatformStaff) };
  } catch (error) {
    if (error instanceof Error && error.name === 'TokenExpiredError') {
      unauthorizedResponse(res, 'Token expired');
      return;
    }
    unauthorizedResponse(res, 'Invalid token');
    return;
  }
  if (READ_METHODS.has(req.method)) {
    establishRlsContext(req, next);
    return;
  }
  // A write acts on the role the user holds NOW, not the one the token recorded up to an hour ago: a demoted or
  // deactivated user cannot keep writing on a token minted before the change.
  void refreshRoleForWrite(req, res, next);
}

async function refreshRoleForWrite(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const current = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { role: true, isActive: true, groupId: true },
    });
    if (!current || !current.isActive || current.groupId !== req.user!.groupId) {
      unauthorizedResponse(res, 'User account is inactive or has changed; sign in again');
      return;
    }
    req.user!.role = current.role as Role;
  } catch {
    unauthorizedResponse(res, 'Could not confirm the session');
    return;
  }
  establishRlsContext(req, next);
}

/**
 * Middleware to require specific roles
 */
export function requireRole(...allowedRoles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      unauthorizedResponse(res, 'Authentication required');
      return;
    }

    if (!allowedRoles.includes(req.user.role)) {
      forbiddenResponse(res, 'Insufficient permissions');
      return;
    }

    next();
  };
}

/**
 * Middleware to require ADMIN role
 */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    unauthorizedResponse(res, 'Authentication required');
    return;
  }

  if (req.user.role !== ROLES.ADMIN) {
    forbiddenResponse(res, 'Admin access required');
    return;
  }

  next();
}

/**
 * ADMIN for every mutation, reads pass through. Reconfiguring a domain (enabling it, its layers, its
 * custom-field definitions, a template) is an ADMIN act.
 */
export function requireAdminOnMutations(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  requireAdmin(req, res, next);
}

/**
 * Middleware to verify user belongs to a specific group
 * All users must belong to their own group
 */
export function requireGroupAccess(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    unauthorizedResponse(res, 'Authentication required');
    return;
  }

  // Get groupId from request params or body
  const groupId = req.params.groupId || req.body.groupId;

  if (!groupId) {
    forbiddenResponse(res, 'Group ID required');
    return;
  }

  // Users must belong to the group they're accessing
  if (req.user.groupId !== groupId) {
    forbiddenResponse(res, 'Access denied to this group');
    return;
  }

  next();
}

/**
 * Middleware to require editor-level access (can create/edit data)
 * - ADMIN: Always allowed within their group
 * - EDITOR: Allowed within their scope
 * - VIEWER: Not allowed
 */
export function requireEditor(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    unauthorizedResponse(res, 'Authentication required');
    return;
  }

  const allowedRoles: Role[] = [ROLES.ADMIN, ROLES.EDITOR];

  if (!allowedRoles.includes(req.user.role)) {
    forbiddenResponse(res, 'Editor access required');
    return;
  }

  next();
}

/**
 * Optional authentication - sets user if token present, continues if not
 */
export function optionalAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    next();
    return;
  }

  const token = authHeader.substring(7);

  try {
    const payload = verifyAccessToken(token);
    req.user = { ...payload, isPlatformStaff: staffAccess(payload.isPlatformStaff) };
  } catch {
    // Token invalid, but that's okay for optional auth
  }

  establishRlsContext(req, next);
}

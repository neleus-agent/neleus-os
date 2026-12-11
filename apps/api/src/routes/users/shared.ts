/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

import { Request, Response, NextFunction } from 'express';
import { Role } from '@prisma/client';
import { createPrismaClient } from '../../lib/prismaFactory';

export const prisma = createPrismaClient();

// Helper to get groupId and userId from authenticated user
export function getAuthInfo(req: Request): { groupId: string | null; userId: string | null; role: Role | null } {
  const user = (req as any).user;
  return {
    groupId: user?.groupId || null,
    userId: user?.userId || null,
    role: user?.role || null,
  };
}

/**
 * Users and nodes a user write names must belong to the caller's tenant: the foreign key alone admits any
 * tenant's row, whose name and e-mail the answer would then echo back. Null or empty clears and is not
 * checked. True when the 400 has been sent.
 */
export async function refuseForeignRefs(
  res: Response,
  groupId: string,
  refs: { userIds?: unknown[]; nodeIds?: unknown[] },
): Promise<boolean> {
  const ids = (xs: unknown[] = []) => [...new Set(xs.filter((x): x is string => typeof x === 'string' && x.length > 0))];
  const users = ids(refs.userIds);
  const nodes = ids(refs.nodeIds);
  if (users.length) {
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (tenant check of caller-supplied ids; returns ids only)
    const found = await prisma.user.count({ where: { id: { in: users }, groupId } });
    if (found !== users.length) {
      res.status(400).json({ error: 'Unknown user', message: 'Every user this request names must be a user of this tenant' });
      return true;
    }
  }
  if (nodes.length) {
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (tenant check of caller-supplied ids; returns a count only)
    const found = await prisma.node.count({ where: { id: { in: nodes }, groupId } });
    if (found !== nodes.length) {
      res.status(400).json({ error: 'Unknown node', message: 'Every node this request names must be a node of this tenant' });
      return true;
    }
  }
  return false;
}

// Middleware to check if user is admin
export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const { role } = getAuthInfo(req);
  if (role !== 'ADMIN') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

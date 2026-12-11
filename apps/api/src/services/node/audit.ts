/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Prisma } from '@prisma/client';
import { prisma } from './client';
import type { GetAuditLogInput } from './types';

/**
 * Get audit log entries for a node
 */
export async function getNodeAuditLog(input: GetAuditLogInput) {
  const { nodeId, limit = 50, cursor, action } = input;

  const where: Prisma.NodeAuditLogWhereInput = {
    nodeId,
  };

  if (action) {
    where.action = action;
  }

  const logs = await prisma.nodeAuditLog.findMany({
    where,
    take: limit + 1,
    cursor: cursor ? { id: cursor } : undefined,
    skip: cursor ? 1 : 0,
    orderBy: { createdAt: 'desc' },
    include: {
      user: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
        },
      },
      // Dual-principal provenance (OmniVault): the acting agent + the accountable human.
      // Additive — rows without an agent keep agent/onBehalfOfUser null.
      agent: { select: { id: true, name: true } },
      onBehalfOfUser: { select: { id: true, firstName: true, lastName: true } },
    },
  });

  const hasNextPage = logs.length > limit;
  if (hasNextPage) {
    logs.pop();
  }

  return {
    logs,
    nextCursor: hasNextPage ? logs[logs.length - 1].id : null,
    hasNextPage,
  };
}

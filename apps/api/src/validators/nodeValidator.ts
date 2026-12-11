/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Validators
 * Input validation schemas for node-related operations
 */

import { z } from 'zod';

// Maximum search query length to prevent abuse
export const MAX_SEARCH_LENGTH = 200;

/**
 * Validate and sanitize search query
 * - Trims whitespace
 * - Enforces maximum length
 * - Returns null if empty after trimming
 */
export function validateSearchQuery(search: string | undefined): string | undefined {
  if (!search) return undefined;

  const trimmed = search.trim();
  if (trimmed.length === 0) return undefined;

  if (trimmed.length > MAX_SEARCH_LENGTH) {
    throw new Error(`Search query too long. Maximum ${MAX_SEARCH_LENGTH} characters allowed.`);
  }

  return trimmed;
}

/**
 * Node list query parameters schema
 */
export const nodeListQuerySchema = z.object({
  domainCode: z.string().max(10).optional(),
  layerLevel: z.coerce.number().int().min(1).max(10).optional(),
  parentId: z.string().max(50).optional(),
  status: z.string().max(100).optional(),
  search: z.string().max(MAX_SEARCH_LENGTH).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
  sortBy: z.enum(['name', 'createdAt', 'updatedAt', 'omnitrexId']).default('name'),
  sortOrder: z.enum(['asc', 'desc']).default('asc'),
  includeDeleted: z.enum(['true', 'false']).default('false'),
  includeExtension: z.enum(['true', 'false']).default('false'),
  includeAncestorPath: z.enum(['true', 'false']).default('false'),
  includeOwnership: z.enum(['true', 'false']).default('false'),
  entityId: z.string().max(50).optional(),
  departmentId: z.string().max(50).optional(),
  teamId: z.string().max(50).optional(),
});

/**
 * Node creation schema
 */
export const createNodeSchema = z.object({
  domainCode: z.string().min(2).max(10),
  layerCode: z.string().min(2).max(10),
  parentId: z.string().max(50).optional(),
  name: z.string().min(1).max(500),
  sourceId: z.string().max(100).optional(),
  description: z.string().max(5000).optional(),
  notes: z.string().max(10000).optional(),
  headId: z.string().max(50).optional(),
  statusValue: z.string().max(50).optional(),          // Unified status (single source of truth)
  recordClass: z.enum(['RECORD', 'CONTROLLED_DOCUMENT']).optional(), // A3: mint governed working-doc nodes
});

/**
 * Node update schema
 */
export const updateNodeSchema = z.object({
  name: z.string().min(1).max(500).optional(),
  sourceId: z.string().max(100).optional(),
  description: z.string().max(5000).optional(),
  notes: z.string().max(10000).optional(),
  headId: z.string().max(50).nullable().optional(),
  statusValue: z.string().max(50).optional(),          // Unified status (single source of truth)
  parentId: z.string().max(50).nullable().optional(),
  recordClass: z.enum(['RECORD', 'CONTROLLED_DOCUMENT']).optional(), // human-only + upgrade-only (route-enforced)
});

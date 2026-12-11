/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { z } from 'zod';

/**
 * Group code validation rules (for the record id (omnitrexId) system):
 * - EXACTLY 5 characters (no more, no less)
 * - First 3 characters: letters only (A-Z)
 * - Last 2 characters: alphanumeric (A-Z or 0-9)
 * - Globally unique across all groups
 * - Assigned by the platform only - clients cannot choose or edit
 * - Used as prefix in record ids (omnitrexId): {GROUP_CODE}-{ENTITY}-{SEQUENCE}
 */
export const createGroupSchema = z.object({
  name: z.string().min(1, 'Name is required').max(200),
  code: z
    .string()
    .length(5, 'Group code must be exactly 5 characters')
    .transform((val) => {
      const upper = val.toUpperCase();
      const first3 = upper.slice(0, 3).replace(/[^A-Z]/g, '');
      const last2 = upper.slice(3, 5).replace(/[^A-Z0-9]/g, '');
      return first3 + last2;
    })
    .refine((val) => val.length === 5, {
      message: 'Group code must be exactly 5 characters after normalization',
    })
    .refine((val) => /^[A-Z]{3}[A-Z0-9]{2}$/.test(val), {
      message: 'Group code must be 3 uppercase letters followed by 2 alphanumeric characters',
    }),
  description: z.string().max(1000).optional(),
  primaryContact: z.string().max(200).optional(),
  contactEmail: z.string().email('Invalid email').optional().or(z.literal('')),
  contractStart: z.string().datetime().optional().or(z.literal('')),
  contractEnd: z.string().datetime().optional().or(z.literal('')),
});

export const updateGroupSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(1000).optional(),
  primaryContact: z.string().max(200).optional(),
  contactEmail: z.string().email('Invalid email').optional().or(z.literal('')),
  contractStart: z.string().datetime().optional().or(z.literal('')),
  contractEnd: z.string().datetime().optional().or(z.literal('')),
  isActive: z.boolean().optional(),
});

export const groupListQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  search: z.string().optional(),
  isActive: z.preprocess(
    (v) => v === 'true' ? true : v === 'false' ? false : undefined,
    z.boolean().optional()
  ),
});

export type CreateGroupInput = z.infer<typeof createGroupSchema>;
export type UpdateGroupInput = z.infer<typeof updateGroupSchema>;
export type GroupListQuery = z.infer<typeof groupListQuerySchema>;

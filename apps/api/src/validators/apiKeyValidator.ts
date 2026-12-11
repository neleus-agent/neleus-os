/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { z } from 'zod';
import { API_KEY_SCOPES, API_KEY_AGENT_TYPES, ApiKeyScope, ApiKeyAgentType } from '../services/apiKeyService';

// Create a properly typed enum for Zod
const scopeEnum = z.enum(API_KEY_SCOPES);
const agentTypeEnum = z.enum(API_KEY_AGENT_TYPES);

export const createApiKeySchema = z.object({
  name: z
    .string()
    .min(1, 'Name is required')
    .max(100, 'Name must be 100 characters or less'),
  scopes: z
    .array(scopeEnum)
    .min(1, 'At least one scope is required'),
  expiresInDays: z
    .number()
    .int()
    .min(1)
    .max(365)
    .optional(),
  agentType: agentTypeEnum.optional(),
  description: z
    .string()
    .max(500, 'Description must be 500 characters or less')
    .optional(),
});

export const updateApiKeySchema = z.object({
  name: z
    .string()
    .min(1, 'Name is required')
    .max(100, 'Name must be 100 characters or less')
    .optional(),
  scopes: z
    .array(scopeEnum)
    .min(1, 'At least one scope is required')
    .optional(),
  agentType: agentTypeEnum.optional(),
  description: z
    .string()
    .max(500, 'Description must be 500 characters or less')
    .optional(),
});

export type CreateApiKeyInput = {
  name: string;
  scopes: ApiKeyScope[];
  expiresInDays?: number;
  agentType?: ApiKeyAgentType;
  description?: string;
};

export type UpdateApiKeyInput = {
  name?: string;
  scopes?: ApiKeyScope[];
  agentType?: ApiKeyAgentType;
  description?: string;
};

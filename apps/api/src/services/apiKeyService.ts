/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { prisma } from '../lib/prisma';
import { hashPassword, comparePassword } from '../utils/password';
import crypto from 'crypto';
import type { Role } from '../config/constants';

// Allowed scopes for API keys
export const API_KEY_SCOPES = [
  'nodes:read',
  'nodes:write',
  'status:write',
  'links:read',
  'links:write',
  'audit:read',
  'users:read',
  'users:write',
  'registry:read', // agent-registry read for the brain's machine key (sync-agents.mjs)
  'providers:resolve', // resolve a provider account's DECRYPTED key + model
] as const;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

/**
 * What each scope unlocks, as the least role that already holds the equivalent permission. A key can never
 * exceed its creator: a human may grant a scope only when their own role reaches the scope's floor.
 *
 * MACHINE scopes unlock data no human session reads through the API (decrypted supplier keys; the raw agent
 * registry the brain syncs) and are never grantable over HTTP, by any role. Only the install's server-side
 * minting step (prisma/setup-machine-keys.ts, which needs the DB owner credentials) creates them.
 * A new scope added to API_KEY_SCOPES without a row here fails to compile.
 */
export const SCOPE_FLOOR: Record<ApiKeyScope, Role | 'MACHINE'> = {
  'nodes:read': 'VIEWER',
  'links:read': 'VIEWER',
  'audit:read': 'VIEWER', // node audit trails; domain RBAC still applies on top
  'users:read': 'VIEWER', // the same user list any JWT session reads
  'nodes:write': 'EDITOR',
  'links:write': 'EDITOR',
  'status:write': 'EDITOR',
  'users:write': 'ADMIN',
  'registry:read': 'MACHINE',
  'providers:resolve': 'MACHINE',
};
export const MACHINE_SCOPES = (Object.keys(SCOPE_FLOOR) as ApiKeyScope[]).filter((s) => SCOPE_FLOOR[s] === 'MACHINE');
const ROLE_RANK: Record<string, number> = { VIEWER: 0, EDITOR: 1, ADMIN: 2 };

/** Raised when a scope grant is refused; the controller maps it to 403. */
export class ApiKeyScopeError extends Error {
  readonly status = 403;
}

/**
 * The scopes a HUMAN with `role` may not grant over the API: every machine scope, and every scope whose floor is
 * above the role. Unknown scopes are returned too (fail closed).
 */
export function scopesNotGrantable(scopes: readonly string[], role: string): string[] {
  const rank = ROLE_RANK[role] ?? -1;
  return scopes.filter((s) => {
    const floor = SCOPE_FLOOR[s as ApiKeyScope];
    return !floor || floor === 'MACHINE' || rank < ROLE_RANK[floor];
  });
}

/**
 * The scopes a key may not USE given its owner's CURRENT role. Machine scopes are held only by keys whose owner
 * is ADMIN (the install owner setup mints them for); everything else must sit within the owner's role. This
 * catches keys minted before the grant check existed and keys whose owner has since been demoted.
 */
export function scopesBeyondOwnerRole(scopes: readonly string[], role: string): string[] {
  const rank = ROLE_RANK[role] ?? -1;
  return scopes.filter((s) => {
    const floor = SCOPE_FLOOR[s as ApiKeyScope];
    if (!floor) return true;
    return rank < ROLE_RANK[floor === 'MACHINE' ? 'ADMIN' : floor];
  });
}

/** Refuse a human's grant of `scopes` (POST create, PATCH widen). Throws ApiKeyScopeError. */
export function assertHumanMayGrant(scopes: readonly string[], role: string): void {
  const bad = scopesNotGrantable(scopes, role);
  if (bad.length === 0) return;
  const machine = bad.filter((s) => SCOPE_FLOOR[s as ApiKeyScope] === 'MACHINE');
  throw new ApiKeyScopeError(
    machine.length
      ? `Machine scopes cannot be granted over the API: ${machine.join(', ')} (only the install's setup mints them)`
      : `A key cannot exceed its creator: role ${role} may not grant ${bad.join(', ')}`
  );
}

export const API_KEY_AGENT_TYPES = [
  'NONE',
  'CUSTOM',
  'CLAUDE',
  'CHATGPT',
  'COPILOT',
  'ZAPIER',
  'MAKE',
  'OTHER',
] as const;

export type ApiKeyAgentType = (typeof API_KEY_AGENT_TYPES)[number];

export interface CreateApiKeyInput {
  name: string;
  scopes: ApiKeyScope[];
  expiresInDays?: number;
  agentType?: ApiKeyAgentType;
  description?: string;
}

export interface UpdateApiKeyInput {
  name?: string;
  scopes?: ApiKeyScope[];
  agentType?: ApiKeyAgentType;
  description?: string;
}

interface ApiKeyPublic {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  agentType: string;
  description: string | null;
  isActive: boolean;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
  revokedAt: Date | null;
}

/**
 * Generate a new API key with a unique prefix
 * Format: omni_{32 random chars}
 */
function generateApiKey(): { key: string; prefix: string } {
  const randomBytes = crypto.randomBytes(24).toString('base64url');
  const key = `omni_${randomBytes}`;
  const prefix = key.substring(0, 12); // "omni_" + first 7 chars
  return { key, prefix };
}

/**
 * Create a new API key for a user
 */
export async function createApiKey(
  userId: string,
  groupId: string,
  input: CreateApiKeyInput
): Promise<{ apiKey: ApiKeyPublic; plainTextKey: string }> {
  // Validate scopes
  const invalidScopes = input.scopes.filter(scope => !API_KEY_SCOPES.includes(scope));
  if (invalidScopes.length > 0) {
    throw new Error(`Invalid scopes: ${invalidScopes.join(', ')}`);
  }

  // Generate the key
  const { key, prefix } = generateApiKey();

  // Hash the key for storage
  const keyHash = await hashPassword(key);

  // Calculate expiration date from days
  let expiresAt: Date | null = null;
  if (input.expiresInDays) {
    expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + input.expiresInDays);
  }

  // Create the API key record
  const apiKey = await prisma.apiKey.create({
    data: {
      userId,
      groupId,
      name: input.name,
      keyHash,
      keyPrefix: prefix,
      scopes: input.scopes,
      expiresAt,
      agentType: input.agentType || 'NONE',
      description: input.description,
    },
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      scopes: true,
      agentType: true,
      description: true,
      isActive: true,
      expiresAt: true,
      lastUsedAt: true,
      createdAt: true,
      revokedAt: true,
    },
  });

  return {
    apiKey,
    plainTextKey: key, // Only returned on creation, not stored
  };
}

/**
 * List all API keys for a user
 */
export async function listApiKeys(userId: string, groupId: string): Promise<ApiKeyPublic[]> {
  const keys = await prisma.apiKey.findMany({
    where: {
      userId,
      groupId,
      revokedAt: null, // Only show non-revoked keys
    },
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      scopes: true,
      agentType: true,
      description: true,
      isActive: true,
      expiresAt: true,
      lastUsedAt: true,
      createdAt: true,
      revokedAt: true,
    },
    orderBy: {
      createdAt: 'desc',
    },
  });

  return keys;
}

/**
 * Revoke an API key
 */
export async function revokeApiKey(
  keyId: string,
  userId: string,
  groupId: string
): Promise<void> {
  const key = await prisma.apiKey.findFirst({
    where: {
      id: keyId,
      userId,
      groupId,
    },
  });

  if (!key) {
    throw new Error('API key not found');
  }

  if (key.revokedAt) {
    throw new Error('API key already revoked');
  }

  await prisma.apiKey.update({
    where: { id: keyId },
    data: {
      isActive: false,
      revokedAt: new Date(),
    },
  });
}

/**
 * Revoke every key of this name the user still holds, and say how many. For a key that is about to be minted
 * again: its earlier copies stop working instead of staying valid until they expire.
 */
export async function revokeApiKeysNamed(userId: string, groupId: string, name: string): Promise<number> {
  const { count } = await prisma.apiKey.updateMany({
    where: { userId, groupId, name, revokedAt: null },
    data: { isActive: false, revokedAt: new Date() },
  });
  return count;
}

/**
 * Validate an API key and return the associated user/group
 * Used by the API key authentication middleware
 */
export async function validateApiKey(
  apiKey: string
): Promise<{ id: string; userId: string; groupId: string; scopes: string[] } | null> {
  // Extract prefix for lookup
  const prefix = apiKey.substring(0, 12);

  // Find keys with matching prefix
  const keys = await prisma.apiKey.findMany({
    where: {
      keyPrefix: prefix,
      isActive: true,
      revokedAt: null,
    },
    select: {
      id: true,
      keyHash: true,
      userId: true,
      groupId: true,
      scopes: true,
      expiresAt: true,
      user: { select: { role: true } },
    },
  });

  if (keys.length === 0) {
    return null;
  }

  // Check each key (should typically only be one)
  for (const key of keys) {
    // Check if expired
    if (key.expiresAt && key.expiresAt < new Date()) {
      continue;
    }

    // Verify the key hash
    const isValid = await comparePassword(apiKey, key.keyHash);
    if (isValid) {
      // A key never exceeds its owner's CURRENT role (keys minted before the grant check, demoted owners).
      const beyond = scopesBeyondOwnerRole(key.scopes, key.user.role);
      if (beyond.length > 0) {
        console.warn(`[api-key] refused ${prefix}…: scopes ${beyond.join(', ')} exceed its owner's role ${key.user.role}`);
        return null;
      }

      // Update last used timestamp (fire and forget)
      prisma.apiKey
        .update({
          where: { id: key.id },
          data: { lastUsedAt: new Date() },
        })
        .catch(() => {
          // Ignore errors updating last used
        });

      return {
        id: key.id,
        userId: key.userId,
        groupId: key.groupId,
        scopes: key.scopes,
      };
    }
  }

  return null;
}

/**
 * Get a specific API key by ID
 */
export async function getApiKey(
  keyId: string,
  userId: string,
  groupId: string
): Promise<ApiKeyPublic | null> {
  const key = await prisma.apiKey.findFirst({
    where: {
      id: keyId,
      userId,
      groupId,
    },
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      scopes: true,
      agentType: true,
      description: true,
      isActive: true,
      expiresAt: true,
      lastUsedAt: true,
      createdAt: true,
      revokedAt: true,
    },
  });

  return key;
}

/**
 * Update API key (name and scopes only)
 */
export async function updateApiKey(
  keyId: string,
  userId: string,
  groupId: string,
  input: { name?: string; scopes?: ApiKeyScope[]; agentType?: ApiKeyAgentType; description?: string }
): Promise<ApiKeyPublic> {
  const key = await prisma.apiKey.findFirst({
    where: {
      id: keyId,
      userId,
      groupId,
      revokedAt: null,
    },
  });

  if (!key) {
    throw new Error('API key not found');
  }

  // Validate scopes if provided
  if (input.scopes) {
    const invalidScopes = input.scopes.filter(scope => !API_KEY_SCOPES.includes(scope));
    if (invalidScopes.length > 0) {
      throw new Error(`Invalid scopes: ${invalidScopes.join(', ')}`);
    }
  }

  const updated = await prisma.apiKey.update({
    where: { id: keyId },
    data: {
      name: input.name,
      scopes: input.scopes,
      agentType: input.agentType,
      description: input.description,
    },
    select: {
      id: true,
      name: true,
      keyPrefix: true,
      scopes: true,
      agentType: true,
      description: true,
      isActive: true,
      expiresAt: true,
      lastUsedAt: true,
      createdAt: true,
      revokedAt: true,
    },
  });

  return updated;
}

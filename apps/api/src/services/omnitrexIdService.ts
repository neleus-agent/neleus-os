/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Record ID (omnitrexId) Generator Service
 *
 * Generates globally unique, human-readable IDs for all domain entities.
 * Format: {TENANT_TOKEN}-{ENTITY_PREFIX}-{SEQUENCE} (5-4-7)
 * Example: <TENANT>-
 *
 * Key features:
 * - TENANT_TOKEN: Group.omnitrexIdPrefix — a 5-char opaque Crockford-base32 token.
 *   - Opaque (defense-in-depth): does NOT leak the human group `code`, not guessable.
 *   - Globally unique across all groups; minted at group creation, immutable.
 * - ENTITY_PREFIX: Exactly 4 uppercase letters
 * - SEQUENCE: Exactly 7 digits (supports up to 9,999,999 per entity type per group)
 *   - Never reused (even after deletion)
 *   - Atomic increment prevents race conditions
 *
 * Security note: the omnitrexId is a human LABEL, never an access-control boundary. Tenant
 * isolation is enforced by authorization (groupId scope), not by the ID's shape.
 */

import { randomInt } from 'crypto';

import { prisma } from '../lib/prisma';

// Crockford base32 alphabet, excluding I/L/O/U to avoid visual ambiguity.
export const TOKEN_ALPHABET = ['0123456789', 'ABCDEFGHJKMNPQRSTVWXYZ'].join('');
export const TOKEN_LENGTH = 5;

/** Generates one crypto-random Crockford-base32 token (no DB). */
export function generateTokenString(): string {
  let token = '';
  for (let i = 0; i < TOKEN_LENGTH; i++) {
    token += TOKEN_ALPHABET[randomInt(TOKEN_ALPHABET.length)];
  }
  return token;
}

/**
 * Mints a unique opaque per-tenant prefix (Group.omnitrexIdPrefix).
 * Crypto-random Crockford base32, collision-retried against the @unique constraint.
 * The DB unique index is the real guard; the pre-check just avoids most retries.
 */
export async function mintOmnitrexIdPrefix(): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const token = generateTokenString();
    const clash = await prisma.group.findUnique({
      where: { omnitrexIdPrefix: token },
      select: { id: true },
    });
    if (!clash) return token;
  }
  throw new Error('Failed to mint a unique omnitrexIdPrefix after 10 attempts');
}

// Entity type prefixes (4 chars each): the core's, plus any an installed extension registers.
const CORE_ENTITY_PREFIXES = {
  REGION: 'REGN',
  ENTITY: 'ENTY',
  DIVISION: 'DVSN',
  DEPARTMENT: 'DEPT',
  TEAM: 'TEAM',
  PROCESS: 'PROC',
  ROPA: 'ROPA',
  ASSET: 'ASST',
  VENDOR: 'VNDR',
  POLICY_CATEGORY: 'PCAT',
  POLICY: 'PLCY',
  RISK: 'RISK',
  CONTROL: 'CTRL',
  INCIDENT: 'INCD',
  INTERNAL_AUDIT: 'IAUD',
  EXTERNAL_AUDIT: 'EAUD',
  AUDIT_FINDING: 'AFND',
  PORTFOLIO: 'PTFO',
  PROGRAM: 'PRGM',
  PROJECT: 'PROJ',
} as const;

export type EntityType = keyof typeof CORE_ENTITY_PREFIXES | (string & {});
export const ENTITY_PREFIXES: Record<string, string> = { ...CORE_ENTITY_PREFIXES };

/** Register an extension's entity type and its 4-letter prefix, from its register(). Registering the same
 *  pair again is a no-op; a type with another prefix, or a prefix another type holds, throws. */
export function registerEntityPrefix(entityType: string, prefix: string): void {
  if (!/^[A-Z]{4}$/.test(prefix)) throw new Error(`entity prefix "${prefix}" must be exactly 4 uppercase letters`);
  const have = ENTITY_PREFIXES[entityType];
  if (have === prefix) return;
  if (have) throw new Error(`entity type ${entityType} already has the prefix ${have}`);
  const holder = Object.keys(ENTITY_PREFIXES).find((t) => ENTITY_PREFIXES[t] === prefix);
  if (holder) throw new Error(`entity prefix ${prefix} is already used by ${holder}`);
  ENTITY_PREFIXES[entityType] = prefix;
}

function prefixFor(entityType: EntityType): string {
  const prefix = ENTITY_PREFIXES[entityType];
  if (!prefix) throw new Error(`unknown entity type ${entityType}: no prefix is registered for it`);
  return prefix;
}

/**
 * Validates a group code meets requirements:
 * - EXACTLY 5 characters
 * - First 3 characters: letters only (A-Z)
 * - Last 2 characters: alphanumeric (A-Z or 0-9)
 * - Assigned by the platform only
 */
export function validateGroupCode(code: string): { valid: boolean; error?: string } {
  if (!code) {
    return { valid: false, error: 'Group code is required' };
  }

  if (code.length !== 5) {
    return { valid: false, error: 'Group code must be exactly 5 characters' };
  }

  if (!/^[A-Z]{3}[A-Z0-9]{2}$/.test(code)) {
    return { valid: false, error: 'Group code must be 3 uppercase letters followed by 2 alphanumeric characters' };
  }

  return { valid: true };
}

/**
 * Normalizes a group code to uppercase (first 3 letters, last 2 alphanumeric)
 */
export function normalizeGroupCode(code: string): string {
  const upper = code.toUpperCase();
  // First 3 chars: letters only; last 2 chars: alphanumeric
  const first3 = upper.slice(0, 3).replace(/[^A-Z]/g, '');
  const last2 = upper.slice(3, 5).replace(/[^A-Z0-9]/g, '');
  return first3 + last2;
}

/**
 * Generates the next record id (omnitrexId) for a given group and entity type.
 * Uses atomic increment to prevent race conditions.
 *
 * @param groupId - The group's database ID (cuid)
 * @param entityType - The type of entity (REGION, ENTITY, PROCESS, etc.)
 * @returns The generated record id (omnitrexId)
 */
export async function generateOmnitrexId(
  groupId: string,
  entityType: EntityType
): Promise<string> {
  const prefix = prefixFor(entityType);

  // Get the tenant token (opaque omnitrexId prefix)
  const group = await prisma.group.findUnique({
    where: { id: groupId },
    select: { omnitrexIdPrefix: true },
  });

  if (!group) {
    throw new Error(`Group not found: ${groupId}`);
  }
  if (!group.omnitrexIdPrefix) {
    throw new Error(`Group ${groupId} has no omnitrexIdPrefix — run the prefix backfill before generating IDs`);
  }

  // Atomically increment the sequence counter using upsert
  const counter = await prisma.sequenceCounter.upsert({
    where: {
      groupId_entityType: {
        groupId,
        entityType: prefix,
      },
    },
    create: {
      groupId,
      entityType: prefix,
      lastValue: 1,
    },
    update: {
      lastValue: {
        increment: 1,
      },
    },
  });

  // Format the sequence with 7 digits
  const sequence = counter.lastValue.toString().padStart(7, '0');

  // Return formatted record id (omnitrexId)
  return `${group.omnitrexIdPrefix}-${prefix}-${sequence}`;
}

/**
 * Generates record ids (omnitrexId) for multiple entities in a batch.
 * More efficient than calling generateOmnitrexId multiple times.
 *
 * @param groupId - The group's database ID
 * @param entityType - The type of entity
 * @param count - Number of IDs to generate
 * @returns Array of generated record ids (omnitrexId)
 */
export async function generateOmnitrexIdBatch(
  groupId: string,
  entityType: EntityType,
  count: number
): Promise<string[]> {
  if (count <= 0) return [];

  const prefix = prefixFor(entityType);

  // Get the tenant token (opaque omnitrexId prefix)
  const group = await prisma.group.findUnique({
    where: { id: groupId },
    select: { omnitrexIdPrefix: true },
  });

  if (!group) {
    throw new Error(`Group not found: ${groupId}`);
  }
  if (!group.omnitrexIdPrefix) {
    throw new Error(`Group ${groupId} has no omnitrexIdPrefix — run the prefix backfill before generating IDs`);
  }

  // Get current counter value
  const existingCounter = await prisma.sequenceCounter.findUnique({
    where: {
      groupId_entityType: {
        groupId,
        entityType: prefix,
      },
    },
  });

  const startValue = (existingCounter?.lastValue ?? 0) + 1;

  // Update counter to new value (atomic increment by count)
  await prisma.sequenceCounter.upsert({
    where: {
      groupId_entityType: {
        groupId,
        entityType: prefix,
      },
    },
    create: {
      groupId,
      entityType: prefix,
      lastValue: count,
    },
    update: {
      lastValue: {
        increment: count,
      },
    },
  });

  // Generate IDs
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const sequence = (startValue + i).toString().padStart(7, '0');
    ids.push(`${group.omnitrexIdPrefix}-${prefix}-${sequence}`);
  }

  return ids;
}

/**
 * Parses a record id (omnitrexId) into its components.
 *
 * @param omnitrexId - The full record id
 * @returns Parsed components or null if invalid
 */
export function parseOmnitrexId(omnitrexId: string): {
  tenantToken: string;
  entityPrefix: string;
  sequence: number;
} | null {
  // Tenant token: exactly 5 Crockford-base32 chars (excludes I/L/O/U)
  // Entity prefix: exactly 4 uppercase letters
  // Sequence: exactly 7 digits
  const match = omnitrexId.match(/^([0-9A-HJ-NP-TV-Z]{5})-([A-Z]{4})-(\d{7})$/);
  if (!match) return null;

  return {
    tenantToken: match[1],
    entityPrefix: match[2],
    sequence: parseInt(match[3], 10),
  };
}

/**
 * Gets the entity type from a prefix.
 *
 * @param prefix - The 4-char entity prefix
 * @returns The entity type or undefined if not found
 */
export function getEntityTypeFromPrefix(prefix: string): EntityType | undefined {
  const entries = Object.entries(ENTITY_PREFIXES);
  const found = entries.find(([_, p]) => p === prefix);
  return found ? (found[0] as EntityType) : undefined;
}

export const omnitrexIdService = {
  validateGroupCode,
  normalizeGroupCode,
  mintOmnitrexIdPrefix,
  generateOmnitrexId,
  generateOmnitrexIdBatch,
  parseOmnitrexId,
  getEntityTypeFromPrefix,
  ENTITY_PREFIXES,
  registerEntityPrefix,
};

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { JWT_SECRET_PLACEHOLDER, tooFewDistinctChars } from '../utils/jwt';

/**
 * The boot refusals for the two keys that are not JWT secrets. Each function names the variable and the
 * reason only, never the value. Empty = fit. `npm run setup` writes both keys; these catch the manual path
 * (a copied .env.example, a hand-typed value) before the API serves a request.
 */

/** Shortest audit-chain key the API boots with. `npm run setup` writes 64 characters (48 random bytes, base64). */
export const AUDIT_CHAIN_KEY_MIN_LENGTH = 32;

/**
 * AUDIT_CHAIN_KEY signs the audit hash chain, the root of tamper evidence. Refused when missing, a known
 * placeholder, shorter than AUDIT_CHAIN_KEY_MIN_LENGTH, or equal to either JWT secret (a JWT-secret holder
 * could then forge audit rows).
 */
export function auditChainKeyProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const value = (env.AUDIT_CHAIN_KEY ?? '').trim();
  if (!value) return ['AUDIT_CHAIN_KEY is not set'];
  const problems: string[] = [];
  if (JWT_SECRET_PLACEHOLDER.test(value)) problems.push('AUDIT_CHAIN_KEY is a placeholder, not a generated key');
  else if (value.length < AUDIT_CHAIN_KEY_MIN_LENGTH) problems.push(`AUDIT_CHAIN_KEY is shorter than ${AUDIT_CHAIN_KEY_MIN_LENGTH} characters`);
  else if (tooFewDistinctChars(value)) problems.push('AUDIT_CHAIN_KEY is a low-entropy pattern (too few distinct characters), not a generated key');
  for (const name of ['JWT_SECRET', 'JWT_REFRESH_SECRET']) {
    if (value === (env[name] ?? '').trim()) problems.push(`AUDIT_CHAIN_KEY is the same value as ${name}`);
  }
  return problems;
}

/** A random 32-byte key falls under this many distinct bytes with negligible probability. */
export const MASTER_KEY_MIN_DISTINCT_BYTES = 12;

/**
 * MASTER_ENCRYPTION_KEY encrypts evidence files and working docs. It must be 64 hex characters (32 bytes):
 * any other value switches encryption off (isEncryptionEnabled() is false), so a copied placeholder
 * would leave every file in plain text. Refused when missing, not 64 hex or a low-entropy pattern, in every NODE_ENV.
 */
export function masterKeyProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const value = (env.MASTER_ENCRYPTION_KEY ?? '').trim();
  if (!value) return ['MASTER_ENCRYPTION_KEY is not set (evidence files and working docs would not be encrypted)'];
  if (!/^[0-9a-fA-F]{64}$/.test(value)) return ['MASTER_ENCRYPTION_KEY is not 64 hex characters (32 bytes)'];
  // A generated 32-byte key has ~30 distinct byte values; under MASTER_KEY_MIN_DISTINCT_BYTES means a
  // hand-typed pattern (all zeros, one repeated byte, 'deadbeef' x 8), which is guessable, not a key.
  if (new Set(Buffer.from(value, 'hex')).size < MASTER_KEY_MIN_DISTINCT_BYTES) {
    return ['MASTER_ENCRYPTION_KEY is a low-entropy pattern (too few distinct bytes); generate one with: openssl rand -hex 32'];
  }
  return [];
}

/** The DATABASE_URL password .env.example ships. `npm run setup` always writes a generated one. */
export const DATABASE_PASSWORD_PLACEHOLDER = 'password';

/**
 * DATABASE_URL still carrying the .env.example placeholder password means a copied example file is serving
 * against a database anyone who read the example can log in to. Refused; names the variable, never the value.
 */
export function databasePasswordProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const url = (env.DATABASE_URL ?? '').trim();
  if (!url) return [];
  let password: string;
  try { password = decodeURIComponent(new URL(url).password); } catch { return []; }
  return password === DATABASE_PASSWORD_PLACEHOLDER
    ? ['DATABASE_URL carries the .env.example placeholder password; run npm run setup or set a generated one']
    : [];
}

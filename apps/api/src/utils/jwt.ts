/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';
import { CONFIG } from '../config/constants';
import type { Role } from '../config/constants';

// Token payload types
export interface AccessTokenPayload {
  userId: string;
  email: string;
  role: Role;
  isPlatformStaff: boolean;
  groupId: string | null;
  orgUnitScopeNodeId: string | null;
  type: 'access';
  /** Token id: stamped on every authority audit row so an act can be traced to the
   *  exact session that performed it. Absent on tokens minted before the field existed. */
  jti?: string;
}

export interface RefreshTokenPayload {
  userId: string;
  tokenId: string;
  type: 'refresh';
}

/** Shortest signing secret the API boots with. `npm run setup` writes 64 characters (48 random bytes, base64). */
export const JWT_SECRET_MIN_LENGTH = 32;
/** Text that marks a value copied from an example file instead of generated. */
export const JWT_SECRET_PLACEHOLDER = /change[-_ ]?me|replace[-_ ]?me|placeholder|your[-_ ]?secret|example|dummy|insecure|^(secret|password|jwt[-_]?secret|test|default)$/i;

/**
 * A generated secret of the minimum length has more distinct characters than this with overwhelming
 * probability (hex has 16 symbols, base64 has 64). Fewer means a hand-typed pattern (one repeated
 * character, a short word repeated), which is guessable however long it is.
 */
export const SECRET_MIN_DISTINCT_CHARS = 8;
export const tooFewDistinctChars = (value: string): boolean => new Set(value).size < SECRET_MIN_DISTINCT_CHARS;

/** The one signing algorithm: tokens are signed with it and verify accepts nothing else. */
export const JWT_ALGORITHM = 'HS256' as const;

/**
 * The reasons the two JWT signing secrets are unfit to boot with: missing, a known placeholder, shorter
 * than JWT_SECRET_MIN_LENGTH, a low-entropy pattern, or the two equal (one secret would then sign both access and refresh tokens).
 * Names the variable and the reason only, never the value. Empty = fit.
 */
export function jwtSecretProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = [];
  for (const name of ['JWT_SECRET', 'JWT_REFRESH_SECRET']) {
    const value = (env[name] ?? '').trim();
    if (!value) problems.push(`${name} is not set`);
    else if (JWT_SECRET_PLACEHOLDER.test(value)) problems.push(`${name} is a placeholder, not a generated secret`);
    else if (value.length < JWT_SECRET_MIN_LENGTH) problems.push(`${name} is shorter than ${JWT_SECRET_MIN_LENGTH} characters`);
    else if (tooFewDistinctChars(value)) problems.push(`${name} is a low-entropy pattern (too few distinct characters), not a generated secret`);
  }
  const access = (env.JWT_SECRET ?? '').trim();
  if (access && access === (env.JWT_REFRESH_SECRET ?? '').trim()) problems.push('JWT_SECRET and JWT_REFRESH_SECRET are the same value');
  return problems;
}

/**
 * Generate an access token
 */
export function generateAccessToken(payload: Omit<AccessTokenPayload, 'type'>): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not defined');
  }

  return jwt.sign(
    { ...payload, type: 'access' },
    secret,
    { algorithm: JWT_ALGORITHM, expiresIn: CONFIG.ACCESS_TOKEN_EXPIRY, jwtid: randomUUID() }
  );
}

/**
 * Generate a refresh token
 */
export function generateRefreshToken(userId: string, tokenId: string): string {
  const secret = process.env.JWT_REFRESH_SECRET;
  if (!secret) {
    throw new Error('JWT_REFRESH_SECRET is not defined');
  }

  return jwt.sign(
    { userId, tokenId, type: 'refresh' },
    secret,
    { algorithm: JWT_ALGORITHM, expiresIn: CONFIG.REFRESH_TOKEN_EXPIRY }
  );
}

/**
 * Verify an access token
 */
export function verifyAccessToken(token: string): AccessTokenPayload {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not defined');
  }

  const payload = jwt.verify(token, secret, { algorithms: [JWT_ALGORITHM] }) as AccessTokenPayload;

  if (payload.type !== 'access') {
    throw new Error('Invalid token type');
  }

  return payload;
}

/**
 * Verify a refresh token
 */
export function verifyRefreshToken(token: string): RefreshTokenPayload {
  const secret = process.env.JWT_REFRESH_SECRET;
  if (!secret) {
    throw new Error('JWT_REFRESH_SECRET is not defined');
  }

  const payload = jwt.verify(token, secret, { algorithms: [JWT_ALGORITHM] }) as RefreshTokenPayload;

  if (payload.type !== 'refresh') {
    throw new Error('Invalid token type');
  }

  return payload;
}

/**
 * Decode a token without verification (for debugging)
 */
export function decodeToken(token: string): unknown {
  return jwt.decode(token);
}

/**
 * Calculate expiry date for refresh token storage
 */
export function getRefreshTokenExpiry(): Date {
  const match = CONFIG.REFRESH_TOKEN_EXPIRY.match(/^(\d+)([dhms])$/);
  if (!match) {
    // Default to 7 days
    return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  }

  const value = parseInt(match[1], 10);
  const unit = match[2];

  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };

  return new Date(Date.now() + value * multipliers[unit]);
}

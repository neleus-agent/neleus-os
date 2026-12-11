/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { createHash } from 'node:crypto';
import type { Request } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { CONFIG } from '../config/constants';
import { verifyAccessToken } from '../utils/jwt';

// Who a request is counted against. The desktop app, the brain and every connector all reach this API from the
// same loopback address, so counting by address alone puts every member and every agent turn in one bucket.
// A caller the API can vouch for gets a bucket of its own: a machine key it has already accepted, or a member
// with a valid access token. Everything else (no credential, a forged token, a key it never accepted) is still
// counted by address, so guessing credentials buys no extra room. The limiters run before authentication, so a
// key counts as known only after the key middleware accepted it once in this process (rememberApiKey); it is
// held as a digest, never as the key.
// A key is remembered for REMEMBER_KEY_MS after the middleware last accepted it, and forgotten at once when the
// middleware refuses it (revoked, expired). So a key that stops working stops having a bucket of its own, and the
// memory holds only the keys in use: entries past their time are dropped as new ones come in.
export const REMEMBER_KEY_MS = 15 * 60 * 1000;
const acceptedKeys = new Map<string, { keyId: string; until: number }>();
let nextPruneAt = 0;
const keyDigest = (rawKey: string) => createHash('sha256').update(rawKey).digest('hex');
export function rememberApiKey(rawKey: string, keyId: string, now = Date.now()): void {
  acceptedKeys.set(keyDigest(rawKey), { keyId, until: now + REMEMBER_KEY_MS });
  if (now < nextPruneAt) return;
  nextPruneAt = now + REMEMBER_KEY_MS;
  for (const [digest, entry] of acceptedKeys) if (entry.until <= now) acceptedKeys.delete(digest);
}
export function forgetApiKey(rawKey: string): void {
  acceptedKeys.delete(keyDigest(rawKey));
}
/** How many keys are remembered now (for the tests of the pruning). */
export const rememberedKeyCount = (): number => acceptedKeys.size;
export function callerKey(req: Request, now = Date.now()): string {
  const auth = req.headers.authorization;
  const rawKey = (req.headers['x-api-key'] as string | undefined) || (auth?.startsWith('ApiKey ') ? auth.slice(7) : undefined);
  const known = rawKey ? acceptedKeys.get(keyDigest(rawKey)) : undefined;
  if (known && known.until > now) return `key:${known.keyId}`;
  if (auth?.startsWith('Bearer ')) {
    try { return `user:${verifyAccessToken(auth.slice(7)).userId}`; } catch { /* not a valid token: counted by address */ }
  }
  // ipKeyGenerator normalizes IPv6 so the /64 prefix is keyed, not a single address a caller can rotate.
  return `ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
}

/**
 * Rate limiter for login attempts
 */
export const loginLimiter = rateLimit({
  windowMs: CONFIG.RATE_LIMIT_LOGIN_WINDOW_MS,
  max: CONFIG.RATE_LIMIT_LOGIN_ATTEMPTS,
  message: {
    success: false,
    error: 'Too many login attempts. Please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
});

/**
 * Passkey sign-in options. Unlike loginLimiter this counts every
 * request: options always succeeds, so skipSuccessfulRequests would never throttle it.
 * A real sign-in needs one call; 20 a minute per IP is ample.
 */
export const passkeyOptionsLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  message: {
    success: false,
    error: 'Too many passkey requests. Please try again shortly.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Rate limiter for registration attempts
 */
export const registerLimiter = rateLimit({
  windowMs: CONFIG.RATE_LIMIT_REGISTER_WINDOW_MS,
  max: CONFIG.RATE_LIMIT_REGISTER_ATTEMPTS,
  message: {
    success: false,
    error: 'Too many registration attempts. Please try again later.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * General API rate limiter
 */
export const apiLimiter = rateLimit({
  windowMs: CONFIG.RATE_LIMIT_API_WINDOW_MS,
  max: CONFIG.RATE_LIMIT_API_REQUESTS,
  message: {
    success: false,
    error: 'Too many requests. Please slow down.',
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => callerKey(req),
  skip: (req) => {
    // Skip rate limiting for health checks (the limiter is mounted under /api, so the full path is baseUrl + path)
    return req.baseUrl + req.path === '/api/health';
  },
});

/**
 * Strict rate limiter for sensitive operations (password reset, etc.)
 */
export const strictLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 3,
  message: {
    success: false,
    error: 'Too many attempts. Please try again in an hour.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Per-caller rate limiter: 60 requests per minute for each accepted machine key and each signed-in member
 * (callerKey); everything else shares the bucket of its address.
 */
export const apiKeyLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60, // 60 requests per minute per caller
  message: {
    success: false,
    error: 'Too many requests: the limit is 60 a minute for each signed-in member and each API key. Try again in a minute.',
  },
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => callerKey(req),
  skip: (req) => {
    // Skip for health checks (the limiter is mounted under /api, so the full path is baseUrl + path)
    return req.baseUrl + req.path === '/api/health';
  },
});

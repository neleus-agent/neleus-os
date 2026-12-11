/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Extra CORS origins. The core allows its own front end and the configured extra origins; an installed
 * extension that serves browsers on other sites registers a provider here. Answers are cached for five
 * minutes, and a provider that fails allows nothing.
 */
export type CorsOriginProvider = () => Promise<string[]>;

const providers: CorsOriginProvider[] = [];
const CACHE_TTL_MS = 5 * 60 * 1000;
let cache: string[] = [];
let cachedAt = 0;

/**
 * The origins the configuration allows: a caller that sends no Origin (the desktop app's own process, curl),
 * FRONTEND_URL when one is set, and CORS_ALLOWED_ORIGINS. There is no default front end: with neither set, no
 * browser origin is allowed here.
 */
export function configuredCorsOrigin(origin: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!origin) return true;
  if (env.FRONTEND_URL && origin === env.FRONTEND_URL) return true;
  return (env.CORS_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean).includes(origin);
}

export function registerCorsOrigins(provider: CorsOriginProvider): void {
  providers.push(provider);
  cachedAt = 0;
}

/** True when a registered provider vouches for the origin. With no provider it is always false. */
export async function allowedCorsOrigin(origin: string): Promise<boolean> {
  if (!providers.length) return false;
  if (Date.now() - cachedAt > CACHE_TTL_MS) {
    const lists = await Promise.all(providers.map((p) => p().catch(() => [] as string[])));
    cache = lists.flat();
    cachedAt = Date.now();
  }
  return cache.includes(origin);
}

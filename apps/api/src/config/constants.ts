/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Platform constants.
 *
 * APP_NAME is the single source of truth for the product name the running API shows.
 */
// Load .env before the FEATURES flags below read process.env — server.ts imports this module
// *before* it calls dotenv.config(), so without this side-effect import an env-only flag (e.g.
// OMNIVAULT_DOMAIN_PRINCIPALS set only in apps/api/.env) would evaluate to false at load. Idempotent;
// respects real env vars in production (matches the pgAdapter.ts pattern).
import 'dotenv/config';

export const APP_NAME = 'Neleus';

/**
 * Feature flags (env-driven, evaluated once at load).
 *
 * OMNIVAULT_TWO_LOCK — gates the OmniVault two-lock authorization gate. ON by default
 * (the product ships with the two-lock on): `PermissionService.can()` enforces role =
 * MIN(human, agent) with the deny-by-default intersection. Only an explicit `OMNIVAULT_TWO_LOCK=false`
 * turns it off, which falls back to the legacy single-lock path. Any other value refuses boot
 * (assertFeatureFlagValues below), so a typo can never pick a posture silently.
 */
export const FEATURES = {
  OMNIVAULT_TWO_LOCK: process.env.OMNIVAULT_TWO_LOCK !== 'false',
  // OMNIVAULT_RESOLVE_VIA_NODES — gate connector resolution through the governed VNDR
  // node. When OFF (default), `/suppliers/resolve` behaves exactly as today (registry is authoritative;
  // byte-identical). When ON, the resolve additionally requires an active governed VNDR node for the
  // supplier (sourceSystem='omnivault-registry') and DENIES if that node is archived/soft-deleted — so
  // disabling the node disables the connector. The key material + decryption stay in the proven
  // SupplierAccount path (no re-encryption); a supplier with no governed VNDR node FALLS BACK to the
  // registry, so it never breaks. Flip with `OMNIVAULT_RESOLVE_VIA_NODES=true`.
  OMNIVAULT_RESOLVE_VIA_NODES: process.env.OMNIVAULT_RESOLVE_VIA_NODES === 'true',
  // OMNIVAULT_DOMAIN_PRINCIPALS — gate the domain-seat READ-PATH BEHAVIOUR in
  // PermissionService: (a) the domain-owner fallback (a node with a null headId inherits the domain's
  // DomainPrincipal.humanOwnerId as its accountable human) and (b) the seat⇒VIEWER resolver-union (holding
  // a domain seat implies VIEWER at check time, no grant rows written; a seat gives read, never write). ON by
  // default; only an explicit `OMNIVAULT_DOMAIN_PRINCIPALS=false` turns it off.
  OMNIVAULT_DOMAIN_PRINCIPALS: process.env.OMNIVAULT_DOMAIN_PRINCIPALS !== 'false',
  // OMNIVAULT_MAIN_AGENT_MIRROR — the main agent's Lock B becomes its human's role,
  // computed in can(), its grant rows ignored. OFF (default): the main agent is judged on its own
  // rows. Turn it on only where every delegated sub-turn carries the subagent's own identity: a sub-turn
  // that reads under the main agent's name would inherit the mirror. Turn on with `OMNIVAULT_MAIN_AGENT_MIRROR=true`; the main agent's own grant rows are then ignored.
  OMNIVAULT_MAIN_AGENT_MIRROR: process.env.OMNIVAULT_MAIN_AGENT_MIRROR === 'true',
} as const;

/**
 * The two default-ON flags accept exactly 'true', 'false' or unset. Anything else ('1', 'on',
 * 'False') is refused at boot rather than read: under `!== 'false'` a typo would silently mean ON, and
 * under `=== 'true'` it would silently mean OFF. Empty counts as unset (a bare `KEY=` line in .env).
 * Returns the problems; server.ts exits on any.
 */
export const STRICT_BOOLEAN_FLAGS = ['OMNIVAULT_TWO_LOCK', 'OMNIVAULT_DOMAIN_PRINCIPALS'] as const;
export function assertFeatureFlagValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = [];
  for (const flag of STRICT_BOOLEAN_FLAGS) {
    const v = env[flag];
    if (v !== undefined && v !== '' && v !== 'true' && v !== 'false') {
      problems.push(`${flag}=${JSON.stringify(v)} is not 'true', 'false' or unset`);
    }
  }
  return problems;
}

/**
 * Platform configuration constants
 */
export const CONFIG = {
  // JWT Configuration
  ACCESS_TOKEN_EXPIRY: '1h',
  REFRESH_TOKEN_EXPIRY: '30d',
  PASSWORD_HASH_ROUNDS: 12,

  // Rate Limiting
  RATE_LIMIT_LOGIN_ATTEMPTS: 5, // Strict limit for production security
  RATE_LIMIT_LOGIN_WINDOW_MS: 15 * 60 * 1000, // 15 minutes
  RATE_LIMIT_REGISTER_ATTEMPTS: 3,
  RATE_LIMIT_REGISTER_WINDOW_MS: 60 * 60 * 1000, // 1 hour
  RATE_LIMIT_API_REQUESTS: 100,
  RATE_LIMIT_API_WINDOW_MS: 60 * 1000, // 1 minute

  // Pagination
  DEFAULT_PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,

  // Server
  DEFAULT_PORT: 3001,
} as const;

/**
 * User roles in the system
 *
 * All users belong to a group (client company):
 * - ADMIN: Full access within their group
 * - EDITOR: Can create/edit data within their scope
 * - VIEWER: Read-only access within their scope
 */
export const ROLES = {
  ADMIN: 'ADMIN',
  EDITOR: 'EDITOR',
  VIEWER: 'VIEWER',
} as const;

export type Role = typeof ROLES[keyof typeof ROLES];

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The API-key scope gate: ONE default-deny table, keyed by mount and method, checked at the point every
 * API-key request passes (authenticateApiKey). Checking scopes only inside each router would let a
 * read-only key write through any router that left the check out, so the check lives here instead: a
 * mount that declares no rule refuses API keys outright, and a declared rule names the scopes each
 * request needs. JWT sessions never reach this gate.
 *
 * A rule answers, for one request: the scopes the key must hold (all of them), `[]` for "any valid key"
 * (declared on purpose, never a default), or null for "this route refuses API keys".
 * The per-router checks (nodes.ts, users.ts, registry.ts) stay as a second layer.
 *
 * An installed extension declares the rules for its own mounts (ApiExtension.apiKeyScopes); the core
 * never names an extension's mount. An extension may not redeclare a core mount.
 */
import type { ApiKeyScope } from '../services/apiKeyService';

export interface ScopeRequest {
  method: string;
  /** The path below the mount, lower-cased, e.g. `/abc/links`. `/` for the mount itself. */
  path: string;
  query: Record<string, unknown>;
}
export type ApiKeyScopeRule = (r: ScopeRequest) => ApiKeyScope[] | null;

const isRead = (method: string) => method === 'GET' || method === 'HEAD';

/** The common shape: one scope list for reads (GET/HEAD), one for everything else; null refuses keys. */
export function readWrite(read: ApiKeyScope[] | null, write: ApiKeyScope[] | null): ApiKeyScopeRule {
  return (r) => (isRead(r.method) ? read : write);
}

/** The node surface: links sub-routes use links:*, audit reads audit:read, the rest nodes:* (as nodes.ts). */
const nodesRule: ApiKeyScopeRule = (r) => {
  const write = !isRead(r.method);
  if (r.path.includes('/links')) return [write ? 'links:write' : 'links:read'];
  if (r.path.includes('/audit')) return write ? null : ['audit:read'];
  return [write ? 'nodes:write' : 'nodes:read'];
};

/** Users: POST /resolve is a read; the audit-log list needs audit:read (users.ts carries the same per route). */
const usersRule: ApiKeyScopeRule = (r) => {
  if (r.method === 'POST' && r.path === '/resolve') return ['users:read'];
  if (isRead(r.method)) return r.path === '/audit-logs' ? ['audit:read'] : ['users:read'];
  return ['users:write'];
};

/** Registry: only the two machine reads accept a key; every other registry route is a human session's. */
const registryRule: ApiKeyScopeRule = (r) => {
  if (!isRead(r.method)) return null;
  if (r.path === '/agents') return ['registry:read'];
  if (r.path === '/suppliers/resolve') return ['providers:resolve'];
  return null;
};

/** The graph returns records AND their links; asking for users as well needs users:read. */
const graphRule: ApiKeyScopeRule = (r) => {
  if (!isRead(r.method)) return null;
  const scopes: ApiKeyScope[] = ['nodes:read', 'links:read'];
  if (String(r.query.includeUsers ?? '').toLowerCase() === 'true') scopes.push('users:read');
  return scopes;
};

/** The core's key-accepting mounts. Every mount not named here (or by an extension) refuses API keys. */
export const CORE_API_KEY_SCOPES: Readonly<Record<string, ApiKeyScopeRule>> = {
  // A key may ask who it is (its owner's profile); nothing else under /auth accepts a key.
  auth: (r) => (isRead(r.method) && r.path === '/me' ? [] : null),
  nodes: nodesRule,
  users: usersRule,
  registry: registryRule,
  graph: graphRule,
  'group-domains': readWrite(['nodes:read'], ['nodes:write']),
  // Executing a proposal writes records and links.
  proposals: readWrite(['nodes:read'], ['nodes:write', 'links:write']),
  // Module configuration and the two-lock grant surface are a human session's; no key consumer reads them.
  modules: () => null,
  omnivault: () => null,
};

const extensionRules = new Map<string, { owner: string; rule: ApiKeyScopeRule }>();

/** Called once per installed extension, before the first request. A clash is a start-up error. */
export function registerApiKeyScopes(owner: string, rules: Record<string, ApiKeyScopeRule> | undefined): void {
  for (const [rawMount, rule] of Object.entries(rules ?? {})) {
    const mount = rawMount.replace(/^\/+|\/+$/g, '').toLowerCase();
    if (!mount || mount.includes('/')) throw new Error(`${owner}: apiKeyScopes mount "${rawMount}" must be one path segment`);
    if (Object.prototype.hasOwnProperty.call(CORE_API_KEY_SCOPES, mount)) throw new Error(`${owner}: apiKeyScopes may not redeclare the core mount /${mount}`);
    const prior = extensionRules.get(mount);
    if (prior) throw new Error(`${owner}: apiKeyScopes mount /${mount} is already declared by ${prior.owner}`);
    extensionRules.set(mount, { owner, rule });
  }
}

/** Test seam only. */
export function resetExtensionApiKeyScopesForTest(): void {
  extensionRules.clear();
}

/** Splits an /api URL into its mount and the lower-cased path below it; null for anything outside /api. */
export function splitApiUrl(originalUrl: string): { mount: string; path: string } | null {
  const p = String(originalUrl || '').split('?')[0].toLowerCase().replace(/\/{2,}/g, '/');
  const m = /^\/api\/([^/]+)(\/.*)?$/.exec(p);
  if (!m) return null;
  const rest = (m[2] ?? '/').replace(/(.)\/+$/, '$1');
  return { mount: m[1], path: rest || '/' };
}

export type ScopeVerdict =
  | { ok: true }
  | { ok: false; reason: 'API_KEY_NOT_ACCEPTED' }
  | { ok: false; reason: 'API_KEY_SCOPE'; missing: ApiKeyScope[] };

/** The decision for one API-key request. Default deny: no rule, or a rule answering null, refuses. */
export function apiKeyScopeVerdict(
  req: { method?: string; originalUrl?: string; url?: string; query?: unknown },
  keyScopes: readonly string[],
): ScopeVerdict {
  const split = splitApiUrl(req.originalUrl ?? req.url ?? '');
  if (!split) return { ok: false, reason: 'API_KEY_NOT_ACCEPTED' };
  const rule = Object.prototype.hasOwnProperty.call(CORE_API_KEY_SCOPES, split.mount)
    ? CORE_API_KEY_SCOPES[split.mount]
    : extensionRules.get(split.mount)?.rule;
  if (!rule) return { ok: false, reason: 'API_KEY_NOT_ACCEPTED' };
  const query = req.query && typeof req.query === 'object' ? (req.query as Record<string, unknown>) : {};
  const required = rule({ method: String(req.method || 'GET').toUpperCase(), path: split.path, query });
  if (required === null) return { ok: false, reason: 'API_KEY_NOT_ACCEPTED' };
  const missing = required.filter((s) => !keyScopes.includes(s));
  return missing.length ? { ok: false, reason: 'API_KEY_SCOPE', missing } : { ok: true };
}

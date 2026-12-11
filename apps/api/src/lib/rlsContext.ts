/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * RLS: the per-request database context, carried by AsyncLocalStorage.
 *
 * WHAT IT CARRIES. The two values the RLS policies read: `app.group_id` = the caller's
 * tenant, `app.domains` = '*' or a comma list of the domain codes the caller may READ. The adapter
 * wrapper in lib/pgAdapter.ts reads the store and sets both transaction-locally (`set_config(..., true)`)
 * on every statement it sends. Nothing session-level is ever set, so nothing survives into the pool.
 *
 * IT DECIDES NOTHING. The domain list is `resolveReadableDomainCodes(req)` — `authorizeDomain`'s answer
 * collected once per request — so the database layer and the app layer read the same decision. The
 * list is resolved LAZILY (on the first statement that needs it) and memoised for the request.
 *
 * MODES (read at call time, so a test can flip them):
 *   RLS_CONTEXT=off  → kill switch: the adapter passes everything through untouched.
 *   RLS_STRICT=1     → a statement naming a protected table with NO context throws (tests).
 *   default          → observe: such a statement is logged once per call site, then runs.
 *
 * ⚠ Anything long-lived first started inside a request keeps that request's store.
 * Crons and workers start at boot, outside any run(); `assertNoRlsContext` pins that at their entry.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync } from 'node:fs';
import { Prisma } from '@prisma/client';
import { extensionNodeRingTables } from '../extensions';

export interface RlsContext {
  groupId: string;
  /** '*' = every domain; '' = none; else a comma list. A function = resolve lazily, memoised. */
  domains: string | (() => Promise<string>);
  /** Where the context came from — logged in observe mode so a wrong-source context is findable. */
  source: string;
}

/**
 * The tables that carry RLS policies. ONE list drives three things: which statements the adapter
 * sends with the context, the observe log, and strict mode. A table that gains a policy (for example
 * NodeWorkingDoc, NodeAttachment, ...) MUST be added here in the same change, or its statements run
 * with no context and see nothing (fail-closed, but broken). A drift test pins this list against
 * pg_policies, and the API refuses to boot when the two disagree.
 *
 * The Node-owned ring is every row that belongs to one Node:
 * the attachments, the custom-field values, and every `Node<Kind>Info` extension table. The extension
 * tables are read from the generated schema rather than listed, so an installation protects exactly
 * the extension tables its schema has, and a new one is protected (or the boot check refuses) the
 * moment it exists.
 */
export const RLS_PROTECTED_TABLES: readonly string[] = [
  'Node', 'NodeSearchDocument', 'NodeLink', 'NodeWorkingDoc',
  'NodeAttachment', 'CustomFieldNodeValue',
  ...Object.keys(Prisma.ModelName).filter((m) => /^Node\w+Info$/.test(m)).sort(),
  // Tables an installed extension adds to the ring (extensionNodeRingTables); none when none is installed.
  ...extensionNodeRingTables().map((t) => t.name),
];

// Also the search SQL functions: `neleus_node_*` read Node inside, and a bare call names no table.
const PROTECTED_SQL = new RegExp(`"(${RLS_PROTECTED_TABLES.join('|')})"|\\bneleus_node_`);

const store = new AsyncLocalStorage<RlsContext>();

export type RlsMode = 'off' | 'observe' | 'strict';

export function rlsMode(): RlsMode {
  if (process.env.RLS_CONTEXT === 'off') return 'off';
  return process.env.RLS_STRICT === '1' ? 'strict' : 'observe';
}

/**
 * Run `fn` inside `ctx`. A thenable result is awaited INSIDE the context: a Prisma call returns a lazy
 * PrismaPromise that sends nothing until `.then` is called, so `withRlsContext(ctx, () => prisma.x.y())`
 * would otherwise run its query wherever it is awaited — outside the context.
 */
export function withRlsContext<T>(ctx: RlsContext, fn: () => T): T {
  return store.run(ctx, () => {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      return (async () => await result)() as T;
    }
    return result;
  });
}

export function currentRlsContext(): RlsContext | undefined {
  return store.getStore();
}

/** Per-tenant work outside a request (crons, the reindex): the tenant, every domain. */
export function tenantRlsContext(groupId: string, source: string): RlsContext {
  return { groupId, domains: '*', source };
}

/** Run `fn` with NO context — for work that must never inherit a request's store. */
export function withoutRlsContext<T>(fn: () => T): T {
  return store.exit(fn);
}

/** Cron / worker entry guard: a per-tenant loop must not start inside some request's context. */
export function assertNoRlsContext(where: string): void {
  const ctx = store.getStore();
  if (ctx) throw new Error(`[rls] ${where} started inside an RLS context (${ctx.source}) — it must start at boot`);
}

/** `resolveReadableDomainCodes` answer → the `app.domains` setting. undefined = unrestricted. */
export function domainsSetting(codes: string[] | undefined): string {
  return codes === undefined ? '*' : codes.join(',');
}

/** Wrap a resolver so it runs at most once per context. */
export function lazyDomains(resolve: () => Promise<string>): () => Promise<string> {
  let p: Promise<string> | undefined;
  return () => (p ??= resolve());
}

/** The concrete settings for a context, resolving a lazy domain list. */
export async function rlsSettings(ctx: RlsContext): Promise<{ groupId: string; domains: string }> {
  const domains = typeof ctx.domains === 'function' ? await ctx.domains() : ctx.domains;
  return { groupId: ctx.groupId, domains };
}

export function namesProtectedTable(sql: string): boolean {
  return PROTECTED_SQL.test(sql);
}

// ── Statement probe (tests only) ───────────────────────────────────────────────────────────────────
// The contract test needs to see which context each statement actually ran under. Without policies the
// database cannot make that visible, so the adapter reports it here. Unset in production.

export type RlsStatementProbe = (event: { sql: string; args: unknown[]; groupId?: string; domains?: string }) => void;

let probe: RlsStatementProbe | undefined;

export function setRlsStatementProbe(fn: RlsStatementProbe | undefined): void {
  probe = fn;
}

export function reportRlsStatement(event: Parameters<RlsStatementProbe>[0]): void {
  probe?.(event);
}

// ── Observe log ────────────────────────────────────────────────────────────────────────────────────
// One line per distinct (statement head, route), so a hot path does not flood the log. The counts are
// exported for the context-less statement inventory and for tests.
//
// WHERE, NOT WHO. A call-site stack is useless here: the adapter runs below Prisma's engine and Prisma
// calls are lazy promises, so no app frame survives to either point. Instead every
// request — authenticated or not — is tagged with its route at entry (`tagRlsRequest`, server.ts), and
// a context-less statement names the route it ran under, or "(outside a request)": a cron, a boot task.

const seen = new Map<string, number>();

// The observe FILE is production evidence, so only the server turns it on: tests and scripts load the
// same apps/api/.env, and their sightings would otherwise land in the sidecar's log.
let observeFile: string | undefined;

export function enableObserveFile(path: string | undefined): void {
  observeFile = path || undefined;
}

const routeStore = new AsyncLocalStorage<string>();

export function tagRlsRequest<T>(route: string, fn: () => T): T {
  return routeStore.run(route, fn);
}

export function currentRlsRoute(): string {
  return routeStore.getStore() ?? '(outside a request)';
}

/** Called by the adapter for a statement sent with no context. Throws in strict mode. */
export function noteContextless(sql: string): void {
  if (!namesProtectedTable(sql)) return;
  const site = routeStore.getStore() ?? '(outside a request)';
  const head = sql.replace(/\s+/g, ' ').slice(0, 120);
  if (rlsMode() === 'strict') {
    throw new Error(`[rls] RLS_STRICT: context-less SQL on a protected table at ${site}: ${head}`);
  }
  const key = `${head}|${site}`;
  const n = (seen.get(key) ?? 0) + 1;
  seen.set(key, n);
  if (n !== 1) return;
  console.warn(`[rls-observe] context-less SQL on a protected table at ${site}: ${head}`);
  // The inventory: the server's RLS_OBSERVE_FILE collects first sightings as JSON lines.
  if (observeFile) {
    try {
      appendFileSync(observeFile, `${JSON.stringify({ at: new Date().toISOString(), site, sql: head })}\n`);
    } catch { /* the console line above is the record */ }
  }
}

export function rlsObserveStats(): Array<{ key: string; count: number }> {
  return [...seen.entries()].map(([key, count]) => ({ key, count }));
}

export function resetRlsObserveStats(): void {
  seen.clear();
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Environment-target guard ("never point local/dev at prod; assert env targets
 * at startup").
 *
 * The risk this closes: a local `.env` silently carrying the PRODUCTION
 * `DATABASE_URL`, so a development process would write to production. The guard
 * is a symmetric, secret-free assertion: each deployment declares the database
 * host it expects (`EXPECTED_DB_HOST`); if the live `DATABASE_URL` resolves to a
 * different host, the process refuses to boot. The expected host is an endpoint
 * identifier, not a credential — safe to keep in a local `.env`/deploy config.
 *
 * Degrades gracefully: with no `EXPECTED_DB_HOST` set the guard cannot assert and
 * only logs a one-line warning, so it never blocks a fresh checkout. An explicit
 * `ALLOW_DB_HOST_MISMATCH=1` escape hatch (logged loudly) covers the rare
 * intentional cross-target run (e.g. an attended one-off maintenance job).
 */
import { extensionNodeRingTables } from '../extensions';

export interface EnvTargetCheck {
  appEnv: string;
  /** Host parsed from DATABASE_URL (null if unparseable/unset). */
  host: string | null;
  /** Declared expected host (null if not configured). */
  expectedHost: string | null;
  /** True when expectedHost is set and differs from host. */
  mismatch: boolean;
  /** True when a mismatch is explicitly allowed via ALLOW_DB_HOST_MISMATCH. */
  overridden: boolean;
}

type EnvLike = Record<string, string | undefined>;

/** Extract the hostname from a Postgres connection string, tolerating bad input. */
export function parseDbHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    // The pg/Neon URL is a standard URL; URL() handles user:pass@host:port/db.
    return new URL(url).hostname || null;
  } catch {
    // Fallback for non-URL-parseable strings: pull host between '@' and ':' or '/'.
    const m = url.match(/@([^:/?]+)/);
    return m ? m[1] : null;
  }
}

/** Pure check — no logging, no throwing. Used directly by tests. */
export function checkDatabaseTarget(env: EnvLike): EnvTargetCheck {
  const appEnv = env.APP_ENV || env.NODE_ENV || 'development';
  const host = parseDbHost(env.DATABASE_URL);
  const expectedHost = env.EXPECTED_DB_HOST?.trim() || null;
  const mismatch = expectedHost !== null && host !== null && host !== expectedHost;
  const overridden = env.ALLOW_DB_HOST_MISMATCH === '1';
  return { appEnv, host, expectedHost, mismatch, overridden };
}

export interface MigrationParityCheck {
  /** Migration names applied (finished, not rolled back) in `_prisma_migrations`. */
  applied: string[];
  /** Migration directories present in `prisma/migrations/`. */
  onDisk: string[];
  /** On disk but never applied — the drift that keeps a shipped feature silently broken. */
  missingInDb: string[];
  /** Applied in the DB but absent from the tree — a checkout/DB mismatch. */
  missingOnDisk: string[];
  /** Rows started but never finished (a failed `migrate deploy`). */
  failedInDb: string[];
  drift: boolean;
}

/** Minimal query surface so tests can stub the client (mirrors checkDatabaseTarget's purity). */
export interface RawQueryable {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
}

/** Pure comparison — no logging, no throwing, no process.exit. */
export async function checkMigrationParity(
  db: RawQueryable,
  migrationsDir: string,
): Promise<MigrationParityCheck> {
  const fs = await import('node:fs');
  const rows = await db.$queryRawUnsafe<
    Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>
  >('SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations"');

  const applied = rows
    .filter((r) => r.finished_at !== null && r.rolled_back_at === null)
    .map((r) => r.migration_name);
  const failedInDb = rows
    .filter((r) => r.finished_at === null && r.rolled_back_at === null)
    .map((r) => r.migration_name);
  const onDisk = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);

  const appliedSet = new Set(applied);
  const onDiskSet = new Set(onDisk);
  const missingInDb = onDisk.filter((n) => !appliedSet.has(n));
  const missingOnDisk = applied.filter((n) => !onDiskSet.has(n));

  return {
    applied,
    onDisk,
    missingInDb,
    missingOnDisk,
    failedInDb,
    drift: missingInDb.length > 0 || missingOnDisk.length > 0 || failedInDb.length > 0,
  };
}

/**
 * Assert schema/migration parity at boot: the API must not serve
 * against a database whose applied migrations differ from the checkout's
 * `prisma/migrations/`. A drifted boot can keep a shipped feature broken
 * for days with every static check green — Prisma's client is generated
 * from the schema file, not the live DB, so nothing else notices.
 *
 * Exits the process on drift (same posture as a lost port bind: a drifted API
 * surviving is worse than no API). `ALLOW_MIGRATION_DRIFT=1` is the loud escape
 * hatch for an attended mid-migration run.
 */
export async function assertMigrationParity(
  db: RawQueryable,
  migrationsDir: string,
  env: EnvLike = process.env,
): Promise<void> {
  let result: MigrationParityCheck;
  try {
    result = await checkMigrationParity(db, migrationsDir);
  } catch (err) {
    // An unreachable DB at boot is its own (already loud) failure — do not let the
    // parity guard convert it into a confusing second crash.
    console.warn(`[envGuard] migration-parity check could not run: ${(err as Error).message}`);
    return;
  }

  if (!result.drift) {
    console.log(`[envGuard] migration parity OK (${result.applied.length} applied = on disk)`);
    return;
  }

  const detail = [
    result.missingInDb.length ? `on disk but NOT applied: ${result.missingInDb.join(', ')}` : null,
    result.missingOnDisk.length ? `applied but NOT on disk: ${result.missingOnDisk.join(', ')}` : null,
    result.failedInDb.length ? `started but never finished: ${result.failedInDb.join(', ')}` : null,
  ]
    .filter(Boolean)
    .join(' | ');
  // Setup is the way to update the database: it backs it up first and connects as the database owner.
  const msg = `[envGuard] MIGRATION DRIFT: ${detail}. Stop Neleus and run \`npm run setup\` in the Neleus folder: it backs up the database, then updates it to this release.`;

  if (env.ALLOW_MIGRATION_DRIFT === '1') {
    console.warn(`${msg} Continuing anyway because ALLOW_MIGRATION_DRIFT=1.`);
    return;
  }
  console.error(`${msg} Refusing to serve against a drifted schema — exiting.`);
  process.exit(1);
}

// ── RLS posture ──────────────────────────────────────────────────────────────────────────────────────

/**
 * The policies the RLS migrations create are pinned in two parts, so a policy weakened in place
 * (`USING (true)`), added or dropped refuses the boot:
 *
 *  - EXPECTED_RLS_POLICY_FINGERPRINT: sha256 of the canonical pg_policies text (see `policyCanonical`) of
 *    the core's FIXED protected tables: everything except the Node-owned extension tables and the tables an
 *    installed extension adds to the ring, which pin their own fingerprint in their node-ring declaration.
 *  - EXPECTED_RLS_RING_TEMPLATE: every `Node<Kind>Info` extension table carries the same four policies,
 *    differing only in the table name and the policy-name prefix. Each such table present must match this
 *    template (see `ringTemplateCanonical`). An installation holds the extension tables its schema has, so
 *    the template is pinned once rather than one fingerprint over a set that differs per installation.
 *
 * A migration that changes a policy, or protects a new table, updates these in the same commit;
 * rlsTenantDomain.test.ts recomputes them from the live catalogue. A Postgres major upgrade may re-deparse
 * the text: that refuses the boot too, loudly, which is the right failure.
 */
export const EXPECTED_RLS_POLICY_FINGERPRINT = '7cbe906245484cb80893b5d9a13d955cb86da22d6520d30547decab703885c73';
export const EXPECTED_RLS_RING_TEMPLATE = '294fcd32cbfb3a8323628c8c096ff0c2a13b5f4fbe8e83b95fac8fc65fb35b81';

/** The Node-owned extension tables: one row per Node, one shared policy template. */
export const RLS_RING_TABLE = /^Node\w+Info$/;

export interface RlsPolicyRow {
  tablename: string;
  policyname: string;
  cmd: string;
  permissive: string;
  roles: string;
  qual: string | null;
  with_check: string | null;
}

/** One line per policy, sorted — the text the fingerprint is taken over. */
export function policyCanonical(rows: RlsPolicyRow[]): string {
  return rows
    .map((r) => [r.tablename, r.policyname, r.cmd, r.permissive, r.roles, r.qual ?? '', r.with_check ?? ''].join('|'))
    .sort()
    .join('\n');
}

export async function rlsPolicyFingerprint(rows: RlsPolicyRow[]): Promise<string> {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(policyCanonical(rows)).digest('hex');
}

/** One ring table's policies with its own name and its policy-name prefix replaced by placeholders. */
export function ringTemplateCanonical(rows: RlsPolicyRow[]): string {
  return policyCanonical(rows.map((r) => {
    const own = `"${r.tablename}"`;
    const generic = (s: string | null) => (s === null ? null : s.split(own).join('"<T>"'));
    return { ...r, tablename: '<T>', policyname: r.policyname.replace(/^n[a-z]+_/, 'n*_'), qual: generic(r.qual), with_check: generic(r.with_check) };
  }));
}

export async function rlsRingTemplateFingerprint(rows: RlsPolicyRow[]): Promise<string> {
  const { createHash } = await import('node:crypto');
  return createHash('sha256').update(ringTemplateCanonical(rows)).digest('hex');
}

/**
 * Everything that would make the RLS policies silently inert for THIS connection. Pure: it
 * returns the problems and never exits. A query error is NOT caught here — the caller refuses on it.
 */
export async function checkRlsPosture(
  db: RawQueryable,
  tables: readonly string[],
  env: EnvLike = process.env,
): Promise<string[]> {
  const problems: string[] = [];
  const tableList = [...tables];

  const [me] = await db.$queryRawUnsafe<Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>>(
    'SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
  );
  if (!me) problems.push('current_user has no pg_roles row');
  else {
    if (me.rolsuper) problems.push(`runtime role ${me.rolname} is a SUPERUSER (superusers bypass every policy)`);
    if (me.rolbypassrls) problems.push(`runtime role ${me.rolname} has BYPASSRLS`);
  }

  const inherited = await db.$queryRawUnsafe<Array<{ rolname: string }>>(
    `SELECT r.rolname FROM pg_roles r
      WHERE (r.rolbypassrls OR r.rolsuper) AND r.rolname <> current_user
        AND pg_has_role(current_user, r.oid, 'MEMBER')`,
  );
  for (const r of inherited) problems.push(`runtime role is a member of ${r.rolname}, which bypasses RLS`);

  const rels = await db.$queryRawUnsafe<Array<{ relname: string; relrowsecurity: boolean; owned: boolean }>>(
    `SELECT c.relname::text, c.relrowsecurity, pg_has_role(current_user, c.relowner, 'MEMBER') AS owned
       FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname = ANY($1::text[])`,
    tableList,
  );
  for (const t of tableList) {
    const rel = rels.find((r) => r.relname === t);
    if (!rel) problems.push(`table ${t} not found`);
    else {
      if (!rel.relrowsecurity) problems.push(`row-level security is OFF on ${t}`);
      if (rel.owned) problems.push(`runtime role owns ${t} (owners bypass RLS)`);
    }
  }

  const policies = await db.$queryRawUnsafe<RlsPolicyRow[]>(
    `SELECT tablename::text, policyname::text, cmd::text, permissive::text, roles::text, qual, with_check
       FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
    tableList,
  );
  // An installed extension's ring tables (its node-ring declaration) pin their own policies; the core's fixed
  // fingerprint covers the core's tables only, so it is the same with or without the extension.
  const extensionTables = new Map(extensionNodeRingTables().map((t) => [t.name, t.policyFingerprint]));
  const fingerprint = await rlsPolicyFingerprint(policies.filter((p) => !RLS_RING_TABLE.test(p.tablename) && !extensionTables.has(p.tablename)));
  if (fingerprint !== EXPECTED_RLS_POLICY_FINGERPRINT) {
    problems.push(`policy fingerprint ${fingerprint.slice(0, 12)}… does not match the expected set (a policy was changed, added or dropped)`);
  }
  for (const [t, expected] of extensionTables) {
    if (!tableList.includes(t)) continue;
    const got = await rlsPolicyFingerprint(policies.filter((p) => p.tablename === t));
    if (got !== expected) problems.push(`policies on ${t} (an extension's table) do not match the fingerprint it declares (${got.slice(0, 12)}…): a policy was changed, added or dropped`);
  }
  for (const t of tableList.filter((x) => RLS_RING_TABLE.test(x))) {
    const ring = await rlsRingTemplateFingerprint(policies.filter((p) => p.tablename === t));
    if (ring !== EXPECTED_RLS_RING_TEMPLATE) {
      problems.push(`policies on ${t} do not match the Node-owned ring template (${ring.slice(0, 12)}…): a policy was changed, added or dropped`);
    }
  }

  if (env.SYSTEM_DATABASE_URL !== undefined) {
    problems.push('SYSTEM_DATABASE_URL is set in the server environment (the bypass credential must never reach the API)');
  }
  for (const name of OWNER_CREDENTIAL_VARS) {
    if (env[name] !== undefined) problems.push(`${name} is set in the server environment (the database owner credential must never reach the API)`);
  }
  return problems;
}

/**
 * The owner (superuser) database URL. Only Prisma Migrate and the setup/maintenance tools use it, each in
 * its own process. A hand-kept apps/api/.env may still carry it for those tools, and dotenv loads the file
 * into the server too, so the server drops it before anything runs or spawns (dropOwnerCredentials), and
 * checkRlsPosture refuses to serve if it is still there.
 */
export const OWNER_CREDENTIAL_VARS = ['MIGRATION_DATABASE_URL'] as const;

/** Deletes the owner credential from `env` (the server's own process.env at boot). Returns the names dropped. */
export function dropOwnerCredentials(env: NodeJS.ProcessEnv = process.env): string[] {
  const dropped = OWNER_CREDENTIAL_VARS.filter((name) => env[name] !== undefined);
  for (const name of dropped) delete env[name];
  return dropped;
}

/**
 * Refuse to serve unless RLS actually binds this connection. FAIL-CLOSED with NO escape hatch:
 * a problem exits, and so does a check that cannot run — unlike assertMigrationParity, a guard that warns
 * and continues when it cannot look would be the inert control. A DATABASE_URL pointed at the owner would
 * otherwise disable every policy without a sound.
 */
export async function assertRlsPosture(
  db: RawQueryable,
  tables: readonly string[],
  env: EnvLike = process.env,
  exit: (code: number) => void = process.exit,
): Promise<void> {
  let problems: string[];
  try {
    problems = await checkRlsPosture(db, tables, env);
  } catch (err) {
    console.error(`[envGuard] RLS posture check could not run: ${(err as Error).message}. Refusing to serve — exiting.`);
    exit(1);
    return;
  }
  if (problems.length === 0) {
    console.log(`[envGuard] RLS posture OK (${tables.length} tables, policies match, runtime role bound by them)`);
    return;
  }
  console.error(`[envGuard] RLS POSTURE REFUSED: ${problems.join('; ')}. Refusing to serve — exiting.`);
  exit(1);
}

/**
 * Assert the database target at boot. Throws (refusing to start) on an
 * un-overridden mismatch. Call once, early in server startup, after dotenv.
 */
export function assertDatabaseTarget(env: EnvLike = process.env): EnvTargetCheck {
  const result = checkDatabaseTarget(env);
  const { appEnv, host, expectedHost, mismatch, overridden } = result;

  console.log(`[envGuard] APP_ENV=${appEnv} DATABASE host=${host ?? '(unset)'}`);

  if (mismatch) {
    const msg =
      `[envGuard] DATABASE_URL host "${host}" does not match EXPECTED_DB_HOST "${expectedHost}" ` +
      `(APP_ENV=${appEnv}). This usually means a local/dev process is pointed at the wrong ` +
      `database — possibly production.`;
    if (overridden) {
      console.warn(`${msg} Continuing anyway because ALLOW_DB_HOST_MISMATCH=1.`);
    } else {
      throw new Error(`${msg} Refusing to start. Set ALLOW_DB_HOST_MISMATCH=1 to override.`);
    }
  } else if (!expectedHost) {
    console.warn(
      '[envGuard] EXPECTED_DB_HOST is not set — the database-target guard is INACTIVE. ' +
        'Set it (per environment) to catch a dev process accidentally pointed at prod.',
    );
  }

  return result;
}

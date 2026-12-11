/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Environment-target guard. No DB — the migration-parity
 * suite stubs the one raw query and drives real migration dirs on disk.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { extensionNodeRingTables } from '../../extensions';
import {
  parseDbHost,
  checkDatabaseTarget,
  assertDatabaseTarget,
  checkMigrationParity,
  assertMigrationParity,
  RawQueryable,
  checkRlsPosture,
  assertRlsPosture,
  RlsPolicyRow,
  EXPECTED_RLS_POLICY_FINGERPRINT,
  EXPECTED_RLS_RING_TEMPLATE,
  rlsPolicyFingerprint,
  rlsRingTemplateFingerprint,
  dropOwnerCredentials,
} from '../../config/envGuard';

describe('parseDbHost', () => {
  it('extracts host from a standard postgres URL', () => {
    expect(parseDbHost('postgresql://user:pass@ep-cool-bird-123.eu-central-1.db.example/db?sslmode=require'))
      .toBe('ep-cool-bird-123.eu-central-1.db.example');
  });
  it('returns null for undefined/empty', () => {
    expect(parseDbHost(undefined)).toBeNull();
    expect(parseDbHost('')).toBeNull();
  });
  it('falls back to a regex for non-URL-parseable strings', () => {
    expect(parseDbHost('host=db.internal user=x')).toBeNull(); // no @host pattern
    expect(parseDbHost('weird@db.internal:5432/x')).toBe('db.internal');
  });
});

describe('checkDatabaseTarget', () => {
  const prodUrl = 'postgresql://u:p@ep-prod-main.db.example/main';
  const stagingUrl = 'postgresql://u:p@ep-staging.db.example/staging';

  it('flags a mismatch when the live host differs from EXPECTED_DB_HOST', () => {
    const r = checkDatabaseTarget({ DATABASE_URL: prodUrl, EXPECTED_DB_HOST: 'ep-staging.db.example' });
    expect(r.host).toBe('ep-prod-main.db.example');
    expect(r.mismatch).toBe(true);
    expect(r.overridden).toBe(false);
  });

  it('passes when the host matches EXPECTED_DB_HOST', () => {
    const r = checkDatabaseTarget({ DATABASE_URL: stagingUrl, EXPECTED_DB_HOST: 'ep-staging.db.example' });
    expect(r.mismatch).toBe(false);
  });

  it('does not flag a mismatch when EXPECTED_DB_HOST is unset (guard inactive)', () => {
    const r = checkDatabaseTarget({ DATABASE_URL: prodUrl });
    expect(r.expectedHost).toBeNull();
    expect(r.mismatch).toBe(false);
  });

  it('honours the ALLOW_DB_HOST_MISMATCH override flag', () => {
    const r = checkDatabaseTarget({
      DATABASE_URL: prodUrl,
      EXPECTED_DB_HOST: 'ep-staging.db.example',
      ALLOW_DB_HOST_MISMATCH: '1',
    });
    expect(r.mismatch).toBe(true);
    expect(r.overridden).toBe(true);
  });

  it('defaults appEnv to development', () => {
    expect(checkDatabaseTarget({}).appEnv).toBe('development');
    expect(checkDatabaseTarget({ NODE_ENV: 'production' }).appEnv).toBe('production');
    expect(checkDatabaseTarget({ APP_ENV: 'staging', NODE_ENV: 'production' }).appEnv).toBe('staging');
  });
});

describe('assertDatabaseTarget', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('throws and refuses to start on an un-overridden mismatch', () => {
    expect(() =>
      assertDatabaseTarget({
        DATABASE_URL: 'postgresql://u:p@ep-prod.db.example/main',
        EXPECTED_DB_HOST: 'ep-staging.db.example',
      }),
    ).toThrow(/Refusing to start/);
  });

  it('does not throw when the override flag is set, but warns', () => {
    expect(() =>
      assertDatabaseTarget({
        DATABASE_URL: 'postgresql://u:p@ep-prod.db.example/main',
        EXPECTED_DB_HOST: 'ep-staging.db.example',
        ALLOW_DB_HOST_MISMATCH: '1',
      }),
    ).not.toThrow();
    expect(console.warn).toHaveBeenCalled();
  });

  it('does not throw when matched', () => {
    expect(() =>
      assertDatabaseTarget({
        DATABASE_URL: 'postgresql://u:p@ep-staging.db.example/staging',
        EXPECTED_DB_HOST: 'ep-staging.db.example',
      }),
    ).not.toThrow();
  });

  it('warns (but does not throw) when the guard is inactive', () => {
    expect(() =>
      assertDatabaseTarget({ DATABASE_URL: 'postgresql://u:p@ep-anything.db.example/x' }),
    ).not.toThrow();
    expect(console.warn).toHaveBeenCalled();
  });
});

// ── migration parity ─────────────────────────────────────────────
// Per the refusal doctrine, the load-bearing cases are the DENIALS: drift must
// exit the process, not merely be computable.

const row = (name: string, finished = true, rolledBack = false) => ({
  migration_name: name,
  finished_at: finished ? new Date('2026-01-01') : null,
  rolled_back_at: rolledBack ? new Date('2026-01-02') : null,
});
const dbWith = (rows: ReturnType<typeof row>[]): RawQueryable => ({
  $queryRawUnsafe: async <T,>() => rows as T,
});

function migrationsDirWith(names: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-'));
  for (const n of names) fs.mkdirSync(path.join(dir, n));
  fs.writeFileSync(path.join(dir, 'migration_lock.toml'), 'provider = "postgresql"\n');
  return dir;
}

describe('checkMigrationParity', () => {
  it('reports parity when applied rows equal on-disk dirs (lock file ignored)', async () => {
    const dir = migrationsDirWith(['0_init', '20260101000000_a']);
    const r = await checkMigrationParity(dbWith([row('0_init'), row('20260101000000_a')]), dir);
    expect(r.drift).toBe(false);
    expect(r.onDisk).toHaveLength(2);
  });

  it('flags an on-disk migration never applied — the four-day class', async () => {
    const dir = migrationsDirWith(['0_init', '20260101000000_shipped_but_unapplied']);
    const r = await checkMigrationParity(dbWith([row('0_init')]), dir);
    expect(r.drift).toBe(true);
    expect(r.missingInDb).toEqual(['20260101000000_shipped_but_unapplied']);
  });

  it('flags an applied migration missing from the tree', async () => {
    const dir = migrationsDirWith(['0_init']);
    const r = await checkMigrationParity(dbWith([row('0_init'), row('20260101000000_gone')]), dir);
    expect(r.drift).toBe(true);
    expect(r.missingOnDisk).toEqual(['20260101000000_gone']);
  });

  it('flags a started-but-unfinished migration, and ignores rolled-back rows', async () => {
    const dir = migrationsDirWith(['0_init']);
    const r = await checkMigrationParity(
      dbWith([row('0_init'), row('20260101000000_stuck', false), row('20260102000000_undone', true, true)]),
      dir,
    );
    expect(r.failedInDb).toEqual(['20260101000000_stuck']);
    expect(r.missingOnDisk).toEqual([]); // rolled-back rows are not "applied"
    expect(r.drift).toBe(true);
  });
});

describe('assertMigrationParity', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit called');
    }) as never);
  });
  afterEach(() => vi.restoreAllMocks());

  it('REFUSES (exits) on un-overridden drift', async () => {
    const dir = migrationsDirWith(['0_init', '20260101000000_unapplied']);
    await expect(assertMigrationParity(dbWith([row('0_init')]), dir, {})).rejects.toThrow(
      'process.exit called',
    );
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('MIGRATION DRIFT'));
    // The way out is setup (it backs up, then migrates as the database owner), never a bare Prisma command.
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('npm run setup'));
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('prisma migrate'));
  });

  it('continues loudly when ALLOW_MIGRATION_DRIFT=1', async () => {
    const dir = migrationsDirWith(['0_init', '20260101000000_unapplied']);
    await expect(
      assertMigrationParity(dbWith([row('0_init')]), dir, { ALLOW_MIGRATION_DRIFT: '1' }),
    ).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('Continuing anyway'));
    expect(process.exit).not.toHaveBeenCalled();
  });

  it('passes silently green on parity', async () => {
    const dir = migrationsDirWith(['0_init']);
    await expect(assertMigrationParity(dbWith([row('0_init')]), dir, {})).resolves.toBeUndefined();
    expect(process.exit).not.toHaveBeenCalled();
  });

  it('does not convert an unreachable DB into a second crash', async () => {
    const dir = migrationsDirWith(['0_init']);
    const deadDb: RawQueryable = {
      $queryRawUnsafe: async () => {
        throw new Error('ECONNREFUSED');
      },
    };
    await expect(assertMigrationParity(deadDb, dir, {})).resolves.toBeUndefined();
    expect(process.exit).not.toHaveBeenCalled();
  });
});

// ── RLS posture. The live-catalogue half is rlsTenantDomain.test.ts. ──
describe('checkRlsPosture / assertRlsPosture', () => {
  const TABLES = ['Node', 'NodeLink'];
  const policy = (tablename: string, qual: string): RlsPolicyRow => ({
    tablename, policyname: `${tablename}_read`, cmd: 'SELECT', permissive: 'PERMISSIVE', roles: '{public}', qual, with_check: null,
  });

  /** A catalogue stub: each query answered by the first matching pattern. */
  function catalogue(over: {
    me?: object[]; inherited?: object[]; rels?: object[]; policies?: RlsPolicyRow[];
  } = {}): RawQueryable {
    const answers: Array<[RegExp, object[]]> = [
      [/FROM pg_roles WHERE rolname = current_user/, over.me ?? [{ rolname: 'neleus_app', rolsuper: false, rolbypassrls: false }]],
      [/pg_has_role\(current_user, r\.oid/, over.inherited ?? []],
      [/FROM pg_class/, over.rels ?? TABLES.map((relname) => ({ relname, relrowsecurity: true, owned: false }))],
      [/FROM pg_policies/, over.policies ?? []],
    ];
    return {
      async $queryRawUnsafe<T>(q: string): Promise<T> {
        const hit = answers.find(([re]) => re.test(q));
        if (!hit) throw new Error(`unstubbed query: ${q}`);
        return hit[1] as T;
      },
    };
  }

  // The fingerprint pin is the real one, so the stub's policies cannot match it: filter that line out
  // where a test is about something else, and test the fingerprint on its own.
  const others = (p: string[]) => p.filter((x) => !/fingerprint/.test(x));

  it('passes a non-bypass, non-owner role on protected tables (fingerprint aside)', async () => {
    expect(others(await checkRlsPosture(catalogue(), TABLES, {}))).toEqual([]);
  });

  it('refuses a superuser, a BYPASSRLS role, and membership of a bypass role', async () => {
    const p = await checkRlsPosture(
      catalogue({ me: [{ rolname: 'neleus', rolsuper: true, rolbypassrls: true }], inherited: [{ rolname: 'neleus_system' }] }),
      TABLES, {},
    );
    expect(p).toEqual(expect.arrayContaining([
      expect.stringMatching(/SUPERUSER/), expect.stringMatching(/has BYPASSRLS/), expect.stringMatching(/member of neleus_system/),
    ]));
  });

  it('refuses RLS off, a missing table, and an owning role', async () => {
    const p = await checkRlsPosture(catalogue({ rels: [{ relname: 'Node', relrowsecurity: false, owned: true }] }), TABLES, {});
    expect(p).toEqual(expect.arrayContaining([
      'row-level security is OFF on Node', expect.stringMatching(/owns Node/), 'table NodeLink not found',
    ]));
  });

  it('refuses when SYSTEM_DATABASE_URL is in the server env', async () => {
    const p = await checkRlsPosture(catalogue(), TABLES, { SYSTEM_DATABASE_URL: 'postgresql://x' });
    expect(others(p)).toEqual([expect.stringMatching(/SYSTEM_DATABASE_URL/)]);
  });

  it('refuses when the owner MIGRATION_DATABASE_URL is in the server env', async () => {
    const p = await checkRlsPosture(catalogue(), TABLES, { MIGRATION_DATABASE_URL: 'postgresql://x' });
    expect(others(p)).toEqual([expect.stringMatching(/MIGRATION_DATABASE_URL .*owner credential/)]);
  });

  it('dropOwnerCredentials removes the owner URL, and the posture check then passes', async () => {
    const env: NodeJS.ProcessEnv = { DATABASE_URL: 'postgresql://app', MIGRATION_DATABASE_URL: 'postgresql://owner' };
    expect(dropOwnerCredentials(env)).toEqual(['MIGRATION_DATABASE_URL']);
    expect(env).toEqual({ DATABASE_URL: 'postgresql://app' });
    expect(dropOwnerCredentials(env)).toEqual([]);
    expect(others(await checkRlsPosture(catalogue(), TABLES, env))).toEqual([]);
  });

  it('server.ts drops the owner credential right after loading .env, before any other boot step', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../server.ts'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    const load = src.indexOf('dotenv.config()');
    const drop = src.indexOf('dropOwnerCredentials()');
    expect(load).toBeGreaterThan(-1);
    expect(drop).toBeGreaterThan(load);
    expect(drop).toBeLessThan(src.indexOf('assertDatabaseTarget()'));
  });

  it('pins the policy text: a qual weakened to true changes the fingerprint and is refused', async () => {
    const real = [policy('Node', `("groupId" = current_setting('app.group_id'::text, true))`)];
    const weak = [policy('Node', 'true')];
    expect(await rlsPolicyFingerprint(real)).not.toBe(await rlsPolicyFingerprint(weak));
    expect(await rlsPolicyFingerprint(real)).toBe(await rlsPolicyFingerprint([...real].reverse()));
    expect(await checkRlsPosture(catalogue({ policies: weak }), TABLES, {}))
      .toEqual([expect.stringMatching(/fingerprint .* does not match/)]);
    expect(EXPECTED_RLS_POLICY_FINGERPRINT).toMatch(/^[0-9a-f]{64}$/);
  });

  it('pins every Node-owned extension table to one template: same policies agree, a weakened one is refused', async () => {
    const ring = (table: string, prefix: string, qual?: string): RlsPolicyRow[] =>
      (['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const).map((cmd) => ({
        tablename: table, policyname: `${prefix}_${cmd.toLowerCase()}`, cmd, permissive: 'PERMISSIVE', roles: '{public}',
        qual: cmd === 'INSERT' ? null : (qual ?? `(EXISTS ( SELECT 1 FROM "Node" n WHERE (n.id = "${table}"."nodeId")))`),
        with_check: cmd === 'INSERT' || cmd === 'UPDATE' ? `(EXISTS ( SELECT 1 FROM "Node" n WHERE (n.id = "${table}"."nodeId")))` : null,
      }));
    const risk = await rlsRingTemplateFingerprint(ring('NodeRiskInfo', 'nrisk'));
    expect(await rlsRingTemplateFingerprint(ring('NodeVendorInfo', 'nvendor'))).toBe(risk);
    expect(await rlsRingTemplateFingerprint(ring('NodeRiskInfo', 'nrisk', 'true'))).not.toBe(risk);
    expect(await rlsRingTemplateFingerprint(ring('NodeRiskInfo', 'nrisk').slice(1))).not.toBe(risk);
    const tables = [...TABLES, 'NodeRiskInfo'];
    const p = await checkRlsPosture(catalogue({
      rels: tables.map((relname) => ({ relname, relrowsecurity: true, owned: false })),
      policies: ring('NodeRiskInfo', 'nrisk', 'true'),
    }), tables, {});
    expect(p).toEqual(expect.arrayContaining([expect.stringMatching(/NodeRiskInfo do not match the Node-owned ring template/)]));
    expect(EXPECTED_RLS_RING_TEMPLATE).toMatch(/^[0-9a-f]{64}$/);
  });

  it("pins an installed extension's ring table to the fingerprint it declares, apart from the core's", async () => {
    // An installed extension may add tables to the ring (its node-ring declaration); the core alone adds none.
    const declared = extensionNodeRingTables();
    if (!declared.length) return;
    const { name } = declared[0];
    const tables = [...TABLES, name];
    const p = await checkRlsPosture(catalogue({
      rels: tables.map((relname) => ({ relname, relrowsecurity: true, owned: false })),
      policies: [policy(name, 'true')],
    }), tables, {});
    expect(p).toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`policies on ${name} \\(an extension's table\\) do not match`))]));
    // The extension table's policies never reach the core's fingerprint: the core line names the core set only.
    const coreOnly = await checkRlsPosture(catalogue({ policies: [policy(name, 'true')] }), TABLES, {});
    expect(coreOnly.filter((x) => x.includes(name))).toEqual([]);
  });

  it('exits on a problem and, with no escape hatch, on a check that cannot run', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const exit = vi.fn();
    await assertRlsPosture(catalogue(), TABLES, {}, exit); // fingerprint mismatch
    expect(exit).toHaveBeenCalledWith(1);

    exit.mockClear();
    const dead: RawQueryable = { $queryRawUnsafe: async () => { throw new Error('connection refused'); } };
    await assertRlsPosture(dead, TABLES, { ALLOW_MIGRATION_DRIFT: '1', ALLOW_DB_HOST_MISMATCH: '1' }, exit);
    expect(exit).toHaveBeenCalledWith(1);
    vi.restoreAllMocks();
  });
});

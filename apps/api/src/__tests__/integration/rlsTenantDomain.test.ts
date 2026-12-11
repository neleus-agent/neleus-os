/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * RLS — the acceptance battery (cases T1-T10 below, plus the ring and definer-hardening cases).
 *
 * WHAT IT PROVES. That the DATABASE refuses, on its own: most rows here are read through a raw
 * `pg.Client` as neleus_app — no Prisma, no buildNodeWhereClause, no authorised set — so nothing in
 * the app layer can be what made a test pass. T5/T6/T8 then show the app's own client and walks
 * inherit it.
 *
 * ITS OWN TENANTS. beforeAll creates two throwaway tenants (helpers/rlsFixture.ts: tenant A with a link
 * between two non-ORG domains and satellite rows, tenant B beside it) and afterAll removes them, so the
 * battery needs nothing but the seeded domains: a fresh install proves the same as a long-lived one.
 * Every write inside a test runs in a transaction that is rolled back.
 *
 * Every negative has a positive twin: under fail-closed, "never leaks" passes vacuously when nothing
 * is visible at all.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client } from 'pg';
import type { PrismaClient } from '@prisma/client';
import { extensionNodeRingTables } from '../../extensions';

// A pool of two: set before the adapter singleton is first built, hence the dynamic imports.
process.env.PG_POOL_MAX = '2';

type Ctx = typeof import('../../lib/rlsContext');
let rls: Ctx;
let prisma: PrismaClient;
let system: PrismaClient;
let app: Client;

/** The discovered case. D2 → D1 is a link between two different non-ORG domains inside tenant A. */
let A: { group: string; d1: string; d2: string; target: string; source: string; allIds: string[] };
let B: { group: string; node: string };
let fixture: import('../helpers/rlsFixture').RlsFixture | undefined;

/** Run `sql` as neleus_app under a transaction-local context — exactly what the adapter sends. */
async function asCtx<T = Record<string, unknown>>(
  group: string | null, domains: string | null, sql: string, params: unknown[] = [], c: Client = app,
): Promise<T[]> {
  await c.query('BEGIN');
  try {
    if (group !== null) await c.query(`SELECT set_config('app.group_id', $1, true), set_config('app.domains', $2, true)`, [group, domains ?? '']);
    const r = await c.query(sql, params);
    await c.query('COMMIT');
    return r.rows as T[];
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  }
}

/** Run `fn` in a transaction that is ALWAYS rolled back (writes leave nothing). Returns fn's result. */
async function rolledBack<T>(group: string, domains: string, fn: (c: Client) => Promise<T>): Promise<T> {
  await app.query('BEGIN');
  try {
    await app.query(`SELECT set_config('app.group_id', $1, true), set_config('app.domains', $2, true)`, [group, domains]);
    return await fn(app);
  } finally {
    await app.query('ROLLBACK');
  }
}

const sqlState = async (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code ?? 'error');

beforeAll(async () => {
  rls = await import('../../lib/rlsContext');
  const { createPrismaClient } = await import('../../lib/prismaFactory');
  const { systemPrisma } = await import('../../lib/systemPrisma');
  prisma = createPrismaClient({ log: [] });
  system = systemPrisma();

  app = new Client({ connectionString: process.env.DATABASE_URL });
  await app.connect();

  const { createRlsFixture } = await import('../helpers/rlsFixture');
  fixture = await createRlsFixture('rls-td');
  ({ A, B } = fixture);
});

afterAll(async () => {
  await fixture?.cleanup();
  await app?.end();
  await prisma?.$disconnect();
  await system?.$disconnect();
});

describe('the runtime principal cannot pass this suite by bypassing it', () => {
  it('connects as neleus_app, which is neither superuser nor BYPASSRLS', async () => {
    const [me] = (await app.query(`SELECT current_user AS u, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`)).rows;
    expect(me).toEqual({ u: 'neleus_app', rolsuper: false, rolbypassrls: false });
  });
});

describe('T1 tenant', () => {
  it('an unfiltered select returns only the context tenant, and some of it', async () => {
    const rows = await asCtx<{ g: string; n: string }>(A.group, '*', `SELECT "groupId" AS g, count(*)::text AS n FROM "Node" GROUP BY 1`);
    expect(rows.map((r) => r.g)).toEqual([A.group]);
    expect(Number(rows[0].n)).toBe(A.allIds.length);
  });

  it('asking for the other tenant by group or by id returns nothing; in its own context it is there', async () => {
    expect(await asCtx(A.group, '*', `SELECT id FROM "Node" WHERE "groupId" = $1`, [B.group])).toEqual([]);
    expect(await asCtx(A.group, '*', `SELECT id FROM "Node" WHERE id = $1`, [B.node])).toEqual([]);
    expect(await asCtx(B.group, '*', `SELECT id FROM "Node" WHERE id = $1`, [B.node])).toEqual([{ id: B.node }]);
  });
});

describe('T2 domain', () => {
  it('a narrowed context sees only its domains plus ORG (ORG is a reference domain)', async () => {
    const rows = await asCtx<{ d: string }>(A.group, A.d1, `SELECT DISTINCT "domainCode" AS d FROM "Node"`);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect([A.d1, 'ORG']).toContain(r.d);
  });

  it('a node in an unread domain is invisible by id; widening the context shows it', async () => {
    expect(await asCtx(A.group, A.d1, `SELECT id FROM "Node" WHERE id = $1`, [A.source])).toEqual([]);
    expect(await asCtx(A.group, `${A.d1},${A.d2}`, `SELECT id FROM "Node" WHERE id = $1`, [A.source])).toEqual([{ id: A.source }]);
  });

  it("domains = '' reads nothing but ORG", async () => {
    const rows = await asCtx<{ d: string }>(A.group, '', `SELECT DISTINCT "domainCode" AS d FROM "Node"`);
    for (const r of rows) expect(r.d).toBe('ORG');
  });
});

describe('T3 no context', () => {
  it('a fresh connection sees nothing in any protected table; the bypass role sees rows', async () => {
    const TABLES = rls.RLS_PROTECTED_TABLES.map((t) => `"${t}"`);
    const fresh = new Client({ connectionString: process.env.DATABASE_URL });
    await fresh.connect();
    try {
      for (const t of TABLES) {
        const [r] = (await fresh.query(`SELECT count(*)::int AS n FROM ${t}`)).rows;
        expect(r.n, t).toBe(0);
      }
    } finally {
      await fresh.end();
    }
    const [twin] = await system.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "Node"`;
    expect(twin.n).toBeGreaterThan(0);
  });

  it("the same connection after a committed context transaction sees nothing (the '' reset)", async () => {
    const inCtx = await asCtx<{ n: number }>(A.group, '*', `SELECT count(*)::int AS n FROM "Node"`);
    expect(inCtx[0].n).toBeGreaterThan(0);
    const [after] = (await app.query(`SELECT current_setting('app.group_id', true) AS g, count(*)::int AS n FROM "Node"`)).rows;
    expect(after).toEqual({ g: '', n: 0 });
  });
});

describe('T4 search tables', () => {
  it('NodeSearchDocument with no join returns only visible nodes', async () => {
    const visible = new Set((await asCtx<{ id: string }>(A.group, A.d1, `SELECT id FROM "Node"`)).map((r) => r.id));
    const docs = await asCtx<{ id: string }>(A.group, A.d1, `SELECT "nodeId" AS id FROM "NodeSearchDocument"`);
    expect(docs.length).toBeGreaterThan(0);
    expect(docs.filter((d) => !visible.has(d.id))).toEqual([]);
    expect(docs.map((d) => d.id)).not.toContain(A.source);
  });

  // Every table an installed extension adds to the ring (its api/node-ring.json) carries the tenant column and
  // must isolate on it; an installation without such an extension has none to check.
  for (const { name } of extensionNodeRingTables()) {
    it(`${name} (an extension's ring table) with no groupId filter returns only the context tenant`, async () => {
      const rows = await asCtx<{ g: string }>(A.group, '*', `SELECT DISTINCT "groupId" AS g FROM "${name}"`);
      const [twin] = await system.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${name}" WHERE "groupId" = $1`, A.group);
      expect(rows).toEqual(twin.n > 0 ? [{ g: A.group }] : []);
      expect(await asCtx(B.group, '*', `SELECT 1 FROM "${name}" WHERE "groupId" = $1`, [A.group])).toEqual([]);
    });
  }

  it('the D2→D1 link is invisible with only D1 readable, and visible with both', async () => {
    const q = `SELECT 1 AS x FROM "NodeLink" WHERE "sourceNodeId" = $1 AND "targetNodeId" = $2`;
    expect(await asCtx(A.group, A.d1, q, [A.source, A.target])).toEqual([]);
    expect(await asCtx(A.group, `${A.d1},${A.d2}`, q, [A.source, A.target])).toEqual([{ x: 1 }]);
  });
});

describe('the satellite ring: NodeWorkingDoc (the body)', () => {
  // One rolled-back transaction: the body is written on the D2 node, then read back as the context is
  // narrowed and widened in place (set_config(..., true) holds until the next set or the transaction end).
  it('a body on an unread-domain node is invisible; widening shows it; a foreign tenant never sees it', async () => {
    const seen = await rolledBack(A.group, '*', async (c) => {
      const [u] = (await c.query(`SELECT "createdById" AS u FROM "Node" WHERE id = $1`, [A.source])).rows;
      await c.query(
        `INSERT INTO "NodeWorkingDoc" (id, "nodeId", body, "contentSha256", "updatedAt", "createdById", "modifiedById")
         VALUES ('rls-m2-' || $1, $1, 'rls m2 probe body', 'x', now(), $2, $2)
         ON CONFLICT ("nodeId") DO NOTHING`, [A.source, u.u]); // one body per node: an existing one serves
      const look = async (group: string, domains: string) => {
        await c.query(`SELECT set_config('app.group_id', $1, true), set_config('app.domains', $2, true)`, [group, domains]);
        return (await c.query(`SELECT body FROM "NodeWorkingDoc" WHERE "nodeId" = $1`, [A.source])).rows.length;
      };
      return { narrow: await look(A.group, A.d1), wide: await look(A.group, `${A.d1},${A.d2}`), foreign: await look(B.group, '*') };
    });
    expect(seen).toEqual({ narrow: 0, wide: 1, foreign: 0 });
  });

  it('a body cannot be written onto a node the writer cannot see', async () => {
    expect(await sqlState(rolledBack(A.group, A.d1, async (c) => {
      const [u] = (await c.query(`SELECT id AS u FROM "User" LIMIT 1`)).rows;
      return c.query(
        `INSERT INTO "NodeWorkingDoc" (id, "nodeId", body, "contentSha256", "updatedAt", "createdById", "modifiedById")
         VALUES ('rls-m2w-' || $1, $1, 'x', 'x', now(), $2, $2)`, [A.source, u.u]);
    }))).toBe('42501');
  });
});

describe('the satellite ring: every satellite follows its Node', () => {
  it('for each ring table holding rows of tenant A, a node\'s rows vanish without its domain and return with it', async () => {
    const ring = rls.RLS_PROTECTED_TABLES.filter((t) => t === 'NodeAttachment' || t === 'CustomFieldNodeValue' || /^Node\w+Info$/.test(t));
    // The ring is whatever this database's schema protects: the tables pg_policies covers, named the same way.
    const policed = (await app.query(`SELECT DISTINCT tablename AS t FROM pg_policies WHERE schemaname = 'public'`)).rows
      .map((r: { t: string }) => r.t).filter((t: string) => t === 'NodeAttachment' || t === 'CustomFieldNodeValue' || /^Node\w+Info$/.test(t));
    expect([...ring].sort()).toEqual(policed.sort());
    expect(ring.length).toBeGreaterThan(2);
    let exercised = 0;
    for (const t of ring) {
      // A node of tenant A, in a non-ORG domain, that has a row here — found as the bypass role.
      const [row] = await system.$queryRawUnsafe<{ id: string; d: string }[]>(
        `SELECT n.id, n."domainCode" AS d FROM "${t}" x JOIN "Node" n ON n.id = x."nodeId"
          WHERE n."groupId" = $1 AND n."domainCode" <> 'ORG' LIMIT 1`, A.group);
      if (!row) continue;
      const other = row.d === A.d1 ? A.d2 : A.d1;
      const q = `SELECT 1 AS x FROM "${t}" WHERE "nodeId" = $1 LIMIT 1`;
      expect(await asCtx(A.group, other, q, [row.id]), `${t} narrowed`).toEqual([]);
      expect(await asCtx(A.group, `${other},${row.d}`, q, [row.id]), `${t} widened`).toEqual([{ x: 1 }]);
      expect(await asCtx(B.group, '*', q, [row.id]), `${t} foreign`).toEqual([]);
      exercised++;
    }
    expect(exercised).toBeGreaterThan(3); // positive control: the ring is really populated in tenant A
  });
});

describe('T5 the Prisma path', () => {
  it('findMany with an empty where returns only the context; outside any context, nothing', async () => {
    const inside = await rls.withRlsContext({ groupId: A.group, domains: A.d1, source: 'test' }, () =>
      prisma.node.findMany({ select: { groupId: true, domainCode: true } }));
    expect(inside.length).toBeGreaterThan(0);
    for (const n of inside) {
      expect(n.groupId).toBe(A.group);
      expect([A.d1, 'ORG']).toContain(n.domainCode);
    }
    expect(await prisma.node.findMany({ select: { id: true }, take: 5 })).toEqual([]);
  });

  it('$queryRaw is filtered the same way', async () => {
    const inside = await rls.withRlsContext(rls.tenantRlsContext(A.group, 'test'), () =>
      prisma.$queryRaw<{ g: string }[]>`SELECT DISTINCT "groupId" AS g FROM "Node"`);
    expect(inside).toEqual([{ g: A.group }]);
    expect(await prisma.$queryRaw`SELECT id FROM "Node" LIMIT 5`).toEqual([]);
  });
});

describe('T6 walks, with layer 2 deliberately bypassed', () => {
  it('a walk given EVERY id still cannot reach or name an unread domain', async () => {
    const { crossDomainCandidateIds } = await import('../../services/search/crossDomain');
    const all = new Set(A.allIds);
    const authorised = { ids: A.allIds, has: (id: string) => all.has(id), size: A.allIds.length };
    const walk = (domains: string) => rls.withRlsContext({ groupId: A.group, domains, source: 'test' }, () =>
      crossDomainCandidateIds({ groupId: A.group, anchorId: A.target, direction: 'both', maxHops: 1, authorised }));

    const narrow = await walk(A.d1);
    expect(narrow.ids).not.toContain(A.source);
    expect(JSON.stringify([...narrow.entries.values()])).not.toContain(A.source);
    const wide = await walk(`${A.d1},${A.d2}`);
    expect(wide.ids).toContain(A.source);
  });
});

describe('T7 writes carry the tenant check', () => {
  it('re-parenting a node into another tenant is refused; the same-tenant update succeeds', async () => {
    expect(await sqlState(rolledBack(A.group, '*', (c) =>
      c.query(`UPDATE "Node" SET "groupId" = $1 WHERE id = $2`, [B.group, A.target])))).toBe('42501');
    const ok = await rolledBack(A.group, '*', (c) => c.query(`UPDATE "Node" SET name = name WHERE id = $1`, [A.target]));
    expect(ok.rowCount).toBe(1);
  });

  it('inserting a node into another tenant is refused; into its own, accepted', async () => {
    const cols = (await app.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Node' ORDER BY ordinal_position`,
    )).rows.map((r: { column_name: string }) => r.column_name);
    const override: Record<string, string> = { id: `'rls-t7-' || id`, omnitrexId: `'RLS-T7-' || id`, groupId: '$1' };
    const list = cols.map((c: string) => `"${c}"`).join(', ');
    const select = cols.map((c: string) => override[c] ?? `"${c}"`).join(', ');
    const insert = (group: string) => (c: Client) =>
      c.query(`INSERT INTO "Node" (${list}) SELECT ${select} FROM "Node" WHERE id = $2`, [group, A.target]);
    expect(await sqlState(rolledBack(A.group, '*', insert(B.group)))).toBe('42501');
    expect((await rolledBack(A.group, '*', insert(A.group))).rowCount).toBe(1);
  });
});

describe('T8 the app client under policies (pool of two, same-tick lookups)', () => {
  it('200 concurrent findMany alternating tenants never cross', async () => {
    const results = await Promise.all(Array.from({ length: 200 }, (_, i) => {
      const g = i % 2 ? B.group : A.group;
      return rls.withRlsContext(rls.tenantRlsContext(g, 'test'), () =>
        prisma.node.findMany({ select: { groupId: true }, take: 3 })).then((rows) => ({ g, rows }));
    }));
    expect(results.every((r) => r.rows.length > 0)).toBe(true);
    expect(results.flatMap((r) => r.rows.filter((n) => n.groupId !== r.g))).toEqual([]);
  });

  it('same-tick findUnique across tenants and domains: each sees only what its own context admits', async () => {
    const find = (ctx: { groupId: string; domains: string }, id: string) =>
      rls.withRlsContext({ ...ctx, source: 'test' }, () => prisma.node.findUnique({ where: { id }, select: { id: true } }));
    const [crossA, crossB, narrow, ownA, ownB, wide] = await Promise.all([
      find({ groupId: A.group, domains: '*' }, B.node),
      find({ groupId: B.group, domains: '*' }, A.target),
      find({ groupId: A.group, domains: A.d1 }, A.source),
      find({ groupId: A.group, domains: '*' }, A.target),
      find({ groupId: B.group, domains: '*' }, B.node),
      find({ groupId: A.group, domains: `${A.d1},${A.d2}` }, A.source),
    ]);
    expect([crossA, crossB, narrow]).toEqual([null, null, null]);
    expect([ownA?.id, ownB?.id, wide?.id]).toEqual([A.target, B.node, A.source]);
  });

  it('an interactive transaction keeps its context', async () => {
    const out = await rls.withRlsContext({ groupId: A.group, domains: A.d1, source: 'test' }, () =>
      prisma.$transaction(async (tx) => [
        await tx.node.findFirst({ where: { id: A.source }, select: { id: true } }),
        await tx.node.findFirst({ where: { id: A.target }, select: { id: true } }),
      ]));
    expect(out).toEqual([null, { id: A.target }]);
  });
});

describe('T9 drift guard', () => {
  it('the boot check passes for the app role and the pinned fingerprint is the live one', async () => {
    const { checkRlsPosture } = await import('../../config/envGuard');
    const problems = await checkRlsPosture(prisma as never, rls.RLS_PROTECTED_TABLES, {});
    expect(problems).toEqual([]);
  });

  it('the protected-table list in code is exactly the set of tables with RLS on and policies', async () => {
    const on = (await app.query(
      `SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relrowsecurity ORDER BY 1`,
    )).rows.map((r: { relname: string }) => r.relname);
    const withPolicies = (await app.query(`SELECT DISTINCT tablename::text AS t FROM pg_policies WHERE schemaname = 'public' ORDER BY 1`))
      .rows.map((r: { t: string }) => r.t);
    expect(on).toEqual([...rls.RLS_PROTECTED_TABLES].sort());
    expect(withPolicies).toEqual([...rls.RLS_PROTECTED_TABLES].sort());
  });

  it('the boot check refuses the bypass role', async () => {
    const { checkRlsPosture } = await import('../../config/envGuard');
    const problems = await checkRlsPosture(system as never, rls.RLS_PROTECTED_TABLES, {});
    expect(problems).toEqual(expect.arrayContaining([expect.stringMatching(/neleus_system has BYPASSRLS/)]));
  });
});

describe('T10 bypass', () => {
  it('neleus_system sees both tenants', async () => {
    const rows = await system.$queryRaw<{ g: string }[]>`
      SELECT DISTINCT "groupId" AS g FROM "Node" WHERE "groupId" IN (${A.group}, ${B.group})`;
    expect(rows.map((r) => r.g).sort()).toEqual([A.group, B.group].sort());
  });

  it('neleus_app cannot SET ROLE neleus_system', async () => {
    expect(await sqlState(rolledBack(A.group, '*', (c) => c.query('SET LOCAL ROLE neleus_system')))).toBe('42501');
  });
});

describe('definer hardening', () => {
  it('the two core search triggers are SECURITY DEFINER, and every definer has pg_temp last on its search_path', async () => {
    const rows = (await app.query(
      `SELECT proname, prosecdef, proconfig FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'neleus\\_%' ORDER BY 1`,
    )).rows as { proname: string; prosecdef: boolean; proconfig: string[] | null }[];
    const definers = rows.filter((r) => r.prosecdef);
    // An installed extension may add definers of its own; it asserts its own set in its own tests.
    expect(definers.map((r) => r.proname)).toEqual(expect.arrayContaining(['neleus_node_search_trigger', 'neleus_workingdoc_search_trigger']));
    for (const d of definers) expect(d.proconfig).toEqual(['search_path=pg_catalog, public, pg_temp']);
  });

  it('the content returner, called with a foreign id, returns NULL; with an own id, a document', async () => {
    const q = `SELECT neleus_node_search_document($1) IS NULL AS empty`;
    expect(await asCtx(A.group, '*', q, [B.node])).toEqual([{ empty: true }]);
    expect(await asCtx(A.group, A.d1, q, [A.source])).toEqual([{ empty: true }]);
    expect(await asCtx(A.group, '*', q, [A.target])).toEqual([{ empty: false }]);
  });

  it('the directly callable refresh, with a foreign id, is refused; with an own id, it runs', async () => {
    const q = (c: Client, id: string) => c.query(`SELECT neleus_refresh_node_search_document($1)`, [id]);
    expect(await sqlState(rolledBack(A.group, '*', (c) => q(c, B.node)))).toBe('42501');
    expect(await sqlState(rolledBack(A.group, '*', (c) => q(c, A.target)))).toBe('ok');
  });

  it('the definer trigger keeps the index current for a narrowed writer', async () => {
    const token = `rlsh6probe${Date.now()}`;
    const hit = await rolledBack(A.group, A.d1, async (c) => {
      await c.query(`UPDATE "Node" SET name = name || ' ' || $1 WHERE id = $2`, [token, A.target]);
      return (await c.query(`SELECT "nodeId" FROM "NodeSearchDocument" WHERE document @@ plainto_tsquery(neleus_search_config(), $1)`, [token])).rows;
    });
    expect(hit).toEqual([{ nodeId: A.target }]);
  });
});

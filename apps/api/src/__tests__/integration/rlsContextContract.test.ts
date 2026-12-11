/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * RLS — the context contract.
 *
 * This suite needs no policies in the database: it proves the CONTEXT, which is what
 * the policies read. It asks Postgres for `current_setting('app.group_id')` where it can, and
 * otherwise reads the adapter's statement probe (which settings each statement was actually sent
 * under). It runs on two throwaway tenants of its own (helpers/rlsFixture.ts), removed in afterAll.
 *
 * Every negative has a positive twin — under a fail-closed design "never leaks" passes vacuously if
 * nothing runs. The same-tick twin uses a client WITHOUT the lookup rewrite and shows the batching hazard is
 * real, so the rewritten client's clean result means something.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import type { PrismaClient } from '@prisma/client';

// A pool of two: set before the adapter singleton is first built, hence the dynamic imports.
process.env.PG_POOL_MAX = '2';

type Probe = { sql: string; args: unknown[]; groupId?: string; domains?: string };
type Ctx = typeof import('../../lib/rlsContext');

let rls: Ctx;
let prisma: PrismaClient;
let unpatched: PrismaClient;
const seen: Probe[] = [];

let A: { group: string; node: string };
let B: { group: string; node: string };
let link: { sourceNodeId: string; targetNodeId: string; linkType: string; groupId: string } | undefined;
let fixture: import('../helpers/rlsFixture').RlsFixture | undefined;

// Names a protected table on purpose: only such statements are sent with the context (lib/pgAdapter.ts).
const setting = (c: PrismaClient) =>
  c.$queryRaw<{ g: string | null; d: string | null }[]>`
    SELECT current_setting('app.group_id', true) AS g, current_setting('app.domains', true) AS d
      FROM (SELECT 1) one LEFT JOIN "Node" n ON false`.then((r) => r[0]);
const bareSetting = (c: PrismaClient) =>
  c.$queryRaw<{ g: string | null }[]>`SELECT current_setting('app.group_id', true) AS g`.then((r) => r[0]);

/** True once the policies are on in the database under test. The same-tick twin then bites as data. */
let rlsOn = false;

const mentions = (p: Probe, id: string) => JSON.stringify(p.args).includes(id);

beforeAll(async () => {
  rls = await import('../../lib/rlsContext');
  const { createPrismaClient } = await import('../../lib/prismaFactory');
  const { pgAdapter } = await import('../../lib/pgAdapter');
  const { PrismaClient: Client } = await import('@prisma/client');
  prisma = createPrismaClient({ log: [] });
  unpatched = new Client({ adapter: pgAdapter(), log: [] });

  const { createRlsFixture } = await import('../helpers/rlsFixture');
  fixture = await createRlsFixture('rls-cc');
  A = { group: fixture.A.group, node: fixture.A.target };
  B = { group: fixture.B.group, node: fixture.B.node };
  link = fixture.link;
  rlsOn = (await prisma.$queryRaw<{ on: boolean }[]>`
    SELECT relrowsecurity AS on FROM pg_class WHERE oid = '"Node"'::regclass`)[0].on;
  rls.setRlsStatementProbe((e) => seen.push(e));
});

afterEach(() => {
  seen.length = 0;
  delete process.env.RLS_STRICT;
  delete process.env.RLS_CONTEXT;
});

afterAll(async () => {
  rls.setRlsStatementProbe(undefined);
  await fixture?.cleanup();
  await prisma.$disconnect();
  await unpatched.$disconnect();
});

describe('settings reach Postgres, transaction-locally', () => {
  it('a standalone statement runs under its context; with none, under nothing', async () => {
    const inA = await rls.withRlsContext(rls.tenantRlsContext(A.group, 'test'), () => setting(prisma));
    expect(inA).toEqual({ g: A.group, d: '*' });
    const narrow = await rls.withRlsContext({ groupId: B.group, domains: 'RISK,CTRL', source: 'test' }, () => setting(prisma));
    expect(narrow).toEqual({ g: B.group, d: 'RISK,CTRL' });
    // Positive twin of the reset: no context ⇒ nothing (NULL on a fresh connection, '' on a reused one).
    for (let i = 0; i < 6; i++) {
      const none = await setting(prisma);
      expect(none.g ?? '').toBe('');
    }
  });

  it('a statement naming no protected table is sent as-is, with no transaction around it', async () => {
    const r = await rls.withRlsContext(rls.tenantRlsContext(A.group, 'test'), () => bareSetting(prisma));
    expect(r.g ?? '').toBe('');
    expect(seen).toEqual([]);
  });

  it('a lazy domain list resolves once per context', async () => {
    let calls = 0;
    const ctx = { groupId: A.group, domains: rls.lazyDomains(async () => { calls++; return 'ORG'; }), source: 'test' };
    const [x, y] = await rls.withRlsContext(ctx, () => Promise.all([setting(prisma), setting(prisma)]));
    expect([x.d, y.d]).toEqual(['ORG', 'ORG']);
    expect(calls).toBe(1);
  });

  it('200 concurrent statements alternating A/B over a pool of two never cross', async () => {
    const results = await Promise.all(Array.from({ length: 200 }, (_, i) => {
      const g = i % 2 ? B.group : A.group;
      return rls.withRlsContext(rls.tenantRlsContext(g, 'test'), () => setting(prisma)).then((r) => [g, r.g]);
    }));
    expect(results.filter(([want, got]) => want !== got)).toEqual([]);
    expect(new Set(results.map(([, got]) => got))).toEqual(new Set([A.group, B.group]));
  });
});

describe('interactive transactions keep the context fixed at BEGIN', () => {
  it('statements inside see the BEGIN context, even when issued from a different one', async () => {
    const out = await rls.withRlsContext(rls.tenantRlsContext(A.group, 'test'), () =>
      prisma.$transaction(async (tx) => {
        const first = await setting(tx as unknown as PrismaClient);
        // A nested context must not move the transaction (its connection already carries A), and the
        // lookup must STAY in the transaction rather than be rewritten into a standalone findFirst.
        const node = await rls.withRlsContext(rls.tenantRlsContext(B.group, 'test'), () =>
          tx.node.findUnique({ where: { id: A.node }, select: { id: true } }));
        return { first, node };
      }));
    expect(out.first.g).toBe(A.group);
    expect(out.node?.id).toBe(A.node);
    const lookup = seen.filter((p) => mentions(p, A.node));
    expect(lookup.length).toBeGreaterThan(0);
    expect(lookup.every((p) => p.groupId === A.group)).toBe(true);
  });
});

describe('same-tick lookups from different requests', () => {
  const sameTick = (client: PrismaClient) => Promise.all([
    rls.withRlsContext(rls.tenantRlsContext(A.group, 'test'), () => client.node.findUnique({ where: { id: A.node }, select: { id: true } })),
    rls.withRlsContext(rls.tenantRlsContext(B.group, 'test'), () => client.node.findUnique({ where: { id: B.node }, select: { id: true } })),
  ]);

  it('positive twin: WITHOUT the rewrite, Prisma merges both into one statement under one context', async () => {
    const [a, b] = await sameTick(unpatched);
    const merged = seen.filter((p) => mentions(p, A.node) && mentions(p, B.node));
    expect(merged.length).toBe(1); // the hazard is real: B's lookup ran under A's settings (or vice versa)
    if (rlsOn) {
      // Under the policies the merged statement can only see ONE tenant, so the other caller is denied
      // its own row: the batching hazard as data, which is what the rewrite below prevents.
      expect([a?.id ?? null, b?.id ?? null].filter((x) => x === null).length).toBe(1);
    } else {
      expect([a?.id, b?.id]).toEqual([A.node, B.node]);
    }
  });

  it('WITH the rewrite, each lookup is its own statement under its own context', async () => {
    const [a, b] = await sameTick(prisma);
    expect([a?.id, b?.id]).toEqual([A.node, B.node]);
    expect(seen.filter((p) => mentions(p, A.node) && mentions(p, B.node))).toEqual([]);
    const forA = seen.filter((p) => mentions(p, A.node));
    const forB = seen.filter((p) => mentions(p, B.node));
    expect(forA.length).toBe(1);
    expect(forB.length).toBe(1);
    expect(forA[0].groupId).toBe(A.group);
    expect(forB[0].groupId).toBe(B.group);
  });

  it('findUniqueOrThrow keeps its P2025, and a compound unique key still finds its row', async () => {
    await expect(rls.withRlsContext(rls.tenantRlsContext(A.group, 'test'), () =>
      prisma.node.findUniqueOrThrow({ where: { id: 'no-such-node' } }))).rejects.toMatchObject({ code: 'P2025' });
    if (!link) return;
    const where = { sourceNodeId_targetNodeId_linkType: { sourceNodeId: link.sourceNodeId, targetNodeId: link.targetNodeId, linkType: link.linkType as any } };
    const viaRewrite = await rls.withRlsContext(rls.tenantRlsContext(link.groupId, 'test'), () =>
      prisma.nodeLink.findUnique({ where, select: { sourceNodeId: true, targetNodeId: true } }));
    // A lone call, so nothing to batch with; in its context so the policies admit the row.
    const direct = await rls.withRlsContext(rls.tenantRlsContext(link.groupId, 'test'), () =>
      unpatched.nodeLink.findUnique({ where, select: { sourceNodeId: true, targetNodeId: true } }));
    expect(direct).not.toBeNull();
    expect(viaRewrite).toEqual(direct);
  });

  // The rewrite must cover the satellite (ring) tables too, not only the first four protected tables.
  it('the rewrite covers every protected table, the satellite ring included', async () => {
    const { RLS_UNBATCHED_MODELS } = await import('../../lib/prismaFactory');
    expect([...RLS_UNBATCHED_MODELS].sort()).toEqual(
      rls.RLS_PROTECTED_TABLES.map((t) => t[0].toLowerCase() + t.slice(1)).sort());
    for (const model of RLS_UNBATCHED_MODELS) expect(typeof (prisma as any)[model]?.findFirst).toBe('function');
  });

  it('a ring table (NodeWorkingDoc): same-tick lookups merge without the rewrite, never with it', async () => {
    const tick = (client: PrismaClient) => Promise.all([
      rls.withRlsContext(rls.tenantRlsContext(A.group, 'test'), () => client.nodeWorkingDoc.findUnique({ where: { nodeId: A.node }, select: { id: true } })),
      rls.withRlsContext(rls.tenantRlsContext(B.group, 'test'), () => client.nodeWorkingDoc.findUnique({ where: { nodeId: B.node }, select: { id: true } })),
    ]);
    seen.length = 0;
    await tick(unpatched);
    expect(seen.filter((p) => mentions(p, A.node) && mentions(p, B.node)).length).toBe(1); // positive twin
    seen.length = 0;
    await tick(prisma);
    expect(seen.filter((p) => mentions(p, A.node) && mentions(p, B.node))).toEqual([]);
    expect(seen.find((p) => mentions(p, A.node))?.groupId).toBe(A.group);
    expect(seen.find((p) => mentions(p, B.node))?.groupId).toBe(B.group);
  });
});

describe('modes', () => {
  it('observe logs context-less SQL on a protected table; strict refuses it; unprotected tables pass', async () => {
    rls.resetRlsObserveStats();
    await prisma.node.findFirst({ select: { id: true } });
    expect(rls.rlsObserveStats().some((s) => s.key.includes('"Node"'))).toBe(true);
    await prisma.user.findFirst({ select: { id: true } });
    expect(rls.rlsObserveStats().some((s) => s.key.includes('"User"'))).toBe(false);

    process.env.RLS_STRICT = '1';
    await expect(prisma.node.findFirst({ select: { id: true } })).rejects.toThrow(/RLS_STRICT/);
    await expect(prisma.user.findFirst({ select: { id: true } })).resolves.toBeDefined();
    // Positive twin: strict mode is satisfied by a context.
    await expect(rls.withRlsContext(rls.tenantRlsContext(A.group, 'test'), () =>
      prisma.node.findFirst({ select: { id: true } }))).resolves.toBeDefined();
  });

  it('RLS_CONTEXT=off is a pass-through: no settings are sent', async () => {
    process.env.RLS_CONTEXT = 'off';
    const r = await rls.withRlsContext(rls.tenantRlsContext(A.group, 'test'), () => setting(prisma));
    expect(r.g ?? '').toBe('');
    expect(seen).toEqual([]);
  });

  it('a cron entry refuses to start inside a request context', () => {
    expect(() => rls.withRlsContext(rls.tenantRlsContext(A.group, 'test'), () => rls.assertNoRlsContext('x'))).toThrow(/x started inside an RLS context/);
    expect(() => rls.assertNoRlsContext('x')).not.toThrow();
  });
});

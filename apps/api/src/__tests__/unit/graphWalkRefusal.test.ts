/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * graphWalkRefusal.test.ts — the graph-walk refusal battery, rows 1, 2, 4 and 5, as hermetic guards.
 *
 * The behaviour is proven against Postgres in the integration suite (traverseDomainGate.test.ts). That
 * suite needs a database, so it is evidence where one lives; these rows need nothing, so they watch on
 * every run. They drive the REAL walk functions with a capturing client and assert the refusal is
 * built into the query itself: every recursive step carries the gate, so removing one turns this red.
 *
 *   1  a node in another group, one PARENT hop from an authorised anchor → never entered
 *   2  a node in another group, one LINK hop from an authorised anchor   → never entered
 *   4  an org-scoped caller gets the same refusals: the set every walk runs in is built with the scope
 *   5  a malformed or cyclic chain terminates: depth/hop caps clamp, and every step carries a cycle guard
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const queries: Array<{ sql: string; values: unknown[] }> = [];
const findManyArgs: any[] = [];
vi.mock('../../services/node/client', () => ({
  prisma: {
    $queryRaw: vi.fn(async (q: any) => { queries.push({ sql: q.sql.replace(/\s+/g, ' '), values: q.values }); return []; }),
    node: { findMany: vi.fn(async (a: any) => { findManyArgs.push(a); return [{ id: 'scoped-1' }]; }) },
  },
}));

import { lineageCandidateIds, LINEAGE_MAX_DEPTH_CEILING } from '../../services/search/lineage';
import { crossDomainCandidateIds, LINK_MAX_HOPS_CEILING } from '../../services/search/crossDomain';
import { resolveAuthorisedSet } from '../../services/search/authorisedSet';

const AUTHORISED = ['anchor', 'mine'];
const authorised = { ids: AUTHORISED, has: (i: string) => AUTHORISED.includes(i), size: AUTHORISED.length };
const between = (s: string, from: string, to: string) => s.slice(s.indexOf(from), s.indexOf(to, s.indexOf(from)));

beforeEach(() => { queries.length = 0; findManyArgs.length = 0; });

describe('row 1 — lineage never enters a node outside the caller group or set', () => {
  it('both recursive steps require the caller group AND membership of the authorised set', async () => {
    await lineageCandidateIds({ groupId: 'g1', anchorId: 'anchor', direction: 'both', authorised });
    const { sql, values } = queries[0];
    for (const step of [between(sql, 'JOIN down d', ' up AS ('), between(sql, 'JOIN up u', 'family AS')]) {
      expect(step).toContain('n."groupId" = ?');
      expect(step).toContain('n."id" IN (?,?)');
    }
    expect(values.filter((v) => v === 'g1').length).toBeGreaterThanOrEqual(4); // seed + step, each arm
  });

  it('an anchor outside the set returns zero without querying at all', async () => {
    const r = await lineageCandidateIds({ groupId: 'g1', anchorId: 'foreign', direction: 'both', authorised });
    expect(r.ids).toEqual([]);
    expect(queries).toHaveLength(0);
  });
});

describe('row 2 — link search never enters a node outside the set', () => {
  it('the seed and every recursive step test membership of the authorised set', async () => {
    await crossDomainCandidateIds({ groupId: 'g1', anchorId: 'anchor', direction: 'both', authorised } as any);
    const { sql, values } = queries[0];
    const seed = between(sql, 'FROM "Node" n', 'UNION ALL');
    const step = between(sql, 'FROM "NodeLink" l', 'best AS');
    expect(seed).toContain('n."groupId" = ?');
    expect(seed).toContain('n."id" IN (?,?)');
    expect(step).toMatch(/END IN \(\?,\?\)/); // the NEXT node, whichever end it is, must be authorised
    expect(values.filter((v) => v === 'mine').length).toBe(2); // the set is bound into seed and step
  });

  it('an anchor outside the set returns zero without querying at all', async () => {
    const r = await crossDomainCandidateIds({ groupId: 'g1', anchorId: 'foreign', direction: 'both', authorised } as any);
    expect(r.ids).toEqual([]);
    expect(queries).toHaveLength(0);
  });
});

describe('row 4 — an org-scoped caller walks only inside their scope', () => {
  it('the authorised set is resolved with the org scope in its where clause', async () => {
    const set = await resolveAuthorisedSet({ groupId: 'g1', orgUnitScopeNodeIds: ['unit-1'], includeDeleted: true });
    const where = JSON.stringify(findManyArgs[0].where);
    expect(where).toContain('"groupId":"g1"');
    expect(where).toContain('unit-1');
    expect(set.ids).toEqual(['scoped-1']); // the walk's set is exactly what the scoped query returned
  });

  it('every graph-walk route builds its set with the caller org scope and grants', () => {
    const routes = ['routes/nodes/lineageSearch.ts', 'routes/nodes/linkSearch.ts', 'routes/nodes/links.ts', 'routes/nodes/hierarchy.ts'];
    for (const rel of routes) {
      const src = fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
      const call = src.slice(src.indexOf('resolveAuthorisedSet({'), src.indexOf('});', src.indexOf('resolveAuthorisedSet({')));
      expect(call, `${rel} must resolve an authorised set`).not.toBe('');
      expect(call, `${rel} must pass the org scope`).toContain('orgUnitScopeNodeIds');
      expect(call, `${rel} must pass the private-floor exclusion`).toContain('excludeNodeIds');
      expect(call, `${rel} must pass the domain read grants`).toContain('readableDomainCodes');
    }
  });
});

describe('row 5 — a cyclic or runaway chain terminates', () => {
  it('lineage clamps depth to the ceiling and guards both arms against cycles', async () => {
    await lineageCandidateIds({ groupId: 'g1', anchorId: 'anchor', direction: 'both', authorised, maxDepth: 10_000 });
    const { sql, values } = queries[0];
    expect(values).toContain(LINEAGE_MAX_DEPTH_CEILING);
    expect(values).not.toContain(10_000);
    expect(between(sql, 'JOIN down d', ' up AS (')).toContain('NOT (n."id" = ANY(d.path))');
    expect(between(sql, 'JOIN up u', 'family AS')).toContain('NOT (n."id" = ANY(u.path))');
  });

  it('link search clamps hops to the ceiling and guards the step against cycles', async () => {
    await crossDomainCandidateIds({ groupId: 'g1', anchorId: 'anchor', direction: 'both', authorised, maxHops: 10_000 } as any);
    const { sql, values } = queries[0];
    expect(values).toContain(LINK_MAX_HOPS_CEILING);
    expect(values).not.toContain(10_000);
    expect(between(sql, 'FROM "NodeLink" l', 'best AS')).toMatch(/NOT \(.* = ANY\(w\.path_nodes\)\)/);
  });
});

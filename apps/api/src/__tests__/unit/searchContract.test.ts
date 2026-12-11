/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The search contract.
 *
 * Two jobs, and the first one is the whole point:
 *
 *  1. UNCHANGED BEHAVIOUR. `buildNodeWhereClause` now generates its free-text OR array from
 *     DIRECT_SEARCH_FIELDS instead of a hand-written literal. The literal is transcribed here ONCE, as
 *     the frozen expected value, and the generated clause is compared against it structurally. If a
 *     field is added to the table without anyone intending a behaviour change, this fails. (A
 *     transcription in a test proves the logic and never its reachability — so the reachability half
 *     is covered by the live refusal probes in the integration suite, not by this file.)
 *
 *  2. THE MODE SWITCH REFUSES. Every non-`direct` mode must refuse on the flat route, and it must
 *     refuse for the RIGHT reason: wrong-surface names the anchored route, not-implemented says why
 *     the mode is unavailable. The failure this guards against is the silent fallback — a `mode=lineage` request
 *     answered with flat hits, which is indistinguishable from a working feature until an auditor
 *     asks why an unrelated node is in an ancestry result.
 */
import { describe, it, expect } from 'vitest';

import { buildNodeWhereClause } from '../../services/node/where';
import {
  SEARCH_MODES,
  MODE_SURFACE,
  DIRECT_SEARCH_FIELDS,
  resolveSearchMode,
  buildDirectSearchOr,
  explainDirectMatch,
  NAME_SEARCH_ONLY,
} from '../../services/search/contract';
import { registerSemanticSearch, resetSemanticSearchForTests } from '../../services/search/semanticProvider';
const T5 = 'T'.repeat(5); // a dummy tenant code, assembled so no full record id sits in source

const LIST_ROUTE = 'GET /api/nodes';
const GROUP = 'group-1';

/**
 * The hand-written literal the generated clause replaced in where.ts, transcribed verbatim. Do not "tidy" it — its value is
 * that it was written by hand from the pre-change file.
 */
function legacySearchOr(term: string) {
  const textFilter = { contains: term, mode: 'insensitive' as const };
  return [
    { name: textFilter },
    { description: textFilter },
    { omnitrexId: textFilter },
    { sourceId: textFilter },
    { head: { OR: [{ firstName: textFilter }, { lastName: textFilter }] } },
    { assignee: { OR: [{ firstName: textFilter }, { lastName: textFilter }] } },
    { delegate: { OR: [{ firstName: textFilter }, { lastName: textFilter }] } },
    { orgUnit: { name: textFilter } },
  ];
}

function legacyNameSearchOr(term: string) {
  return [
    { name: { contains: term, mode: 'insensitive' } },
    { description: { contains: term, mode: 'insensitive' } },
  ];
}

describe('unchanged behaviour — the generated where clause equals the literal it replaced', () => {
  it('free-text search produces the hand-written OR array, in the hand-written order', () => {
    const where = buildNodeWhereClause({ groupId: GROUP, search: 'engineering' });

    expect(where).toEqual({
      groupId: GROUP,
      isActive: true,
      AND: [{ OR: legacySearchOr('engineering') }],
    });
  });

  it('nameSearch stays the narrow name+description subset', () => {
    const where = buildNodeWhereClause({ groupId: GROUP, nameSearch: 'engineering' });

    expect(where).toEqual({
      groupId: GROUP,
      isActive: true,
      AND: [{ OR: legacyNameSearchOr('engineering') }],
    });
  });

  it('search still composes with org-scope and the private-floor exclusion (narrowing only)', () => {
    const where = buildNodeWhereClause({
      groupId: GROUP,
      search: 'risk',
      orgUnitScopeNodeIds: ['org-1', 'org-2'],
      excludeNodeIds: ['private-1'],
    });

    // Three AND members, in order: the text OR, the org-scope OR, the private-floor NOT.
    expect(Array.isArray(where.AND)).toBe(true);
    const and = where.AND as any[];
    expect(and).toHaveLength(3);
    expect(and[0]).toEqual({ OR: legacySearchOr('risk') });
    expect(and[2]).toEqual({ NOT: { id: { in: ['private-1'] } } });
    // The tenant lock is never conditional on the search path.
    expect(where.groupId).toBe(GROUP);
  });

  it('no search term ⇒ no text condition at all', () => {
    expect(buildNodeWhereClause({ groupId: GROUP })).toEqual({ groupId: GROUP, isActive: true });
  });

  it('the narrowed builder is a strict subset of the full one', () => {
    const full = buildDirectSearchOr('x');
    const narrowed = buildDirectSearchOr('x', NAME_SEARCH_ONLY);
    expect(narrowed).toHaveLength(2);
    for (const condition of narrowed) expect(full).toContainEqual(condition);
  });
});

describe('pre-resolved candidate ids intersect, and can only narrow', () => {
  it('candidate ids REPLACE the text OR — the unindexable predicate is not re-run', () => {
    const where = buildNodeWhereClause({ groupId: GROUP, search: 'engineering', searchNodeIds: ['a', 'b'] });

    expect(where).toEqual({
      groupId: GROUP,
      isActive: true,
      AND: [{ id: { in: ['a', 'b'] } }],
    });
  });

  it('an EMPTY candidate set means a real zero, not "no filter"', () => {
    // The bug this pins: treating [] as falsy and dropping the condition would turn a search with no
    // matches into a search with no filter — every node in the tenant, presented as search results.
    const where = buildNodeWhereClause({ groupId: GROUP, search: 'nothing-matches', searchNodeIds: [] });
    expect(where.AND).toEqual([{ id: { in: [] } }]);
  });

  it('the id set is AND-APPENDED, never assigned to where.id', () => {
    // where.id is written by the ORG-scope branch and by the ownership filter in query.ts. Assigning
    // here would silently clobber one of them — the columnFilters-overwrite bug, repeated.
    const where = buildNodeWhereClause({
      groupId: GROUP,
      searchNodeIds: ['a'],
      domainCode: 'ORG',
      orgUnitScopeNodeIds: ['org-1'],
    });
    expect(where.id).toEqual({ in: ['org-1'] });      // the ORG-scope branch still owns where.id
    expect(where.AND).toContainEqual({ id: { in: ['a'] } });
  });

  it('the private-floor exclusion still composes on top of a candidate set', () => {
    const where = buildNodeWhereClause({
      groupId: GROUP,
      searchNodeIds: ['a', 'b'],
      excludeNodeIds: ['private-1'],
    });
    const and = where.AND as any[];
    expect(and).toContainEqual({ id: { in: ['a', 'b'] } });
    expect(and).toContainEqual({ NOT: { id: { in: ['private-1'] } } });
    expect(where.groupId).toBe(GROUP);
  });

  it('without candidate ids the legacy predicate is used unchanged — the fallback path', () => {
    const where = buildNodeWhereClause({ groupId: GROUP, search: 'engineering' });
    expect(where.AND).toEqual([{ OR: legacySearchOr('engineering') }]);
  });
});

describe('the family restriction intersects, it never substitutes', () => {
  it('lineage ids and search ids are TWO narrowings, both applied', () => {
    // The bug this pins: folding the family into `searchNodeIds` (or the reverse) would make the
    // second write win, so "search within this family" would quietly become one or the other.
    const where = buildNodeWhereClause({
      groupId: GROUP,
      searchNodeIds: ['hit-1', 'hit-2'],
      lineageNodeIds: ['kin-1', 'hit-1'],
    });
    const and = where.AND as any[];
    expect(and).toContainEqual({ id: { in: ['hit-1', 'hit-2'] } });
    expect(and).toContainEqual({ id: { in: ['kin-1', 'hit-1'] } });
  });

  it('an EMPTY family means a real zero, not "no filter"', () => {
    // A leaf node with no parent and no children must return nothing. Dropping the condition would
    // turn a lineage search into a flat one — the silent fallback, one layer further down.
    const where = buildNodeWhereClause({ groupId: GROUP, lineageNodeIds: [] });
    expect(where.AND).toEqual([{ id: { in: [] } }]);
  });

  it('the family is AND-APPENDED, so ORG scope and the private floor both still apply', () => {
    const where = buildNodeWhereClause({
      groupId: GROUP,
      lineageNodeIds: ['kin-1'],
      domainCode: 'ORG',
      orgUnitScopeNodeIds: ['org-1'],
      excludeNodeIds: ['private-1'],
    });
    expect(where.id).toEqual({ in: ['org-1'] });        // ORG-scope branch still owns where.id
    const and = where.AND as any[];
    expect(and).toContainEqual({ id: { in: ['kin-1'] } });
    expect(and).toContainEqual({ NOT: { id: { in: ['private-1'] } } });
  });

  it('absent lineage ids leave the clause untouched — the flat route is unaffected', () => {
    const where = buildNodeWhereClause({ groupId: GROUP });
    expect(where.AND).toBeUndefined();
  });
});

describe('the mode switch refuses rather than falling back', () => {
  it('absent mode resolves to direct — the compatibility guarantee', () => {
    for (const raw of [undefined, null, '']) {
      const resolved = resolveSearchMode(raw, LIST_ROUTE);
      expect(resolved).toEqual({ ok: true, mode: 'direct' });
    }
  });

  it('mode=direct is served here', () => {
    expect(resolveSearchMode('direct', LIST_ROUTE)).toEqual({ ok: true, mode: 'direct' });
    expect(resolveSearchMode('DIRECT', LIST_ROUTE)).toEqual({ ok: true, mode: 'direct' });
  });

  it('an unknown mode is a 400, not a silent direct search', () => {
    const resolved = resolveSearchMode('lineag', LIST_ROUTE);
    expect(resolved.ok).toBe(false);
    if (resolved.ok) return;
    expect(resolved.refusal.status).toBe(400);
    expect(resolved.refusal.code).toBe('UNKNOWN_SEARCH_MODE');
  });

  it('an anchored mode asked for on the flat route is refused AND told where to go', () => {
    for (const mode of ['lineage', 'cross-domain'] as const) {
      const resolved = resolveSearchMode(mode, LIST_ROUTE);
      expect(resolved.ok).toBe(false);
      if (resolved.ok) continue;
      expect(resolved.refusal.status).toBe(400);
      expect(resolved.refusal.code).toBe('MODE_WRONG_SURFACE');
      expect(resolved.refusal.route).toBe(MODE_SURFACE[mode].route);
    }
  });

  it('semantic is implemented exactly while an installed extension provides it', () => {
    // The core declares the mode; an extension brings it (services/search/semanticProvider.ts).
    resetSemanticSearchForTests();
    try {
      const refused = resolveSearchMode('semantic', MODE_SURFACE.semantic.route);
      expect(refused.ok).toBe(false);
      if (refused.ok) return;
      expect(refused.refusal.status).toBe(501);
      expect(refused.refusal.code).toBe('MODE_NOT_IMPLEMENTED');
      expect(refused.refusal.message).toContain(MODE_SURFACE.semantic.unavailable);

      registerSemanticSearch({ candidateIds: async () => { throw new Error('not called'); } });
      expect(resolveSearchMode('semantic', MODE_SURFACE.semantic.route)).toEqual({ ok: true, mode: 'semantic' });
    } finally {
      resetSemanticSearchForTests();
    }
  });

  it('every declared mode has a surface, and the core builds exactly the three non-extension modes', () => {
    for (const mode of SEARCH_MODES) {
      expect(MODE_SURFACE[mode].route).toBeTruthy();
      expect(MODE_SURFACE[mode].unavailable).toBeTruthy();
    }
    // Pinned as a literal so flipping a mode to `implemented` is a DELIBERATE edit here, in the same
    // commit as the surface. An `implemented` that drifts ahead of its route is the silent fallback
    // this whole contract exists to prevent — the 501 disappears while nothing serves the mode.
    resetSemanticSearchForTests();
    const implemented = SEARCH_MODES.filter((m) => MODE_SURFACE[m].implemented);
    expect(implemented).toEqual(['direct', 'lineage', 'cross-domain']);
  });

  it('cross-domain is served on its own anchored route, and direct is refused there', () => {
    const route = MODE_SURFACE['cross-domain'].route;
    expect(resolveSearchMode('cross-domain', route)).toEqual({ ok: true, mode: 'cross-domain' });
    const wrong = resolveSearchMode('direct', route);
    expect(wrong.ok).toBe(false);
    if (wrong.ok) return;
    expect(wrong.refusal.code).toBe('MODE_WRONG_SURFACE');
    expect(wrong.refusal.route).toBe('GET /api/nodes');
  });

  it('the two anchored modes do not answer for each other', () => {
    // Both are implemented now, so "is it built?" no longer distinguishes them — only the surface
    // does. A lineage request served by the link route would return link hits tagged as ancestry.
    const onLink = resolveSearchMode('lineage', MODE_SURFACE['cross-domain'].route);
    const onLineage = resolveSearchMode('cross-domain', MODE_SURFACE.lineage.route);
    for (const [r, want] of [[onLink, MODE_SURFACE.lineage.route], [onLineage, MODE_SURFACE['cross-domain'].route]] as const) {
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.refusal.code).toBe('MODE_WRONG_SURFACE');
      expect(r.refusal.route).toBe(want);
    }
  });

  it('lineage is served on its own anchored route, and direct is refused there', () => {
    const route = MODE_SURFACE.lineage.route;
    expect(resolveSearchMode('lineage', route)).toEqual({ ok: true, mode: 'lineage' });
    // The handler defaults the absent parameter to `lineage` before calling in — the surface serves
    // the mode it exists for. Asked for `direct` here, it must name the flat route rather than answer.
    const wrong = resolveSearchMode('direct', route);
    expect(wrong.ok).toBe(false);
    if (wrong.ok) return;
    expect(wrong.refusal.status).toBe(400);
    expect(wrong.refusal.code).toBe('MODE_WRONG_SURFACE');
    expect(wrong.refusal.route).toBe('GET /api/nodes');
  });

  it('an anchored mode never claims the anchorless route', () => {
    for (const mode of SEARCH_MODES) {
      const surface = MODE_SURFACE[mode];
      if (surface.anchored) expect(surface.route).toContain(':id');
      else expect(surface.route).not.toContain(':id');
    }
  });
});

describe('the match explainer reads the same table the query does', () => {
  const node = {
    name: 'Payment Processing',
    description: 'Core clearing flow',
    omnitrexId: `${T5}-PROC-${'0'.repeat(5)}42`,
    sourceId: 'SAP-9931',
    head: { firstName: 'Ada', lastName: 'Lovelace' },
    assignee: null,
    delegate: null,
    orgUnit: { name: 'Engineering' },
  };

  it('reports the field that matched, with its value', () => {
    expect(explainDirectMatch(node, 'clearing')).toEqual({
      mode: 'direct',
      field: 'description',
      value: 'Core clearing flow',
    });
    expect(explainDirectMatch(node, 'engineer')).toEqual({
      mode: 'direct',
      field: 'orgUnit',
      value: 'Engineering',
    });
    expect(explainDirectMatch(node, 'lovelace')).toEqual({
      mode: 'direct',
      field: 'head',
      value: 'Ada Lovelace',
    });
  });

  it('matching is case-insensitive, like the query', () => {
    expect(explainDirectMatch(node, 'PAYMENT')?.field).toBe('name');
  });

  it('reports the FIRST field in declaration order — the order the SQL OR is built in', () => {
    const ambiguous = { name: 'Engineering', orgUnit: { name: 'Engineering' } };
    expect(explainDirectMatch(ambiguous, 'engineering')?.field).toBe('name');
    expect(DIRECT_SEARCH_FIELDS[0].field).toBe('name');
  });

  it('returns null instead of guessing when nothing matched', () => {
    // Legitimate: a node can be in the result set via a column filter, not the text term.
    expect(explainDirectMatch(node, 'zzz-no-such-term')).toBeNull();
    expect(explainDirectMatch(node, '')).toBeNull();
  });

  it('survives the masked/partial node shapes the list path can hand it', () => {
    expect(explainDirectMatch({}, 'x')).toBeNull();
    expect(explainDirectMatch({ head: null, orgUnit: undefined }, 'x')).toBeNull();
    expect(explainDirectMatch({ name: null, description: 'ok' }, 'ok')?.field).toBe('description');
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Unit: domain read permission belongs in the where clause, not only in a middleware
 * that fires when the caller happens to name a domain.
 *
 * WHAT THIS PINS, AND WHY IT IS A UNIT TEST. The live proof is the integration suite
 * (traverseDomainGate.test.ts) — a real restricted principal against a real handler. What CANNOT be
 * seen there is the SHAPE of the clause, and the shape is where this class of bug hides:
 *
 *   · assigning to `where.domainCode` instead of AND-appending would WIDEN a caller's own domain
 *     filter back out to everything they may read — a narrowing that quietly un-narrows;
 *   · treating `[]` as "no restriction" would turn "may read nothing" into "may read everything",
 *     which is the exact silent-fallback failure this clause exists to prevent;
 *   · a later filter overwriting `where.AND` would remove the gate while every route still reads as
 *     though it passed one in.
 *
 * All three go green on any integration test whose fixture happens not to exercise them. So they are
 * asserted here, against the clause itself, with no database in the way.
 */
import { describe, it, expect } from 'vitest';
import { buildNodeWhereClause } from '../../services/node/where';

const GROUP = 'group-1';
const andOf = (where: any) => (Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []);

describe('readableDomainCodes is an authorisation clause, not a filter', () => {
  it('undefined adds nothing — the unrestricted (ADMIN) query is byte-identical to before', () => {
    // If this ever fails, every ADMIN read changed shape, and the performance story with it.
    expect(buildNodeWhereClause({ groupId: GROUP })).toEqual({ groupId: GROUP, isActive: true });
  });

  it('a grant set AND-appends, and does NOT touch where.domainCode', () => {
    const where = buildNodeWhereClause({ groupId: GROUP, readableDomainCodes: ['ORG', 'PROC'] });
    expect(andOf(where)).toContainEqual({ domainCode: { in: ['ORG', 'PROC'] } });
    // The key stays free for the caller's own narrowing — see the next test for why that matters.
    expect(where.domainCode).toBeUndefined();
  });

  it('AN EMPTY GRANT SET RETURNS NOTHING — [] is an answer, not a missing one', () => {
    // The load-bearing assertion of the whole finding. "May read nothing" must not degrade to "no
    // restriction"; an `in: []` matches zero rows, which is the intended and only safe reading.
    const where = buildNodeWhereClause({ groupId: GROUP, readableDomainCodes: [] });
    expect(andOf(where)).toContainEqual({ domainCode: { in: [] } });
  });

  it("a caller's own domain filter INTERSECTS with the grant set — it cannot widen it", () => {
    // The caller asks for RISK; they may read ORG and PROC. Both conditions stand, so the result is
    // empty rather than "all of RISK". Had the grant set been assigned to where.domainCode it would
    // have REPLACED the RISK narrowing and returned everything readable instead.
    const where = buildNodeWhereClause({
      groupId: GROUP,
      domainCode: 'RISK',
      readableDomainCodes: ['ORG', 'PROC'],
    });
    expect(where.domainCode).toBe('RISK');
    expect(andOf(where)).toContainEqual({ domainCode: { in: ['ORG', 'PROC'] } });
  });

  it('the same holds for a multi-domain query (domainCodes)', () => {
    const where = buildNodeWhereClause({
      groupId: GROUP,
      domainCodes: ['ORG', 'RISK'],
      readableDomainCodes: ['ORG'],
    });
    expect(where.domainCode).toEqual({ in: ['ORG', 'RISK'] });
    expect(andOf(where)).toContainEqual({ domainCode: { in: ['ORG'] } });
  });
});

describe('it survives everything else the clause accumulates', () => {
  it('a column filter does not clobber it', () => {
    const where = buildNodeWhereClause({
      groupId: GROUP,
      readableDomainCodes: ['ORG'],
      columnFilters: [{ column: 'name', operator: 'contains', value: 'x' }],
    });
    const and = andOf(where);
    expect(and).toContainEqual({ domainCode: { in: ['ORG'] } });
    expect(and).toContainEqual({ name: { contains: 'x', mode: 'insensitive' } });
  });

  it('org-unit scope, the private floor and the grant set all coexist', () => {
    // Four independent authorisation narrowings on one query. Each has its own history of being
    // silently dropped by the next one added, so they are asserted together rather than singly.
    const where = buildNodeWhereClause({
      groupId: GROUP,
      domainCodes: ['ORG', 'PROC'], // multi-domain → org scope becomes an AND condition
      orgUnitScopeNodeIds: ['scope1'],
      excludeNodeIds: ['personal'],
      readableDomainCodes: ['ORG'],
    });
    const and = andOf(where);
    expect(and).toContainEqual({ domainCode: { in: ['ORG'] } });
    expect(and).toContainEqual({ NOT: { id: { in: ['personal'] } } });
    expect(and.map((c: any) => JSON.stringify(c)).some((s: string) => s.includes('scope1'))).toBe(true);
    expect(where.groupId).toBe(GROUP);
  });

  it('and it composes with the search, lineage and link candidate-id sets rather than replacing them', () => {
    // The search modes narrow by id; this narrows by domain. Both must apply — a lineage search run
    // by a restricted caller is "this family AND what I may read", never one or the other.
    const where = buildNodeWhereClause({
      groupId: GROUP,
      searchNodeIds: ['a'],
      lineageNodeIds: ['b'],
      linkNodeIds: ['c'],
      readableDomainCodes: ['ORG'],
    });
    const and = andOf(where);
    expect(and).toContainEqual({ id: { in: ['a'] } });
    expect(and).toContainEqual({ id: { in: ['b'] } });
    expect(and).toContainEqual({ id: { in: ['c'] } });
    expect(and).toContainEqual({ domainCode: { in: ['ORG'] } });
  });
});

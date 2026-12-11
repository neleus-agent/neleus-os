/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Private-floor gate — the authorization truth table + the where-clause exclusion
 * shape. No DB: canSeePrivateFloor is pure, and buildNodeWhereClause builds a plain object.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { canSeePrivateFloor, floorRequesterFrom } from '../../services/node/privateFloor';
import { buildNodeWhereClause } from '../../services/node/where';

describe('canSeePrivateFloor', () => {
  const saved = process.env.NELEUS_INSTALL_MODE;
  beforeEach(() => {
    delete process.env.NELEUS_INSTALL_MODE;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.NELEUS_INSTALL_MODE;
    else process.env.NELEUS_INSTALL_MODE = saved;
  });

  it('ADMIN + no install mode → true', () => {
    delete process.env.NELEUS_INSTALL_MODE;
    expect(canSeePrivateFloor({ role: 'ADMIN' })).toBe(true);
  });

  it('ADMIN + install=business → false', () => {
    process.env.NELEUS_INSTALL_MODE = 'business';
    expect(canSeePrivateFloor({ role: 'ADMIN' })).toBe(false);
  });

  it('ADMIN + install=full → true', () => {
    process.env.NELEUS_INSTALL_MODE = 'full';
    expect(canSeePrivateFloor({ role: 'ADMIN' })).toBe(true);
  });

  it('EDITOR + full → false', () => {
    process.env.NELEUS_INSTALL_MODE = 'full';
    expect(canSeePrivateFloor({ role: 'EDITOR' })).toBe(false);
  });

  it('VIEWER + full → false', () => {
    process.env.NELEUS_INSTALL_MODE = 'full';
    expect(canSeePrivateFloor({ role: 'VIEWER' })).toBe(false);
  });

  it('ADMIN + isPlatformStaff:true → false', () => {
    process.env.NELEUS_INSTALL_MODE = 'full';
    expect(canSeePrivateFloor({ role: 'ADMIN', isPlatformStaff: true })).toBe(false);
  });

  // The acting agent must hold the PERSONAL floor too.
  it('ADMIN acting through an agent WITHOUT the PERSONAL floor → false', () => {
    expect(canSeePrivateFloor({ role: 'ADMIN' }, ['GRC'])).toBe(false);
  });

  it('ADMIN acting through an agent WITH the PERSONAL floor → true', () => {
    expect(canSeePrivateFloor({ role: 'ADMIN' }, ['GRC', 'PERSONAL'])).toBe(true);
  });

  it('an agent that acts but cannot be resolved (null) → false, fail closed', () => {
    expect(canSeePrivateFloor({ role: 'ADMIN' }, null)).toBe(false);
  });

  it('a PERSONAL-floor agent never lifts a non-ADMIN human', () => {
    expect(canSeePrivateFloor({ role: 'EDITOR' }, ['PERSONAL'])).toBe(false);
  });
});

describe('floorRequesterFrom', () => {
  it('reads the resolved acting agent first, then a delegation token (it wins over the header), then the header', () => {
    expect(floorRequesterFrom({ user: { role: 'ADMIN' }, actingAgentId: 'a1', headers: { 'x-acting-agent-id': 'b2', 'x-delegation-token': 't' } }))
      .toMatchObject({ role: 'ADMIN', actingAgentRef: 'a1', delegationToken: null });
    expect(floorRequesterFrom({ user: { role: 'ADMIN' }, headers: { 'x-acting-agent-id': 'Agent-X' } }).actingAgentRef).toBe('Agent-X');
    expect(floorRequesterFrom({ user: { role: 'ADMIN' }, headers: { 'x-delegation-token': 't', 'x-acting-agent-id': 'Agent-X' } }))
      .toMatchObject({ actingAgentRef: null, delegationToken: 't' });
    expect(floorRequesterFrom({ user: { role: 'ADMIN' }, headers: {} }))
      .toMatchObject({ actingAgentRef: null, delegationToken: null });
  });
});

describe('buildNodeWhereClause excludeNodeIds', () => {
  it('appends a NOT id-in condition to where.AND', () => {
    const where = buildNodeWhereClause({ groupId: 'g', domainCode: 'ORG', excludeNodeIds: ['x'] });
    const and = Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : [];
    expect(and).toContainEqual({ NOT: { id: { in: ['x'] } } });
  });

  it('adds nothing when excludeNodeIds is empty', () => {
    const where = buildNodeWhereClause({ groupId: 'g', domainCode: 'ORG', excludeNodeIds: [] });
    const and = Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : [];
    expect(and).not.toContainEqual({ NOT: { id: { in: [] } } });
  });
});

describe('buildNodeWhereClause composition (a column filter must not overwrite org scope)', () => {
  it('a column filter does NOT clobber org-unit scope — both survive in where.AND', () => {
    const where = buildNodeWhereClause({
      groupId: 'g',
      domainCodes: ['ORG', 'PROC'], // multi-domain → org-unit scope is pushed as an AND scopeCondition
      orgUnitScopeNodeIds: ['scope1'],
      columnFilters: [{ column: 'name', operator: 'contains', value: 'x' }],
    });
    const and = Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : [];
    const serialized = and.map((c) => JSON.stringify(c));
    // the org-unit subtree scope must still be present (not overwritten by the column filter)...
    expect(serialized.some((s) => s.includes('scope1'))).toBe(true);
    // ...alongside the column filter itself.
    expect(and).toContainEqual({ name: { contains: 'x', mode: 'insensitive' } });
  });

  it('a column filter composes with the private-floor exclusion (both present)', () => {
    const where = buildNodeWhereClause({
      groupId: 'g', domainCode: 'ORG',
      columnFilters: [{ column: 'name', operator: 'contains', value: 'x' }],
      excludeNodeIds: ['personal'],
    });
    const and = Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : [];
    expect(and).toContainEqual({ name: { contains: 'x', mode: 'insensitive' } });
    expect(and).toContainEqual({ NOT: { id: { in: ['personal'] } } });
  });
});

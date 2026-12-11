/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * agentDeleteGuard.test.ts — the human-only DELETE class (archive is
 * not a delete). An agent's DELETE is refused unless its FULL path is on the allowlist, a
 * human's always passes, and an agent may not archive a record whose archival hides a decision.
 */
import { describe, it, expect } from 'vitest';
import { agentDeleteGuard, agentArchiveRefusal } from '../../services/humanOnlyAct';

function run(method: string, path: string, headers: Record<string, string>) {
  let passed = false;
  const r: any = { code: 0, body: null };
  r.status = (c: number) => { r.code = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  agentDeleteGuard({ method, path, headers } as any, r, () => { passed = true; });
  return { passed, code: r.code, body: r.body };
}
const AGENT = { 'x-api-key': 'k' };
const HUMAN = { authorization: 'Bearer jwt' };

describe('refused for an agent: permanent and evidence deletes, and anything not listed', () => {
  it.each([
    '/nodes/bulk/permanent',
    '/nodes/n1/permanent',
    '/nodes/n1/attachments/a1',
    '/users/bulk/permanent',
    '/users/u1',
    '/widgets/w1',
    '/gadgets/g1',
    '/things/t1',
    '/api-keys/k1',
    '/a-route-added-next-year/x',
  ])('DELETE %s', (path) => {
    const r = run('DELETE', path, AGENT);
    expect(r.passed).toBe(false);
    expect(r.code).toBe(403);
    expect(r.body).toMatchObject({ reason: 'HUMAN_ONLY_ACT', act: 'DELETE' });
  });
});

describe('allowed for an agent: restorable or working state', () => {
  it.each([
    '/nodes/bulk',
    '/nodes/n1',
    '/nodes/n1/',
    '/nodes/n1/links/l1',
    '/preferences/ov-view%3ATRNG%3Ax',
    '/omnivault/delegations/d1',
  ])('DELETE %s', (path) => {
    expect(run('DELETE', path, AGENT).passed).toBe(true);
  });
});

describe('never in the way of a human, or of a non-DELETE', () => {
  it('a human DELETE of a permanent path passes the guard (the route decides)', () => {
    expect(run('DELETE', '/nodes/n1/permanent', HUMAN).passed).toBe(true);
  });
  it('an agent POST is not this guard\'s business', () => {
    expect(run('POST', '/nodes/n1/permanent', AGENT).passed).toBe(true);
  });
});

describe('archive proviso: an agent may not archive a decision record', () => {
  it.each([
    [{ domainCode: 'PLCY', layerCode: 'POLICY', statusValue: 'DRAFT' }],
    [{ domainCode: 'PROC', layerCode: 'RUN', statusValue: 'OPEN' }],
    [{ domainCode: 'RISK', layerCode: 'RISK', statusValue: 'RISK_ACCEPTED' }],
    [{ domainCode: 'FINDING', layerCode: 'FIND', statusValue: 'CLOSED' }],
  ])('refuses %j', (node) => {
    expect(agentArchiveRefusal(node)).toBeTruthy();
  });
  it('allows an open finding or a draft risk', () => {
    expect(agentArchiveRefusal({ domainCode: 'FINDING', layerCode: 'FIND', statusValue: 'OPEN' })).toBeNull();
    expect(agentArchiveRefusal({ domainCode: 'RISK', layerCode: 'RISK', statusValue: null })).toBeNull();
  });
});

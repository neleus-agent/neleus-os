/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * humanOnlyRoutes.test.ts — no agent changes authority.
 *
 * Three layers, each proven by its refusal:
 *   1. agentSignal() reads RAW headers and finds every agent signal; a bare Bearer has none.
 *   2. A route-table walk: every authority route on /users, /omnivault and /auth/register carries the
 *      human-only guard, and the guard answers 403 HUMAN_ONLY_ACT to an API key or acting-agent header.
 *   3. The grantService seams refuse an agent requester before touching the database.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/prisma', () => ({ prisma: new Proxy({}, { get: () => { throw new Error('no DB in this test'); } }) }));

import { agentSignal, refuseHumanOnly, HumanOnlyActError } from '../../services/humanOnlyAct';
import { extractAiContext } from '../../middleware/aiContextMiddleware';
import usersRouter from '../../routes/users';
import omnivaultRouter from '../../routes/omnivault';
import authRouter from '../../routes/auth';
import modulesRouter from '../../routes/modules';
import apiKeysRouter from '../../routes/apiKeys';
import { setAgentDomainPermission, grantAgentToUser, approveGrant, revokeAgentGrant, type Requester } from '../../services/grantService';
import { grantFloor, revokeFloor } from '../../services/floorGrantService';

const req = (headers: Record<string, string> = {}, extra: Record<string, unknown> = {}) => ({ headers, ...extra }) as any;
const res = () => {
  const r: any = { statusCode: 0, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  return r;
};

describe('agentSignal reads raw headers', () => {
  it.each([
    [{ 'x-api-key': 'k' }, 'api-key'],
    [{ authorization: 'ApiKey k' }, 'api-key'],
    [{ 'x-acting-agent-id': 'Neleus' }, 'acting-agent'],
    [{ 'x-delegation-token': 't' }, 'delegation'],
    [{ 'x-ai-generated': 'true' }, 'ai-provenance'],
    // Any value is a signal: 'TRUE' sent with a Bearer must not pass the wall.
    [{ 'x-ai-generated': 'TRUE' }, 'ai-provenance'],
    [{ 'x-ai-generated': '1' }, 'ai-provenance'],
    [{ 'x-ai-generated': 'True', authorization: 'Bearer jwt' }, 'ai-provenance'],
    [{ 'x-ai-model': 'm' }, 'ai-provenance'],
  ])('%j → %s', (headers, signal) => {
    expect(agentSignal(req(headers))).toBe(signal);
  });

  it.each([['true', true], ['TRUE', true], ['1', true], ['false', false]])(
    'extractAiContext reads X-AI-Generated %s as aiGenerated=%s', (value, expected) => {
      const r = req({ 'x-ai-generated': value });
      extractAiContext(r, {} as any, () => {});
      expect(!!r.aiContext?.aiGenerated).toBe(expected);
    });

  it('the brain pairing (API key AND Bearer) still reads as an agent', () => {
    expect(agentSignal(req({ 'x-api-key': 'k', authorization: 'Bearer jwt' }))).toBe('api-key');
  });

  it('a bare Bearer is human-direct (audited, not refused)', () => {
    expect(agentSignal(req({ authorization: 'Bearer jwt' }))).toBeNull();
  });

  it('refuseHumanOnly answers 403 HUMAN_ONLY_ACT to an agent and passes a human', () => {
    const r = res();
    expect(refuseHumanOnly(req({ 'x-api-key': 'k' }), r, 'GRANT_OR_SEAT')).toBe(true);
    expect(r.statusCode).toBe(403);
    expect(r.body).toMatchObject({ reason: 'HUMAN_ONLY_ACT', act: 'GRANT_OR_SEAT', signal: 'api-key' });
    expect(refuseHumanOnly(req({ authorization: 'Bearer jwt' }), res(), 'GRANT_OR_SEAT')).toBe(false);
  });
});

/** Every route layer of a router: [METHOD path, the act classes its stack carries]. */
function routeTable(router: any): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const layer of router.stack) {
    if (!layer.route) continue;
    const acts = layer.route.stack.map((l: any) => l.handle?.humanOnlyAct).filter(Boolean);
    for (const m of Object.keys(layer.route.methods)) out.set(`${m.toUpperCase()} ${layer.route.path}`, acts);
  }
  return out;
}

const GUARDED: Array<[any, string, string]> = [
  [usersRouter, 'POST /', 'GRANT_OR_SEAT'],
  [usersRouter, 'PATCH /:id', 'GRANT_OR_SEAT'],
  [usersRouter, 'DELETE /:id', 'GRANT_OR_SEAT'],
  [usersRouter, 'POST /:id/reactivate', 'GRANT_OR_SEAT'],
  [usersRouter, 'PUT /:id/permissions', 'GRANT_OR_SEAT'],
  [usersRouter, 'PATCH /:id/permissions/:domainCode', 'GRANT_OR_SEAT'],
  [usersRouter, 'POST /bulk/change-role', 'GRANT_OR_SEAT'],
  [usersRouter, 'POST /bulk/change-status', 'GRANT_OR_SEAT'],
  [usersRouter, 'POST /bulk/assign-department', 'GRANT_OR_SEAT'],
  [usersRouter, 'POST /bulk/deactivate', 'GRANT_OR_SEAT'],
  [usersRouter, 'POST /bulk/reactivate', 'GRANT_OR_SEAT'],
  [usersRouter, 'DELETE /bulk/permanent', 'DELETE'],
  [usersRouter, 'POST /import', 'GRANT_OR_SEAT'],
  [usersRouter, 'POST /:id/terminate', 'GRANT_OR_SEAT'],
  [omnivaultRouter, 'PUT /agents/:agentId/domain-permissions/:domainCode', 'GRANT_OR_SEAT'],
  [omnivaultRouter, 'POST /agents/:agentId/grants', 'GRANT_OR_SEAT'],
  [omnivaultRouter, 'POST /agents/:agentId/grants/:userId/approve', 'GRANT_OR_SEAT'],
  [omnivaultRouter, 'DELETE /agents/:agentId/grants/:userId', 'GRANT_OR_SEAT'],
  [omnivaultRouter, 'POST /agents/:agentId/delegate', 'GRANT_OR_SEAT'],
  [authRouter, 'POST /register', 'GRANT_OR_SEAT'],
  [authRouter, 'POST /passkey/register/options', 'GRANT_OR_SEAT'], // registering a passkey grants a credential
  [authRouter, 'POST /passkey/register/verify', 'GRANT_OR_SEAT'],
  // Module permissions and API keys are authority too
  [modulesRouter, 'PUT /permissions/:userId/:moduleCode', 'GRANT_OR_SEAT'],
  [apiKeysRouter, 'POST /', 'GRANT_OR_SEAT'],
  [apiKeysRouter, 'PATCH /:id', 'GRANT_OR_SEAT'],
  // Floor stewards and floor grants
  [omnivaultRouter, 'PUT /domains/:code/principals', 'GRANT_OR_SEAT'], // seat write
  [omnivaultRouter, 'POST /floors/:floor/stewards', 'GRANT_OR_SEAT'],
  [omnivaultRouter, 'DELETE /floors/:floor/stewards/:userId', 'GRANT_OR_SEAT'],
  [omnivaultRouter, 'POST /floors/:floor/users/:userId', 'GRANT_OR_SEAT'],
  [omnivaultRouter, 'DELETE /floors/:floor/users/:userId', 'GRANT_OR_SEAT'],
  [omnivaultRouter, 'POST /floors/:floor/agents/:agentId', 'GRANT_OR_SEAT'],
  [omnivaultRouter, 'DELETE /floors/:floor/agents/:agentId', 'GRANT_OR_SEAT'],
];

describe('route-table walk: every authority route carries the human-only guard', () => {
  it.each(GUARDED.map(([r, k, a]) => [k, a, r]))('%s → %s', (key, act, router) => {
    const table = routeTable(router);
    expect(table.has(key), `route ${key} not found`).toBe(true);
    expect(table.get(key)).toContain(act);
  });

  it('every write under /floors/ carries it, so a new floor route cannot ship unguarded', () => {
    const writes = [...routeTable(omnivaultRouter)].filter(([k]) => !k.startsWith('GET ') && k.includes(' /floors/'));
    expect(writes.length).toBeGreaterThanOrEqual(6);
    for (const [k, acts] of writes) expect(acts, k).toContain('GRANT_OR_SEAT');
  });

  it('the two deliberate exclusions stay open (they narrow authority or record a verification)', () => {
    const t = routeTable(omnivaultRouter);
    expect(t.get('DELETE /delegations/:id')).toEqual([]);
    expect(t.get('POST /agents/:agentId/attest-verification')).toEqual([]);
  });
});

describe('no /users route is registered where it can never answer', () => {
  it('every one-segment literal path comes before the parametric route of its method', () => {
    const seen = new Set<string>();
    const shadowed: string[] = [];
    for (const layer of (usersRouter as any).stack) {
      if (!layer.route || typeof layer.route.path !== 'string') continue;
      for (const m of Object.keys(layer.route.methods)) {
        if (/^\/:[^/]+$/.test(layer.route.path)) seen.add(m);
        else if (/^\/[^/:]+$/.test(layer.route.path) && seen.has(m)) shadowed.push(`${m.toUpperCase()} ${layer.route.path}`);
      }
    }
    expect(shadowed).toEqual([]);
    expect(routeTable(usersRouter).has('GET /export')).toBe(false);
  });
});

describe('the grantService seams refuse an agent below the route', () => {
  const agent: Requester = { userId: 'u', role: 'ADMIN' as any, groupId: 'g', isPlatformStaff: false, agentSignal: 'acting-agent' };
  it.each([
    ['setAgentDomainPermission', () => setAgentDomainPermission(agent, 'a', 'RISK', 'EDITOR')],
    ['grantAgentToUser', () => grantAgentToUser(agent, 'a', 'u2')],
    ['approveGrant', () => approveGrant(agent, 'a', 'u2')],
    ['revokeAgentGrant', () => revokeAgentGrant(agent, 'a', 'u2')],
    ['grantFloor', () => grantFloor(agent, { kind: 'agent', id: 'a' }, 'PERSONAL', 'VIEWER')],
    ['revokeFloor', () => revokeFloor(agent, { kind: 'user', id: 'u2' }, 'GRC')],
  ])('%s', async (_n, fn) => {
    await expect(fn()).rejects.toBeInstanceOf(HumanOnlyActError);
  });
});

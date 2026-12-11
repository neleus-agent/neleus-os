/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * humanOnlyDetectorDrift.test.ts: the drift guard.
 *
 * scripts/check-human-only-provenance.mjs lists the human-only audit actions BY HAND, and a hand-kept
 * list drifts. This test ties the three homes of the fact together:
 *   1. the routers: every route whose stack carries a humanOnly guard (walked live, not listed),
 *   2. the code: the function that does the act, whose own body must write the audit action,
 *   3. the detector: HUMAN_ONLY_ACTIONS, parsed from the script.
 * A new guarded route, a guarded route that writes no row, a renamed action, or a detector entry that
 * nothing writes each fail here.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

vi.mock('../../lib/prisma', () => ({ prisma: new Proxy({}, { get: () => { throw new Error('no DB in this test'); } }) }));

import usersRouter from '../../routes/users';
import omnivaultRouter from '../../routes/omnivault';
import authRouter from '../../routes/auth';
import modulesRouter from '../../routes/modules';
import apiKeysRouter from '../../routes/apiKeys';
import registryRouter from '../../routes/registry';

// The climb lands on apps/api, this test's own package root, never on a packageless directory.
const API = join(__dirname, '../../..');
const SRC = join(API, 'src');
const DETECTOR = join(API, 'scripts/check-human-only-provenance.mjs');

/** HUMAN_ONLY_ACTIONS, read out of the detector script. */
function detectorActions(): string[] {
  const text = readFileSync(DETECTOR, 'utf8');
  const block = text.match(/const HUMAN_ONLY_ACTIONS = \[([\s\S]*?)\];/);
  if (!block) throw new Error('HUMAN_ONLY_ACTIONS not found in the detector');
  return [...block[1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
}

/** The source text of one function (or one inline route handler), up to the next top-level declaration. */
function bodyOf(file: string, head: string): string {
  const text = readFileSync(join(SRC, file), 'utf8').replace(/\r\n/g, '\n');
  const at = text.indexOf(head);
  if (at < 0) throw new Error(`${head} not found in ${file}`);
  const rest = text.slice(at + head.length);
  const end = rest.search(/\n(export |router\.|function |async function )/);
  return end < 0 ? rest : rest.slice(0, end);
}

type Act = { file: string; fn: string; actions: string[]; handler?: string };
const fn = (file: string, name: string, actions: string[], handler?: string): Act =>
  ({ file, fn: `function ${name}(`, actions, handler });

/**
 * Every guarded route → the function whose body writes its audit row. `handler` (when set) is the name
 * of the route's last stack handler, checked so the map cannot point at the wrong function.
 */
const ROUTE_ACTS: Array<[string, any, string, Act]> = [
  ['users', usersRouter, 'POST /', fn('routes/users/crud.ts', 'createUser', ['CREATE_USER'], 'createUser')],
  ['users', usersRouter, 'PATCH /:id', fn('routes/users/crud.ts', 'updateUser', ['UPDATE_USER_ROLE', 'UPDATE_USER_STANDING'], 'updateUser')],
  ['users', usersRouter, 'DELETE /:id', fn('routes/users/crud.ts', 'deactivateUser', ['DEACTIVATE_USER'], 'deactivateUser')],
  ['users', usersRouter, 'POST /:id/reactivate', fn('routes/users/crud.ts', 'reactivateUser', ['REACTIVATE_USER'], 'reactivateUser')],
  ['users', usersRouter, 'PUT /:id/permissions', fn('routes/users/permissions.ts', 'putPermissions', ['UPDATE_PERMISSION'], 'putPermissions')],
  ['users', usersRouter, 'PATCH /:id/permissions/:domainCode', fn('routes/users/permissions.ts', 'patchPermission', ['UPDATE_PERMISSION'], 'patchPermission')],
  ['users', usersRouter, 'POST /bulk/change-role', fn('routes/users/bulk.ts', 'bulkChangeRole', ['BULK_CHANGE_ROLE'], 'bulkChangeRole')],
  ['users', usersRouter, 'POST /bulk/change-status', fn('routes/users/bulk.ts', 'bulkChangeStatus', ['BULK_CHANGE_STATUS'], 'bulkChangeStatus')],
  ['users', usersRouter, 'POST /bulk-reassign', fn('routes/users/bulk.ts', 'bulkReassign', ['BULK_REASSIGN'], 'bulkReassign')],
  ['users', usersRouter, 'POST /bulk/assign-department', fn('routes/users/bulk.ts', 'bulkAssignDepartment', ['BULK_ASSIGN_DEPARTMENT'], 'bulkAssignDepartment')],
  ['users', usersRouter, 'POST /bulk/deactivate', fn('routes/users/bulk.ts', 'bulkDeactivate', ['BULK_DEACTIVATE'], 'bulkDeactivate')],
  ['users', usersRouter, 'POST /bulk/reactivate', fn('routes/users/bulk.ts', 'bulkReactivate', ['BULK_REACTIVATE'], 'bulkReactivate')],
  ['users', usersRouter, 'DELETE /bulk/permanent', fn('routes/users/bulk.ts', 'bulkPermanentDelete', ['DELETE_USER'], 'bulkPermanentDelete')],
  ['users', usersRouter, 'POST /import', fn('routes/users/importExport.ts', 'importUsers', ['IMPORT_USERS'], 'importUsers')],
  ['users', usersRouter, 'POST /:id/terminate', fn('routes/users/termination.ts', 'terminateUser', ['TERMINATE_USER'], 'terminateUser')],
  ['omnivault', omnivaultRouter, 'PUT /agents/:agentId/domain-permissions/:domainCode', fn('services/grantService.ts', 'setAgentDomainPermission', ['AGENT_DOMAIN_PERMISSION_SET'])],
  ['omnivault', omnivaultRouter, 'POST /agents/:agentId/grants', fn('services/grantService.ts', 'grantAgentToUser', ['AGENT_GRANT_GRANT'])],
  ['omnivault', omnivaultRouter, 'POST /agents/:agentId/grants/:userId/approve', fn('services/grantService.ts', 'approveGrant', ['AGENT_GRANT_APPROVE'])],
  ['omnivault', omnivaultRouter, 'DELETE /agents/:agentId/grants/:userId', fn('services/grantService.ts', 'revokeAgentGrant', ['AGENT_GRANT_REVOKE'])],
  ['omnivault', omnivaultRouter, 'POST /agents/:agentId/delegate', fn('services/delegationService.ts', 'mintDelegation', ['DELEGATION_MINT'])],
  ['omnivault', omnivaultRouter, 'PUT /domains/:code/principals', fn('services/domainPrincipalService.ts', 'upsertSeat', ['SEAT_UPSERT'])],
  ['omnivault', omnivaultRouter, 'POST /floors/:floor/stewards', fn('services/floorStewardService.ts', 'assignSteward', ['STEWARD_ASSIGN'])],
  ['omnivault', omnivaultRouter, 'DELETE /floors/:floor/stewards/:userId', fn('services/floorStewardService.ts', 'revokeSteward', ['STEWARD_REVOKE'])],
  ['omnivault', omnivaultRouter, 'POST /floors/:floor/users/:userId', fn('services/floorGrantService.ts', 'grantFloor', ['FLOOR_GRANT'])],
  ['omnivault', omnivaultRouter, 'DELETE /floors/:floor/users/:userId', fn('services/floorGrantService.ts', 'revokeFloor', ['FLOOR_REVOKE'])],
  ['omnivault', omnivaultRouter, 'POST /floors/:floor/agents/:agentId', fn('services/floorGrantService.ts', 'grantFloor', ['FLOOR_GRANT'])],
  ['omnivault', omnivaultRouter, 'DELETE /floors/:floor/agents/:agentId', fn('services/floorGrantService.ts', 'revokeFloor', ['FLOOR_REVOKE'])],
  ['auth', authRouter, 'POST /register', fn('controllers/authController.ts', 'register', ['REGISTER_USER'], 'register')],
  ['auth', authRouter, 'POST /passkey/register/verify', fn('services/auth/passkeyService.ts', 'verifyRegistration', ['PASSKEY_REGISTERED'])],
  ['modules', modulesRouter, 'PUT /permissions/:userId/:moduleCode', fn('services/moduleService.ts', 'setUserModulePermission', ['MODULE_PERMISSION_SET'])],
  ['apiKeys', apiKeysRouter, 'POST /', fn('controllers/apiKeyController.ts', 'createApiKey', ['CREATE_API_KEY'], 'createApiKey')],
  ['apiKeys', apiKeysRouter, 'PATCH /:id', fn('controllers/apiKeyController.ts', 'updateApiKey', ['UPDATE_API_KEY'], 'updateApiKey')],
  ['registry', registryRouter, 'POST /suppliers', { file: 'routes/registry.ts', fn: "router.post('/suppliers',", actions: ['CREATE_SUPPLIER'] }],
  ['registry', registryRouter, 'PATCH /suppliers/:id', { file: 'routes/registry.ts', fn: "router.patch('/suppliers/:id',", actions: ['UPDATE_SUPPLIER'] }],
  ['registry', registryRouter, 'DELETE /suppliers/:id', { file: 'routes/registry.ts', fn: "router.delete('/suppliers/:id',", actions: ['DELETE_SUPPLIER'] }],
  ['registry', registryRouter, 'POST /suppliers/:id/accounts', { file: 'routes/registry.ts', fn: "router.post('/suppliers/:id/accounts',", actions: ['CREATE_SUPPLIER_ACCOUNT'] }],
  ['registry', registryRouter, 'PATCH /accounts/:id', { file: 'routes/registry.ts', fn: "router.patch('/accounts/:id',", actions: ['UPDATE_SUPPLIER_ACCOUNT'] }],
  ['registry', registryRouter, 'DELETE /accounts/:id', { file: 'routes/registry.ts', fn: "router.delete('/accounts/:id',", actions: ['DELETE_SUPPLIER_ACCOUNT'] }],
];

/** Guarded routes that change no standing and so write no authority row, each with its reason. */
const NO_ROW: Array<[string, string, string]> = [
  ['auth', 'POST /passkey/register/options', 'issues a WebAuthn challenge only; the act is /verify'],
  // Human-only: tenant module configuration changes no one's standing or grant, so it writes
  // no authority row; the guard keeps an agent (or any API key) from switching a module on or off.
  ['modules', 'POST /:code/enable', 'module configuration, not a standing or grant change'],
  ['modules', 'POST /:code/disable', 'module configuration, not a standing or grant change'],
  ['modules', 'PATCH /:code/settings', 'module configuration, not a standing or grant change'],
];

/** The human-only acts guarded inside a handler (refuseHumanOnly), not in the route stack. */
const HANDLER_ACTS: Act[] = [
  fn('routes/nodes/statusClose.ts', 'mintCloseAuthorizationHandler', ['CLOSE_AUTHORIZATION_MINT']),
  { file: 'routes/proposals.ts', fn: "router.patch('/:id/review',", actions: ['PROPOSAL_REVIEW'] },
];

/** Detector entries no guarded route writes, kept on the list on purpose. */
const LISTED_UNGUARDED: Record<string, string> = {
  REVOKE_API_KEY: 'revoking narrows authority, so the route is open; the detector still shows who revoked',
};

const ROUTERS: Array<[string, any]> = [['users', usersRouter], ['omnivault', omnivaultRouter], ['auth', authRouter], ['modules', modulesRouter], ['apiKeys', apiKeysRouter], ['registry', registryRouter]];

/** [router name, METHOD path, last handler name] for every route whose stack carries a humanOnly guard. */
function guardedRoutes(): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = [];
  for (const [name, router] of ROUTERS) {
    for (const layer of router.stack) {
      if (!layer.route) continue;
      const stack = layer.route.stack;
      if (!stack.some((l: any) => l.handle?.humanOnlyAct)) continue;
      for (const m of Object.keys(layer.route.methods)) out.push([name, `${m.toUpperCase()} ${layer.route.path}`, stack[stack.length - 1].handle?.name ?? '']);
    }
  }
  return out;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((e) => {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) return e === '__tests__' ? [] : walk(p);
    return p.endsWith('.ts') ? [p] : [];
  });
}

describe('the supplier registry writes never put a key in the audit row', () => {
  it('no audit call in the registry routes names the key value', () => {
    const calls = readFileSync(join(SRC, 'routes/registry.ts'), 'utf8').match(/auditRegistryWrite\(req,[^\n]*(?:\n[^\n]*){0,3}/g) ?? [];
    expect(calls.length).toBe(6);
    for (const c of calls) expect(c.replace(/!!b\.key|b\.key !== undefined|b\.key \? 'replaced' : 'removed'/g, ''), c).not.toMatch(/b\.key|keyEncrypted:|String\(b\.key\)/);
  });
});

describe('human-only detector drift guard', () => {
  const listed = new Set(detectorActions());

  it('every guarded route is mapped to the function that audits it (or to NO_ROW with a reason)', () => {
    const mapped = new Set([...ROUTE_ACTS.map(([n, , k]) => `${n} ${k}`), ...NO_ROW.map(([n, k]) => `${n} ${k}`)]);
    const live = guardedRoutes().map(([n, k]) => `${n} ${k}`);
    expect(live.length).toBeGreaterThanOrEqual(30);
    expect(live.filter((k) => !mapped.has(k)), 'guarded routes with no entry in ROUTE_ACTS').toEqual([]);
    expect([...mapped].filter((k) => !live.includes(k)), 'map entries that are not guarded routes').toEqual([]);
  });

  it.each(ROUTE_ACTS.map(([n, , k, a]) => [`${n} ${k}`, a]))('%s writes its audit row and the detector lists it', (key, act) => {
    const a = act as Act;
    if (a.handler) {
      const [n, k] = (key as string).split(/ (.+)/);
      const live = guardedRoutes().find(([rn, rk]) => rn === n && rk === k);
      expect(live?.[2], `${key}: the route's handler is not ${a.handler}`).toBe(a.handler);
    }
    const body = bodyOf(a.file, a.fn);
    for (const action of a.actions) {
      expect(body, `${a.file} ${a.fn} does not write '${action}'`).toContain(`'${action}'`);
      expect(listed.has(action), `'${action}' is missing from HUMAN_ONLY_ACTIONS`).toBe(true);
    }
  });

  it('every refuseHumanOnly(…GOVERNED_CLOSE) site is mapped, and its handler writes a listed row', () => {
    const sites = walk(SRC)
      .filter((f) => /refuseHumanOnly\([^)]*'GOVERNED_CLOSE'/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f).replace(/\\/g, '/'));
    expect(sites.sort()).toEqual(HANDLER_ACTS.map((a) => a.file).sort());
    for (const a of HANDLER_ACTS) {
      const body = bodyOf(a.file, a.fn);
      expect(body).toMatch(/refuseHumanOnly\(/);
      for (const action of a.actions) {
        expect(body, `${a.file} ${a.fn} does not write '${action}'`).toContain(`'${action}'`);
        expect(listed.has(action), `'${action}' is missing from HUMAN_ONLY_ACTIONS`).toBe(true);
      }
    }
  });

  it('every detector entry is written by a guarded act, or is listed on purpose', () => {
    const written = new Set([...ROUTE_ACTS.flatMap(([, , , a]) => a.actions), ...HANDLER_ACTS.flatMap((a) => a.actions)]);
    const stray = [...listed].filter((a) => !written.has(a) && !(a in LISTED_UNGUARDED));
    expect(stray, 'HUMAN_ONLY_ACTIONS entries that nothing guarded writes').toEqual([]);
    const allSrc = walk(SRC).map((f) => readFileSync(f, 'utf8')).join('\n');
    for (const a of Object.keys(LISTED_UNGUARDED)) expect(allSrc, `${a} is written nowhere`).toContain(`'${a}'`);
  });
});

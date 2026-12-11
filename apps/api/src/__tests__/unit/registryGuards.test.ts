/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Unit — registry.ts authz guards (hosting precondition).
 *
 * Drives the REAL registry router (bare-mounted exactly like routes/index.ts) over an ephemeral
 * server on 127.0.0.1:0. Tests the REFUSAL paths first (inert-controls doctrine):
 *   • anonymous → 401 on reads and mutations
 *   • VIEWER and EDITOR JWTs → 403 on every mutation class + the supplier-inventory read
 *   • ADMIN passes both guards and reaches the handler — proven DB-free via the handlers'
 *     own validation-first 400s (empty name/label/modelId), so no Prisma call is ever made
 *   • behavior lock: /suppliers/resolve still refuses a Bearer JWT outright (machine-key only)
 *
 * The Agent-read tenant filter (own group + groupId null) needs rows in a DB to prove
 * other-tenant absence — that evidence lands with the demo-DB integration run, not here.
 * No DB required — every request below terminates before any Prisma query.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';

// A JWT write re-reads the caller's role from the database (authMiddleware): the user row each token names,
// active, in the token's group, holding the role the token claims.
vi.mock('../../lib/prisma', () => ({
  prisma: {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        role: where.id.replace('u-registry-', '').toUpperCase(),
        isActive: true,
        groupId: 'grp-registry-test',
      }),
    },
  },
}));
import type { Server } from 'http';
import { generateAccessToken } from '../../utils/jwt';
import registryRoutes from '../../routes/registry';
import { Router } from 'express';
import { INSTALL_GLOBAL_WRITE_CLOSED } from '../../middleware/signupGate';

let server: Server | undefined;
let base = '';
let viewerToken = '';
let editorToken = '';
let adminToken = '';

function bearer(token: string) {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

const mkToken = (role: string) =>
  generateAccessToken({
    userId: `u-registry-${role.toLowerCase()}`,
    email: `${role.toLowerCase()}@registry.test`,
    role: role as any,
    isPlatformStaff: false,
    groupId: 'grp-registry-test',
    orgUnitScopeNodeId: null,
  } as any);

beforeAll(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'registry-guards-test-secret';
  viewerToken = mkToken('VIEWER');
  editorToken = mkToken('EDITOR');
  adminToken = mkToken('ADMIN');

  const app = express();
  app.use(express.json());
  app.use('/api/registry', registryRoutes); // bare mount, exactly like routes/index.ts

  await new Promise<void>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      base = `http://127.0.0.1:${port}`;
      resolve();
    });
    server = srv;
  });
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
});

// Every mutation route, by class — the full enumeration minus the two reads
// (tested separately) and /suppliers/resolve (behavior-locked below).
const MUTATIONS: Array<[string, string]> = [
  ['POST', '/api/registry/suppliers'],
  ['PATCH', '/api/registry/suppliers/some-id'],
  ['DELETE', '/api/registry/suppliers/some-id'],
  ['POST', '/api/registry/suppliers/some-id/accounts'],
  ['PATCH', '/api/registry/accounts/some-id'],
  ['DELETE', '/api/registry/accounts/some-id'],
];

describe('anonymous requests are refused at the auth wall', () => {
  it('GET /api/registry → 401', async () => {
    const r = await fetch(`${base}/api/registry`);
    expect(r.status).toBe(401);
  });

  it('a mutation without a token → 401', async () => {
    const r = await fetch(`${base}/api/registry/suppliers`, { method: 'POST' });
    expect(r.status).toBe(401);
  });
});

describe('non-admin JWTs are refused on every mutation class (the 403 wall)', () => {
  for (const [method, path] of MUTATIONS) {
    it(`VIEWER ${method} ${path} → 403`, async () => {
      const r = await fetch(`${base}${path}`, { method, headers: bearer(viewerToken), body: '{}' });
      expect(r.status).toBe(403);
      expect((((await r.json()) as any).error || '')).toMatch(/admin/i);
    });
  }

  it('EDITOR is refused too — the bar is ADMIN, not editor-level', async () => {
    const r = await fetch(`${base}/api/registry/suppliers`, {
      method: 'POST',
      headers: bearer(editorToken),
      body: JSON.stringify({ name: 'Editor Supplier' }),
    });
    expect(r.status).toBe(403);
  });

  it('VIEWER GET /api/registry/suppliers (inventory read) → 403', async () => {
    const r = await fetch(`${base}/api/registry/suppliers`, { headers: bearer(viewerToken) });
    expect(r.status).toBe(403);
  });
});

describe('ADMIN passes both guards and reaches the handler (validation-first 400s, no DB touched)', () => {
  const probes: Array<[string, string, string]> = [
    ['POST', '/api/registry/suppliers', 'name is required'],
    ['POST', '/api/registry/suppliers/some-id/accounts', 'label is required'],
  ];
  for (const [method, path, msg] of probes) {
    it(`ADMIN ${method} ${path} with an empty body → 400 "${msg}" (guard passed, handler reached)`, async () => {
      const r = await fetch(`${base}${path}`, { method, headers: bearer(adminToken), body: '{}' });
      expect(r.status).toBe(400);
      expect((((await r.json()) as any).error || '')).toContain(msg);
    });
  }
});

describe('behavior lock — /suppliers/resolve stays machine-key only', () => {
  it('a valid ADMIN Bearer JWT is refused (authenticateApiKey demands X-API-Key)', async () => {
    const r = await fetch(`${base}/api/registry/suppliers/resolve?slug=fal`, {
      headers: bearer(adminToken),
    });
    expect(r.status).toBe(401);
  });
});

// The registry is install-global (no tenant column). While self-service signup is on, a second organisation's
// ADMIN could exist, so every write to it is refused; reads are not touched.
/** The write routes on a router that do not carry the installGlobalWrite marker. Empty = the class is closed. */
function writesMissingSignupClose(router: any): string[] {
  return router.stack
    .filter((l: any) => l.route && !l.route.methods.get)
    .filter((l: any) => !l.route.stack.some((x: any) => x.handle?.installGlobalWrite === true))
    .map((l: any) => `${Object.keys(l.route.methods).join(',').toUpperCase()} ${l.route.path}`);
}

describe('install-global writes are refused while self-service signup is on', () => {
  const saved = process.env.SELF_SERVICE_SIGNUP;
  afterAll(() => { if (saved === undefined) delete process.env.SELF_SERVICE_SIGNUP; else process.env.SELF_SERVICE_SIGNUP = saved; });

  it('every write route on the registry router carries the signup close', () => {
    const writes = (registryRoutes as any).stack.filter((l: any) => l.route && !l.route.methods.get);
    expect(writes.length).toBe(MUTATIONS.length);
    expect(writesMissingSignupClose(registryRoutes)).toEqual([]);
  });

  it('plant: a write route without the close is caught by the same check', () => {
    const planted = Router();
    planted.get('/suppliers', (_req, res) => { res.end(); });
    planted.post('/suppliers', (_req, res) => { res.end(); });
    expect(writesMissingSignupClose(planted)).toEqual(['POST /suppliers']);
  });

  for (const [method, path] of MUTATIONS) {
    it(`signup on: ADMIN ${method} ${path} → 403 ${INSTALL_GLOBAL_WRITE_CLOSED}`, async () => {
      process.env.SELF_SERVICE_SIGNUP = 'true';
      const r = await fetch(`${base}${path}`, { method, headers: bearer(adminToken), body: JSON.stringify({ name: 'x', label: 'x', edition: 'all' }) });
      expect(r.status).toBe(403);
      expect(((await r.json()) as any).reason).toBe(INSTALL_GLOBAL_WRITE_CLOSED);
    });
  }

  it('signup off: the same ADMIN write reaches the handler again (validation 400)', async () => {
    process.env.SELF_SERVICE_SIGNUP = 'false';
    const r = await fetch(`${base}/api/registry/suppliers`, { method: 'POST', headers: bearer(adminToken), body: '{}' });
    expect(r.status).toBe(400);
  });
});

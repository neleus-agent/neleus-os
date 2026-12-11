/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * An API key's scopes are enforced on every router, by default.
 *
 * The defect: key scopes were checked only on /nodes, /users and /registry, so the
 * shipped read-only analytics key could create and execute proposals, reconfigure domains, and read the
 * whole graph and grant tables. The class is closed by one default-deny gate in authenticateApiKey, keyed by
 * mount and method (middleware/apiKeyScopeGate.ts). Module configuration and supplier/account
 * writes are human-only acts. No database: prisma and the key lookup are mocked.
 * Refusal-first: the denies are the point; the allows are the controls.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { validateApiKeyMock, prismaMock } = vi.hoisted(() => ({
  validateApiKeyMock: vi.fn(),
  prismaMock: { user: { findUnique: vi.fn() } },
}));
vi.mock('../../services/apiKeyService', () => ({ validateApiKey: validateApiKeyMock, API_KEY_SCOPES: [] }));
vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: () => new Proxy({}, { get: () => { throw new Error('no DB in this test'); } }) }));
vi.mock('../../middleware/rlsContextMiddleware', () => ({ establishRlsContext: (_req: unknown, next: () => void) => next() }));

import { authenticateApiKey } from '../../middleware/apiKeyMiddleware';
import {
  apiKeyScopeVerdict,
  registerApiKeyScopes,
  resetExtensionApiKeyScopesForTest,
  readWrite,
  splitApiUrl,
} from '../../middleware/apiKeyScopeGate';
import modulesRouter from '../../routes/modules';
import registryRouter from '../../routes/registry';
import { extensionRoot } from '../../extensions';

const ROOT = extensionRoot();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** The scopes setup mints for each core machine key, read from source (the script mints against the DB). */
function mintedScopes(file: string): string[] {
  const m = new RegExp(`file:\\s*'${file}'[^}]*?scopes:\\s*\\[([^\\]]*)\\]`).exec(read('apps/api/prisma/setup-machine-keys.ts'));
  if (!m) throw new Error(`setup-machine-keys.ts mints no ${file}`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}
const KEYS = {
  writer: mintedScopes('grc-api-key'),
  analytics: mintedScopes('analytics-read-key'),
  registry: mintedScopes('registry-api-key'),
  provider: mintedScopes('provider-resolve-key'),
};

const call = (method: string, url: string) => {
  const q = url.includes('?') ? Object.fromEntries(new URLSearchParams(url.split('?')[1])) : {};
  return { method, originalUrl: url, query: q };
};
const verdict = (scopes: string[], method: string, url: string) => apiKeyScopeVerdict(call(method, url), scopes);

beforeEach(() => resetExtensionApiKeyScopesForTest());

describe('a read-only key cannot write through /proposals or /group-domains', () => {
  it.each([
    ['POST', '/api/proposals'],
    ['PATCH', '/api/proposals/p1/review'],
    ['POST', '/api/proposals/p1/execute'],
    ['POST', '/api/group-domains'],
    ['PATCH', '/api/group-domains/RISK'],
    ['PATCH', '/api/group-domains/RISK/golden-source'],
    ['DELETE', '/api/group-domains/RISK/layers/l1'],
    ['POST', '/api/group-domains/RISK/layers/l1/custom-fields'],
    ['POST', '/api/nodes'],
  ])('REFUSAL: analytics key %s %s', (method, url) => {
    const v = verdict(KEYS.analytics, method, url);
    expect(v.ok).toBe(false);
    expect((v as any).reason).toBe('API_KEY_SCOPE');
  });

  it.each([
    ['GET', '/api/proposals'],
    ['GET', '/api/group-domains/RISK/layers'],
  ])('CONTROL: analytics key reads %s %s', (method, url) => {
    expect(verdict(KEYS.analytics, method, url).ok).toBe(true);
  });

  it('CONTROL: the writer key may execute a proposal', () => {
    expect(verdict(KEYS.writer, 'POST', '/api/proposals/p1/execute').ok).toBe(true);
  });
});

describe('graph needs nodes:read + links:read; the grant surface refuses keys', () => {
  it('REFUSAL: nodes:read alone cannot read the graph (it returns links)', () => {
    expect(verdict(['nodes:read'], 'GET', '/api/graph')).toEqual({ ok: false, reason: 'API_KEY_SCOPE', missing: ['links:read'] });
  });
  it('REFUSAL: asking the graph for users needs users:read', () => {
    expect(verdict(KEYS.writer, 'GET', '/api/graph?includeUsers=true')).toEqual({ ok: false, reason: 'API_KEY_SCOPE', missing: ['users:read'] });
  });
  it('REFUSAL: a registry or provider key cannot read the graph', () => {
    expect(verdict(KEYS.registry, 'GET', '/api/graph').ok).toBe(false);
    expect(verdict(KEYS.provider, 'GET', '/api/graph').ok).toBe(false);
  });
  it.each(['/api/omnivault/principals', '/api/omnivault/effective', '/api/omnivault/agents/a1/grants',
    '/api/omnivault/agents/a1/delegations', '/api/omnivault/stewards', '/api/omnivault/domain-principals'])(
    'REFUSAL: even the writer key cannot read %s', (url) => {
      expect(verdict(KEYS.writer, 'GET', url)).toEqual({ ok: false, reason: 'API_KEY_NOT_ACCEPTED' });
    });
});

describe('default deny', () => {
  it.each([
    ['GET', '/api/modules'],
    ['POST', '/api/modules/CAL/enable'],
    ['GET', '/api/registry/suppliers'],
    ['POST', '/api/registry/suppliers'],
    ['GET', '/api/no-such-mount'],
    ['GET', '/api/constructor'],
    ['GET', '/api/__proto__'],
    ['POST', '/api/auth/logout-all'],
    ['GET', '/outside-the-api'],
  ])('REFUSAL: an undeclared route refuses even the writer key: %s %s', (method, url) => {
    expect(verdict(KEYS.writer, method, url)).toEqual({ ok: false, reason: 'API_KEY_NOT_ACCEPTED' });
  });

  it('a case or slash variant is judged on the normalised path, never a looser one', () => {
    expect(verdict(['nodes:write'], 'POST', '/api/nodes/n1/LINKS')).toEqual({ ok: false, reason: 'API_KEY_SCOPE', missing: ['links:write'] });
    expect(verdict(['nodes:read'], 'POST', '/API//Proposals/').ok).toBe(false);
    expect(splitApiUrl('/api//nodes//n1/?x=1')).toEqual({ mount: 'nodes', path: '/n1' });
  });
});

describe('the machine keys keep exactly what their consumers call', () => {
  it.each([
    // apps/brain/grc.mjs
    ['writer', 'GET', '/api/auth/me'],
    ['writer', 'GET', '/api/nodes?domainCode=RISK'],
    ['writer', 'GET', '/api/nodes/by-omnitrex-id/X-1'],
    ['writer', 'POST', '/api/nodes'],
    ['writer', 'PATCH', '/api/nodes/n1'],
    ['writer', 'GET', '/api/nodes/n1/links'],
    ['writer', 'POST', '/api/nodes/n1/links'],
    ['writer', 'GET', '/api/nodes/audit/recent?limit=5'],
    ['writer', 'POST', '/api/nodes/n1/attachments'],
    ['writer', 'POST', '/api/nodes/n1/working-doc/checkin'],
    // catalogue/connectors/analytics-read
    ['analytics', 'GET', '/api/graph?domains=RISK'],
    ['analytics', 'GET', '/api/nodes?search=x&limit=20'],
    ['analytics', 'GET', '/api/nodes/n1'],
    ['analytics', 'GET', '/api/nodes/by-omnitrex-id/X-1'],
    // apps/brain/sync-agents.mjs
    ['registry', 'GET', '/api/registry/agents?enabled=true'],
    // catalogue/connectors/llm (and the other supplier-resolving connectors)
    ['provider', 'GET', '/api/registry/suppliers/resolve?slug=x'],
  ] as const)('CONTROL: %s key %s %s', (key, method, url) => {
    expect(verdict(KEYS[key], method, url)).toEqual({ ok: true });
  });

  it.each([
    ['registry', 'GET', '/api/nodes'],
    ['registry', 'GET', '/api/registry/suppliers/resolve?slug=x'],
    ['provider', 'GET', '/api/registry/agents'],
    ['provider', 'GET', '/api/nodes'],
    ['analytics', 'GET', '/api/nodes/audit/recent'],
  ] as const)('REFUSAL: %s key %s %s', (key, method, url) => {
    expect(verdict(KEYS[key], method, url).ok).toBe(false);
  });
});

describe('extension mounts are declared by the extension, never defaulted', () => {
  it('an undeclared extension mount refuses keys; a declared one applies its rule', () => {
    expect(verdict(KEYS.writer, 'GET', '/api/widgets').ok).toBe(false);
    registerApiKeyScopes('wid', { widgets: readWrite(['nodes:read'], ['nodes:write']) });
    expect(verdict(KEYS.analytics, 'GET', '/api/widgets').ok).toBe(true);
    expect(verdict(KEYS.analytics, 'POST', '/api/widgets/w1/parts').ok).toBe(false);
    expect(verdict(KEYS.writer, 'POST', '/api/widgets/w1/parts').ok).toBe(true);
  });
  it('an extension may not redeclare a core mount, nor one another extension holds', () => {
    expect(() => registerApiKeyScopes('x', { graph: () => [] })).toThrow(/core mount/);
    registerApiKeyScopes('a', { thing: () => [] });
    expect(() => registerApiKeyScopes('b', { '/thing': () => [] })).toThrow(/already declared/);
  });
});

describe('the gate is wired into authenticateApiKey', () => {
  const KEY_USER = { id: 'u1', email: 'o@example.test', role: 'ADMIN', isPlatformStaff: false, groupId: 'g1', orgUnitScopeNodeId: null, isActive: true };
  const mkRes = () => {
    const r: any = { statusCode: 0, body: null };
    r.status = (c: number) => { r.statusCode = c; return r; };
    r.json = (b: unknown) => { r.body = b; return r; };
    return r;
  };
  const mkReq = (method: string, originalUrl: string) =>
    ({ method, originalUrl, query: {}, headers: { 'x-api-key': 'k', 'x-acting-group-id': 'key-tenant', 'x-acting-agent-id': 'Ava' } }) as any;

  beforeEach(() => {
    validateApiKeyMock.mockResolvedValue({ id: 'k1', userId: 'u1', groupId: 'g1', scopes: KEYS.analytics });
    prismaMock.user.findUnique.mockResolvedValue(KEY_USER);
  });

  it('REFUSAL: the analytics key (owner ADMIN) cannot create a proposal: 403, next not called', async () => {
    const res = mkRes();
    const next = vi.fn();
    await authenticateApiKey(mkReq('POST', '/api/proposals'), res, next);
    expect(res.statusCode).toBe(403);
    expect(res.body.reason).toBe('API_KEY_SCOPE');
    expect(next).not.toHaveBeenCalled();
  });

  it('CONTROL: the analytics key reads a node', async () => {
    const res = mkRes();
    const next = vi.fn();
    await authenticateApiKey(mkReq('GET', '/api/nodes/n1'), res, next);
    expect(next).toHaveBeenCalledOnce();
  });

  /** The wiring check: authenticateApiKey consults the verdict before it lets the request through. */
  const gateWired = (src: string) => {
    const body = /export async function authenticateApiKey[\s\S]*?\n}\r?\n/.exec(src)?.[0] ?? '';
    const at = body.indexOf('apiKeyScopeVerdict(req, result.scopes)');
    return at > 0 && at < body.indexOf('establishRlsContext(req, next)');
  };
  const src = read('apps/api/src/middleware/apiKeyMiddleware.ts');
  it('source: the verdict runs inside authenticateApiKey, before the request proceeds', () => {
    expect(gateWired(src)).toBe(true);
  });
  it('plant: removing the gate call turns the check red', () => {
    const planted = src.replace('apiKeyScopeVerdict(req, result.scopes)', '({ ok: true } as const)');
    expect(planted).not.toBe(src);
    expect(gateWired(planted)).toBe(false);
  });
});

describe('module configuration and supplier/account writes are human-only', () => {
  function routeTable(router: any): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const layer of router.stack) {
      if (!layer.route) continue;
      const acts = layer.route.stack.map((l: any) => l.handle?.humanOnlyAct).filter(Boolean);
      for (const m of Object.keys(layer.route.methods)) out.set(`${m.toUpperCase()} ${layer.route.path}`, acts);
    }
    return out;
  }
  it.each([
    [modulesRouter, 'POST /:code/enable'],
    [modulesRouter, 'POST /:code/disable'],
    [modulesRouter, 'PATCH /:code/settings'],
  ])('modules %s carries GRANT_OR_SEAT', (router, key) => {
    expect(routeTable(router).get(key)).toContain('GRANT_OR_SEAT');
  });
  it('every registry write carries GRANT_OR_SEAT, so a new supplier or account write cannot ship unguarded', () => {
    const writes = [...routeTable(registryRouter)].filter(([k]) => !k.startsWith('GET '));
    expect(writes.length).toBeGreaterThanOrEqual(6);
    for (const [k, acts] of writes) expect(acts, k).toContain('GRANT_OR_SEAT');
  });
});

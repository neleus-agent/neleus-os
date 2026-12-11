/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * A key can never exceed its creator.
 *
 * The risk: a signed-in user, a VIEWER included, who could mint an API key with ANY scope, providers:resolve
 * among them, could then read every supplier's decrypted key. The class is closed at three points:
 *   - grant  (POST /api/api-keys, PATCH widen): machine scopes are refused for every human; every other scope
 *            needs the caller's role to reach the scope's floor;
 *   - use    (validateApiKey): a key whose scopes exceed its owner's CURRENT role is refused, which covers
 *            any key whose owner was demoted after it was minted;
 *   - session (authenticate): a write re-reads the role from the database, so the grant check above judges
 *            the role the user holds now, not the one a token recorded up to an hour ago.
 * Refusal-first: the denies are the point; the allows are the controls.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock, compareMock, verifyMock } = vi.hoisted(() => ({
  prismaMock: {
    apiKey: { create: vi.fn(), findFirst: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  compareMock: vi.fn(),
  verifyMock: vi.fn(),
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../utils/password', () => ({ hashPassword: vi.fn(async () => 'hash'), comparePassword: compareMock }));
vi.mock('../../services/auditService', () => ({
  createSystemAuditLog: vi.fn(async () => undefined),
  extractAuditContext: () => ({}),
}));
vi.mock('../../middleware/rlsContextMiddleware', () => ({ establishRlsContext: (_req: unknown, next: () => void) => next() }));
vi.mock('../../utils/jwt', () => ({ verifyAccessToken: verifyMock }));

import * as controller from '../../controllers/apiKeyController';
import {
  API_KEY_SCOPES,
  MACHINE_SCOPES,
  SCOPE_FLOOR,
  scopesNotGrantable,
  validateApiKey,
} from '../../services/apiKeyService';
import { authenticate } from '../../middleware/authMiddleware';

function mkRes() {
  const res: any = { statusCode: 0, body: null };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  return res;
}
const asUser = (role: string, body: unknown, params: Record<string, string> = {}) =>
  ({ user: { userId: 'u1', role, groupId: 'g1' }, body, params, headers: {} }) as any;

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.apiKey.create.mockImplementation(async ({ data }: any) => ({ id: 'k1', ...data }));
  prismaMock.apiKey.findFirst.mockResolvedValue({ id: 'k1', userId: 'u1', groupId: 'g1', revokedAt: null });
  prismaMock.apiKey.update.mockImplementation(async ({ data }: any) => ({ id: 'k1', ...data }));
});

describe('grant: POST /api/api-keys', () => {
  it('REFUSAL: a VIEWER asking for providers:resolve gets 403 and no key is written', async () => {
    const res = mkRes();
    await controller.createApiKey(asUser('VIEWER', { name: 'x', scopes: ['providers:resolve'] }), res);
    expect(res.statusCode).toBe(403);
    expect(prismaMock.apiKey.create).not.toHaveBeenCalled();
  });

  it.each(MACHINE_SCOPES)('REFUSAL: even an ADMIN cannot mint the machine scope %s over the API', async (scope) => {
    const res = mkRes();
    await controller.createApiKey(asUser('ADMIN', { name: 'x', scopes: ['nodes:read', scope] }), res);
    expect(res.statusCode).toBe(403);
    expect(String(res.body.error)).toMatch(/Machine scopes/);
    expect(prismaMock.apiKey.create).not.toHaveBeenCalled();
  });

  it('REFUSAL: a VIEWER cannot mint a write scope; an EDITOR cannot mint users:write', async () => {
    for (const [role, scope] of [['VIEWER', 'nodes:write'], ['EDITOR', 'users:write']]) {
      const res = mkRes();
      await controller.createApiKey(asUser(role, { name: 'x', scopes: [scope] }), res);
      expect(res.statusCode).toBe(403);
    }
    expect(prismaMock.apiKey.create).not.toHaveBeenCalled();
  });

  it('CONTROL: a scope within the role is minted (VIEWER nodes:read, EDITOR nodes:write, ADMIN users:write)', async () => {
    for (const [role, scope] of [['VIEWER', 'nodes:read'], ['EDITOR', 'nodes:write'], ['ADMIN', 'users:write']]) {
      const res = mkRes();
      await controller.createApiKey(asUser(role, { name: 'x', scopes: [scope] }), res);
      expect(res.statusCode).toBe(201);
    }
    expect(prismaMock.apiKey.create).toHaveBeenCalledTimes(3);
  });

  it('the scope picker never offers a machine scope', async () => {
    const res = mkRes();
    await controller.getScopes({} as any, res);
    const offered = res.body.data.scopes.map((s: any) => s.value);
    for (const m of MACHINE_SCOPES) expect(offered).not.toContain(m);
    expect(offered).toContain('nodes:read');
  });
});

describe('grant: PATCH /api/api-keys/:id', () => {
  it('REFUSAL: widening a key to providers:resolve (any role) or beyond the role is 403 and nothing is updated', async () => {
    for (const [role, scope] of [['ADMIN', 'providers:resolve'], ['VIEWER', 'nodes:write']]) {
      const res = mkRes();
      await controller.updateApiKey(asUser(role, { scopes: [scope] }, { id: 'k1' }), res);
      expect(res.statusCode).toBe(403);
    }
    expect(prismaMock.apiKey.update).not.toHaveBeenCalled();
  });

  it('CONTROL: a rename without scopes passes for a VIEWER', async () => {
    const res = mkRes();
    await controller.updateApiKey(asUser('VIEWER', { name: 'renamed' }, { id: 'k1' }), res);
    expect(res.statusCode).toBe(200);
  });
});

describe('use: validateApiKey', () => {
  const row = (scopes: string[], role: string) => ({
    id: 'k1', keyHash: 'h', userId: 'u1', groupId: 'g1', scopes, expiresAt: null, user: { role },
  });
  beforeEach(() => { compareMock.mockResolvedValue(true); });

  it('REFUSAL: a pre-fix providers:resolve key owned by a VIEWER is refused', async () => {
    prismaMock.apiKey.findMany.mockResolvedValue([row(['providers:resolve'], 'VIEWER')]);
    expect(await validateApiKey('omni_abcdefgXYZ')).toBeNull();
  });

  it('REFUSAL: a write key whose owner was demoted to VIEWER is refused', async () => {
    prismaMock.apiKey.findMany.mockResolvedValue([row(['nodes:read', 'nodes:write'], 'VIEWER')]);
    expect(await validateApiKey('omni_abcdefgXYZ')).toBeNull();
  });

  it('CONTROL: the install owner\'s (ADMIN) machine keys keep working', async () => {
    for (const scopes of [['providers:resolve'], ['registry:read'], ['nodes:write', 'nodes:read', 'links:write', 'links:read', 'audit:read'], ['nodes:read']]) {
      prismaMock.apiKey.findMany.mockResolvedValue([row(scopes, 'ADMIN')]);
      expect(await validateApiKey('omni_abcdefgXYZ')).toMatchObject({ id: 'k1', scopes });
    }
  });
});

describe('session: a write re-reads the role', () => {
  beforeEach(() => {
    verifyMock.mockReturnValue({ userId: 'u1', email: 'a@b.test', role: 'ADMIN', isPlatformStaff: false, groupId: 'g1', orgUnitScopeNodeId: null, type: 'access' });
  });
  const req = (method: string) => ({ method, headers: { authorization: 'Bearer t' } }) as any;
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('REFUSAL: an ADMIN token whose user is now a VIEWER writes as VIEWER', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ role: 'VIEWER', isActive: true, groupId: 'g1' });
    const r = req('POST'); const next = vi.fn();
    authenticate(r, mkRes(), next);
    await flush();
    expect(next).toHaveBeenCalledOnce();
    expect(r.user.role).toBe('VIEWER');
  });

  it('REFUSAL: a deactivated user cannot write on an old token (401)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ role: 'ADMIN', isActive: false, groupId: 'g1' });
    const res = mkRes(); const next = vi.fn();
    authenticate(req('PATCH'), res, next);
    await flush();
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('CONTROL: a read does not touch the database', () => {
    const next = vi.fn();
    authenticate(req('GET'), mkRes(), next);
    expect(next).toHaveBeenCalledOnce();
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });
});

describe('classification', () => {
  it('every scope has a floor, and the machine scopes are exactly the ones that unlock machine-only data', () => {
    for (const s of API_KEY_SCOPES) expect(SCOPE_FLOOR[s]).toBeDefined();
    expect([...MACHINE_SCOPES].sort()).toEqual(['providers:resolve', 'registry:read']);
  });
  it('an unknown scope is never grantable (fail closed)', () => {
    expect(scopesNotGrantable(['nodes:admin'], 'ADMIN')).toEqual(['nodes:admin']);
  });
});

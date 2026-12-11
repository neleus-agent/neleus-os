/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * machine-key calls must NAME their acting tenant; silence is not the estate.
 *
 * The defect: the chat lane authenticated with the machine key and silently inherited the key owner's
 * (estate) group no matter which tenant the app was logged into. The root cause is the DEFAULT, so the
 * default is removed at the ONE chokepoint every X-API-Key request passes (authenticateApiKey):
 *
 *   • no X-Acting-Group-Id                 → 403 TENANT_CONTEXT_REQUIRED  (refusal, never estate)
 *   • X-Acting-Group-Id ≠ the key's group  → 403 TENANT_MISMATCH          (keys are tenant-bound)
 *   • the key's own groupId or 'key-tenant'→ authenticated as before      (explicit, allowed control)
 *
 * Refusal-first suite: the denies are the point; the allow is the control case.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { validateApiKeyMock, prismaMock } = vi.hoisted(() => ({
  validateApiKeyMock: vi.fn(),
  prismaMock: { user: { findUnique: vi.fn() } },
}));

vi.mock('../../services/apiKeyService', () => ({
  validateApiKey: validateApiKeyMock,
  API_KEY_SCOPES: [],
}));
vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));

import { authenticateApiKey, ACTING_GROUP_HEADER, ACTING_GROUP_KEY_TENANT } from '../../middleware/apiKeyMiddleware';

const KEY_RESULT = { id: 'k1', userId: 'u1', groupId: 'estate-group', scopes: ['nodes:read'] };
const KEY_USER = { id: 'u1', email: 'owner@example.test', role: 'ADMIN', isPlatformStaff: true, groupId: 'estate-group', orgUnitScopeNodeId: null, isActive: true };

function mkReq(headers: Record<string, string>) {
  // A read the key's nodes:read scope covers, so the scope gate (apiKeyScopeGate) lets the controls through.
  return { method: 'GET', originalUrl: '/api/nodes', query: {}, headers: { 'x-api-key': 'omni_test', ...headers } } as any;
}
function mkRes() {
  const res: any = { statusCode: 0, body: null };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  validateApiKeyMock.mockResolvedValue(KEY_RESULT);
  prismaMock.user.findUnique.mockResolvedValue(KEY_USER);
});

describe('authenticateApiKey — acting-tenant requirement', () => {
  it('REFUSAL: a machine-key call naming NO tenant is 403 TENANT_CONTEXT_REQUIRED, next NOT called', async () => {
    const res = mkRes();
    const next = vi.fn();
    await authenticateApiKey(mkReq({}), res, next);
    expect(res.statusCode).toBe(403);
    expect((res.body as any).reason).toBe('TENANT_CONTEXT_REQUIRED');
    expect(next).not.toHaveBeenCalled();
  });

  it('REFUSAL: a machine-key call asserting ANOTHER tenant is 403 TENANT_MISMATCH, next NOT called', async () => {
    const res = mkRes();
    const next = vi.fn();
    await authenticateApiKey(mkReq({ [ACTING_GROUP_HEADER]: 'demo-group' }), res, next);
    expect(res.statusCode).toBe(403);
    expect((res.body as any).reason).toBe('TENANT_MISMATCH');
    expect(next).not.toHaveBeenCalled();
  });

  it('CONTROL: the literal key-tenant sentinel authenticates (explicit home-tenant declaration)', async () => {
    const res = mkRes();
    const next = vi.fn();
    const req = mkReq({ [ACTING_GROUP_HEADER]: ACTING_GROUP_KEY_TENANT });
    await authenticateApiKey(req, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(req.apiKey.groupId).toBe('estate-group');
    expect(req.user.groupId).toBe('estate-group');
  });

  it("CONTROL: the key's own groupId authenticates (explicit exact declaration)", async () => {
    const res = mkRes();
    const next = vi.fn();
    await authenticateApiKey(mkReq({ [ACTING_GROUP_HEADER]: 'estate-group' }), res, next);
    expect(next).toHaveBeenCalledOnce();
  });

  it('ORDER: an invalid key still 401s BEFORE any tenant answer (the wall must not leak key validity)', async () => {
    validateApiKeyMock.mockResolvedValue(null);
    const res: any = { statusCode: 0, body: null };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    const next = vi.fn();
    await authenticateApiKey(mkReq({}), res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });
});

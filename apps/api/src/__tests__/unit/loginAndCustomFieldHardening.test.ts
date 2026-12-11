/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Login and custom-field hardening, no database (prisma, tokens and audit are mocked):
 *   a custom-field value on a record needs WRITE on the record's domain, not just the EDITOR role;
 *   a password login tells an account's status only after the password matched;
 *   a weak SEED_ADMIN_PASSWORD refuses the seed before anything is written;
 *   change-password sits behind the login limiter.
 * Refusal-first: the denies are the point; the allows are the controls.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { prismaMock, authorizeDomainMock, compareMock } = vi.hoisted(() => ({
  prismaMock: {
    node: { findFirst: vi.fn() },
    customField: { findFirst: vi.fn() },
    customFieldNodeValue: { upsert: vi.fn() },
    user: { findUnique: vi.fn(), findMany: vi.fn(async () => []), update: vi.fn() },
  },
  authorizeDomainMock: vi.fn(),
  compareMock: vi.fn(),
}));
vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: () => prismaMock }));
// The by-id read walls (private floor, org unit) are proven in nodeAnchorWalls/nodeWriteWalls; here the node is visible.
vi.mock('../../routes/nodes/readGate', () => ({ denyHiddenNode: async () => false, nodeHiddenFromReader: async () => false, denyHiddenTargets: async () => false, nodeReadScope: async () => ({ excluded: new Set(), allowed: undefined }), nodeVisible: () => true }));
vi.mock('../../routes/nodes/writeGate', () => ({ refuseNodeWrite: async () => false, nodesInWriteScope: async () => true, refuseForeignUsers: async () => false, ORG_SCOPE_WRITE_DENIED: {} }));
vi.mock('../../routes/nodes/shared', () => ({ authorizeDomain: authorizeDomainMock }));
vi.mock('../../utils/password', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  hashPassword: vi.fn(async () => 'dummy-hash'),
  comparePassword: compareMock,
}));
vi.mock('../../services/auditService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  createSystemAuditLog: vi.fn(async () => undefined),
}));
vi.mock('../../services/auth/tokenService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  generateTokens: vi.fn(async () => ({ accessToken: 'a', refreshToken: 'r' })),
}));

import customFieldsRouter from '../../routes/customFields';
import authRouter from '../../routes/auth';
import { loginLimiter } from '../../middleware/rateLimiter';
import { login } from '../../services/authService';
import { operatorPasswordProblems, PASSPHRASE_MIN_LENGTH } from '../../utils/password';
import { extensionRoot } from '../../extensions';

const handlerOf = (router: any, method: string, routePath: string) => {
  const layer = router.stack.find((l: any) => l.route?.path === routePath && l.route.methods[method]);
  if (!layer) throw new Error(`${method} ${routePath} not found`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
};
const mkRes = () => {
  const r: any = { statusCode: 200, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  return r;
};

beforeEach(() => vi.clearAllMocks());

describe('custom-field values need domain WRITE', () => {
  const patch = handlerOf(customFieldsRouter, 'patch', '/nodes/:nodeId/custom-values');
  const req = () => ({
    user: { userId: 'u1', role: 'EDITOR', groupId: 'g1' },
    params: { nodeId: 'n1' },
    body: { values: [{ customFieldId: 'f1', textValue: 'x' }] },
    headers: {},
  }) as any;
  beforeEach(() => {
    prismaMock.node.findFirst.mockResolvedValue({ id: 'n1', domainCode: 'RISK' });
    prismaMock.customField.findFirst.mockResolvedValue({ id: 'f1' });
    prismaMock.customFieldNodeValue.upsert.mockResolvedValue({ id: 'v1' });
  });

  it('REFUSAL: an EDITOR without WRITE on the domain is 403 and nothing is written', async () => {
    authorizeDomainMock.mockResolvedValue({ allow: false, reason: 'LOCK_A_DENY' });
    const res = mkRes();
    await patch(req(), res);
    expect(res.statusCode).toBe(403);
    expect(authorizeDomainMock).toHaveBeenCalledWith(expect.anything(), 'write', 'RISK', 'n1');
    expect(prismaMock.customFieldNodeValue.upsert).not.toHaveBeenCalled();
  });

  it('CONTROL: with domain WRITE the value is written', async () => {
    authorizeDomainMock.mockResolvedValue({ allow: true });
    const res = mkRes();
    await patch(req(), res);
    expect(res.statusCode).toBe(200);
    expect(prismaMock.customFieldNodeValue.upsert).toHaveBeenCalledOnce();
  });
});

describe('a password login does not tell accounts apart before the password matched', () => {
  const user = (isActive: boolean) => ({ id: 'u1', email: 'a@example.test', isActive, passwordHash: 'h', groupId: 'g1', role: 'VIEWER', group: { name: 'G' } });

  it('REFUSAL: unknown e-mail, and a deactivated account with a wrong password, answer the same', async () => {
    compareMock.mockResolvedValue(false);
    prismaMock.user.findUnique.mockResolvedValue(null);
    const unknown = await login({ email: 'x@example.test', password: 'p' }).catch((e) => e.message);
    prismaMock.user.findUnique.mockResolvedValue(user(false));
    const inactive = await login({ email: 'a@example.test', password: 'p' }).catch((e) => e.message);
    expect(unknown).toBe('Invalid email or password');
    expect(inactive).toBe(unknown);
  });

  it('an unknown e-mail still spends a password comparison (no timing tell)', async () => {
    compareMock.mockResolvedValue(false);
    prismaMock.user.findUnique.mockResolvedValue(null);
    await login({ email: 'x@example.test', password: 'p' }).catch(() => undefined);
    expect(compareMock).toHaveBeenCalledOnce();
  });

  it('CONTROL: the deactivated status is told to the caller who proved the password', async () => {
    compareMock.mockResolvedValue(true);
    prismaMock.user.findUnique.mockResolvedValue(user(false));
    await expect(login({ email: 'a@example.test', password: 'p' })).rejects.toThrow('Account is deactivated');
  });
});

describe('SEED_ADMIN_PASSWORD is strength-checked before the seed writes', () => {
  it.each(['admin', 'password123', 'Short1!'])('REFUSAL: %s', (pw) => {
    expect(operatorPasswordProblems(pw).length).toBeGreaterThan(0);
  });
  it('CONTROL: a password meeting the app rules, and a long passphrase (setup generates one), pass', () => {
    expect(operatorPasswordProblems('Str0ng!Pass')).toEqual([]);
    expect(operatorPasswordProblems('a'.repeat(PASSPHRASE_MIN_LENGTH))).toEqual([]);
    // the shape tools/setup/neleus-setup.mjs generates: 20 base64 characters, '-', 4 hex
    expect(operatorPasswordProblems('Ab3dEf6hIj9lMn2pQr5t-0a1f')).toEqual([]);
  });

  const checkedFirst = (src: string) => {
    const main = src.slice(src.indexOf('async function main()'));
    const check = main.indexOf('operatorPasswordProblems(');
    return check > 0 && check < main.indexOf('prisma.group.upsert');
  };
  const seed = fs.readFileSync(path.join(extensionRoot(), 'apps/api/prisma/seed.ts'), 'utf8');
  it('source: seed.ts checks the given password before its first write', () => {
    expect(checkedFirst(seed)).toBe(true);
  });
  it('plant: dropping the check turns it red', () => {
    const planted = seed.replace('operatorPasswordProblems(givenPassword)', '([] as string[])');
    expect(planted).not.toBe(seed);
    expect(checkedFirst(planted)).toBe(false);
  });
});

describe('change-password is behind the login limiter', () => {
  it('the route stack carries loginLimiter', () => {
    const layer = (authRouter as any).stack.find((l: any) => l.route?.path === '/change-password');
    expect(layer.route.stack.map((l: any) => l.handle)).toContain(loginLimiter);
  });
});

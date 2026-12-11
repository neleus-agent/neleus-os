/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * OAuth sign-in cannot take over an account: off by default, Google needs its audience, issuer and a
 * verified e-mail, Microsoft is refused, and a login must match the provider id stored on the account.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { prismaMock, verifyIdToken } = vi.hoisted(() => ({
  prismaMock: { user: { findUnique: vi.fn(), update: vi.fn() } },
  verifyIdToken: vi.fn(),
}));
vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('google-auth-library', () => ({
  OAuth2Client: vi.fn(function (this: { verifyIdToken: unknown }) { this.verifyIdToken = verifyIdToken; }),
}));
vi.mock('../../services/authService', () => ({
  generateTokensForUser: vi.fn(async () => ({ accessToken: 'a', refreshToken: 'r' })),
}));

import { oauthLogin, oauthLoginOrSignup, OAUTH_BINDING_REFUSED } from '../../services/oauthService';
import { oauthLoginEnabled } from '../../middleware/oauthGate';

const CLIENT_ID = 'test-client.apps.example';
const goodPayload = () => ({
  iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: 'google-sub-1',
  email: 'owner@example.com', email_verified: true, given_name: 'O', family_name: 'W',
});
const linkedUser = (over: Record<string, unknown> = {}) => ({
  id: 'u1', email: 'owner@example.com', firstName: 'O', lastName: 'W', role: 'ADMIN', isPlatformStaff: false,
  groupId: 'g1', group: { name: 'G' }, isActive: true, oauthProvider: 'google', oauthProviderId: 'google-sub-1', ...over,
});
const tokenWith = (payload: unknown) => verifyIdToken.mockResolvedValue({ getPayload: () => payload });

const saved = { id: process.env.GOOGLE_CLIENT_ID, flag: process.env.OAUTH_LOGIN };
beforeEach(() => {
  vi.clearAllMocks();
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  prismaMock.user.update.mockResolvedValue({});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  if (saved.id === undefined) delete process.env.GOOGLE_CLIENT_ID; else process.env.GOOGLE_CLIENT_ID = saved.id;
  if (saved.flag === undefined) delete process.env.OAUTH_LOGIN; else process.env.OAUTH_LOGIN = saved.flag;
});

describe('oauthLoginEnabled: off by default', () => {
  const run = (v: string | undefined) => {
    if (v === undefined) delete process.env.OAUTH_LOGIN; else process.env.OAUTH_LOGIN = v;
    const res: any = { status: vi.fn(() => res), json: vi.fn(() => res) };
    const next = vi.fn();
    oauthLoginEnabled({} as any, res, next);
    return { res, next };
  };
  it.each([undefined, '', 'false', '1', 'TRUE'])('answers 404 when OAUTH_LOGIN=%s', (v) => {
    const { res, next } = run(v);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(404);
  });
  it('passes only on the exact value true', () => {
    expect(run('true').next).toHaveBeenCalledOnce();
  });
  it('guards every /oauth route in routes/auth.ts', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../routes/auth.ts'), 'utf8').replace(/\r\n/g, '\n');
    const routes = [...src.matchAll(/router\.post\(\n {2}'(\/oauth[^']*)',\n([\s\S]*?)\n\);/g)];
    expect(routes.map((m) => m[1]).sort()).toEqual(['/oauth', '/oauth/login', '/oauth/signup']);
    for (const m of routes) expect(m[2]).toContain('  oauthLoginEnabled,');
  });
});

describe('Google token checks', () => {
  it('refuses when GOOGLE_CLIENT_ID is not set (no audience)', async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    tokenWith(goodPayload());
    prismaMock.user.findUnique.mockResolvedValue(linkedUser());
    await expect(oauthLogin({ token: 't', provider: 'google' })).rejects.toThrow(/not configured/);
    expect(verifyIdToken).not.toHaveBeenCalled();
  });
  it('passes the configured client id as the audience', async () => {
    tokenWith(goodPayload());
    prismaMock.user.findUnique.mockResolvedValue(linkedUser());
    await oauthLogin({ token: 't', provider: 'google' });
    expect(verifyIdToken).toHaveBeenCalledWith({ idToken: 't', audience: CLIENT_ID });
  });
  it('refuses a token for another audience', async () => {
    tokenWith({ ...goodPayload(), aud: 'some-other-app' });
    prismaMock.user.findUnique.mockResolvedValue(linkedUser());
    await expect(oauthLogin({ token: 't', provider: 'google' })).rejects.toThrow(/Invalid Google token/);
  });
  it('refuses a foreign issuer', async () => {
    tokenWith({ ...goodPayload(), iss: 'https://issuer.example' });
    prismaMock.user.findUnique.mockResolvedValue(linkedUser());
    await expect(oauthLogin({ token: 't', provider: 'google' })).rejects.toThrow(/Invalid Google token/);
  });
  it.each([false, undefined, 'true'])('refuses email_verified=%s', async (v) => {
    tokenWith({ ...goodPayload(), email_verified: v });
    prismaMock.user.findUnique.mockResolvedValue(linkedUser());
    await expect(oauthLogin({ token: 't', provider: 'google' })).rejects.toThrow(/not verified/);
  });
  it('logs in a linked account whose provider id matches', async () => {
    tokenWith(goodPayload());
    prismaMock.user.findUnique.mockResolvedValue(linkedUser());
    await expect(oauthLogin({ token: 't', provider: 'google' })).resolves.toMatchObject({ user: { id: 'u1' } });
  });
});

describe('Microsoft is refused', () => {
  it('refuses any Microsoft token without a network call', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    prismaMock.user.findUnique.mockResolvedValue(linkedUser({ oauthProvider: 'microsoft' }));
    await expect(oauthLogin({ token: 't', provider: 'microsoft' })).rejects.toThrow(/not supported/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });
});

describe('binding to the stored provider id', () => {
  it.each([
    ['a password account (no stored provider)', { oauthProvider: null, oauthProviderId: null }],
    ['a different stored provider id', { oauthProviderId: 'google-sub-OTHER' }],
    ['a different stored provider', { oauthProvider: 'microsoft' }],
  ])('oauthLogin refuses %s and writes nothing', async (_label, over) => {
    tokenWith(goodPayload());
    prismaMock.user.findUnique.mockResolvedValue(linkedUser(over));
    await expect(oauthLogin({ token: 't', provider: 'google' })).rejects.toThrow(OAUTH_BINDING_REFUSED);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });
  it('oauthLoginOrSignup refuses a password account found by e-mail and writes nothing', async () => {
    tokenWith(goodPayload());
    prismaMock.user.findUnique.mockResolvedValue(linkedUser({ oauthProvider: null, oauthProviderId: null }));
    await expect(oauthLoginOrSignup({ token: 't', provider: 'google' })).rejects.toThrow(OAUTH_BINDING_REFUSED);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });
});

describe('no account enumeration', () => {
  it('an unknown e-mail answers exactly like an unbound identity', async () => {
    tokenWith(goodPayload());
    prismaMock.user.findUnique.mockResolvedValue(null);
    await expect(oauthLogin({ token: 't', provider: 'google' })).rejects.toThrow(OAUTH_BINDING_REFUSED);
  });
  it.each([['oauthLogin', oauthLogin], ['oauthLoginOrSignup', oauthLoginOrSignup]] as const)(
    '%s tells a deactivated status only after the binding holds', async (_n, fn) => {
      tokenWith(goodPayload());
      prismaMock.user.findUnique.mockResolvedValue(linkedUser({ isActive: false, oauthProviderId: 'google-sub-OTHER' }));
      await expect(fn({ token: 't', provider: 'google' })).rejects.toThrow(OAUTH_BINDING_REFUSED);
      prismaMock.user.findUnique.mockResolvedValue(linkedUser({ isActive: false }));
      await expect(fn({ token: 't', provider: 'google' })).rejects.toThrow(/deactivated/);
    });
});

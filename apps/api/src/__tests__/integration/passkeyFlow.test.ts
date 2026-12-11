/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — Passkey sign-in, end-to-end vs a live DB.
 *
 * A software authenticator stands in for Windows Hello. Covers the happy path and every abuse
 * case: replayed / unknown challenge, wrong origin, wrong rpId, UV=0, counter
 * rollback (refused AND audited), enrolment without the password, revoked credential, deactivated
 * user — plus the password-login audit rows, and that the system audit chain still verifies.
 *
 * Requires: DATABASE_URL + MIGRATION_DATABASE_URL (owner role, for teardown of append-only audit
 * rows) and JWT secrets in env (loaded from backend/.env).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import * as authService from '../../services/authService';
import {
  registrationOptions, verifyRegistration, loginOptions, verifyLogin, listPasskeys, revokePasskey,
  PASSKEY_ORIGIN, PASSKEY_RP_ID, PASSKEY_LOGIN_FAILED, PASSKEY_BUSY, _resetPasskeyChallenges,
} from '../../services/auth/passkeyService';
import { changePassword } from '../../services/auth/accountService';
import { verifySystemAuditChain } from '../../services/auditChain';
import { generateTokenString } from '../../services/omnitrexIdService';
import { SoftAuthenticator } from '../helpers/softAuthenticator';

let prisma: PrismaClient;
let privileged: PrismaClient;
let groupId: string;
let userId: string;
const stamp = Date.now();
const PASSWORD = 'Str0ng!Passw0rd#2026';
const email = `passkey-${stamp}@test.local`;
const ctx = { ipAddress: '127.0.0.1', userAgent: 'vitest' };

beforeAll(async () => {
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || process.env.JWT_SECRET || 'test-audit-key';
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is required for audit-row teardown');
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });
  const group = await prisma.group.create({
    data: { name: 'Passkey Test Group', code: `PK-${stamp}`, contactEmail: `pk-${stamp}@test.local`,
      omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  groupId = group.id;
  const reg = await authService.register({ email, password: PASSWORD, firstName: 'Pass', lastName: 'Key', groupId });
  userId = reg.user.id;
});

afterAll(async () => {
  try {
    await privileged.auditLog.deleteMany({ where: { groupId } });
    await prisma.user.deleteMany({ where: { groupId } });
    await prisma.group.deleteMany({ where: { id: groupId } });
  } catch (err) {
    console.warn(`cleanup: group ${groupId} left inactive — ${(err as Error).message}`);
  }
  await prisma.$disconnect();
  await privileged.$disconnect();
});

beforeEach(() => _resetPasskeyChallenges());

const auth = () => new SoftAuthenticator({ origin: PASSKEY_ORIGIN, rpId: PASSKEY_RP_ID });

async function enrol(a: SoftAuthenticator, label = 'Test device') {
  const { challengeId, options } = await registrationOptions(userId, PASSWORD);
  return verifyRegistration(userId, challengeId, a.create(options) as any, label, ctx);
}

async function signIn(a: SoftAuthenticator, over: Parameters<SoftAuthenticator['get']>[1] = {}) {
  const { challengeId, options } = await loginOptions();
  return verifyLogin(challengeId, a.get(options, over) as any, ctx);
}

async function auditActions(): Promise<string[]> {
  const rows = await prisma.auditLog.findMany({ where: { groupId }, orderBy: { seq: 'asc' }, select: { action: true } });
  return rows.map(r => r.action);
}

describe('enrolment', () => {
  it('requires the current password', async () => {
    await expect(registrationOptions(userId, 'wrong-password')).rejects.toThrow(/password/i);
  });

  it('stores only a public key and lists it', async () => {
    const a = auth();
    const pk = await enrol(a);
    const row = await prisma.webAuthnCredential.findUnique({ where: { credentialId: a.id } });
    expect(row?.userId).toBe(userId);
    expect(row?.publicKey.length).toBeGreaterThan(60);
    expect((await listPasskeys(userId)).map(p => p.id)).toContain(pk.id);
  });

  it('refuses a registration answered for the wrong origin', async () => {
    const { challengeId, options } = await registrationOptions(userId, PASSWORD);
    await expect(verifyRegistration(userId, challengeId, auth().create(options, { origin: 'http://evil.localhost' }) as any, 'x', ctx))
      .rejects.toThrow();
  });

  it('refuses a registration challenge issued to another user', async () => {
    const { challengeId, options } = await registrationOptions(userId, PASSWORD);
    await expect(verifyRegistration('someone-else', challengeId, auth().create(options) as any, 'x', ctx)).rejects.toThrow(/expired/);
  });

  it('refuses a registration without user verification', async () => {
    const { challengeId, options } = await registrationOptions(userId, PASSWORD);
    await expect(verifyRegistration(userId, challengeId, auth().create(options, { uv: false }) as any, 'x', ctx)).rejects.toThrow();
  });
});

describe('sign-in', () => {
  it('signs in usernameless and returns the same shape as password login', async () => {
    const a = auth();
    await enrol(a);
    const result = await signIn(a);
    expect(result.user.id).toBe(userId);
    expect(result.user.email).toBe(email);
    expect(result.tokens.accessToken).toBeTruthy();
    expect(result.tokens.refreshToken).toBeTruthy();
    const row = await prisma.webAuthnCredential.findUnique({ where: { credentialId: a.id } });
    expect(row?.counter).toBe(a.counter);
    expect(row?.lastUsedAt).toBeTruthy();
  });

  it('refuses a replayed challenge', async () => {
    const a = auth();
    await enrol(a);
    const { challengeId, options } = await loginOptions();
    await verifyLogin(challengeId, a.get(options) as any, ctx);
    await expect(verifyLogin(challengeId, a.get(options) as any, ctx)).rejects.toThrow(PASSKEY_LOGIN_FAILED);
  });

  it('refuses an unknown challenge id', async () => {
    const a = auth();
    await enrol(a);
    await expect(verifyLogin('made-up', a.get({ challenge: 'AAAA' }) as any, ctx)).rejects.toThrow(PASSKEY_LOGIN_FAILED);
  });

  it('refuses a wrong origin', async () => {
    const a = auth();
    await enrol(a);
    await expect(signIn(a, { origin: 'http://localhost:3007' })).rejects.toThrow(PASSKEY_LOGIN_FAILED);
  });

  it('refuses a wrong rpId', async () => {
    const a = auth();
    await enrol(a);
    await expect(signIn(a, { rpId: 'evil.localhost' })).rejects.toThrow(PASSKEY_LOGIN_FAILED);
  });

  it('refuses an assertion without user verification', async () => {
    const a = auth();
    await enrol(a);
    await expect(signIn(a, { uv: false })).rejects.toThrow(PASSKEY_LOGIN_FAILED);
  });

  it('refuses an unknown credential', async () => {
    await expect(signIn(auth())).rejects.toThrow(PASSKEY_LOGIN_FAILED);
  });

  it('refuses a counter rollback and audits it', async () => {
    const a = auth();
    await enrol(a);
    await signIn(a, { counter: 5 });
    await expect(signIn(a, { counter: 3 })).rejects.toThrow(PASSKEY_LOGIN_FAILED);
    expect(await auditActions()).toContain('PASSKEY_COUNTER_REGRESSION');
  });

  it('refuses a revoked credential, and revoking signs out every session', async () => {
    const a = auth();
    const pk = await enrol(a);
    await signIn(a);
    expect(await prisma.refreshToken.count({ where: { userId } })).toBeGreaterThan(0);
    await revokePasskey(userId, pk.id, ctx);
    expect(await prisma.refreshToken.count({ where: { userId } })).toBe(0);
    await expect(signIn(a)).rejects.toThrow(PASSKEY_LOGIN_FAILED);
    expect((await listPasskeys(userId)).map(p => p.id)).not.toContain(pk.id);
  });

  it('refuses a deactivated user', async () => {
    const a = auth();
    await enrol(a);
    await prisma.user.update({ where: { id: userId }, data: { isActive: false } });
    try {
      await expect(signIn(a)).rejects.toThrow(PASSKEY_LOGIN_FAILED);
    } finally {
      await prisma.user.update({ where: { id: userId }, data: { isActive: true } });
    }
  });
});

describe('audit', () => {
  it('records password logins, failures, passkey events — and the chain verifies', async () => {
    await authService.login({ email, password: PASSWORD }, ctx);
    await expect(authService.login({ email, password: 'nope' }, ctx)).rejects.toThrow('Invalid email or password');

    const actions = await auditActions();
    for (const a of ['LOGIN', 'LOGIN_FAILED', 'PASSKEY_REGISTERED', 'LOGIN_PASSKEY', 'PASSKEY_REVOKED']) {
      expect(actions).toContain(a);
    }
    const chain = await verifySystemAuditChain(prisma, groupId);
    expect(chain.ok).toBe(true);
  });

  it('never writes a secret into an audit row', async () => {
    const rows = await prisma.auditLog.findMany({ where: { groupId }, select: { details: true } });
    const text = JSON.stringify(rows);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toMatch(/signature|clientDataJSON|publicKey/);
  });
});

describe('challenge cap and passkey retirement', () => {
  it('caps outstanding challenges instead of growing without bound', async () => {
    for (let i = 0; i < 1000; i++) await loginOptions();
    await expect(loginOptions()).rejects.toThrow(PASSKEY_BUSY);
  });

  it('a password change retires every passkey, so an old key cannot outlive the rotation', async () => {
    const a = auth();
    await enrol(a, 'Rotation device');
    expect((await listPasskeys(userId)).length).toBeGreaterThan(0);
    const NEW = 'An0ther!Passw0rd#2026';
    await changePassword(userId, PASSWORD, NEW, ctx);
    try {
      expect(await privileged.auditLog.count({ where: { userId, action: 'PASSWORD_CHANGED', entityId: userId } })).toBe(1);
      expect(await listPasskeys(userId)).toEqual([]);
      await expect(signIn(a)).rejects.toThrow(PASSKEY_LOGIN_FAILED);
    } finally {
      await changePassword(userId, NEW, PASSWORD);
    }
  });
});

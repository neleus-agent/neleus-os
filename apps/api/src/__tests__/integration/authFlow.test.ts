/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — Authentication flow (critical path, end-to-end vs a live DB)
 *
 * Covers the security-sensitive login/register path that unit tests can only reach in
 * pieces (jwt/password units exist, but not the actual flow against the user table):
 *  - register hashes the password + assigns the tenant (groupId)
 *  - login issues tokens for valid credentials
 *  - login fails CLOSED with an IDENTICAL message for wrong-password vs unknown-email
 *    (no user enumeration) and for a deactivated account
 *  - register rejects weak passwords, duplicate emails, and client users with no tenant
 *
 * Requires: DATABASE_URL set in env + JWT secrets in env (loaded from backend/.env).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import * as authService from '../../services/authService';

let prisma: PrismaClient;
let groupId: string;
const stamp = Date.now();
const STRONG_PASSWORD = 'Str0ng!Passw0rd#2026';
const primaryEmail = `auth-primary-${stamp}@test.local`;

beforeAll(async () => {
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  const group = await prisma.group.create({
    data: {
      name: 'Auth Flow Test Group',
      code: `AUTH-${stamp}`,
      contactEmail: `auth-${stamp}@test.local`,
    },
  });
  groupId = group.id;

  // Register the primary user through the real path (hashes password, assigns tenant).
  await authService.register({
    email: primaryEmail,
    password: STRONG_PASSWORD,
    firstName: 'Auth',
    lastName: 'Primary',
    groupId,
  });
});

afterAll(async () => {
  // Logins are audited, and audit rows are append-only for the app role: delete this
  // group's rows on the owner connection first, or deleting the users orphans them.
  // Fail closed: without the owner connection the user delete would SET NULL the audit
  // rows' userId and break the chain, so refuse rather than run it.
  if (!process.env.MIGRATION_DATABASE_URL) throw new Error('MIGRATION_DATABASE_URL is required for audit-row teardown');
  const owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.MIGRATION_DATABASE_URL }), log: [] });
  await owner.auditLog.deleteMany({ where: { groupId } });
  await owner.$disconnect();
  await prisma.user.deleteMany({ where: { groupId } });
  await prisma.group.deleteMany({ where: { id: groupId } });
  await prisma.$disconnect();
});

describe('register', () => {
  it('assigns the tenant and returns tokens', async () => {
    const result = await authService.register({
      email: `auth-reg-${stamp}@test.local`,
      password: STRONG_PASSWORD,
      firstName: 'Reg',
      lastName: 'User',
      groupId,
    });
    expect(result.user.groupId).toBe(groupId);
    expect(result.tokens.accessToken).toBeTruthy();
    expect(result.tokens.refreshToken).toBeTruthy();
  });

  it('rejects a weak password', async () => {
    await expect(
      authService.register({
        email: `auth-weak-${stamp}@test.local`,
        password: 'weak',
        firstName: 'Weak',
        lastName: 'User',
        groupId,
      }),
    ).rejects.toThrow();
  });

  it('rejects a duplicate email', async () => {
    await expect(
      authService.register({
        email: primaryEmail,
        password: STRONG_PASSWORD,
        firstName: 'Dup',
        lastName: 'User',
        groupId,
      }),
    ).rejects.toThrow(/already registered/i);
  });

  it('rejects a client user with no tenant', async () => {
    await expect(
      authService.register({
        email: `auth-notenant-${stamp}@test.local`,
        password: STRONG_PASSWORD,
        firstName: 'No',
        lastName: 'Tenant',
      }),
    ).rejects.toThrow(/group/i);
  });
});

describe('login', () => {
  it('issues tokens for valid credentials', async () => {
    const result = await authService.login({ email: primaryEmail, password: STRONG_PASSWORD });
    expect(result.user.email).toBe(primaryEmail);
    expect(result.user.groupId).toBe(groupId);
    expect(result.tokens.accessToken).toBeTruthy();
    expect(result.tokens.refreshToken).toBeTruthy();
  });

  it('fails closed on a wrong password', async () => {
    await expect(
      authService.login({ email: primaryEmail, password: 'WrongPassword#1' }),
    ).rejects.toThrow('Invalid email or password');
  });

  it('does not enumerate users — unknown email gives the SAME error as wrong password', async () => {
    await expect(
      authService.login({ email: `nobody-${stamp}@test.local`, password: STRONG_PASSWORD }),
    ).rejects.toThrow('Invalid email or password');
  });

  it('rejects a deactivated account', async () => {
    const email = `auth-inactive-${stamp}@test.local`;
    await authService.register({
      email,
      password: STRONG_PASSWORD,
      firstName: 'In',
      lastName: 'Active',
      groupId,
    });
    await prisma.user.update({ where: { email }, data: { isActive: false } });

    await expect(
      authService.login({ email, password: STRONG_PASSWORD }),
    ).rejects.toThrow(/deactivated/i);
  });
});

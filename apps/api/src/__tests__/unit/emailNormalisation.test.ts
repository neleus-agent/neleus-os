/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * A user e-mail has one stored form, trimmed and lower case, and sign-in finds the account whatever case the
 * address is typed in. No database: prisma is an in-memory User table whose unique email is case-sensitive, as the
 * real column is. The owner setup and the seed create is read from their source: both must store the normalised
 * form, or an owner typed with a capital never signs in.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

type Row = { id: string; email: string; isActive: boolean; passwordHash: string; groupId: string; role: string; group: { name: string } };
const { rows, prismaMock } = vi.hoisted(() => {
  const rows: Row[] = [];
  const pick = (where: any) => rows.find((r) => (where.id !== undefined ? r.id === where.id : r.email === where.email)) ?? null;
  return {
    rows,
    prismaMock: {
      user: {
        findUnique: vi.fn(async ({ where }: any) => pick(where)),
        findMany: vi.fn(async ({ where, take }: any) => rows.filter((r) => r.email.toLowerCase() === String(where.email.equals).toLowerCase()).slice(0, take)),
        update: vi.fn(async () => ({})),
      },
    },
  };
});
vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: () => prismaMock }));
vi.mock('../../utils/password', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  hashPassword: vi.fn(async () => 'dummy-hash'),
  comparePassword: vi.fn(async (pw: string, hash: string) => hash === `hash:${pw}`),
}));
vi.mock('../../services/auditService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  createSystemAuditLog: vi.fn(async () => undefined),
}));
vi.mock('../../services/auth/tokenService', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  generateTokens: vi.fn(async () => ({ accessToken: 'a', refreshToken: 'r' })),
}));

import { login } from '../../services/authService';
import { normaliseEmail, userWhereForEmail } from '../../utils/email';
import { extensionRoot } from '../../extensions';

const row = (id: string, email: string): Row => ({ id, email, isActive: true, passwordHash: 'hash:pw', groupId: 'g1', role: 'ADMIN', group: { name: 'G' } });

beforeEach(() => { rows.length = 0; vi.clearAllMocks(); });

describe('normaliseEmail: the one stored form', () => {
  it('trims and lower-cases', () => {
    expect(normaliseEmail('  Owner@Example.COM \n')).toBe('owner@example.com');
    expect(normaliseEmail(undefined)).toBe('');
  });
});

describe('sign-in finds the owner whatever the case', () => {
  it('an owner set up as "Owner@Example.COM" is stored lower case and signs in typed in any case', async () => {
    rows.push(row('u1', normaliseEmail('Owner@Example.COM')));
    for (const typed of ['Owner@Example.COM', 'owner@example.com', 'OWNER@EXAMPLE.COM', ' owner@Example.com ']) {
      const r = await login({ email: typed, password: 'pw' });
      expect(r.user.id).toBe('u1');
    }
  });

  it('a row stored with capitals before every write normalised still signs in', async () => {
    rows.push(row('u1', 'Owner@Example.COM'));
    expect((await login({ email: 'owner@example.com', password: 'pw' })).user.id).toBe('u1');
    expect((await login({ email: 'OWNER@example.COM', password: 'pw' })).user.id).toBe('u1');
  });

  it('REFUSAL: an ambiguous address (two rows differing only in case) resolves to neither', async () => {
    rows.push(row('u1', 'Owner@Example.COM'), row('u2', 'OWNER@example.com'));
    await expect(login({ email: 'owner@example.com', password: 'pw' })).rejects.toThrow('Invalid email or password');
    expect(await userWhereForEmail(prismaMock.user as any, 'owner@example.com')).toEqual({ email: 'owner@example.com' });
  });

  it('REFUSAL: a wrong password still fails for a matching address', async () => {
    rows.push(row('u1', 'owner@example.com'));
    await expect(login({ email: 'Owner@Example.com', password: 'nope' })).rejects.toThrow('Invalid email or password');
  });
});

describe('every write of the owner e-mail stores the normalised form', () => {
  const ROOT = extensionRoot();
  const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

  it('the seed normalises SEED_ADMIN_EMAIL before it looks up or creates the admin', () => {
    expect(read('apps/api/prisma/seed.ts')).toMatch(/const ADMIN_EMAIL = normaliseEmail\(process\.env\.SEED_ADMIN_EMAIL\)/);
  });

  it('setup normalises --owner-email before it is stored, compared or passed on', () => {
    const setup = read('tools/setup/neleus-setup.mjs');
    expect(setup).toMatch(/ownerEmail: normaliseEmail\(flag\('owner-email'/);
    const norm = new Function(`${setup.match(/const normaliseEmail = .*;/)![0]} return normaliseEmail;`)();
    expect(norm(' Ada.Lovelace@Company.com ')).toBe('ada.lovelace@company.com');
  });

  it('the setup steps that look the owner up normalise the address they are given', () => {
    for (const f of ['setup-agent-grants.ts', 'setup-machine-keys.ts', 'setup-org-unit.ts', 'setup-tenant-domains.ts']) {
      expect(read(`apps/api/prisma/${f}`), f).toMatch(/normaliseEmail\(process\.env\.SETUP_OWNER_EMAIL\)/);
    }
  });
});

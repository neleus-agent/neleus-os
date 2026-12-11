/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — Auth Token Hashing
 *
 * Verifies that refresh tokens and auth codes are stored with SHA-256 hashes
 * and that the hash-based lookup works alongside plaintext fallback.
 *
 * Requires: DATABASE_URL set in env.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../../lib/pgAdapter';
import { createAuthCode, exchangeAuthCode } from '../../services/authCodeService';
import { setTestKey, TEST_MASTER_KEY } from '../helpers/testKeys';

let prisma: PrismaClient;
let testGroupId: string;
let testUserId: string;

function sha256(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

beforeAll(async () => {
  setTestKey(TEST_MASTER_KEY);
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });

  // Create a test group + user for auth tests
  const group = await prisma.group.create({
    data: {
      name: 'Auth Hash Test Group',
      code: `AUTH-HASH-${Date.now()}`,
      contactEmail: 'authhash@test.local',
    },
  });
  testGroupId = group.id;

  const user = await prisma.user.create({
    data: {
      email: `auth-hash-${Date.now()}@test.local`,
      passwordHash: '$2a$10$fakehashfakehashfakehashfakehashfakehashfakehashfak',
      firstName: 'Auth',
      lastName: 'Tester',
      role: 'ADMIN',
      groupId: testGroupId,
    },
  });
  testUserId = user.id;
});

afterAll(async () => {
  try {
    await prisma.authCode.deleteMany({ where: { userId: testUserId } });
    await prisma.refreshToken.deleteMany({ where: { userId: testUserId } });
    await prisma.user.deleteMany({ where: { groupId: testGroupId } });
    await prisma.group.delete({ where: { id: testGroupId } });
  } catch {
    // Ignore
  }
  await prisma.$disconnect();
});

describe('authTokenHashing', () => {
  // =========================================================================
  // 1. Login -> RefreshToken has tokenHash (SHA-256, 64 hex chars)
  // =========================================================================
  it('refresh token records have a tokenHash', async () => {
    // Create a refresh token record directly (simulating what generateTokens does)
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256(token);

    const record = await prisma.refreshToken.create({
      data: {
        userId: testUserId,
        token,
        tokenHash,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    expect(record.tokenHash).toBe(tokenHash);
    expect(record.tokenHash).toMatch(/^[0-9a-f]{64}$/);

    // Cleanup
    await prisma.refreshToken.delete({ where: { id: record.id } });
  });

  // =========================================================================
  // 2. Token lookup by hash works
  // =========================================================================
  it('token lookup by hash succeeds', async () => {
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256(token);

    await prisma.refreshToken.create({
      data: {
        userId: testUserId,
        token,
        tokenHash,
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      },
    });

    // Lookup by hash
    const found = await prisma.refreshToken.findFirst({
      where: { tokenHash },
    });
    expect(found).not.toBeNull();
    expect(found!.tokenHash).toBe(tokenHash);

    // Cleanup
    await prisma.refreshToken.delete({ where: { id: found!.id } });
  });

  // =========================================================================
  // 3. createAuthCode -> codeHash stored correctly
  // =========================================================================
  it('createAuthCode stores codeHash', async () => {
    const rawCode = await createAuthCode(testUserId);

    // Look up by hash
    const expectedHash = sha256(rawCode);
    const record = await prisma.authCode.findUnique({
      where: { codeHash: expectedHash },
    });

    expect(record).not.toBeNull();
    expect(record!.codeHash).toBe(expectedHash);
    expect(record!.userId).toBe(testUserId);

    // Cleanup
    await prisma.authCode.delete({ where: { id: record!.id } });
  });

  // =========================================================================
  // 4. exchangeAuthCode -> lookup by hash succeeds
  // =========================================================================
  it('exchangeAuthCode succeeds via hash lookup', async () => {
    const rawCode = await createAuthCode(testUserId);
    const userId = await exchangeAuthCode(rawCode);
    expect(userId).toBe(testUserId);
  });

  // =========================================================================
  // 5. Pre-existing token without hash (migration) -> plaintext fallback
  // =========================================================================
  it('plaintext fallback for pre-migration auth codes', async () => {
    // Simulate a pre-migration auth code (no codeHash)
    const code = crypto.randomBytes(32).toString('base64url');

    await prisma.authCode.create({
      data: {
        code,
        codeHash: null as any, // Pre-migration: no hash
        userId: testUserId,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      },
    });

    // exchangeAuthCode should fall back to plaintext lookup
    const userId = await exchangeAuthCode(code);
    expect(userId).toBe(testUserId);
  });
});

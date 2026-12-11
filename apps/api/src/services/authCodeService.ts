/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import crypto from 'crypto';
import { prisma } from '../lib/prisma';

const AUTH_CODE_EXPIRY_MINUTES = 5;

/**
 * Generate a secure random auth code
 */
function generateCode(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * Hash a code with SHA-256 for secure storage
 */
function hashCode(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex');
}

/**
 * Create an auth code for cross-domain session handoff
 */
export async function createAuthCode(userId: string): Promise<string> {
  const code = generateCode();
  const codeHash = hashCode(code);
  const expiresAt = new Date(Date.now() + AUTH_CODE_EXPIRY_MINUTES * 60 * 1000);

  await prisma.authCode.create({
    data: {
      code,
      codeHash,
      userId,
      expiresAt,
    },
  });

  return code;
}

/**
 * Exchange an auth code for tokens
 * Returns the userId if valid, throws error if invalid/expired
 */
export async function exchangeAuthCode(code: string): Promise<string> {
  const codeHash = hashCode(code);

  // Try hash-based lookup first, fall back to plaintext for migration
  let authCode = await prisma.authCode.findUnique({
    where: { codeHash },
    include: { user: true },
  });

  if (!authCode) {
    // Fallback: plaintext lookup for pre-migration codes
    authCode = await prisma.authCode.findUnique({
      where: { code },
      include: { user: true },
    });
  }

  if (!authCode) {
    throw new Error('Invalid auth code');
  }

  if (authCode.usedAt) {
    throw new Error('Auth code already used');
  }

  if (authCode.expiresAt < new Date()) {
    // Clean up expired code
    await prisma.authCode.delete({ where: { id: authCode.id } });
    throw new Error('Auth code expired');
  }

  if (!authCode.user.isActive) {
    throw new Error('Account is deactivated');
  }

  // Mark as used
  await prisma.authCode.update({
    where: { id: authCode.id },
    data: { usedAt: new Date() },
  });

  return authCode.userId;
}

/**
 * Clean up expired auth codes (run periodically)
 */
export async function cleanupExpiredAuthCodes(): Promise<number> {
  const result = await prisma.authCode.deleteMany({
    where: {
      OR: [
        { expiresAt: { lt: new Date() } },
        { usedAt: { not: null } }, // Clean up used codes too
      ],
    },
  });
  return result.count;
}

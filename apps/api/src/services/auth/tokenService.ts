/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import crypto from 'crypto';
import { prisma } from '../../lib/prisma';
import {
  generateAccessToken,
  generateRefreshToken,
  verifyRefreshToken,
  getRefreshTokenExpiry,
} from '../../utils/jwt';
import type { Role } from '../../config/constants';
import type { AuthTokens } from './types';
import { staffAccess } from '../../config/capabilities';

/**
 * Hash a token with SHA-256 for secure storage
 */
function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Generate access and refresh tokens for a user
 */
export async function generateTokens(userId: string): Promise<AuthTokens> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    throw new Error('User not found');
  }

  // Create refresh token record in database with temporary placeholder
  const tempToken = crypto.randomBytes(32).toString('hex');
  const tempHash = hashToken(tempToken);
  const refreshTokenRecord = await prisma.refreshToken.create({
    data: {
      userId,
      token: tempToken,
      tokenHash: tempHash,
      expiresAt: getRefreshTokenExpiry(),
    },
  });

  // Generate tokens
  const accessToken = generateAccessToken({
    userId: user.id,
    email: user.email,
    role: user.role as Role,
    isPlatformStaff: staffAccess(user.isPlatformStaff),
    groupId: user.groupId,
    orgUnitScopeNodeId: user.orgUnitScopeNodeId,
  });

  const refreshToken = generateRefreshToken(userId, refreshTokenRecord.id);

  // Update refresh token record with the actual token hash.
  // SECURITY: store ONLY the hash — never the replayable token. The `token`
  // column keeps its random placeholder from create (it's @unique + non-null and deprecated);
  // verification uses `tokenHash`. A DB read therefore can't yield a usable refresh token.
  await prisma.refreshToken.update({
    where: { id: refreshTokenRecord.id },
    data: {
      tokenHash: hashToken(refreshToken),
    },
  });

  return { accessToken, refreshToken };
}

/**
 * Generate tokens for a user by ID (public wrapper for auth code exchange)
 */
export async function generateTokensForUser(userId: string): Promise<AuthTokens> {
  return generateTokens(userId);
}

/**
 * Refresh access token using refresh token
 */
export async function refreshAccessToken(refreshToken: string): Promise<AuthTokens> {
  // Verify the refresh token
  const payload = verifyRefreshToken(refreshToken);

  // Check if token exists in database and is not expired
  const tokenRecord = await prisma.refreshToken.findUnique({
    where: { id: payload.tokenId },
    include: { user: true },
  });

  if (!tokenRecord) {
    throw new Error('Invalid refresh token');
  }

  // Verify token by hash (preferred) or plaintext (migration fallback)
  const incomingHash = hashToken(refreshToken);
  const hashMatch = tokenRecord.tokenHash && tokenRecord.tokenHash === incomingHash;
  const plaintextMatch = tokenRecord.token === refreshToken;

  if (!hashMatch && !plaintextMatch) {
    throw new Error('Invalid refresh token');
  }

  if (tokenRecord.expiresAt < new Date()) {
    // Delete expired token
    await prisma.refreshToken.delete({ where: { id: tokenRecord.id } });
    throw new Error('Refresh token expired');
  }

  if (!tokenRecord.user.isActive) {
    throw new Error('Account is deactivated');
  }

  // Delete old refresh token
  await prisma.refreshToken.delete({ where: { id: tokenRecord.id } });

  // Generate new tokens
  return generateTokens(tokenRecord.userId);
}

/**
 * Logout - invalidate refresh token
 */
export async function logout(refreshToken: string): Promise<void> {
  try {
    const payload = verifyRefreshToken(refreshToken);
    await prisma.refreshToken.delete({
      where: { id: payload.tokenId },
    });
  } catch {
    // Token already invalid, nothing to do
  }
}

/**
 * Logout from all devices - invalidate all refresh tokens for a user
 */
export async function logoutAll(userId: string): Promise<void> {
  await prisma.refreshToken.deleteMany({
    where: { userId },
  });
}

/**
 * Clean up expired refresh tokens
 */
export async function cleanupExpiredTokens(): Promise<number> {
  const result = await prisma.refreshToken.deleteMany({
    where: {
      expiresAt: { lt: new Date() },
    },
  });
  return result.count;
}

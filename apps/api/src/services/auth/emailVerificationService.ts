/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import crypto from 'crypto';
import { prisma } from '../../lib/prisma';
import { sendEmailVerificationEmail } from '../emailService';

// Email verification token expiry (24 hours)
const EMAIL_VERIFICATION_TOKEN_EXPIRY_HOURS = 24;

// Grace period for email verification (48 hours after signup)
const EMAIL_VERIFICATION_GRACE_PERIOD_HOURS = 48;

/**
 * Send email verification to a user
 * Creates token and sends email
 */
export async function sendEmailVerification(userId: string): Promise<{ success: boolean; message: string }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    return { success: false, message: 'User not found' };
  }

  // Check if already verified
  if (user.emailVerified) {
    return { success: true, message: 'Email already verified' };
  }

  // Delete any existing verification tokens for this user
  await prisma.emailVerificationToken.deleteMany({
    where: { userId },
  });

  // Generate secure random token
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

  // Calculate expiry time (24 hours)
  const expiresAt = new Date();
  expiresAt.setHours(expiresAt.getHours() + EMAIL_VERIFICATION_TOKEN_EXPIRY_HOURS);

  // Store hashed token in database
  await prisma.emailVerificationToken.create({
    data: {
      tokenHash,
      userId,
      expiresAt,
    },
  });

  // Send email with raw token
  const emailResult = await sendEmailVerificationEmail(user.email, rawToken, user.firstName);

  if (emailResult.skipped) {
    return { success: false, message: 'No verification email was sent: email is not configured on this installation' };
  }

  if (!emailResult.success) {
    console.error(`Failed to send verification email to user ${userId}: ${emailResult.error}`);
    return { success: false, message: 'Failed to send verification email' };
  }

  console.log(`Verification email sent to user ${userId}`);
  return { success: true, message: 'Verification email sent' };
}

/**
 * Verify email with token
 */
export async function verifyEmailWithToken(token: string): Promise<{ success: boolean; error?: string }> {
  if (!token || token.length < 32) {
    return { success: false, error: 'Invalid token format' };
  }

  // Hash the token to match database
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  // Find token in database
  const verificationToken = await prisma.emailVerificationToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!verificationToken) {
    return { success: false, error: 'Invalid or expired verification link' };
  }

  // Check if token is expired
  if (verificationToken.expiresAt < new Date()) {
    await prisma.emailVerificationToken.delete({ where: { id: verificationToken.id } });
    return { success: false, error: 'Verification link has expired. Please request a new one.' };
  }

  // Check if token has already been used
  if (verificationToken.usedAt) {
    return { success: false, error: 'Verification link has already been used.' };
  }

  // Mark email as verified and token as used in a transaction
  await prisma.$transaction(async (tx) => {
    // Update user
    await tx.user.update({
      where: { id: verificationToken.userId },
      data: {
        emailVerified: true,
        emailVerifiedAt: new Date(),
      },
    });

    // Mark token as used
    await tx.emailVerificationToken.update({
      where: { id: verificationToken.id },
      data: { usedAt: new Date() },
    });
  });

  console.log(`Email verified for user: ${verificationToken.userId}`);
  return { success: true };
}

/**
 * Check if user is within email verification grace period
 */
export async function isWithinVerificationGracePeriod(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      emailVerified: true,
      emailVerificationDueAt: true,
      createdAt: true,
    },
  });

  if (!user) return false;
  if (user.emailVerified) return true;

  // If due date is set, check against it
  if (user.emailVerificationDueAt) {
    return new Date() < user.emailVerificationDueAt;
  }

  // Otherwise, calculate from creation date (48 hours)
  const gracePeriodEnd = new Date(user.createdAt);
  gracePeriodEnd.setHours(gracePeriodEnd.getHours() + EMAIL_VERIFICATION_GRACE_PERIOD_HOURS);

  return new Date() < gracePeriodEnd;
}

/**
 * Clean up expired email verification tokens
 */
export async function cleanupExpiredEmailVerificationTokens(): Promise<number> {
  const result = await prisma.emailVerificationToken.deleteMany({
    where: {
      OR: [
        { expiresAt: { lt: new Date() } },
        { usedAt: { not: null }, createdAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } },
      ],
    },
  });
  return result.count;
}

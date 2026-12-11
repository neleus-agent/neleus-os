/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import crypto from 'crypto';
import { prisma } from '../../lib/prisma';
import { hashPassword, validatePasswordStrength } from '../../utils/password';
import { normaliseEmail, userWhereForEmail } from '../../utils/email';
import { sendPasswordResetEmail, sendPasswordChangedEmail, describeMailFailure, mailConfigured } from '../emailService';

// Password reset token expiry (15 minutes)
const PASSWORD_RESET_TOKEN_EXPIRY_MINUTES = 15;

export const RESET_BY_MAIL_NOT_SET_UP = 'Password reset by mail is not set up on this installation. To set a new password, run "npm run set-password" in the Neleus folder on the machine Neleus runs on.';

/**
 * Request a password reset - generates token and sends email
 * Returns success even if email not found (security: don't leak user existence)
 */
export async function requestPasswordReset(email: string): Promise<{ success: boolean; message: string }> {
  // No mail server on this installation: say so, in the same words to every caller and before any account is
  // looked up. The answer is a fact about the installation; it says nothing about the address that was typed.
  if (!mailConfigured()) return { success: false, message: RESET_BY_MAIL_NOT_SET_UP };

  const normalizedEmail = normaliseEmail(email);

  // Find user by email (a row stored with capitals is still found)
  const user = await prisma.user.findUnique({
    where: await userWhereForEmail(prisma.user, email),
  });

  // Return generic success message even if user not found (security)
  if (!user) {
    return {
      success: true,
      message: 'If an account exists with this email, you will receive a password reset link.',
    };
  }

  // Check if user is active
  if (!user.isActive) {
    console.log(`Password reset requested for inactive user: ${user.id}`);
    return {
      success: true,
      message: 'If an account exists with this email, you will receive a password reset link.',
    };
  }

  // Delete any existing reset tokens for this user
  await prisma.passwordResetToken.deleteMany({
    where: { userId: user.id },
  });

  // Generate secure random token
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

  // Calculate expiry time
  const expiresAt = new Date();
  expiresAt.setMinutes(expiresAt.getMinutes() + PASSWORD_RESET_TOKEN_EXPIRY_MINUTES);

  // Store hashed token in database
  await prisma.passwordResetToken.create({
    data: {
      tokenHash,
      userId: user.id,
      expiresAt,
    },
  });

  // Send email with raw token (user receives this, we store hash)
  const emailResult = await sendPasswordResetEmail(normalizedEmail, rawToken, user.firstName);

  if (!emailResult.success) {
    console.error(`Failed to send password reset email to user ${user.id}: ${emailResult.error}`);
    // Still return success to not leak information
  } else {
    console.log(`Password reset email sent to user ${user.id}`);
  }

  return {
    success: true,
    message: 'If an account exists with this email, you will receive a password reset link.',
  };
}

/**
 * Verify a password reset token is valid
 */
export async function verifyPasswordResetToken(token: string): Promise<{ valid: boolean; userId?: string; error?: string }> {
  if (!token || token.length < 32) {
    return { valid: false, error: 'Invalid token format' };
  }

  // Hash the token to match database
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  // Find token in database
  const resetToken = await prisma.passwordResetToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!resetToken) {
    return { valid: false, error: 'Invalid or expired reset link' };
  }

  // Check if token is expired
  if (resetToken.expiresAt < new Date()) {
    // Delete expired token
    await prisma.passwordResetToken.delete({ where: { id: resetToken.id } });
    return { valid: false, error: 'Reset link has expired. Please request a new one.' };
  }

  // Check if token has already been used
  if (resetToken.usedAt) {
    return { valid: false, error: 'Reset link has already been used. Please request a new one.' };
  }

  // Check if user is still active
  if (!resetToken.user.isActive) {
    return { valid: false, error: 'Account is deactivated' };
  }

  return { valid: true, userId: resetToken.userId };
}

/**
 * Reset password using a valid token
 */
export async function resetPasswordWithToken(
  token: string,
  newPassword: string
): Promise<{ success: boolean; error?: string }> {
  // First verify the token
  const verification = await verifyPasswordResetToken(token);

  if (!verification.valid || !verification.userId) {
    return { success: false, error: verification.error || 'Invalid token' };
  }

  // Validate new password strength
  const passwordValidation = validatePasswordStrength(newPassword);
  if (!passwordValidation.valid) {
    return { success: false, error: passwordValidation.errors.join(', ') };
  }

  // Hash the token to find in database
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  // Get user for email notification
  const user = await prisma.user.findUnique({
    where: { id: verification.userId },
  });

  if (!user) {
    return { success: false, error: 'User not found' };
  }

  // Hash new password
  const passwordHash = await hashPassword(newPassword);

  // Update password and mark token as used in a transaction
  await prisma.$transaction(async (tx) => {
    // Update user password
    await tx.user.update({
      where: { id: verification.userId },
      data: { passwordHash },
    });

    // Mark token as used (don't delete - keep for audit trail)
    await tx.passwordResetToken.update({
      where: { tokenHash },
      data: { usedAt: new Date() },
    });

    // Invalidate all existing refresh tokens (force re-login everywhere)
    await tx.refreshToken.deleteMany({
      where: { userId: verification.userId },
    });

    // Retire every passkey: a reset is account recovery
    await tx.webAuthnCredential.updateMany({
      where: { userId: verification.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  });

  // Send confirmation email (non-blocking)
  sendPasswordChangedEmail(user.email, user.firstName).catch((err) => {
    console.error(`Failed to send password changed confirmation email to user ${user.id}: ${describeMailFailure(err)}`);
  });

  console.log(`Password reset completed for user: ${user.id}`);

  return { success: true };
}

/**
 * Clean up expired password reset tokens
 */
export async function cleanupExpiredPasswordResetTokens(): Promise<number> {
  const result = await prisma.passwordResetToken.deleteMany({
    where: {
      OR: [
        { expiresAt: { lt: new Date() } },
        { usedAt: { not: null }, createdAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } }, // Delete used tokens after 24h
      ],
    },
  });
  return result.count;
}

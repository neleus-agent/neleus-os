/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import bcrypt from 'bcryptjs';
import { CONFIG } from '../config/constants';

/**
 * Hash a password using bcrypt
 */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, CONFIG.PASSWORD_HASH_ROUNDS);
}

/**
 * Compare a plain text password with a hash
 */
export async function comparePassword(
  password: string,
  hash: string
): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

/**
 * Validate password strength
 * Requirements:
 * - Minimum 8 characters
 * - At least one uppercase letter
 * - At least one lowercase letter
 * - At least one number
 * - At least one special character
 */
export function validatePasswordStrength(password: string): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];

  if (password.length < 8) {
    errors.push('Password must be at least 8 characters long');
  }
  if (!/[A-Z]/.test(password)) {
    errors.push('Password must contain at least one uppercase letter');
  }
  if (!/[a-z]/.test(password)) {
    errors.push('Password must contain at least one lowercase letter');
  }
  if (!/[0-9]/.test(password)) {
    errors.push('Password must contain at least one number');
  }
  if (!/[!@#$%^&*(),.?":{}|<>]/.test(password)) {
    errors.push('Password must contain at least one special character');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/** A password long enough that the character rules add nothing: setup's generated owner password is one. */
export const PASSPHRASE_MIN_LENGTH = 16;

/**
 * The problems with a password an operator hands the install (SEED_ADMIN_PASSWORD): none for a passphrase of
 * PASSPHRASE_MIN_LENGTH or more, otherwise the app's own strength rules. Empty = acceptable.
 */
export function operatorPasswordProblems(password: string): string[] {
  if (password.length >= PASSPHRASE_MIN_LENGTH) return [];
  return validatePasswordStrength(password).errors;
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Password utilities — strength policy + bcrypt hash/compare round-trip. No DB.
 */
import { describe, it, expect } from 'vitest';
import { hashPassword, comparePassword, validatePasswordStrength } from '../../utils/password';

describe('validatePasswordStrength', () => {
  it('accepts a strong password', () => {
    const r = validatePasswordStrength('Str0ng!Pass');
    expect(r.valid).toBe(true);
    expect(r.errors).toHaveLength(0);
  });

  it('flags too-short passwords', () => {
    expect(validatePasswordStrength('A1!a').errors).toContain('Password must be at least 8 characters long');
  });

  it('requires upper, lower, number and special characters', () => {
    expect(validatePasswordStrength('lowercase1!').errors).toContain('Password must contain at least one uppercase letter');
    expect(validatePasswordStrength('UPPERCASE1!').errors).toContain('Password must contain at least one lowercase letter');
    expect(validatePasswordStrength('NoNumbers!').errors).toContain('Password must contain at least one number');
    expect(validatePasswordStrength('NoSpecial1').errors).toContain('Password must contain at least one special character');
  });

  it('accumulates multiple errors for a weak password', () => {
    const r = validatePasswordStrength('abc');
    expect(r.valid).toBe(false);
    expect(r.errors.length).toBeGreaterThan(1);
  });
});

describe('hashPassword / comparePassword', () => {
  it('hashes to a bcrypt string and verifies the original', async () => {
    const hash = await hashPassword('Str0ng!Pass');
    expect(hash).toMatch(/^\$2[aby]\$/);
    expect(await comparePassword('Str0ng!Pass', hash)).toBe(true);
  });

  it('rejects a wrong password', async () => {
    const hash = await hashPassword('Str0ng!Pass');
    expect(await comparePassword('wrong', hash)).toBe(false);
  });

  it('produces distinct hashes for the same input (per-hash salt)', async () => {
    const a = await hashPassword('Str0ng!Pass');
    const b = await hashPassword('Str0ng!Pass');
    expect(a).not.toBe(b);
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Auth input validators (Zod) — the request-boundary whitelist. No DB.
 */
import { describe, it, expect } from 'vitest';
import {
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  oauthSchema,
  selfServiceSignupSchema,
  verifyResetTokenSchema,
} from '../../validators/authValidator';

const STRONG = 'Str0ng!Pass';

describe('loginSchema', () => {
  it('accepts a valid login', () => {
    expect(loginSchema.safeParse({ email: 'a@example.test', password: 'x' }).success).toBe(true);
  });
  it('rejects a bad email and an empty password', () => {
    expect(loginSchema.safeParse({ email: 'nope', password: 'x' }).success).toBe(false);
    expect(loginSchema.safeParse({ email: 'a@example.test', password: '' }).success).toBe(false);
  });
});

describe('registerSchema', () => {
  it('accepts a strong registration', () => {
    const r = registerSchema.safeParse({ email: 'a@example.test', password: STRONG, firstName: 'A', lastName: 'B' });
    expect(r.success).toBe(true);
  });
  it('enforces the password policy', () => {
    const r = registerSchema.safeParse({ email: 'a@example.test', password: 'weak', firstName: 'A', lastName: 'B' });
    expect(r.success).toBe(false);
  });
  it('rejects an unknown role', () => {
    const r = registerSchema.safeParse({ email: 'a@example.test', password: STRONG, firstName: 'A', lastName: 'B', role: 'SUPERUSER' });
    expect(r.success).toBe(false);
  });
});

describe('resetPasswordSchema', () => {
  const token = 'x'.repeat(32);
  it('requires matching new/confirm passwords (refine)', () => {
    expect(resetPasswordSchema.safeParse({ token, newPassword: STRONG, confirmPassword: STRONG }).success).toBe(true);
    const mismatch = resetPasswordSchema.safeParse({ token, newPassword: STRONG, confirmPassword: 'Other1!pw' });
    expect(mismatch.success).toBe(false);
  });
  it('requires a >=32-char token', () => {
    expect(resetPasswordSchema.safeParse({ token: 'short', newPassword: STRONG, confirmPassword: STRONG }).success).toBe(false);
    expect(verifyResetTokenSchema.safeParse({ token: 'short' }).success).toBe(false);
  });
});

describe('oauthSchema / selfServiceSignupSchema enums', () => {
  it('accepts only google/microsoft providers', () => {
    expect(oauthSchema.safeParse({ token: 't', provider: 'google' }).success).toBe(true);
    expect(oauthSchema.safeParse({ token: 't', provider: 'okta' }).success).toBe(false);
  });
  it('validates the company-size enum on self-service signup', () => {
    const ok = selfServiceSignupSchema.safeParse({ email: 'a@example.test', password: STRONG, firstName: 'A', lastName: 'B', companyName: 'C', companySize: '11-50' });
    expect(ok.success).toBe(true);
    const bad = selfServiceSignupSchema.safeParse({ email: 'a@example.test', password: STRONG, firstName: 'A', lastName: 'B', companyName: 'C', companySize: 'huge' });
    expect(bad.success).toBe(false);
  });
});

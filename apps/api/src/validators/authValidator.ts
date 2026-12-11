/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { z } from 'zod';

export const loginSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(1, 'Password is required'),
});

export const registerSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number')
    .regex(/[!@#$%^&*(),.?":{}|<>]/, 'Password must contain at least one special character'),
  firstName: z.string().min(1, 'First name is required').max(100),
  lastName: z.string().min(1, 'Last name is required').max(100),
  role: z.enum(['ADMIN', 'EDITOR', 'VIEWER']).optional(),
  groupId: z.string().optional(),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required'),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number')
    .regex(/[!@#$%^&*(),.?":{}|<>]/, 'Password must contain at least one special character'),
});

// Self-service signup schema
export const selfServiceSignupSchema = z.object({
  email: z.string().email('Invalid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  firstName: z.string().min(1, 'First name is required').max(100),
  lastName: z.string().min(1, 'Last name is required').max(100),
  companyName: z.string().min(1, 'Company name is required').max(200),
  companySize: z.enum(['1-10', '11-50', '51-200', '201-1000', '1000+'], {
    error: 'Please select a company size',
  }),
});

// Auth code exchange schema
export const authCodeExchangeSchema = z.object({
  code: z.string().min(1, 'Auth code is required'),
});

// Delete account schema (requires password confirmation)
export const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Password is required to confirm account deletion'),
});

// OAuth schema (Google/Microsoft SSO)
export const oauthSchema = z.object({
  token: z.string().min(1, 'OAuth token is required'),
  provider: z.enum(['google', 'microsoft'], {
    error: 'Provider must be google or microsoft',
  }),
  companyName: z.string().max(200).optional(),
  companySize: z.enum(['1-10', '11-50', '51-200', '201-1000', '1000+']).optional(),
});

// Forgot password schema (request reset)
export const forgotPasswordSchema = z.object({
  email: z.string().email('Please enter a valid email address'),
});

// Reset password schema (with token)
export const resetPasswordSchema = z.object({
  token: z.string().min(32, 'Invalid reset token'),
  newPassword: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number')
    .regex(/[!@#$%^&*(),.?":{}|<>]/, 'Password must contain at least one special character'),
  confirmPassword: z.string().min(1, 'Please confirm your password'),
}).refine((data) => data.newPassword === data.confirmPassword, {
  message: 'Passwords do not match',
  path: ['confirmPassword'],
});

// Verify reset token schema
export const verifyResetTokenSchema = z.object({
  token: z.string().min(32, 'Invalid reset token'),
});

// Verify email token schema
export const verifyEmailTokenSchema = z.object({
  token: z.string().min(32, 'Invalid verification token'),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type RefreshTokenInput = z.infer<typeof refreshTokenSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type SelfServiceSignupInput = z.infer<typeof selfServiceSignupSchema>;
export type AuthCodeExchangeInput = z.infer<typeof authCodeExchangeSchema>;
export type DeleteAccountInput = z.infer<typeof deleteAccountSchema>;
export type OAuthInput = z.infer<typeof oauthSchema>;
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type VerifyResetTokenInput = z.infer<typeof verifyResetTokenSchema>;
export type VerifyEmailTokenInput = z.infer<typeof verifyEmailTokenSchema>;

// Passkeys. The WebAuthn response body is verified field-by-field by
// @simplewebauthn/server; here we only bound its shape and size.
const webAuthnResponse = z.object({ id: z.string().min(1).max(1024) }).passthrough();

export const passkeyRegisterOptionsSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
});
export const passkeyRegisterVerifySchema = z.object({
  challengeId: z.string().min(1).max(128),
  response: webAuthnResponse,
  label: z.string().max(80).optional(),
});
export const passkeyLoginVerifySchema = z.object({
  challengeId: z.string().min(1).max(128),
  response: webAuthnResponse,
});

export type PasskeyRegisterOptionsInput = z.infer<typeof passkeyRegisterOptionsSchema>;
export type PasskeyRegisterVerifyInput = z.infer<typeof passkeyRegisterVerifySchema>;
export type PasskeyLoginVerifyInput = z.infer<typeof passkeyLoginVerifySchema>;

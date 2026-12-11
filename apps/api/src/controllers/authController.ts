/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response } from 'express';
import * as authService from '../services/authService';
import * as oauthService from '../services/oauthService';
import { successResponse, errorResponse, createdResponse } from '../utils/apiResponse';
import { createSystemAuditLog, authorityAuditCtx } from '../services/auditService';
import { refuseOwnerAct, isOwner } from '../services/authorityService';
import type { LoginInput, RegisterInput, RefreshTokenInput, ChangePasswordInput, SelfServiceSignupInput, DeleteAccountInput, OAuthInput, ForgotPasswordInput, ResetPasswordInput, VerifyEmailTokenInput } from '../validators/authValidator';

/**
 * POST /api/auth/login
 * Login with email and password
 */
export async function login(req: Request, res: Response): Promise<void> {
  try {
    const { email, password } = req.body as LoginInput;
    const result = await authService.login(
      { email, password },
      { ipAddress: req.ip, userAgent: req.headers['user-agent'] }
    );

    successResponse(res, result, 'Login successful');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Login failed';
    errorResponse(res, message, 401);
  }
}

/**
 * POST /api/auth/register
 * Admin-only. Creates a user inside the CALLER'S OWN group.
 * The caller's groupId always wins over any groupId in the body — cross-tenant
 * user creation is not possible through this route. Provisioning a user into a
 * new tenant is a separate, deliberate path (see self-service-signup).
 */
export async function register(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    // A caller with no group of their own cannot create a user into one.
    // Refuse rather than fall through to an undefined groupId.
    if (!req.user.groupId) {
      errorResponse(res, 'Caller has no group; cannot create a user', 403);
      return;
    }

    const data = { ...(req.body as RegisterInput), groupId: req.user.groupId };
    if (await refuseOwnerAct(res, req.user.userId, { creatingRole: data.role ?? null })) return; // owner protection
    const result = await authService.register(data);
    // Creating a user with a role is a role grant; it lands on the chained trail.
    await createSystemAuditLog('REGISTER_USER', { userId: req.user.userId, groupId: req.user.groupId, ...authorityAuditCtx(req) },
      'User', (result as any)?.user?.id, { email: data.email, role: data.role ?? null });

    createdResponse(res, result, 'Registration successful');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Registration failed';
    errorResponse(res, message);
  }
}

/**
 * POST /api/auth/refresh
 * Refresh access token using refresh token
 */
export async function refreshToken(req: Request, res: Response): Promise<void> {
  try {
    const { refreshToken } = req.body as RefreshTokenInput;
    const tokens = await authService.refreshAccessToken(refreshToken);

    successResponse(res, { tokens }, 'Token refreshed');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Token refresh failed';
    errorResponse(res, message, 401);
  }
}

/**
 * POST /api/auth/logout
 * Logout and invalidate refresh token
 */
export async function logout(req: Request, res: Response): Promise<void> {
  try {
    const { refreshToken } = req.body as RefreshTokenInput;
    await authService.logout(refreshToken);

    successResponse(res, null, 'Logged out successfully');
  } catch {
    // Even if logout fails, we consider it successful from client perspective
    successResponse(res, null, 'Logged out');
  }
}

/**
 * POST /api/auth/logout-all
 * Logout from all devices
 */
export async function logoutAll(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    await authService.logoutAll(req.user.userId);

    successResponse(res, null, 'Logged out from all devices');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Logout failed';
    errorResponse(res, message);
  }
}

/**
 * GET /api/auth/me
 * Get current user info
 */
export async function getCurrentUser(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    const user = await authService.getUserById(req.user.userId);

    if (!user) {
      errorResponse(res, 'User not found', 404);
      return;
    }

    successResponse(res, { user });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to get user';
    errorResponse(res, message);
  }
}

/**
 * POST /api/auth/change-password
 * Change current user's password
 */
export async function changePassword(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    const { currentPassword, newPassword } = req.body as ChangePasswordInput;
    await authService.changePassword(req.user.userId, currentPassword, newPassword, authorityAuditCtx(req));

    successResponse(res, null, 'Password changed successfully');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Password change failed';
    errorResponse(res, message);
  }
}

/**
 * POST /api/auth/self-service-signup
 * Self-service signup (creates both Group and User); off unless SELF_SERVICE_SIGNUP=true (signupGate)
 */
export async function selfServiceSignup(req: Request, res: Response): Promise<void> {
  try {
    const data = req.body as SelfServiceSignupInput;
    const result = await authService.selfServiceSignup(data);

    const tokens = await authService.generateTokensForUser(result.user.id);

    createdResponse(res, {
      user: result.user,
      tokens,
    }, 'Account created successfully');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Signup failed';
    errorResponse(res, message);
  }
}

/**
 * POST /api/auth/delete-account
 * Request account deletion: the account is deactivated; an administrator can reactivate it. Nothing deletes it automatically
 */
export async function deleteAccount(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    const { password } = req.body as DeleteAccountInput;
    // The owner cannot delete itself; ownership transfer is not available yet.
    if (await isOwner(req.user.userId)) {
      res.status(403).json({ error: 'The owner cannot delete the account; ownership transfer is not available yet', reason: 'OWNER_PROTECTED' });
      return;
    }
    const result = await authService.requestAccountDeletion(req.user.userId, password);

    successResponse(res, result, 'Account deactivated');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to delete account';
    errorResponse(res, message);
  }
}

/**
 * GET /api/auth/export-data
 * Export the member's profile and a summary (up to 1000 each) of the records and audit entries they touched
 */
export async function exportData(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    const data = await authService.exportUserData(req.user.userId);

    // Set headers for JSON file download
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="neleus-data-export-${new Date().toISOString().split('T')[0]}.json"`);

    res.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to export data';
    errorResponse(res, message);
  }
}

/**
 * POST /api/auth/oauth/login
 * Login with OAuth (Google or Microsoft)
 */
export async function oauthLogin(req: Request, res: Response): Promise<void> {
  try {
    const { token, provider } = req.body as OAuthInput;
    const result = await oauthService.oauthLogin({ token, provider });

    const tokens = await authService.generateTokensForUser(result.user.id);

    successResponse(res, {
      user: result.user,
      tokens,
    }, 'OAuth login successful');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'OAuth login failed';
    errorResponse(res, message, 401);
  }
}

/**
 * POST /api/auth/oauth/signup
 * Signup with OAuth (Google or Microsoft) - creates new Group and User; off unless SELF_SERVICE_SIGNUP=true
 */
export async function oauthSignup(req: Request, res: Response): Promise<void> {
  try {
    const { token, provider, companyName, companySize } = req.body as OAuthInput & { companyName?: string; companySize?: string };
    const result = await oauthService.oauthSignup({ token, provider, companyName, companySize });

    const tokens = await authService.generateTokensForUser(result.user.id);

    createdResponse(res, {
      user: result.user,
      tokens,
    }, 'OAuth signup successful');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'OAuth signup failed';
    errorResponse(res, message);
  }
}

/**
 * POST /api/auth/oauth
 * OAuth login or signup - logs in existing user or creates new account
 */
export async function oauth(req: Request, res: Response): Promise<void> {
  try {
    const { token, provider, companyName, companySize } = req.body as OAuthInput & { companyName?: string; companySize?: string };
    const result = await oauthService.oauthLoginOrSignup({ token, provider, companyName, companySize });

    const tokens = await authService.generateTokensForUser(result.user.id);

    const statusCode = result.isNewUser ? 201 : 200;
    const message = result.isNewUser ? 'Account created and logged in' : 'Login successful';

    res.status(statusCode).json({
      success: true,
      data: {
        user: result.user,
        tokens,
        isNewUser: result.isNewUser,
      },
      message,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'OAuth authentication failed';
    errorResponse(res, message, 401);
  }
}

// ============================================================================
// PASSWORD RESET HANDLERS
// ============================================================================

/**
 * POST /api/auth/forgot-password
 * Request a password reset email
 */
export async function forgotPassword(req: Request, res: Response): Promise<void> {
  try {
    const { email } = req.body as ForgotPasswordInput;
    const result = await authService.requestPasswordReset(email);

    // Always return success to not leak user existence
    successResponse(res, { success: result.success }, result.message);
  } catch {
    // Even on error, return generic message for security
    successResponse(res, { success: true }, 'If an account exists with this email, you will receive a password reset link.');
  }
}

/**
 * GET /api/auth/verify-reset-token
 * Verify a password reset token is valid (before showing reset form)
 */
export async function verifyResetToken(req: Request, res: Response): Promise<void> {
  try {
    const { token } = req.query as { token?: string };

    if (!token) {
      errorResponse(res, 'Reset token is required', 400);
      return;
    }

    const result = await authService.verifyPasswordResetToken(token);

    if (result.valid) {
      successResponse(res, { valid: true }, 'Token is valid');
    } else {
      errorResponse(res, result.error || 'Invalid token', 400);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Token verification failed';
    errorResponse(res, message, 400);
  }
}

/**
 * POST /api/auth/reset-password
 * Reset password using a valid token
 */
export async function resetPassword(req: Request, res: Response): Promise<void> {
  try {
    const { token, newPassword } = req.body as ResetPasswordInput;
    const result = await authService.resetPasswordWithToken(token, newPassword);

    if (result.success) {
      successResponse(res, { success: true }, 'Password has been reset successfully. You can now log in with your new password.');
    } else {
      errorResponse(res, result.error || 'Password reset failed', 400);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Password reset failed';
    errorResponse(res, message, 400);
  }
}

// ============================================================================
// EMAIL VERIFICATION HANDLERS
// ============================================================================

/**
 * POST /api/auth/send-verification
 * Send verification email to current user
 */
export async function sendVerification(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    const result = await authService.sendEmailVerification(req.user.userId);

    if (result.success) {
      successResponse(res, { success: true }, result.message);
    } else {
      errorResponse(res, result.message, 400);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to send verification email';
    errorResponse(res, message);
  }
}

/**
 * POST /api/auth/verify-email
 * Verify email with token (public - no auth required)
 */
export async function verifyEmail(req: Request, res: Response): Promise<void> {
  try {
    const { token } = req.body as VerifyEmailTokenInput;
    const result = await authService.verifyEmailWithToken(token);

    if (result.success) {
      successResponse(res, { success: true }, 'Email verified successfully');
    } else {
      errorResponse(res, result.error || 'Email verification failed', 400);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Email verification failed';
    errorResponse(res, message, 400);
  }
}

/**
 * GET /api/auth/verification-status
 * Check if current user has verified their email
 */
export async function verificationStatus(req: Request, res: Response): Promise<void> {
  try {
    if (!req.user) {
      errorResponse(res, 'Authentication required', 401);
      return;
    }

    const withinGracePeriod = await authService.isWithinVerificationGracePeriod(req.user.userId);

    successResponse(res, {
      withinGracePeriod,
    }, 'Verification status retrieved');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to get verification status';
    errorResponse(res, message);
  }
}

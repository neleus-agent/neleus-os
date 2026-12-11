/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Router } from 'express';
import * as authController from '../controllers/authController';
import { authenticate, requireAdmin } from '../middleware/authMiddleware';
import { authenticateJwtOrApiKey } from '../middleware/apiKeyMiddleware';
import { loginLimiter, registerLimiter, strictLimiter, passkeyOptionsLimiter } from '../middleware/rateLimiter';
import { validateBody } from '../middleware/validateRequest';
import { signupEnabled } from '../middleware/signupGate';
import { oauthLoginEnabled } from '../middleware/oauthGate';
import { humanOnly } from '../services/humanOnlyAct';
import {
  loginSchema,
  registerSchema,
  refreshTokenSchema,
  changePasswordSchema,
  selfServiceSignupSchema,
  deleteAccountSchema,
  oauthSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  verifyEmailTokenSchema,
  passkeyRegisterOptionsSchema,
  passkeyRegisterVerifySchema,
  passkeyLoginVerifySchema,
} from '../validators/authValidator';
import * as passkeyController from '../controllers/passkeyController';

const router = Router();

// Public routes
router.post(
  '/login',
  loginLimiter,
  validateBody(loginSchema),
  authController.login
);

// Passkeys. Sign-in is public: options has its own counting limiter (it always
// succeeds, so loginLimiter would never count it), verify shares the login limiter. Enrolment and
// management need a signed-in human (JWT, never an API key), enrolment also the password.
router.post('/passkey/login/options', passkeyOptionsLimiter, passkeyController.loginOptions);
router.post('/passkey/login/verify', loginLimiter, validateBody(passkeyLoginVerifySchema), passkeyController.loginVerify);
// A wrong password here is a password guess, so it draws on the same bucket as /login.
// A passkey is a lasting sign-in credential, so only a human may enrol one.
router.post('/passkey/register/options', loginLimiter, humanOnly('GRANT_OR_SEAT'), authenticate, validateBody(passkeyRegisterOptionsSchema), passkeyController.registerOptions);
router.post('/passkey/register/verify', humanOnly('GRANT_OR_SEAT'), authenticate, validateBody(passkeyRegisterVerifySchema), passkeyController.registerVerify);
router.get('/passkeys', authenticate, passkeyController.list);
router.delete('/passkeys/:id', authenticate, passkeyController.revoke);

// Admin-only: creates a user inside the caller's own group.
// Not public — a caller-supplied groupId/role would otherwise mint an ADMIN in any tenant.
router.post(
  '/register',
  registerLimiter,
  humanOnly('GRANT_OR_SEAT'), // creating a user with a role is a grant
  authenticate,
  requireAdmin,
  validateBody(registerSchema),
  authController.register
);

router.post(
  '/refresh',
  validateBody(refreshTokenSchema),
  authController.refreshToken
);

router.post(
  '/logout',
  validateBody(refreshTokenSchema),
  authController.logout
);

// Self-service signup (creates both Group and User for trial). Off unless SELF_SERVICE_SIGNUP=true.
router.post(
  '/self-service-signup',
  signupEnabled,
  registerLimiter,
  validateBody(selfServiceSignupSchema),
  authController.selfServiceSignup
);

// Protected routes (support both JWT and API key)
router.get(
  '/me',
  authenticateJwtOrApiKey,
  authController.getCurrentUser
);

router.post(
  '/logout-all',
  authenticate,
  authController.logoutAll
);

router.post(
  '/change-password',
  loginLimiter, // it checks the current password, so it is a guessing surface like login
  authenticate,
  validateBody(changePasswordSchema),
  authController.changePassword
);

// Account self-service: delete-account deactivates the account (nothing deletes it); export-data returns the member's data
router.post(
  '/delete-account',
  authenticate,
  validateBody(deleteAccountSchema),
  authController.deleteAccount
);

router.get(
  '/export-data',
  authenticate,
  authController.exportData
);

// OAuth routes (Google sign-in). All three are off unless OAUTH_LOGIN=true (oauthLoginEnabled).
// /oauth logs in OR creates an account, so it is also gated like /oauth/signup; /oauth/login only
// logs in an existing account whose stored provider id matches (oauthService.oauthLogin).
router.post(
  '/oauth',
  signupEnabled,
  oauthLoginEnabled,
  registerLimiter,
  validateBody(oauthSchema),
  authController.oauth
);

router.post(
  '/oauth/login',
  oauthLoginEnabled,
  loginLimiter,
  validateBody(oauthSchema),
  authController.oauthLogin
);

router.post(
  '/oauth/signup',
  signupEnabled,
  oauthLoginEnabled,
  registerLimiter,
  validateBody(oauthSchema),
  authController.oauthSignup
);

// Password Reset routes (public - no auth required)
router.post(
  '/forgot-password',
  strictLimiter, // Rate limit to prevent abuse (3/hour, separate from login)
  validateBody(forgotPasswordSchema),
  authController.forgotPassword
);

router.get(
  '/verify-reset-token',
  authController.verifyResetToken
);

router.post(
  '/reset-password',
  strictLimiter, // Rate limit to prevent brute force (3/hour, separate from login)
  validateBody(resetPasswordSchema),
  authController.resetPassword
);

// Email Verification routes
router.post(
  '/send-verification',
  authenticate,
  authController.sendVerification
);

router.post(
  '/verify-email',
  loginLimiter, // Rate limit to prevent abuse
  validateBody(verifyEmailTokenSchema),
  authController.verifyEmail
);

router.get(
  '/verification-status',
  authenticate,
  authController.verificationStatus
);

export default router;

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 *
 * Passkey (WebAuthn) routes. See services/auth/passkeyService.ts.
 */
import { Request, Response } from 'express';
import * as passkeyService from '../services/auth/passkeyService';
import { successResponse, errorResponse, createdResponse } from '../utils/apiResponse';
import type {
  PasskeyRegisterOptionsInput,
  PasskeyRegisterVerifyInput,
  PasskeyLoginVerifyInput,
} from '../validators/authValidator';

function requestCtx(req: Request): passkeyService.PasskeyRequestContext {
  return { ipAddress: req.ip, userAgent: req.headers['user-agent'] };
}

/** POST /api/auth/passkey/register/options — signed in + current password. */
export async function registerOptions(req: Request, res: Response): Promise<void> {
  if (!req.user) return void errorResponse(res, 'Authentication required', 401);
  try {
    const { currentPassword } = req.body as PasskeyRegisterOptionsInput;
    successResponse(res, await passkeyService.registrationOptions(req.user.userId, currentPassword));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Passkey set-up failed';
    errorResponse(res, message, message === passkeyService.PASSKEY_BUSY ? 429 : 403);
  }
}

/** POST /api/auth/passkey/register/verify */
export async function registerVerify(req: Request, res: Response): Promise<void> {
  if (!req.user) return void errorResponse(res, 'Authentication required', 401);
  try {
    const { challengeId, response, label } = req.body as PasskeyRegisterVerifyInput;
    const passkey = await passkeyService.verifyRegistration(req.user.userId, challengeId, response as any, label, requestCtx(req));
    createdResponse(res, { passkey }, 'Passkey added');
  } catch (error) {
    errorResponse(res, error instanceof Error ? error.message : 'Passkey set-up failed', 400);
  }
}

/** POST /api/auth/passkey/login/options — public. */
export async function loginOptions(_req: Request, res: Response): Promise<void> {
  try {
    successResponse(res, await passkeyService.loginOptions());
  } catch {
    errorResponse(res, passkeyService.PASSKEY_BUSY, 429);
  }
}

/** POST /api/auth/passkey/login/verify — public; same payload as POST /login on success. */
export async function loginVerify(req: Request, res: Response): Promise<void> {
  try {
    const { challengeId, response } = req.body as PasskeyLoginVerifyInput;
    const result = await passkeyService.verifyLogin(challengeId, response as any, requestCtx(req));
    successResponse(res, result, 'Login successful');
  } catch {
    errorResponse(res, passkeyService.PASSKEY_LOGIN_FAILED, 401);
  }
}

/** GET /api/auth/passkeys */
export async function list(req: Request, res: Response): Promise<void> {
  if (!req.user) return void errorResponse(res, 'Authentication required', 401);
  successResponse(res, { passkeys: await passkeyService.listPasskeys(req.user.userId) });
}

/** DELETE /api/auth/passkeys/:id — also signs out every session. */
export async function revoke(req: Request, res: Response): Promise<void> {
  if (!req.user) return void errorResponse(res, 'Authentication required', 401);
  try {
    await passkeyService.revokePasskey(req.user.userId, String(req.params.id), requestCtx(req));
    successResponse(res, null, 'Passkey removed');
  } catch (error) {
    errorResponse(res, error instanceof Error ? error.message : 'Passkey removal failed', 404);
  }
}

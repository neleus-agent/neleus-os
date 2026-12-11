/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import type { NextFunction, Request, Response } from 'express';

/**
 * OAuth sign-in (Google) is OFF unless OAUTH_LOGIN=true is set explicitly (read per request). Off, every
 * /oauth route answers 404 as if it were not mounted, so a default install exposes no OAuth surface and
 * the only way in is the password (plus passkey). On, the provider must also be configured: see
 * oauthService.verifyOAuthToken, which refuses Google without GOOGLE_CLIENT_ID and refuses Microsoft always.
 */
export function oauthLoginEnabled(_req: Request, res: Response, next: NextFunction): void {
  if (process.env.OAUTH_LOGIN === 'true') { next(); return; }
  res.status(404).json({ success: false, error: 'Not found' });
}

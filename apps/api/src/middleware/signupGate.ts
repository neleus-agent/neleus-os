/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import type { NextFunction, Request, Response } from 'express';

/**
 * One organisation per install, no trial tenants. Every route that can CREATE an
 * account sits behind this gate, which is OFF unless SELF_SERVICE_SIGNUP=true is set explicitly (read
 * per request). Off, the route answers 404 as if it were not mounted, so an install
 * exposes no signup surface. Logging in an existing account (/oauth/login) is not gated here; all /oauth routes also sit behind oauthLoginEnabled.
 */
export function signupEnabled(_req: Request, res: Response, next: NextFunction): void {
  if (selfSignupOn()) { next(); return; }
  res.status(404).json({ success: false, error: 'Not found' });
}

/**
 * Whether anyone can create an organisation in this install. Every tenant-creating route (password signup,
 * /oauth, /oauth/signup) passes signupEnabled, so this one flag is the whole answer: OAuth signup cannot
 * create a tenant while it is off, whatever OAUTH_LOGIN says.
 */
export function selfSignupOn(): boolean {
  return process.env.SELF_SERVICE_SIGNUP === 'true';
}

export const INSTALL_GLOBAL_WRITE_CLOSED = 'INSTALL_GLOBAL_WRITE_CLOSED';

/**
 * Writes to install-global data (the supplier registry and what hangs off it: accounts and their keys, model
 * offerings) carry no tenant, so with self-signup on, the ADMIN of any self-created organisation would reach
 * the credentials every organisation resolves. While signup is on, these writes are refused; reads stay.
 * Marked so a test can find every write that lacks it.
 */
export const installGlobalWrite = Object.assign(
  function installGlobalWrite(_req: Request, res: Response, next: NextFunction): void {
    if (!selfSignupOn()) { next(); return; }
    res.status(403).json({
      success: false,
      error: 'Supplier and account changes are closed while self-service signup is on: the supplier registry is shared by every organisation in this install. Turn SELF_SERVICE_SIGNUP off to change it.',
      reason: INSTALL_GLOBAL_WRITE_CLOSED,
    });
  },
  { installGlobalWrite: true as const },
);

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response, NextFunction } from 'express';
import { isModuleEnabled, checkExplicitModulePermission } from '../services/moduleService';
import { entitlementAllowsWrite } from '../services/licenceService';
import { createSystemAuditLog } from '../services/auditService';

/** A read: GET, HEAD, OPTIONS and the WebDAV reads CalDAV uses (PROPFIND, REPORT). Every other method writes.
 *  Export routes are GETs, so a module in readonly stays exportable. */
const READS = new Set(['GET', 'HEAD', 'OPTIONS', 'PROPFIND', 'REPORT']);
const isRead = (method: string) => READS.has(String(method).toUpperCase());

/**
 * Default OFF (erasure while a module is read-only is an open decision): with NELEUS_LICENCE_READONLY_AUDITED_DELETE=1
 * a DELETE on a read-only module passes, audited; create and update stay 403. Unset, every write (delete included) is
 * refused in readonly, which stays the rule until that decision is made.
 */
const auditedDeleteInReadonly = () => process.env.NELEUS_LICENCE_READONLY_AUDITED_DELETE === '1';

/**
 * Route-level middleware that gates access behind a module being enabled AND licensed.
 * 403 MODULE_NOT_ENABLED when the tenant's switch is off or no licence lets the module be read; 403 MODULE_READ_ONLY
 * for a write while the licence is in readonly (after exp + grace): reads and exports keep answering.
 * Nobody bypasses it: platform staff may bypass role checks, never entitlement.
 *
 * Usage: router.use(requireModule(code))
 *
 * `{ exportRoute: true }`: the route only reads the module's data and answers it as a file, but is a
 * POST (for example a module's report download). It passes in readonly like a GET, because export must work in every
 * state the module can be read in. It writes nothing of the module's own.
 */
export function requireModule(moduleCode: string, opts: { exportRoute?: boolean } = {}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const user = (req as any).user;

    if (!user?.groupId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    try {
      const enabled = await isModuleEnabled(user.groupId, moduleCode);
      if (!enabled) {
        res.status(403).json({
          success: false,
          error: `Module ${moduleCode} is not enabled for your organization`,
          code: 'MODULE_NOT_ENABLED',
          module: moduleCode,
        });
        return;
      }
      if (!isRead(req.method) && !opts.exportRoute && !(await entitlementAllowsWrite(moduleCode))) {
        if (req.method === 'DELETE' && auditedDeleteInReadonly()) {
          await createSystemAuditLog('MODULE_READONLY_DELETE', { userId: user.userId, groupId: user.groupId }, 'Module', moduleCode, { path: req.originalUrl ?? req.url, reason: 'erasure while the licence is read-only (audited delete enabled)' });
          next();
          return;
        }
        res.status(403).json({
          success: false,
          error: `The ${moduleCode} licence has ended: the module is read-only. Renew to write again; your data stays readable and exportable.`,
          code: 'MODULE_READ_ONLY',
          module: moduleCode,
        });
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * Route-level middleware that enforces a user's EXPLICIT per-module permission
 * (UserModulePermission). Apply AFTER requireModule(): the group must have the module,
 * then the user's explicit override (if any) is honored.
 *
 * Surgical by design: a user with no explicit row passes
 * through unchanged (existing role checks still apply); only users who were given an
 * explicit VIEWER/NONE/EDITOR/ADMIN override are gated by it. System ADMIN and vendor
 * staff bypass. Action is inferred from the HTTP method (GET/HEAD = read, else write).
 *
 * Usage: router.use(requireModule(code), requireModulePermission(code))
 */
export function requireModulePermission(moduleCode: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const user = (req as any).user;

    if (user?.isPlatformStaff || user?.role === 'ADMIN') {
      next(); // staff + system admins have full module access
      return;
    }
    if (!user?.userId || !user?.groupId) {
      res.status(401).json({ success: false, error: 'Authentication required' });
      return;
    }

    const action = req.method === 'GET' || req.method === 'HEAD' ? 'read' : 'write';
    try {
      const allowed = await checkExplicitModulePermission(user.userId, moduleCode, action);
      if (allowed === false) {
        res.status(403).json({
          success: false,
          error: `You do not have ${action} access to the ${moduleCode} module`,
          code: 'MODULE_PERMISSION_DENIED',
          module: moduleCode,
        });
        return;
      }
      next(); // explicit grant (true) or no override (null) → defer to existing checks
    } catch (err) {
      next(err);
    }
  };
}

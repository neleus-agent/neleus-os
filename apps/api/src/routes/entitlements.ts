/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Entitlements: what this install's licences allow, for the app and the desktop (they ask here and never parse a
 * token themselves).
 *
 *   GET  /api/entitlements           { inst, modules: [{ code, licenceRequired, state, exp, lic, renewDue }] }
 *                                    exp as an ISO date; renewDue from exp - 30 days (the renewal banner)
 *   POST /api/entitlements/licences  { token }  import a licence (the text of a licence file, or pasted): an ADMIN
 *                                    in a signed-in session only, a human-only act (humanOnlyAct.ts): any agent
 *                                    signal refuses it, an API key header beside a session token included (a
 *                                    machine key is owned by the org owner, an ADMIN, so requireAdmin alone would
 *                                    let any key import). Imports and refusals are audited.
 */
import { Router } from 'express';
import { authenticateJwtOrApiKey } from '../middleware/apiKeyMiddleware';
import { requireAdmin } from '../middleware/authMiddleware';
import { successResponse, errorResponse, createdResponse } from '../utils/apiResponse';
import { installId, listEntitlements, importLicenceToken, LicenceImportError } from '../services/licenceService';
import { createSystemAuditLog } from '../services/auditService';
import { agentSignal, refuseHumanOnly } from '../services/humanOnlyAct';

const router = Router();
router.use(authenticateJwtOrApiKey);

const iso = (s: number | null) => (s === null ? null : new Date(s * 1000).toISOString());

router.get('/', async (_req, res) => {
  try {
    const modules = (await listEntitlements()).map((e) => ({ ...e, exp: iso(e.exp) }));
    return successResponse(res, { inst: await installId(), modules });
  } catch (err: any) {
    // Database or file-system text stays in the log, not in the response.
    console.error('[entitlements] list failed:', err);
    return errorResponse(res, 'Failed to read the licences of this install');
  }
});

router.post('/licences', requireAdmin, async (req, res) => {
  const user = (req as any).user;
  const signal = agentSignal(req);
  if (signal) {
    // A machine key (or an agent holding one, even beside a session token) trying to import is the attempt worth seeing.
    await createSystemAuditLog('LICENCE_IMPORT_REFUSED', { userId: user.userId, groupId: user.groupId, apiKeyId: (req as any).apiKey?.id },
      'InstallLicence', 'install', { reason: signal })
      .catch(() => undefined); // a failed audit write never turns a refusal into a 500
    refuseHumanOnly(req, res, 'GRANT_OR_SEAT');
    return;
  }
  const token = typeof req.body?.token === 'string' ? req.body.token : '';
  if (!token.trim() || token.length > 64 * 1024) return errorResponse(res, 'token must be the text of a licence file', 400);
  try {
    const r = await importLicenceToken(token, { userId: user.userId, groupId: user.groupId });
    return createdResponse(res, { ...r, exp: iso(r.exp) }, r.added ? `Licence ${r.lic} imported` : `Licence ${r.lic} was already imported`);
  } catch (err: any) {
    if (err instanceof LicenceImportError) {
      await createSystemAuditLog('LICENCE_IMPORT_REFUSED', { userId: user.userId, groupId: user.groupId }, 'InstallLicence', 'install', { reason: err.message.slice(0, 300) })
        .catch(() => undefined); // a failed audit write never turns a refusal into a 500
      return errorResponse(res, err.message, 400);
    }
    console.error('[entitlements] import failed:', err); // the error text stays in the log
    return errorResponse(res, 'Failed to import the licence file');
  }
});

export default router;

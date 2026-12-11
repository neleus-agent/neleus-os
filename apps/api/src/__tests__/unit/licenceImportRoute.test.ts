/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * licenceImportRoute.test.ts — POST /api/entitlements/licences is a human-only act. Drives the REAL entitlements
 * router over an ephemeral server on 127.0.0.1:0: an ADMIN session token with an X-API-Key header beside it (the
 * shape an agent sends) is refused 403 and audited, before any import; the same token alone reaches the import.
 * No database: the user row and the licence service are mocked.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import type { Server } from 'http';

const h = vi.hoisted(() => ({ audit: [] as any[], imports: 0 }));
vi.mock('../../lib/prisma', () => ({
  prisma: { user: { findUnique: async () => ({ role: 'ADMIN', isActive: true, groupId: 'grp-licence-test' }) } },
}));
vi.mock('../../services/auditService', () => ({ createSystemAuditLog: vi.fn(async (...a: any[]) => { h.audit.push(a); }) }));
vi.mock('../../services/licenceService', () => {
  class LicenceImportError extends Error {}
  return {
    LicenceImportError,
    installId: vi.fn(async () => 'inst-1'),
    listEntitlements: vi.fn(async () => []),
    importLicenceToken: vi.fn(async () => { h.imports++; throw new LicenceImportError('not a licence file'); }),
  };
});

import { generateAccessToken } from '../../utils/jwt';
import entitlementRoutes from '../../routes/entitlements';

let server: Server | undefined;
let base = '';
let token = '';

beforeAll(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'licence-import-test-secret';
  token = generateAccessToken({ userId: 'u-licence-admin', email: 'admin@licence.test', role: 'ADMIN' as any, isPlatformStaff: false, groupId: 'grp-licence-test', orgUnitScopeNodeId: null } as any);
  const app = express();
  app.use(express.json());
  app.use('/api/entitlements', entitlementRoutes);
  await new Promise<void>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
      resolve();
    });
    server = srv;
  });
});
afterAll(async () => { if (server) await new Promise<void>((resolve) => server!.close(() => resolve())); });

const post = (headers: Record<string, string>) => fetch(`${base}/api/entitlements/licences`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify({ token: 'x.y.z' }),
});

describe('the licence import route is a human-only act', () => {
  it('refuses an admin session token sent with an X-API-Key header (403), audits it, and imports nothing', async () => {
    h.audit = []; h.imports = 0;
    const r = await post({ 'X-API-Key': 'nk_planted' });
    expect(r.status).toBe(403);
    expect(((await r.json()) as { reason?: string }).reason).toBe('HUMAN_ONLY_ACT');
    expect(h.imports).toBe(0);
    expect(h.audit.map((a) => a[0])).toEqual(['LICENCE_IMPORT_REFUSED']);
  });

  it('lets the same admin session token alone reach the import', async () => {
    h.audit = []; h.imports = 0;
    const r = await post({});
    expect(r.status).toBe(400); // the mocked import refuses the token: the route got past the guard
    expect(h.imports).toBe(1);
  });
});

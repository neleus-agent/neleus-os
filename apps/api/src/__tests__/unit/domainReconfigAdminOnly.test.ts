/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Reconfiguring a domain is ADMIN only.
 *
 * /api/group-domains carries every domain reconfiguration: enabling and disabling a domain, its layers,
 * the custom-field definitions on a layer, a template. Its mutations now require the ADMIN role in front of
 * the domain write gate; reads stay open to any authenticated member. The status vocabulary
 * (/api/status-configs) and the custom-field and enum definitions (/api/custom-fields) were ADMIN already.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../../lib/prisma', () => ({ prisma: {} }));

import { requireAdminOnMutations } from '../../middleware/authMiddleware';

function run(method: string, role: string | null) {
  const req: any = { method, user: role ? { userId: 'u1', groupId: 'g1', role } : undefined };
  const res: any = { statusCode: 200 };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = () => res;
  const next = vi.fn();
  requireAdminOnMutations(req, res, next);
  return { status: res.statusCode, next: next.mock.calls.length };
}

describe('requireAdminOnMutations', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('refuses an EDITOR %s with 403', (m) => {
    expect(run(m, 'EDITOR')).toEqual({ status: 403, next: 0 });
  });
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('refuses a VIEWER %s with 403', (m) => {
    expect(run(m, 'VIEWER')).toEqual({ status: 403, next: 0 });
  });
  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('passes an ADMIN %s on to the domain write gate', (m) => {
    expect(run(m, 'ADMIN')).toEqual({ status: 200, next: 1 });
  });
  it('refuses an unauthenticated mutation with 401', () => {
    expect(run('POST', null)).toEqual({ status: 401, next: 0 });
  });
  it.each(['GET', 'HEAD', 'OPTIONS'])('lets an EDITOR %s through', (m) => {
    expect(run(m, 'EDITOR')).toEqual({ status: 200, next: 1 });
  });
});

describe('the /group-domains mount', () => {
  it('runs requireAdminOnMutations after authentication and before the domain write gate', () => {
    const src = readFileSync(join(__dirname, '../../routes/index.ts'), 'utf8');
    const mount = src.slice(src.indexOf("'/group-domains',"), src.indexOf('groupDomainRoutes,'));
    const auth = mount.indexOf('authenticateJwtOrApiKey');
    const admin = mount.indexOf('requireAdminOnMutations');
    const gate = mount.indexOf('requireDomainWriteOnMutations');
    expect(auth).toBeGreaterThan(-1);
    expect(admin).toBeGreaterThan(auth);
    expect(gate).toBeGreaterThan(admin);
  });
});

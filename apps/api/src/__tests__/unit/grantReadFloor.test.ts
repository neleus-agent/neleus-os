/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The read floor on the per-axis grant reads:
 *   GET /api/omnivault/agents/:id/grants             → GrantService.listAgentGrants
 *   GET /api/omnivault/agents/:id/domain-permissions → GrantService.listAgentDomainPermissions
 *
 * Grant rows name people (emails) and the scope rows map an agent's authority, so both sit above a
 * bare read — the same floor as the seats endpoint: staff bypass, tenant wall, then owner or
 * ADMIN/EDITOR; a bare VIEWER is refused. Refusal-shaped: the tests drive the REAL service functions
 * (prisma mocked at the module boundary) and assert the row read is NEVER reached on a refusal —
 * a floor that exists but is not wired would fail here (inert-control doctrine).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { agentFindUnique, grantFindMany, permFindMany } = vi.hoisted(() => ({
  agentFindUnique: vi.fn(),
  grantFindMany: vi.fn(),
  permFindMany: vi.fn(),
}));

// Stub PrismaClient so the real service path (loadAgent → assertCanReadAgentAxes → rows) runs
// without a DB. Enums and everything else keep their real implementations.
vi.mock('@prisma/client', async (orig) => {
  const actual = await (orig() as Promise<any>);
  class PrismaClientStub {
    agent = { findUnique: agentFindUnique };
    userAgentGrant = { findMany: grantFindMany };
    agentDomainPermission = { findMany: permFindMany };
    // lib/prisma.ts layers the encryption extension at import time; identity keeps that path alive.
    $extends() { return this; }
  }
  return { ...actual, PrismaClient: PrismaClientStub };
});

import {
  listAgentGrants, listAgentDomainPermissions, assertCanReadAgentAxes, GrantError, type Requester,
} from '../../services/grantService';

const AGENT = {
  id: 'ag1', groupId: 'g1', humanOwnerId: 'owner-1', enabled: true, visibility: 'INTERNAL', maxClearanceTier: 'STANDARD',
};
const as = (role: string | undefined, over: Partial<Requester> = {}): Requester =>
  ({ userId: 'u1', role: role as any, groupId: 'g1', isPlatformStaff: false, agentSignal: null, ...over } as Requester);

beforeEach(() => {
  vi.clearAllMocks();
  agentFindUnique.mockResolvedValue(AGENT);
  grantFindMany.mockResolvedValue([]);
  permFindMany.mockResolvedValue([]);
});

describe('assertCanReadAgentAxes — the floor predicate', () => {
  const agent = AGENT as any;
  it('allows ADMIN, EDITOR, staff and the agent owner', () => {
    expect(() => assertCanReadAgentAxes(as('ADMIN'), agent)).not.toThrow();
    expect(() => assertCanReadAgentAxes(as('EDITOR'), agent)).not.toThrow();
    expect(() => assertCanReadAgentAxes(as('VIEWER', { isPlatformStaff: true }), agent)).not.toThrow();
    expect(() => assertCanReadAgentAxes(as('VIEWER', { userId: 'owner-1' }), agent)).not.toThrow();
  });
  it('refuses a bare VIEWER and an absent role with FORBIDDEN', () => {
    expect(() => assertCanReadAgentAxes(as('VIEWER'), agent)).toThrowError(GrantError);
    try { assertCanReadAgentAxes(as('VIEWER'), agent); } catch (e) { expect((e as GrantError).code).toBe('FORBIDDEN'); }
    expect(() => assertCanReadAgentAxes(as(undefined), agent)).toThrowError(GrantError);
  });
  it('refuses a cross-tenant requester with TENANT — even an ADMIN', () => {
    try {
      assertCanReadAgentAxes(as('ADMIN', { groupId: 'g2' }), agent);
      expect.unreachable('cross-tenant read must refuse');
    } catch (e) { expect((e as GrantError).code).toBe('TENANT'); }
  });
});

describe('listAgentGrants — VIEWER → 403-shaped refusal, rows never read', () => {
  it('refuses a bare VIEWER with FORBIDDEN and never queries the grant rows', async () => {
    await expect(listAgentGrants(as('VIEWER'), 'ag1')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(grantFindMany).not.toHaveBeenCalled();
  });
  it('refuses a cross-tenant EDITOR with TENANT', async () => {
    await expect(listAgentGrants(as('EDITOR', { groupId: 'g2' }), 'ag1')).rejects.toMatchObject({ code: 'TENANT' });
    expect(grantFindMany).not.toHaveBeenCalled();
  });
  it('allows an ADMIN (the surviving GrantsOverview / detail-editor path)', async () => {
    grantFindMany.mockResolvedValue([{
      userId: 'u2', canReshare: false, grantedById: 'u1', createdAt: new Date(), revokedAt: null,
      approvalRequired: false, approvedById: null, approvedAt: null,
      user: { email: 'x@y.z', firstName: 'X', lastName: 'Y' },
    }]);
    const rows = await listAgentGrants(as('ADMIN'), 'ag1');
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('ACTIVE');
  });
});

describe('listAgentDomainPermissions — same floor', () => {
  it('refuses a bare VIEWER and never queries the scope rows', async () => {
    await expect(listAgentDomainPermissions(as('VIEWER'), 'ag1')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(permFindMany).not.toHaveBeenCalled();
  });
  it('allows an EDITOR', async () => {
    permFindMany.mockResolvedValue([{ domainCode: 'RISK', role: 'EDITOR', groupId: 'g1', grantedById: 'u1', updatedAt: new Date() }]);
    const rows = await listAgentDomainPermissions(as('EDITOR'), 'ag1');
    expect(rows).toHaveLength(1);
  });
  it('still 404s an unknown agent before any floor answer (no oracle for probing ids)', async () => {
    agentFindUnique.mockResolvedValue(null);
    await expect(listAgentDomainPermissions(as('ADMIN'), 'nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

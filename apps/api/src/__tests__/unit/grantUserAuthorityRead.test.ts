/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The read floor on the per-user authority reads:
 *   GET /api/omnivault/users/:userId/agents → GrantService.listUserAgents
 *   GET /api/omnivault/effective            → GrantService.effectivePermissions
 *
 * Both map one person's agent authority, so they sit behind the same floor as the per-agent reads: the user
 * themself, vendor staff, or a same-tenant ADMIN/EDITOR; another tenant's user or agent reads as missing.
 * Refusal-shaped: the REAL service functions run (prisma mocked at the module boundary) and a refusal must
 * never reach the grant rows.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { userFindUnique, agentFindUnique, grantFindMany, grantFindUnique } = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  agentFindUnique: vi.fn(),
  grantFindMany: vi.fn(),
  grantFindUnique: vi.fn(),
}));

vi.mock('@prisma/client', async (orig) => {
  const actual = await (orig() as Promise<any>);
  class PrismaClientStub {
    user = { findUnique: userFindUnique };
    agent = { findUnique: agentFindUnique };
    userAgentGrant = { findMany: grantFindMany, findUnique: grantFindUnique };
    $extends() { return this; }
  }
  return { ...actual, PrismaClient: PrismaClientStub };
});

import { listUserAgents, effectivePermissions, assertCanReadUserAuthority, GrantError, type Requester } from '../../services/grantService';

const TARGET = { id: 'target-1', groupId: 'g1', role: 'VIEWER', isPlatformStaff: false };
const AGENT = { id: 'ag1', groupId: 'g1', humanOwnerId: null, enabled: true, visibility: 'INTERNAL', maxClearanceTier: 'STANDARD', isMainAgent: false, floors: [] };
const as = (role: string | undefined, over: Partial<Requester> = {}): Requester =>
  ({ userId: 'u1', role: role as any, groupId: 'g1', isPlatformStaff: false, agentSignal: null, ...over } as Requester);
const REACHED = new Error('grant rows reached');

beforeEach(() => {
  vi.clearAllMocks();
  userFindUnique.mockResolvedValue(TARGET);
  agentFindUnique.mockResolvedValue(AGENT);
  grantFindMany.mockResolvedValue([]);
  grantFindUnique.mockRejectedValue(REACHED); // stops effectivePermissions right after its gate
});

const code = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return e instanceof GrantError ? e.code : (e as Error).message; } };

describe('assertCanReadUserAuthority: the floor predicate', () => {
  it('allows the user themself, staff, and a same-tenant ADMIN or EDITOR', () => {
    expect(() => assertCanReadUserAuthority(as('VIEWER', { userId: 'target-1' }), TARGET)).not.toThrow();
    expect(() => assertCanReadUserAuthority(as(undefined, { isPlatformStaff: true, groupId: 'other' }), TARGET)).not.toThrow();
    expect(() => assertCanReadUserAuthority(as('ADMIN'), TARGET)).not.toThrow();
    expect(() => assertCanReadUserAuthority(as('EDITOR'), TARGET)).not.toThrow();
  });
  it('refuses a same-tenant VIEWER (FORBIDDEN) and any other tenant, even an ADMIN (NOT_FOUND)', () => {
    expect(() => assertCanReadUserAuthority(as('VIEWER'), TARGET)).toThrow(expect.objectContaining({ code: 'FORBIDDEN' }));
    expect(() => assertCanReadUserAuthority(as('ADMIN', { groupId: 'g2' }), TARGET)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => assertCanReadUserAuthority(as('ADMIN', { groupId: null }), TARGET)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});

describe('listUserAgents is wired to the floor', () => {
  it('reads the grants for the user themself and a same-tenant ADMIN', async () => {
    expect(await code(listUserAgents(as('VIEWER', { userId: 'target-1' }), 'target-1'))).toBe('OK');
    expect(await code(listUserAgents(as('ADMIN'), 'target-1'))).toBe('OK');
    expect(grantFindMany).toHaveBeenCalledTimes(2);
  });
  it('never reads the grants on a refusal', async () => {
    expect(await code(listUserAgents(as('VIEWER'), 'target-1'))).toBe('FORBIDDEN');
    expect(await code(listUserAgents(as('ADMIN', { groupId: 'g2' }), 'target-1'))).toBe('NOT_FOUND');
    userFindUnique.mockResolvedValueOnce(null);
    expect(await code(listUserAgents(as('ADMIN'), 'nobody'))).toBe('NOT_FOUND');
    expect(grantFindMany).not.toHaveBeenCalled();
  });
});

describe('effectivePermissions is wired to the floor', () => {
  it('passes the gate for a same-tenant ADMIN and the user themself', async () => {
    expect(await code(effectivePermissions(as('ADMIN'), 'target-1', 'ag1'))).toBe(REACHED.message);
    expect(await code(effectivePermissions(as('VIEWER', { userId: 'target-1' }), 'target-1', 'ag1'))).toBe(REACHED.message);
  });
  it('refuses another user (VIEWER), another tenant, and another tenant\'s agent before any grant read', async () => {
    expect(await code(effectivePermissions(as('VIEWER'), 'target-1', 'ag1'))).toBe('FORBIDDEN');
    expect(await code(effectivePermissions(as('ADMIN', { groupId: 'g2' }), 'target-1', 'ag1'))).toBe('NOT_FOUND');
    agentFindUnique.mockResolvedValueOnce({ ...AGENT, groupId: 'g2' });
    expect(await code(effectivePermissions(as('VIEWER', { userId: 'target-1' }), 'target-1', 'ag1'))).toBe('NOT_FOUND');
    expect(grantFindUnique).not.toHaveBeenCalled();
  });
});

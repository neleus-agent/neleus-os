/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Unit — PUT /api/omnivault/domains/:code/principals. The route is a thin adapter
 * over upsertSeat (mocked here; its rules are proven in seats.test.ts): it carries the human-only tag,
 * requires a rationale, takes assignedById from the caller never the body, and maps the service's refusals.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { upsertSeatMock, getDomainPrincipalsMock } = vi.hoisted(() => ({ upsertSeatMock: vi.fn(), getDomainPrincipalsMock: vi.fn() }));
vi.mock('../../services/domainPrincipalService', async (orig) => {
  const actual = await (orig() as Promise<any>);
  return { ...actual, upsertSeat: upsertSeatMock, getDomainPrincipals: getDomainPrincipalsMock };
});

import omnivaultRouter from '../../routes/omnivault';
import { DomainPrincipalError } from '../../services/domainPrincipalService';

const layer = (omnivaultRouter as any).stack.find((l: any) => l.route?.path === '/domains/:code/principals' && l.route.methods.put);
const stack = layer.route.stack.map((l: any) => l.handle);
const handler = stack[stack.length - 1];

const res = () => ({
  statusCode: 200, body: undefined as any,
  status(c: number) { this.statusCode = c; return this; },
  json(b: unknown) { this.body = b; return this; },
});
const req = (body: Record<string, unknown>) => ({
  headers: {}, params: { code: 'RISK' }, body,
  user: { userId: 'u1', role: 'ADMIN', groupId: 'g1', isPlatformStaff: false },
}) as any;

beforeEach(() => {
  vi.clearAllMocks();
  upsertSeatMock.mockResolvedValue({ id: 's1' });
  getDomainPrincipalsMock.mockResolvedValue({ domainCode: 'RISK' });
});

describe('PUT /domains/:code/principals', () => {
  it('carries the human-only guard', () => {
    expect(stack.map((h: any) => h.humanOnlyAct).filter(Boolean)).toEqual(['GRANT_OR_SEAT']);
  });

  it('requires a bounded rationale, an owner and string ids, before calling the service', async () => {
    for (const body of [{ humanOwnerId: 'u1' }, { humanOwnerId: 'u1', rationale: '   ' }, { rationale: 'why' },
      { humanOwnerId: 'u1', rationale: 'x'.repeat(2001) }, { humanOwnerId: 'u1', rationale: 'why', agenticPrimaryId: { in: ['a'] } }]) {
      const r = res();
      await handler(req(body), r);
      expect(r.statusCode).toBe(400);
    }
    expect(upsertSeatMock).not.toHaveBeenCalled();
  });

  it('writes with assignedById = the caller, whatever the body says', async () => {
    const r = res();
    await handler(req({ humanOwnerId: 'u1', rationale: 'why', assignedById: 'someone-else' }), r);
    expect(r.statusCode).toBe(200);
    expect(upsertSeatMock).toHaveBeenCalledWith(expect.objectContaining({ assignedById: 'u1', groupId: 'g1', domainCode: 'RISK', rationale: 'why', agenticPrimaryId: null }));
  });

  it.each([['NOT_AUTHORIZED', 403], ['OWNER_PROTECTED', 403], ['TENANT', 403], ['DOMAIN_NOT_FOUND', 404], ['PRIMARY_NOT_CHIEF', 400]])('maps %s to %i', async (reason, status) => {
    upsertSeatMock.mockRejectedValue(new DomainPrincipalError(reason as any, 'x'));
    const r = res();
    await handler(req({ humanOwnerId: 'u1', rationale: 'why' }), r);
    expect(r.statusCode).toBe(status);
  });
});

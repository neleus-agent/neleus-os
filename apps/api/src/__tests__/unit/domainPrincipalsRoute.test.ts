/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The per-role read floor on GET /api/omnivault/domains/:code/principals.
 *
 * The surface returns human owner/secondary EMAILS, so it must sit above a bare read: a tenant-Role floor
 * of ADMIN / EDITOR (or vendor staff) is required; a bare VIEWER is refused with 403. Drives the real
 * handler with mock req/res; the domain-principal service (the only DB touch) is mocked.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { getDomainPrincipalsMock, listDomainPrincipalsMock } = vi.hoisted(() => ({
  getDomainPrincipalsMock: vi.fn(),
  listDomainPrincipalsMock: vi.fn(),
}));

// Mock the service so the handler never touches the DB.
vi.mock('../../services/domainPrincipalService', async (orig) => {
  const actual = await (orig() as Promise<any>);
  return { ...actual, getDomainPrincipals: getDomainPrincipalsMock, listDomainPrincipals: listDomainPrincipalsMock };
});

import { getDomainPrincipalsHandler, listDomainPrincipalsHandler, canReadDomainPrincipals } from '../../routes/omnivault';

/** A minimal Express-compatible res that records the status + body from res.status(c).json(b). */
function mockRes() {
  const res: any = {
    statusCode: 0,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { this.body = payload; return this; },
  };
  return res;
}

/** A request carrying the authenticated principal the middleware would have attached. */
function reqAs(role: string | undefined, opts: { groupId?: string | null; isPlatformStaff?: boolean } = {}) {
  return {
    user: {
      userId: 'u1',
      role,
      groupId: opts.groupId === undefined ? 'g1' : opts.groupId,
      isPlatformStaff: !!opts.isPlatformStaff,
    },
    params: { code: 'RISK' },
  } as any;
}

const SEATS = { humanOwner: { kind: 'human', email: 'owner@example.test' }, agenticPrimary: { kind: 'agent' } };

beforeEach(() => {
  vi.clearAllMocks();
  getDomainPrincipalsMock.mockResolvedValue(SEATS);
  listDomainPrincipalsMock.mockResolvedValue({ RISK: SEATS, PDOC: null });
});

describe('canReadDomainPrincipals — the read floor on seat holders', () => {
  it('allows ADMIN / EDITOR / staff, refuses VIEWER and absent role', () => {
    expect(canReadDomainPrincipals({ userId: 'u', role: 'ADMIN' as any, groupId: 'g', isPlatformStaff: false, agentSignal: null })).toBe(true);
    expect(canReadDomainPrincipals({ userId: 'u', role: 'EDITOR' as any, groupId: 'g', isPlatformStaff: false, agentSignal: null })).toBe(true);
    expect(canReadDomainPrincipals({ userId: 'u', role: 'VIEWER' as any, groupId: 'g', isPlatformStaff: true, agentSignal: null })).toBe(true); // staff overrides
    expect(canReadDomainPrincipals({ userId: 'u', role: 'VIEWER' as any, groupId: 'g', isPlatformStaff: false, agentSignal: null })).toBe(false);
    expect(canReadDomainPrincipals({ userId: 'u', role: undefined as any, groupId: 'g', isPlatformStaff: false, agentSignal: null })).toBe(false);
  });
});

describe('GET /domains/:code/principals — handler authorization', () => {
  it('REFUSES a bare VIEWER with 403 and never reads the seats', async () => {
    const res = mockRes();
    await getDomainPrincipalsHandler(reqAs('VIEWER'), res);
    expect(res.statusCode).toBe(403);
    expect(res.body?.success).toBe(false);
    expect(getDomainPrincipalsMock).not.toHaveBeenCalled();
  });

  it('ALLOWS an ADMIN with 200 and returns the principals', async () => {
    const res = mockRes();
    await getDomainPrincipalsHandler(reqAs('ADMIN'), res);
    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
    expect(res.body?.data?.principals).toEqual(SEATS);
    expect(getDomainPrincipalsMock).toHaveBeenCalledWith('g1', 'RISK');
  });

  it('ALLOWS an EDITOR with 200', async () => {
    const res = mockRes();
    await getDomainPrincipalsHandler(reqAs('EDITOR'), res);
    expect(res.statusCode).toBe(200);
    expect(res.body?.success).toBe(true);
  });

  it('still rejects a tenant-less requester with 400 before the floor', async () => {
    const res = mockRes();
    await getDomainPrincipalsHandler(reqAs('ADMIN', { groupId: null }), res);
    expect(res.statusCode).toBe(400);
    expect(getDomainPrincipalsMock).not.toHaveBeenCalled();
  });
});

// Settings > Domains reads every seat in one request; the floor must be the same one.
describe('GET /domain-principals — the one-read list, same floor', () => {
  it('REFUSES a bare VIEWER with 403 and never reads the seats', async () => {
    const res = mockRes();
    await listDomainPrincipalsHandler(reqAs('VIEWER'), res);
    expect(res.statusCode).toBe(403);
    expect(listDomainPrincipalsMock).not.toHaveBeenCalled();
  });

  it('ALLOWS an EDITOR with 200 and returns every domain, a seatless one as null', async () => {
    const res = mockRes();
    await listDomainPrincipalsHandler(reqAs('EDITOR'), res);
    expect(res.statusCode).toBe(200);
    expect(res.body?.data?.principals).toEqual({ RISK: SEATS, PDOC: null });
    expect(listDomainPrincipalsMock).toHaveBeenCalledWith('g1');
  });

  it('rejects a tenant-less requester with 400 before the floor', async () => {
    const res = mockRes();
    await listDomainPrincipalsHandler(reqAs('ADMIN', { groupId: null }), res);
    expect(res.statusCode).toBe(400);
    expect(listDomainPrincipalsMock).not.toHaveBeenCalled();
  });
});

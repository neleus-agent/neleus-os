/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The server-side date range on GET /api/nodes/audit/estate.
 *
 * REFUSAL-SHAPED: the load-bearing assertion is that a garbage date is a 400 and the DB is never
 * queried — a date filter that silently ignores what it cannot parse would leave the caller
 * believing the trail was filtered when it was not (the inert-control class). The happy path then
 * proves the parsed instants actually reach the createdAt where-clause, gte/lte.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock, getAuthUserMock, privateFloorMock } = vi.hoisted(() => ({
  prismaMock: {
    nodeAuditLog: { count: vi.fn(), findMany: vi.fn() },
    userDomainPermission: { findMany: vi.fn() },
  },
  getAuthUserMock: vi.fn(),
  privateFloorMock: vi.fn(),
}));

vi.mock('../../routes/nodes/shared', () => ({
  prisma: prismaMock,
  getAuthUser: getAuthUserMock,
  denyUnreadableDomain: vi.fn(),
  // Every domain readable: the two-lock answer this date-range test does not exercise.
  resolveReadableDomainCodes: vi.fn(async () => undefined),
}));
vi.mock('../../services/node/privateFloor', () => ({
  privateFloorExclusion: privateFloorMock,
  floorRequesterFrom: (req: any) => ({ role: req?.user?.role }),
}));
vi.mock('../../services/nodeService', () => ({ default: {} }));

import { estateAuditLogHandler } from '../../routes/nodes/audit';

function mockRes() {
  const res: any = {
    statusCode: 200,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { this.body = payload; return this; },
  };
  return res;
}

const reqWith = (query: Record<string, string>) => ({ query, user: { role: 'ADMIN' } } as any);

beforeEach(() => {
  vi.clearAllMocks();
  getAuthUserMock.mockReturnValue({ userId: 'u1', groupId: 'g1', role: 'ADMIN' });
  privateFloorMock.mockResolvedValue([]);
  prismaMock.nodeAuditLog.count.mockResolvedValue(0);
  prismaMock.nodeAuditLog.findMany.mockResolvedValue([]);
});

describe('GET /api/nodes/audit/estate — date-range refusal', () => {
  it("REFUSES a garbage 'from' with 400 and never touches the DB", async () => {
    const res = mockRes();
    await estateAuditLogHandler(reqWith({ from: 'not-a-date' }), res);
    expect(res.statusCode).toBe(400);
    expect(String(res.body?.error)).toMatch(/from/i);
    expect(prismaMock.nodeAuditLog.findMany).not.toHaveBeenCalled();
    expect(prismaMock.nodeAuditLog.count).not.toHaveBeenCalled();
  });

  it("REFUSES a garbage 'to' with 400 and never touches the DB", async () => {
    const res = mockRes();
    await estateAuditLogHandler(reqWith({ to: '2026-99-99Tnope' }), res);
    expect(res.statusCode).toBe(400);
    expect(String(res.body?.error)).toMatch(/to/i);
    expect(prismaMock.nodeAuditLog.findMany).not.toHaveBeenCalled();
  });

  it('applies valid from/to as createdAt gte/lte — the filter really reaches the query', async () => {
    const res = mockRes();
    const from = '2026-08-01T00:00:00.000Z';
    const to = '2026-08-03T21:59:59.999Z';
    await estateAuditLogHandler(reqWith({ from, to }), res);
    expect(res.statusCode).toBe(200);
    const where = prismaMock.nodeAuditLog.findMany.mock.calls[0][0].where;
    expect(where.createdAt).toEqual({ gte: new Date(from), lte: new Date(to) });
  });

  it('omits the createdAt clause entirely when no dates are passed', async () => {
    const res = mockRes();
    await estateAuditLogHandler(reqWith({}), res);
    expect(res.statusCode).toBe(200);
    const where = prismaMock.nodeAuditLog.findMany.mock.calls[0][0].where;
    expect(where.createdAt).toBeUndefined();
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * API-key usage is scoped like the keys themselves.
 *
 *   - GET /api/api-keys/:id/usage: the key's owner, or an ADMIN of the key's tenant. A key of another
 *     tenant, an unknown key, or another member's key for a non-admin answers 404 and reads no usage.
 *   - GET /api/api-keys/usage (every key in the tenant): ADMIN only.
 *
 * Refusal-first: the denies are the point; the allows are the controls. All collaborators mocked (no DB).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    apiKey: { findFirst: vi.fn() },
    apiKeyUsageLog: { aggregate: vi.fn(), count: vi.fn(), groupBy: vi.fn() },
    apiKeyUsageDaily: { findMany: vi.fn() },
  },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));

const { getKeyUsageStatsMock, getGroupUsageStatsMock, logUsageMock } = vi.hoisted(() => ({
  getKeyUsageStatsMock: vi.fn(async () => ({ totalRequests: 3 })),
  getGroupUsageStatsMock: vi.fn(async () => [{ apiKeyId: 'k1', totalRequests: 3 }]),
  logUsageMock: vi.fn(async (_entry: any) => undefined),
}));

vi.mock('../../services/usageService', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../services/usageService')>();
  return { ...real, getUsageStats: getKeyUsageStatsMock, getGroupUsageStats: getGroupUsageStatsMock, logUsage: logUsageMock };
});

import { EventEmitter } from 'node:events';
import { getKeyUsage, getGroupUsage } from '../../controllers/usageController';
import { requestLogger } from '../../middleware/requestLogger';
import { apiKeyUsageMiddleware } from '../../middleware/apiKeyUsageMiddleware';

describe('the request log and the usage log keep the path, never the query string', () => {
  const url = '/api/auth/verify-reset-token?token=LIVE-RESET-TOKEN';
  const exchange = () => {
    const req: any = { method: 'GET', originalUrl: url, path: '/verify-reset-token', headers: {}, ip: '127.0.0.1', apiKey: { id: 'k1', groupId: 'g1' } };
    const res: any = Object.assign(new EventEmitter(), { statusCode: 200, write: () => true, end: () => res });
    return { req, res };
  };

  it('the request log line', () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((l: string) => { lines.push(String(l)); });
    try {
      const { req, res } = exchange();
      requestLogger(req, res, () => {});
      res.emit('finish');
    } finally { log.mockRestore(); }
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]).path).toBe('/api/auth/verify-reset-token');
    expect(lines[0]).not.toContain('LIVE-RESET-TOKEN');
  });

  it('the usage log row', () => {
    logUsageMock.mockClear();
    const { req, res } = exchange();
    apiKeyUsageMiddleware(req, res, () => {});
    res.emit('finish');
    expect(logUsageMock).toHaveBeenCalledTimes(1);
    expect(logUsageMock.mock.calls[0][0].path).toBe('/api/auth/verify-reset-token');
    expect(JSON.stringify(logUsageMock.mock.calls[0][0])).not.toContain('LIVE-RESET-TOKEN');
  });

  it('REFUSAL: the usage log row takes the address from the connection, not from a header the caller wrote', () => {
    logUsageMock.mockClear();
    const { req, res } = exchange();
    req.headers['x-forwarded-for'] = '203.0.113.9, 10.0.0.1';
    apiKeyUsageMiddleware(req, res, () => {});
    res.emit('finish');
    expect(logUsageMock.mock.calls[0][0].ipAddress).toBe('127.0.0.1');
  });
});

function mkRes() {
  const res: any = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  return res;
}

function mkReq(user: { userId: string; groupId: string; role: 'ADMIN' | 'EDITOR' | 'VIEWER' }, id?: string): any {
  return { user, params: id ? { id } : {}, query: {} };
}

const owner = { userId: 'u-owner', groupId: 'g1', role: 'VIEWER' as const };
const otherMember = { userId: 'u-other', groupId: 'g1', role: 'EDITOR' as const };
const tenantAdmin = { userId: 'u-admin', groupId: 'g1', role: 'ADMIN' as const };
const foreignAdmin = { userId: 'u-foreign', groupId: 'g2', role: 'ADMIN' as const };

beforeEach(() => {
  vi.clearAllMocks();
  // The key k1 belongs to u-owner in tenant g1. The lookup is tenant-scoped, like the real query.
  prismaMock.apiKey.findFirst.mockImplementation(async ({ where }: any) =>
    where.id === 'k1' && where.groupId === 'g1' ? { userId: 'u-owner' } : null,
  );
});

describe('GET /api/api-keys/:id/usage', () => {
  it('REFUSAL: another member of the same tenant (not ADMIN) gets 404 and no usage is read', async () => {
    const res = mkRes();
    await getKeyUsage(mkReq(otherMember, 'k1'), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(getKeyUsageStatsMock).not.toHaveBeenCalled();
  });

  it('REFUSAL: an ADMIN of another tenant gets 404 and no usage is read', async () => {
    const res = mkRes();
    await getKeyUsage(mkReq(foreignAdmin, 'k1'), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(getKeyUsageStatsMock).not.toHaveBeenCalled();
    expect(prismaMock.apiKey.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'k1', groupId: 'g2' } }),
    );
  });

  it('REFUSAL: an unknown key gets 404', async () => {
    const res = mkRes();
    await getKeyUsage(mkReq(tenantAdmin, 'k-missing'), res);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(getKeyUsageStatsMock).not.toHaveBeenCalled();
  });

  it('ALLOW: the key owner reads its usage, whatever the role', async () => {
    const res = mkRes();
    await getKeyUsage(mkReq(owner, 'k1'), res);
    expect(res.status).not.toHaveBeenCalledWith(404);
    expect(getKeyUsageStatsMock).toHaveBeenCalledWith('k1', expect.any(Object));
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });

  it('ALLOW: an ADMIN of the key tenant reads its usage', async () => {
    const res = mkRes();
    await getKeyUsage(mkReq(tenantAdmin, 'k1'), res);
    expect(getKeyUsageStatsMock).toHaveBeenCalledWith('k1', expect.any(Object));
  });
});

describe('GET /api/api-keys/usage (every key in the tenant)', () => {
  it.each([['EDITOR', otherMember], ['VIEWER', owner]] as const)('REFUSAL: %s gets 403 and nothing is read', async (_role, user) => {
    const res = mkRes();
    await getGroupUsage(mkReq(user), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(getGroupUsageStatsMock).not.toHaveBeenCalled();
  });

  it('ALLOW: an ADMIN reads the tenant-wide view, scoped to their own tenant', async () => {
    const res = mkRes();
    await getGroupUsage(mkReq(tenantAdmin), res);
    expect(getGroupUsageStatsMock).toHaveBeenCalledWith('g1', expect.any(Object));
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });
});

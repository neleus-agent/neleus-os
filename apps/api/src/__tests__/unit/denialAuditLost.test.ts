/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * A denial row that fails to write is never silent. auditAccessDenied still never throws
 * (the caller is already refusing), but every lost row is counted, and /api/health reports the count.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/prismaFactory', () => ({
  createPrismaClient: () => ({ $transaction: vi.fn(async () => { throw new Error('database down'); }) }),
}));

import { auditAccessDenied, denialAuditHealth } from '../../services/auditService';

describe('denial audit: a lost row is counted, never thrown', () => {
  it('a failed write resolves, and the health counter rises by one per lost row', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = denialAuditHealth().lost;
    await expect(auditAccessDenied({ userId: 'u1', groupId: 'g1' }, { action: 'write', domainCode: 'RISK', reason: 'HUMAN_LOCK' })).resolves.toBeUndefined();
    await expect(auditAccessDenied({ userId: 'u2', groupId: 'g1' }, { action: 'read', domainCode: 'CTRL', reason: 'AGENT_LOCK' })).resolves.toBeUndefined();
    expect(denialAuditHealth().lost).toBe(before + 2);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('ACCESS_DENIED row NOT written'), 'database down');
    errors.mockRestore();
  });
});

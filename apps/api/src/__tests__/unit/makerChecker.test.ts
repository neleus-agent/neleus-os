/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * makerChecker.test.ts: a tenant with 2+ active humans changes nodes by proposal; a solo tenant, or an
 * install with the direct-writes capability, writes directly; an unknown tenant fails closed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { count } = vi.hoisted(() => ({ count: vi.fn() }));
vi.mock('../../lib/prisma', () => ({ prisma: { user: { count } } }));

import { makerCheckerRequired } from '../../services/makerChecker';
import { enableCapability, resetCapabilitiesForTest } from '../../config/capabilities';

beforeEach(() => { vi.clearAllMocks(); resetCapabilitiesForTest(); });
afterEach(() => { resetCapabilitiesForTest(); });

describe('makerCheckerRequired', () => {
  it('direct writes switched on: never, and the tenant is not even counted', async () => {
    enableCapability('direct-writes');
    count.mockResolvedValue(5);
    expect(await makerCheckerRequired('g1')).toBe(false);
    expect(count).not.toHaveBeenCalled();
  });
  it('solo tenant: direct writes stay allowed', async () => {
    count.mockResolvedValue(1);
    expect(await makerCheckerRequired('g1')).toBe(false);
    expect(count).toHaveBeenCalledWith({ where: { groupId: 'g1', isActive: true, isPlatformStaff: false } });
  });
  it.each([2, 7])('%i humans: four-eyes required', async (n) => {
    count.mockResolvedValue(n);
    expect(await makerCheckerRequired('g1')).toBe(true);
  });
  it('unknown tenant: fails closed', async () => {
    expect(await makerCheckerRequired(null)).toBe(true);
  });
  it('another capability does not lift it', async () => {
    enableCapability('staff-access');
    count.mockResolvedValue(3);
    expect(await makerCheckerRequired('g1')).toBe(true);
  });
});

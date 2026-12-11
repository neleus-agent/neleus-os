/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import { OmnitrexKekProvider } from '../../services/encryption/kekProviders/omnitrexProvider';
import { getKekProvider, clearProviderCache } from '../../services/encryption/kekProviders/factory';
import {
  TEST_MASTER_KEY,
  TEST_TENANT_A,
  TEST_TENANT_B,
  setTestKey,
} from '../helpers/testKeys';

describe('kekProvider', () => {
  beforeEach(() => {
    setTestKey(TEST_MASTER_KEY);
  });

  afterEach(() => {
    clearProviderCache();
  });

  // =========================================================================
  // 1. wrapDek() -> unwrapDek() roundtrip
  // =========================================================================
  it('wraps and unwraps a DEK correctly', async () => {
    const provider = new OmnitrexKekProvider(TEST_MASTER_KEY);
    const dek = crypto.randomBytes(32);

    const wrapped = await provider.wrapDek(dek, TEST_TENANT_A);
    const unwrapped = await provider.unwrapDek(wrapped, TEST_TENANT_A);

    expect(unwrapped.equals(dek)).toBe(true);
    expect(wrapped.provider).toBe('omnitrex');
  });

  // =========================================================================
  // 2. Tenant isolation: different tenantIds produce different wrapped DEKs
  //    and cross-tenant unwrap fails
  // =========================================================================
  it('enforces tenant isolation (different KEKs per tenant)', async () => {
    const provider = new OmnitrexKekProvider(TEST_MASTER_KEY);
    const dek = crypto.randomBytes(32);

    const wrappedA = await provider.wrapDek(dek, TEST_TENANT_A);
    const wrappedB = await provider.wrapDek(dek, TEST_TENANT_B);

    // Same DEK wrapped for different tenants produces different output
    expect(wrappedA.wrappedDek).not.toBe(wrappedB.wrappedDek);

    // Cross-tenant unwrap fails (GCM auth tag mismatch)
    await expect(provider.unwrapDek(wrappedA, TEST_TENANT_B)).rejects.toThrow();
  });

  // =========================================================================
  // 3. Constructor throws on missing/wrong-length key
  // =========================================================================
  it('constructor throws on invalid master key', () => {
    // No key at all
    const saved = process.env.MASTER_ENCRYPTION_KEY;
    delete process.env.MASTER_ENCRYPTION_KEY;
    expect(() => new OmnitrexKekProvider()).toThrow('not set');
    process.env.MASTER_ENCRYPTION_KEY = saved;

    // Wrong length
    expect(() => new OmnitrexKekProvider('deadbeef')).toThrow('64 hex');
    // 64 characters that are not hex (a base64 key) are refused, never truncated into a weak KEK.
    expect(() => new OmnitrexKekProvider('zz'.repeat(32))).toThrow('64 hex');
    expect(() => new OmnitrexKekProvider('ab'.repeat(32))).not.toThrow();
  });

  // =========================================================================
  // 4. Same DEK wrapped twice produces different output (random IV)
  // =========================================================================
  it('produces different wrapped output for same DEK (fresh IV each time)', async () => {
    const provider = new OmnitrexKekProvider(TEST_MASTER_KEY);
    const dek = crypto.randomBytes(32);

    const wrap1 = await provider.wrapDek(dek, TEST_TENANT_A);
    const wrap2 = await provider.wrapDek(dek, TEST_TENANT_A);

    // IVs must differ
    expect(wrap1.dekIv).not.toBe(wrap2.dekIv);
    // Wrapped DEKs must differ (due to different IV + GCM)
    expect(wrap1.wrappedDek).not.toBe(wrap2.wrappedDek);

    // Both unwrap to the same DEK
    const unwrap1 = await provider.unwrapDek(wrap1, TEST_TENANT_A);
    const unwrap2 = await provider.unwrapDek(wrap2, TEST_TENANT_A);
    expect(unwrap1.equals(dek)).toBe(true);
    expect(unwrap2.equals(dek)).toBe(true);
  });

  // =========================================================================
  // 5. Factory returns singleton instance
  // =========================================================================
  it('factory returns the same singleton provider', () => {
    const provider1 = getKekProvider(TEST_TENANT_A);
    const provider2 = getKekProvider(TEST_TENANT_B);

    // All tenants share one OmnitrexKekProvider instance
    expect(provider1).toBe(provider2);
    expect(provider1.type).toBe('omnitrex');

    // After clearing cache, a new instance is created
    clearProviderCache();
    const provider3 = getKekProvider(TEST_TENANT_A);
    expect(provider3).not.toBe(provider1);
  });
});

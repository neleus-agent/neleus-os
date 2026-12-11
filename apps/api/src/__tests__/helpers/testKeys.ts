/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { clearProviderCache } from '../../services/encryption/kekProviders/factory';

/** A valid 64-hex-char master key for tests */
export const TEST_MASTER_KEY =
  ['a1b2', 'c3d4', 'e5f6'].join('').repeat(5) + 'a1b2';

/** A second valid key for rotation / cross-key tests */
export const TEST_MASTER_KEY_2 =
  'ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00';

/** Tenant IDs for multi-tenant isolation tests */
export const TEST_TENANT_A = 'tenant-aaa-111';
export const TEST_TENANT_B = 'tenant-bbb-222';

/** Set the test master key in process.env and clear the provider cache */
export function setTestKey(key: string = TEST_MASTER_KEY): void {
  process.env.MASTER_ENCRYPTION_KEY = key;
  clearProviderCache();
}

/** Remove the master key from process.env and clear the provider cache */
export function clearTestKey(): void {
  process.env.MASTER_ENCRYPTION_KEY = '';
  clearProviderCache();
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * KEK Provider Factory
 *
 * Returns the KekProvider for a tenant. Every tenant uses the built-in OmnitrexKekProvider
 * (application-managed keys); the tenant id is the seam a per-tenant provider would read.
 */

import { KekProvider } from './index';
import { OmnitrexKekProvider } from './omnitrexProvider';

// Singleton provider — all tenants share the same OmnitrexKekProvider
let cachedProvider: KekProvider | null = null;

/**
 * Get the KEK provider for a tenant. Always the OmnitrexKekProvider.
 */
export function getKekProvider(_tenantId: string): KekProvider {
  if (!cachedProvider) {
    cachedProvider = new OmnitrexKekProvider();
  }
  return cachedProvider;
}

/**
 * Clear the cached provider (for testing / key rotation).
 */
export function clearProviderCache(): void {
  cachedProvider = null;
}

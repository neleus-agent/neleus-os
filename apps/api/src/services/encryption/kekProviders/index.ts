/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * KEK Provider Interface
 *
 * Pluggable Key Encryption Key provider for envelope encryption.
 * The built-in provider is OmnitrexKekProvider (HKDF from the MASTER_ENCRYPTION_KEY env var); a
 * customer-managed key service would implement the same interface.
 */

export interface WrappedKey {
  /** Base64-encoded wrapped DEK */
  wrappedDek: string;
  /** Base64-encoded IV for DEK wrapping */
  dekIv: string;
  /** Base64-encoded auth tag for DEK wrapping */
  dekAuthTag: string;
  /** Which provider wrapped this key */
  provider: string;
  /** Key version for rotation tracking */
  keyVersion?: string;
}

export interface KekProvider {
  /** Provider type identifier */
  readonly type: 'omnitrex' | 'aws-kms' | 'azure-keyvault' | 'gcp-kms' | 'hashicorp-vault';

  /** Wrap a DEK with this provider's KEK */
  wrapDek(dek: Buffer, tenantId: string): Promise<WrappedKey>;

  /** Unwrap a DEK */
  unwrapDek(wrappedKey: WrappedKey, tenantId: string): Promise<Buffer>;
}

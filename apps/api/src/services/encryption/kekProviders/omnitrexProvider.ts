/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Built-in KEK Provider (application-managed keys)
 *
 * Derives per-tenant KEKs from a single MASTER_ENCRYPTION_KEY using HKDF, with the
 * Node.js built-in crypto module and no external key service.
 */

import crypto from 'crypto';
import { KekProvider, WrappedKey } from './index';

const ALGORITHM = 'aes-256-gcm' as const;
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const KEY_LENGTH = 32;
const HKDF_INFO = 'omnitrex-tenant-kek-v1';

export class OmnitrexKekProvider implements KekProvider {
  readonly type = 'omnitrex' as const;

  private masterKek: Buffer;

  constructor(masterKeyHex?: string) {
    const kekHex = masterKeyHex || process.env.MASTER_ENCRYPTION_KEY;
    if (!kekHex) {
      throw new Error('MASTER_ENCRYPTION_KEY environment variable not set');
    }
    // Strictly hex: Buffer.from(x, 'hex') stops at the first non-hex character, so a 64-char
    // base64 string would pass a length-only check and become a short, weak KEK.
    if (!/^[0-9a-fA-F]{64}$/.test(kekHex)) {
      throw new Error('MASTER_ENCRYPTION_KEY must be 64 hex characters (32 bytes)');
    }
    this.masterKek = Buffer.from(kekHex, 'hex');
  }

  /**
   * Derive a tenant-specific KEK using HKDF.
   * Provides cryptographic isolation between tenants.
   */
  private deriveTenantKek(tenantId: string): Buffer {
    return Buffer.from(
      crypto.hkdfSync(
        'sha256',
        this.masterKek,
        Buffer.from(tenantId, 'utf8'),
        Buffer.from(HKDF_INFO, 'utf8'),
        KEY_LENGTH
      )
    );
  }

  async wrapDek(dek: Buffer, tenantId: string): Promise<WrappedKey> {
    const kek = this.deriveTenantKek(tenantId);
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, kek, iv, {
      authTagLength: AUTH_TAG_LENGTH,
    });

    const wrapped = Buffer.concat([cipher.update(dek), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      wrappedDek: wrapped.toString('base64'),
      dekIv: iv.toString('base64'),
      dekAuthTag: authTag.toString('base64'),
      provider: 'omnitrex',
    };
  }

  async unwrapDek(wrappedKey: WrappedKey, tenantId: string): Promise<Buffer> {
    const kek = this.deriveTenantKek(tenantId);
    const decipher = crypto.createDecipheriv(
      ALGORITHM,
      kek,
      Buffer.from(wrappedKey.dekIv, 'base64'),
      { authTagLength: AUTH_TAG_LENGTH }
    );
    decipher.setAuthTag(Buffer.from(wrappedKey.dekAuthTag, 'base64'));

    return Buffer.concat([
      decipher.update(Buffer.from(wrappedKey.wrappedDek, 'base64')),
      decipher.final(),
    ]);
  }
}

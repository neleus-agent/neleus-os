/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Encryption Service — Application-Managed Envelope Encryption
 *
 * AES-256-GCM envelope encryption with per-tenant key derivation.
 * Each encryption operation generates a fresh DEK, wrapped by the tenant's KEK.
 *
 * Stored format (JSON blob per encrypted field):
 *   { ciphertext, iv, authTag, wrappedDek, dekIv, dekAuthTag, provider, version }
 */

import crypto from 'crypto';
import { getKekProvider } from './encryption/kekProviders/factory';
import type { WrappedKey } from './encryption/kekProviders/index';
import { EvidenceIntegrityError } from './evidenceErrors';

// ============================================================================
// CONFIGURATION
// ============================================================================

const ALGORITHM = 'aes-256-gcm' as const;
const IV_LENGTH = 12;        // 96 bits — recommended for GCM
const AUTH_TAG_LENGTH = 16;  // 128 bits
const KEY_LENGTH = 32;       // 256 bits

// ============================================================================
// TYPES
// ============================================================================

export interface EncryptedData extends WrappedKey {
  /** Base64-encoded ciphertext */
  ciphertext: string;
  /** Base64-encoded IV for data encryption */
  iv: string;
  /** Base64-encoded authentication tag for data encryption */
  authTag: string;
  /** Encryption version for future algorithm changes */
  version: number;
}

export type EncryptedFileMetadata = Omit<EncryptedData, 'ciphertext'>;

// ============================================================================
// INTERNAL HELPERS
// ============================================================================

function generateDek(): Buffer {
  return crypto.randomBytes(KEY_LENGTH);
}

// ============================================================================
// DATA ENCRYPTION / DECRYPTION
// ============================================================================

/**
 * Encrypt a string value using envelope encryption.
 *
 * @param plaintext  - The string to encrypt
 * @param tenantId   - Tenant ID (groupId) for key derivation
 * @returns Encrypted data structure suitable for JSON storage
 */
export async function encrypt(plaintext: string, tenantId: string): Promise<EncryptedData> {
  const provider = getKekProvider(tenantId);
  const dek = generateDek();

  // Wrap the DEK with tenant KEK
  const wrappedKey = await provider.wrapDek(dek, tenantId);

  // Encrypt the data with DEK
  const dataIv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, dek, dataIv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  // Zero out DEK from memory
  dek.fill(0);

  return {
    ciphertext: ciphertext.toString('base64'),
    iv: dataIv.toString('base64'),
    authTag: authTag.toString('base64'),
    ...wrappedKey,
    version: 1,
  };
}

/**
 * Decrypt an encrypted value.
 *
 * @param encrypted  - The encrypted data structure
 * @param tenantId   - Tenant ID (groupId) for key derivation
 * @returns Decrypted plaintext string
 */
export async function decrypt(encrypted: EncryptedData, tenantId: string): Promise<string> {
  const provider = getKekProvider(tenantId);

  // Unwrap the DEK
  const dek = await provider.unwrapDek(encrypted, tenantId);

  // Decrypt the data
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    dek,
    Buffer.from(encrypted.iv, 'base64'),
    { authTagLength: AUTH_TAG_LENGTH }
  );
  decipher.setAuthTag(Buffer.from(encrypted.authTag, 'base64'));

  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(encrypted.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');

  // Zero out DEK from memory
  dek.fill(0);

  return plaintext;
}

// ============================================================================
// FILE ENCRYPTION / DECRYPTION
// ============================================================================

/**
 * Encrypt a file buffer. Returns encrypted buffer + metadata (stored separately).
 */
export async function encryptFile(
  fileBuffer: Buffer,
  tenantId: string
): Promise<{ encryptedFile: Buffer; metadata: EncryptedFileMetadata }> {
  const provider = getKekProvider(tenantId);
  const dek = generateDek();

  const wrappedKey = await provider.wrapDek(dek, tenantId);

  const dataIv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, dek, dataIv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  const encryptedFile = Buffer.concat([cipher.update(fileBuffer), cipher.final()]);
  const authTag = cipher.getAuthTag();

  dek.fill(0);

  return {
    encryptedFile,
    metadata: {
      iv: dataIv.toString('base64'),
      authTag: authTag.toString('base64'),
      ...wrappedKey,
      version: 1,
    },
  };
}

/**
 * Decrypt a file buffer using stored metadata.
 *
 * Verify-on-read: when `opts.expectedSha256` is supplied (the plaintext hash anchored in the immutable
 * audit chain), the decrypted bytes are recomputed and compared HERE, at the single decrypt choke point.
 * A mismatch throws `EvidenceIntegrityError` (→ the caller quarantines). GCM already authenticates the
 * ciphertext against tampering; this additionally binds the served bytes to the tamper-evident chain (and
 * survives key-rotation, since the hash is over plaintext). No `expectedSha256` → behaviour is unchanged
 * (non-evidence callers: PII fields, group documents).
 */
export async function decryptFile(
  encryptedFile: Buffer,
  metadata: EncryptedFileMetadata,
  tenantId: string,
  opts?: { expectedSha256?: string | null; attachmentId?: string }
): Promise<Buffer> {
  const provider = getKekProvider(tenantId);

  const dek = await provider.unwrapDek(metadata, tenantId);

  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    dek,
    Buffer.from(metadata.iv, 'base64'),
    { authTagLength: AUTH_TAG_LENGTH }
  );
  decipher.setAuthTag(Buffer.from(metadata.authTag, 'base64'));

  const decryptedFile = Buffer.concat([
    decipher.update(encryptedFile),
    decipher.final(),
  ]);

  dek.fill(0);

  if (opts?.expectedSha256) {
    const actual = crypto.createHash('sha256').update(decryptedFile).digest('hex');
    if (actual !== opts.expectedSha256) {
      throw new EvidenceIntegrityError(opts.attachmentId ?? 'unknown', opts.expectedSha256, actual);
    }
  }

  return decryptedFile;
}

// ============================================================================
// UTILITIES
// ============================================================================

/**
 * Check if a value has the encrypted data structure.
 */
export function isEncrypted(value: unknown): value is EncryptedData {
  if (typeof value !== 'object' || value === null) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.ciphertext === 'string' &&
    typeof obj.iv === 'string' &&
    typeof obj.authTag === 'string' &&
    typeof obj.wrappedDek === 'string' &&
    typeof obj.dekIv === 'string' &&
    typeof obj.dekAuthTag === 'string' &&
    typeof obj.version === 'number'
  );
}

/**
 * Encrypt a value only if it's not already encrypted.
 */
export async function ensureEncrypted(
  value: string | EncryptedData,
  tenantId: string
): Promise<EncryptedData> {
  if (isEncrypted(value)) return value;
  return encrypt(value as string, tenantId);
}

/**
 * Decrypt a value only if it's encrypted.
 */
export async function ensureDecrypted(
  value: string | EncryptedData | null | undefined,
  tenantId: string
): Promise<string | null> {
  if (value === null || value === undefined) return null;
  if (!isEncrypted(value)) return value as string;
  return decrypt(value, tenantId);
}

/**
 * Generate a cryptographically secure master key (run once during setup).
 * @returns 64-character hex string (32 bytes)
 */
export function generateMasterKey(): string {
  return crypto.randomBytes(KEY_LENGTH).toString('hex');
}

/**
 * Check if encryption is enabled (MASTER_ENCRYPTION_KEY is set).
 */
export function isEncryptionEnabled(): boolean {
  const key = process.env.MASTER_ENCRYPTION_KEY;
  return !!key && key.length === 64;
}

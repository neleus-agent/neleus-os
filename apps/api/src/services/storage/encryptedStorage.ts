/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Encrypted Storage Service
 *
 * Wraps the storage service to encrypt files before upload
 * and decrypt after download. Encryption metadata is stored
 * separately in the database (NodeAttachment.encryptionMetadata / GroupDocument.encryptionMetadata).
 */

import { storage } from './index';
import type { StorageCategory, StorageUploadResult } from './types';
import {
  encryptFile,
  decryptFile,
  isEncryptionEnabled,
  type EncryptedFileMetadata,
} from '../encryptionService';

export interface EncryptedUploadResult extends StorageUploadResult {
  encryptionMetadata: EncryptedFileMetadata;
  isEncrypted: true;
}

// ── Evidence engine: split the wrapped DEK off the append-only encryptionMetadata blob ────────────────
// The NON-SECRET data-cipher parameters stay on the attachment; the SECRET wrapped-key material moves to
// the destroyable EvidenceEncryptionKey registry row (crypto-shred target). These two shapes recombine at
// read time into the full EncryptedFileMetadata decryptFile expects.

/** Non-secret data-cipher params kept on NodeAttachment.encryptionMetadata for evidence attachments. */
export interface EvidenceDataMetadata {
  iv: string;
  authTag: string;
  version: number;
}

/** Secret wrapped-key material stored in EvidenceEncryptionKey (destroyed on crypto-shred). */
export interface EvidenceKeyMaterial {
  wrappedDek: string;
  dekIv: string;
  dekAuthTag: string;
  provider: string;
  keyVersion?: string;
}

export interface EvidenceUploadResult extends StorageUploadResult {
  dataMeta: EvidenceDataMetadata;
  keyMaterial: EvidenceKeyMaterial;
}

/** Split a full EncryptedFileMetadata into {non-secret dataMeta} + {secret keyMaterial}. */
export function splitEvidenceMetadata(meta: EncryptedFileMetadata): {
  dataMeta: EvidenceDataMetadata;
  keyMaterial: EvidenceKeyMaterial;
} {
  return {
    dataMeta: { iv: meta.iv, authTag: meta.authTag, version: meta.version },
    keyMaterial: {
      wrappedDek: meta.wrappedDek,
      dekIv: meta.dekIv,
      dekAuthTag: meta.dekAuthTag,
      provider: meta.provider,
      ...(meta.keyVersion !== undefined ? { keyVersion: meta.keyVersion } : {}),
    },
  };
}

/** Recombine the stored data-meta + registry key material into the full metadata decryptFile needs. */
export function mergeEvidenceMetadata(
  dataMeta: EvidenceDataMetadata,
  keyMaterial: EvidenceKeyMaterial
): EncryptedFileMetadata {
  return {
    iv: dataMeta.iv,
    authTag: dataMeta.authTag,
    version: dataMeta.version,
    wrappedDek: keyMaterial.wrappedDek,
    dekIv: keyMaterial.dekIv,
    dekAuthTag: keyMaterial.dekAuthTag,
    provider: keyMaterial.provider,
    keyVersion: keyMaterial.keyVersion,
  };
}

/**
 * Upload a file with encryption.
 * Encrypts the buffer before uploading to the storage provider.
 */
export async function uploadEncryptedFile(
  fileBuffer: Buffer,
  options: {
    category: StorageCategory;
    fileName: string;
    contentType: string;
  },
  tenantId: string
): Promise<EncryptedUploadResult> {
  const { encryptedFile, metadata } = await encryptFile(fileBuffer, tenantId);

  const uploadResult = await storage.uploadFile(encryptedFile, {
    category: options.category,
    fileName: options.fileName,
    contentType: options.contentType,
  });

  return {
    ...uploadResult,
    encryptionMetadata: metadata,
    isEncrypted: true,
  };
}

/**
 * Download and decrypt a file.
 * Downloads the ciphertext from storage, then decrypts using stored metadata.
 *
 * Verify-on-read: pass `opts.expectedSha256` (the anchored plaintext hash) to have decryptFile bind the
 * served bytes to the immutable chain and throw EvidenceIntegrityError on mismatch. Non-evidence callers
 * omit it and behave exactly as before.
 */
export async function downloadDecryptedFile(
  storagePath: string,
  encryptionMetadata: EncryptedFileMetadata,
  tenantId: string,
  opts?: { expectedSha256?: string | null; attachmentId?: string }
): Promise<Buffer> {
  const result = await storage.download(storagePath);
  return decryptFile(result.buffer, encryptionMetadata, tenantId, opts);
}

/**
 * Evidence upload: encrypt a multer file, upload the ciphertext, and return the storage result plus the
 * SPLIT metadata — {non-secret dataMeta} for NodeAttachment.encryptionMetadata and {secret keyMaterial}
 * for the EvidenceEncryptionKey registry row. The caller persists them in one transaction and sets
 * NodeAttachment.perRecordKeyId to the created key's id.
 */
export async function uploadEvidenceMulterFile(
  file: Express.Multer.File,
  category: StorageCategory,
  tenantId: string
): Promise<EvidenceUploadResult> {
  const fs = await import('fs');
  const fileBuffer = await fs.promises.readFile(file.path);

  const { encryptedFile, metadata } = await encryptFile(fileBuffer, tenantId);

  const uploadResult = await storage.uploadFile(encryptedFile, {
    category,
    fileName: file.originalname,
    contentType: file.mimetype,
  });

  try {
    await fs.promises.unlink(file.path);
  } catch {
    // Ignore — temp file may already be cleaned up
  }

  const { dataMeta, keyMaterial } = splitEvidenceMetadata(metadata);
  return { ...uploadResult, dataMeta, keyMaterial };
}

/**
 * Upload a multer file with encryption.
 * Reads the temp file, encrypts, and uploads.
 */
export async function uploadEncryptedMulterFile(
  file: Express.Multer.File,
  category: StorageCategory,
  tenantId: string
): Promise<EncryptedUploadResult> {
  const fs = await import('fs');
  const fileBuffer = await fs.promises.readFile(file.path);

  const result = await uploadEncryptedFile(
    fileBuffer,
    {
      category,
      fileName: file.originalname,
      contentType: file.mimetype,
    },
    tenantId
  );

  // Clean up temp file
  try {
    await fs.promises.unlink(file.path);
  } catch {
    // Ignore — temp file may already be cleaned up
  }

  return result;
}

export { isEncryptionEnabled };

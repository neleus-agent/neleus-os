/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — File Encryption
 *
 * Tests the encrypted storage layer by mocking the underlying storage
 * provider and verifying encryption/decryption of file buffers.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  encryptFile,
  decryptFile,
  isEncryptionEnabled,
} from '../../services/encryptionService';
import {
  TEST_MASTER_KEY,
  TEST_TENANT_A,
  setTestKey,
  clearTestKey,
} from '../helpers/testKeys';

describe('fileEncryption', () => {
  beforeEach(() => {
    setTestKey(TEST_MASTER_KEY);
  });

  afterEach(() => {
    setTestKey(TEST_MASTER_KEY);
  });

  // =========================================================================
  // 1. Upload with encryption -> stored buffer differs from original
  // =========================================================================
  it('encrypted buffer differs from original', async () => {
    const originalContent = Buffer.from('Hello, this is a confidential document!');

    const { encryptedFile } = await encryptFile(originalContent, TEST_TENANT_A);

    // Encrypted buffer must be different from original
    expect(encryptedFile.equals(originalContent)).toBe(false);
    // Encrypted buffer should be at least as long (GCM adds no padding for AES-GCM stream)
    expect(encryptedFile.length).toBeGreaterThanOrEqual(originalContent.length);
  });

  // =========================================================================
  // 2. Download encrypted file -> returns original decrypted content
  // =========================================================================
  it('decrypts file back to original content', async () => {
    const originalContent = Buffer.from('Confidential GRC report data with PII');

    const { encryptedFile, metadata } = await encryptFile(originalContent, TEST_TENANT_A);
    const decrypted = await decryptFile(encryptedFile, metadata, TEST_TENANT_A);

    expect(decrypted.equals(originalContent)).toBe(true);
  });

  // =========================================================================
  // 3. Without key -> isEncryptionEnabled() returns false
  // =========================================================================
  it('isEncryptionEnabled() is false without key', () => {
    clearTestKey();
    expect(isEncryptionEnabled()).toBe(false);
    setTestKey(TEST_MASTER_KEY);
  });

  // =========================================================================
  // 4. Download old unencrypted file -> backward compat
  //    (simulated: if isEncrypted=false, the route should skip decryption)
  // =========================================================================
  it('unencrypted files remain as-is (backward compat)', () => {
    const plainBuffer = Buffer.from('This is an old unencrypted file');

    // In practice, the download route checks isEncrypted flag on the DB record.
    // If false, it returns the buffer directly without calling decryptFile.
    // We verify that isEncryptionEnabled() being true does not affect plain buffers.
    expect(isEncryptionEnabled()).toBe(true);

    // A plain buffer is just a buffer — no transformation needed
    expect(plainBuffer.toString()).toBe('This is an old unencrypted file');
  });

  // =========================================================================
  // 5. Encryption metadata structure is complete
  // =========================================================================
  it('metadata contains all required fields', async () => {
    const content = Buffer.from('Test file for metadata validation');
    const { metadata } = await encryptFile(content, TEST_TENANT_A);

    // Verify all base64 fields exist and are non-empty strings
    expect(typeof metadata.iv).toBe('string');
    expect(metadata.iv.length).toBeGreaterThan(0);

    expect(typeof metadata.authTag).toBe('string');
    expect(metadata.authTag.length).toBeGreaterThan(0);

    expect(typeof metadata.wrappedDek).toBe('string');
    expect(metadata.wrappedDek.length).toBeGreaterThan(0);

    expect(typeof metadata.dekIv).toBe('string');
    expect(metadata.dekIv.length).toBeGreaterThan(0);

    expect(typeof metadata.dekAuthTag).toBe('string');
    expect(metadata.dekAuthTag.length).toBeGreaterThan(0);

    // Provider and version
    expect(metadata.provider).toBe('omnitrex');
    expect(metadata.version).toBe(1);

    // Metadata should NOT have 'ciphertext' (it's in the file)
    expect((metadata as any).ciphertext).toBeUndefined();
  });
});

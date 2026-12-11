/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  encrypt,
  decrypt,
  encryptFile,
  decryptFile,
  isEncrypted,
  ensureEncrypted,
  ensureDecrypted,
  generateMasterKey,
  isEncryptionEnabled,
} from '../../services/encryptionService';
import {
  TEST_MASTER_KEY,
  TEST_TENANT_A,
  TEST_TENANT_B,
  setTestKey,
  clearTestKey,
} from '../helpers/testKeys';

describe('encryptionService', () => {
  beforeEach(() => {
    setTestKey(TEST_MASTER_KEY);
  });

  afterEach(() => {
    setTestKey(TEST_MASTER_KEY);
  });

  // =========================================================================
  // 1. encrypt() -> decrypt() roundtrip
  // =========================================================================
  it('encrypts and decrypts a string roundtrip', async () => {
    const plaintext = 'Hello, encryption!';
    const encrypted = await encrypt(plaintext, TEST_TENANT_A);
    const decrypted = await decrypt(encrypted, TEST_TENANT_A);
    expect(decrypted).toBe(plaintext);
  });

  // =========================================================================
  // 2. Empty string roundtrip
  // =========================================================================
  it('handles empty string roundtrip', async () => {
    const encrypted = await encrypt('', TEST_TENANT_A);
    const decrypted = await decrypt(encrypted, TEST_TENANT_A);
    expect(decrypted).toBe('');
  });

  // =========================================================================
  // 3. Unicode roundtrip (emoji, CJK, RTL, Latin extended)
  // =========================================================================
  it('handles unicode roundtrip (emoji, CJK, RTL, accented)', async () => {
    const texts = [
      '🔒🔑🛡️ Encryption works!',
      '数据加密测试',
      'مرحبا بالتشفير',
      'Ñoño café résumé naïve Ångström',
    ];
    for (const text of texts) {
      const encrypted = await encrypt(text, TEST_TENANT_A);
      const decrypted = await decrypt(encrypted, TEST_TENANT_A);
      expect(decrypted).toBe(text);
    }
  });

  // =========================================================================
  // 4. Large payload (1MB) roundtrip
  // =========================================================================
  it('handles 1MB payload roundtrip', async () => {
    const largeText = 'A'.repeat(1024 * 1024); // 1MB
    const encrypted = await encrypt(largeText, TEST_TENANT_A);
    const decrypted = await decrypt(encrypted, TEST_TENANT_A);
    expect(decrypted).toBe(largeText);
  });

  // =========================================================================
  // 5. Tenant isolation: encrypt tenantA, decrypt tenantB throws
  // =========================================================================
  it('rejects cross-tenant decryption (tenant isolation)', async () => {
    const encrypted = await encrypt('secret data', TEST_TENANT_A);
    await expect(decrypt(encrypted, TEST_TENANT_B)).rejects.toThrow();
  });

  // =========================================================================
  // 6. isEncrypted() true for valid EncryptedData
  // =========================================================================
  it('isEncrypted() returns true for valid EncryptedData', async () => {
    const encrypted = await encrypt('test', TEST_TENANT_A);
    expect(isEncrypted(encrypted)).toBe(true);
  });

  // =========================================================================
  // 7. isEncrypted() false for strings, null, undefined, partial objects
  // =========================================================================
  it('isEncrypted() returns false for non-encrypted values', () => {
    expect(isEncrypted('plain string')).toBe(false);
    expect(isEncrypted(null)).toBe(false);
    expect(isEncrypted(undefined)).toBe(false);
    expect(isEncrypted(42)).toBe(false);
    expect(isEncrypted({})).toBe(false);
    expect(isEncrypted({ ciphertext: 'abc' })).toBe(false); // partial
    expect(isEncrypted({ ciphertext: 'a', iv: 'b', authTag: 'c' })).toBe(false); // missing wrappedDek etc.
  });

  // =========================================================================
  // 8. ensureEncrypted() encrypts plaintext; returns encrypted as-is
  // =========================================================================
  it('ensureEncrypted() is idempotent', async () => {
    const encrypted = await ensureEncrypted('hello', TEST_TENANT_A);
    expect(isEncrypted(encrypted)).toBe(true);

    // Passing already-encrypted data returns it unchanged
    const again = await ensureEncrypted(encrypted, TEST_TENANT_A);
    expect(again).toBe(encrypted); // same reference
  });

  // =========================================================================
  // 9. ensureDecrypted() decrypts; returns plaintext as-is; null for null
  // =========================================================================
  it('ensureDecrypted() is idempotent and null-safe', async () => {
    const encrypted = await encrypt('world', TEST_TENANT_A);

    expect(await ensureDecrypted(encrypted, TEST_TENANT_A)).toBe('world');
    expect(await ensureDecrypted('already plain', TEST_TENANT_A)).toBe('already plain');
    expect(await ensureDecrypted(null, TEST_TENANT_A)).toBeNull();
    expect(await ensureDecrypted(undefined, TEST_TENANT_A)).toBeNull();
  });

  // =========================================================================
  // 10. encryptFile() -> decryptFile() binary roundtrip (PNG header)
  // =========================================================================
  it('encrypts and decrypts a binary file (PNG header)', async () => {
    // Minimal PNG file header
    const pngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR chunk
    ]);

    const { encryptedFile, metadata } = await encryptFile(pngHeader, TEST_TENANT_A);

    // Encrypted file should differ from original
    expect(encryptedFile.equals(pngHeader)).toBe(false);

    const decrypted = await decryptFile(encryptedFile, metadata, TEST_TENANT_A);
    expect(decrypted.equals(pngHeader)).toBe(true);
  });

  // =========================================================================
  // 11. encryptFile() -> decryptFile() 5MB file
  // =========================================================================
  it('encrypts and decrypts a 5MB file', async () => {
    const fiveMB = Buffer.alloc(5 * 1024 * 1024, 0xab);
    const { encryptedFile, metadata } = await encryptFile(fiveMB, TEST_TENANT_A);
    const decrypted = await decryptFile(encryptedFile, metadata, TEST_TENANT_A);
    expect(decrypted.equals(fiveMB)).toBe(true);
  });

  // =========================================================================
  // 12. generateMasterKey() returns 64-char hex, unique each call
  // =========================================================================
  it('generateMasterKey() returns unique 64-char hex strings', () => {
    const key1 = generateMasterKey();
    const key2 = generateMasterKey();

    expect(key1).toMatch(/^[0-9a-f]{64}$/);
    expect(key2).toMatch(/^[0-9a-f]{64}$/);
    expect(key1).not.toBe(key2);
  });

  // =========================================================================
  // 13. isEncryptionEnabled() false when key missing/wrong length
  // =========================================================================
  it('isEncryptionEnabled() reflects key state', () => {
    setTestKey(TEST_MASTER_KEY);
    expect(isEncryptionEnabled()).toBe(true);

    process.env.MASTER_ENCRYPTION_KEY = 'tooshort';
    expect(isEncryptionEnabled()).toBe(false);

    clearTestKey();
    expect(isEncryptionEnabled()).toBe(false);

    // Restore for other tests
    setTestKey(TEST_MASTER_KEY);
  });

  // =========================================================================
  // 14. Different encrypt() calls produce different ciphertext
  // =========================================================================
  it('produces different ciphertext for same plaintext (fresh DEK+IV)', async () => {
    const plaintext = 'same data encrypted twice';
    const enc1 = await encrypt(plaintext, TEST_TENANT_A);
    const enc2 = await encrypt(plaintext, TEST_TENANT_A);

    expect(enc1.ciphertext).not.toBe(enc2.ciphertext);
    expect(enc1.iv).not.toBe(enc2.iv);
    expect(enc1.wrappedDek).not.toBe(enc2.wrappedDek);

    // Both still decrypt to the same plaintext
    expect(await decrypt(enc1, TEST_TENANT_A)).toBe(plaintext);
    expect(await decrypt(enc2, TEST_TENANT_A)).toBe(plaintext);
  });
});

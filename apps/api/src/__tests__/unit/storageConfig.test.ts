/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * STORAGE_TYPE: an unknown value refuses to boot instead of falling back to local disk, and only the
 * providers that exist are accepted. The providers are mocked, so nothing touches a disk or a bucket.
 */
import { describe, it, expect, vi } from 'vitest';
import { getStorageConfig, STORAGE_TYPES } from '../../services/storage';

vi.mock('../../services/storage/localStorageProvider', () => ({ LocalStorageProvider: class {} }));
vi.mock('../../services/storage/r2StorageProvider', () => ({ R2StorageProvider: class {} }));
vi.mock('../../services/storage/s3StorageProvider', () => ({ S3StorageProvider: class {} }));

describe('getStorageConfig', () => {
  it('accepts exactly local, r2 and s3', () => {
    expect([...STORAGE_TYPES]).toEqual(['local', 'r2', 's3']);
  });

  it('defaults to local when STORAGE_TYPE is unset', () => {
    expect(getStorageConfig({}).type).toBe('local');
  });

  it.each(['azure-blob', 'locl', 'S3', 'gcs'])('refuses the unknown STORAGE_TYPE %s', (value) => {
    expect(() => getStorageConfig({ STORAGE_TYPE: value })).toThrow(/Unknown STORAGE_TYPE/);
  });

  it('reads s3 settings from the env it is given', () => {
    const c = getStorageConfig({ STORAGE_TYPE: 's3', AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 'b', AWS_S3_BUCKET: 'c' });
    expect(c).toMatchObject({ type: 's3', bucket: 'c', region: 'eu-west-1' });
  });

  it('refuses s3 without its credentials', () => {
    expect(() => getStorageConfig({ STORAGE_TYPE: 's3' })).toThrow(/S3 Storage requires/);
  });
});

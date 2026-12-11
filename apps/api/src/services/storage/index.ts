/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Storage Service
 * Unified file storage interface supporting multiple backends
 *
 * Usage:
 *   import { storage, StorageCategory } from './services/storage';
 *
 *   // Upload a file
 *   const result = await storage.uploadFile(buffer, {
 *     category: 'node-attachments',
 *     fileName: 'document.pdf',
 *     contentType: 'application/pdf',
 *   });
 *
 *   // Download a file
 *   const { buffer, contentType } = await storage.download(result.storagePath);
 *
 *   // Get download URL
 *   const url = await storage.getDownloadUrl(result.storagePath);
 *
 *   // Delete a file
 *   await storage.delete(result.storagePath);
 */

import path from 'path';
import {
  StorageProvider,
  StorageUploadResult,
  StorageDownloadResult,
  SignedUrlOptions,
  StorageConfig,
  StorageCategory,
} from './types';
import { LocalStorageProvider } from './localStorageProvider';
import { R2StorageProvider } from './r2StorageProvider';
import { S3StorageProvider } from './s3StorageProvider';

// Re-export types for convenience
export * from './types';
export { LocalStorageProvider } from './localStorageProvider';
export { R2StorageProvider } from './r2StorageProvider';
export { S3StorageProvider } from './s3StorageProvider';

/**
 * Storage Service Class
 * Wraps the configured storage provider with convenience methods
 */
class StorageService {
  private provider: StorageProvider;

  constructor(provider: StorageProvider) {
    this.provider = provider;
  }

  /**
   * Get the current provider name
   */
  get providerName(): string {
    return this.provider.name;
  }

  /**
   * Upload a file with automatic path generation
   */
  async uploadFile(
    file: Buffer | string,
    options: {
      category: StorageCategory;
      fileName: string;
      contentType: string;
      customPath?: string; // Override automatic path generation
    }
  ): Promise<StorageUploadResult> {
    const storagePath = options.customPath ||
      LocalStorageProvider.generateStoragePath(options.category, options.fileName);

    return this.provider.upload(file, {
      path: storagePath,
      fileName: options.fileName,
      contentType: options.contentType,
    });
  }

  /**
   * Upload from a multer file object
   */
  async uploadMulterFile(
    file: Express.Multer.File,
    category: StorageCategory
  ): Promise<StorageUploadResult> {
    const storagePath = LocalStorageProvider.generateStoragePath(
      category,
      file.originalname
    );

    // Read the file from the temp location
    const buffer = await this.readTempFile(file.path);

    const result = await this.provider.upload(buffer, {
      path: storagePath,
      fileName: file.originalname,
      contentType: file.mimetype,
    });

    // Clean up temp file
    await this.deleteTempFile(file.path);

    return result;
  }

  /**
   * Download a file
   */
  async download(storagePath: string): Promise<StorageDownloadResult> {
    return this.provider.download(storagePath);
  }

  /**
   * Delete a file
   */
  async delete(storagePath: string): Promise<void> {
    return this.provider.delete(storagePath);
  }

  /**
   * Check if a file exists
   */
  async exists(storagePath: string): Promise<boolean> {
    return this.provider.exists(storagePath);
  }

  /**
   * Get a download URL for a file
   */
  async getDownloadUrl(
    storagePath: string,
    options?: SignedUrlOptions
  ): Promise<string> {
    return this.provider.getSignedUrl(storagePath, options);
  }

  /**
   * Get file metadata
   */
  async getMetadata(storagePath: string) {
    return this.provider.getMetadata(storagePath);
  }

  /**
   * Helper to read a temp file (from multer)
   */
  private async readTempFile(filePath: string): Promise<Buffer> {
    const fs = await import('fs');
    return fs.promises.readFile(filePath);
  }

  /**
   * Helper to delete a temp file
   */
  private async deleteTempFile(filePath: string): Promise<void> {
    const fs = await import('fs');
    try {
      await fs.promises.unlink(filePath);
    } catch {
      // Ignore errors - temp file may already be cleaned up
    }
  }
}

/**
 * Create a storage provider from configuration
 */
function createProvider(config: StorageConfig): StorageProvider {
  switch (config.type) {
    case 'local':
      return new LocalStorageProvider(config);

    case 'r2':
      return new R2StorageProvider(config);

    case 's3':
      return new S3StorageProvider(config);

    default:
      throw new Error(`Unknown storage provider type: ${(config as any).type}`);
  }
}

/** The STORAGE_TYPE values the API has a provider for. Anything else refuses to boot. */
export const STORAGE_TYPES = ['local', 'r2', 's3'] as const;

/**
 * Get storage configuration from environment. An unknown STORAGE_TYPE throws: falling back to local disk
 * would put files somewhere the operator did not choose, without saying so.
 */
function getStorageConfig(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const storageType = (env.STORAGE_TYPE || 'local').trim();

  switch (storageType) {
    case 'local':
      return {
        type: 'local',
        basePath: env.STORAGE_LOCAL_PATH || path.join(__dirname, '../../../uploads'),
        baseUrl: env.STORAGE_BASE_URL || '/api/storage',
      };

    case 'r2':
      if (!env.R2_ACCOUNT_ID || !env.R2_ACCESS_KEY_ID || !env.R2_SECRET_ACCESS_KEY || !env.R2_BUCKET) {
        throw new Error('R2 Storage requires R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and R2_BUCKET');
      }
      return {
        type: 'r2',
        accountId: env.R2_ACCOUNT_ID,
        accessKeyId: env.R2_ACCESS_KEY_ID,
        secretAccessKey: env.R2_SECRET_ACCESS_KEY,
        bucket: env.R2_BUCKET,
        publicUrl: env.R2_PUBLIC_URL,
      };

    case 's3':
      if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY || !env.AWS_S3_BUCKET) {
        throw new Error('S3 Storage requires AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, and AWS_S3_BUCKET');
      }
      return {
        type: 's3',
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
        region: env.AWS_REGION || 'eu-west-1',
        bucket: env.AWS_S3_BUCKET,
        endpoint: env.AWS_S3_ENDPOINT, // For SeaweedFS, MinIO, etc.
      };

    default:
      throw new Error(`Unknown STORAGE_TYPE "${storageType}": use one of ${STORAGE_TYPES.join(', ')}`);
  }
}

// Create and export the default storage instance
const config = getStorageConfig();
const provider = createProvider(config);
export const storage = new StorageService(provider);

// Export for custom provider usage
export { StorageService, createProvider, getStorageConfig };

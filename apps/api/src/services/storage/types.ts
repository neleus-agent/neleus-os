/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Storage Provider Types
 * Abstract interface for file storage operations
 * Supports local disk, S3-compatible object storage and Cloudflare R2
 */

export interface StorageUploadResult {
  /** Unique storage path/key for the file */
  storagePath: string;
  /** Original filename */
  fileName: string;
  /** MIME type */
  fileType: string;
  /** File size in bytes */
  fileSize: number;
  /** Full URL if available (for cloud providers) */
  url?: string;
}

export interface StorageDownloadResult {
  /** File buffer */
  buffer: Buffer;
  /** MIME type */
  contentType: string;
  /** Original filename (if available) */
  fileName?: string;
}

export interface SignedUrlOptions {
  /** Expiry time in seconds (default: 3600 = 1 hour) */
  expiresIn?: number;
  /** Content disposition (inline or attachment) */
  disposition?: 'inline' | 'attachment';
  /** Filename for download */
  fileName?: string;
}

export interface StorageProvider {
  /** Provider name for logging/debugging */
  readonly name: string;

  /**
   * Upload a file to storage
   * @param file - File buffer or path
   * @param options - Upload options including path, filename, contentType
   * @returns Upload result with storage path
   */
  upload(
    file: Buffer | string,
    options: {
      path: string;
      fileName: string;
      contentType: string;
    }
  ): Promise<StorageUploadResult>;

  /**
   * Download a file from storage
   * @param storagePath - The path/key returned from upload
   * @returns File buffer and metadata
   */
  download(storagePath: string): Promise<StorageDownloadResult>;

  /**
   * Delete a file from storage
   * @param storagePath - The path/key to delete
   */
  delete(storagePath: string): Promise<void>;

  /**
   * Check if a file exists
   * @param storagePath - The path/key to check
   */
  exists(storagePath: string): Promise<boolean>;

  /**
   * Get a signed/temporary URL for direct access (for cloud providers)
   * For local storage, returns the download endpoint path
   * @param storagePath - The path/key
   * @param options - URL options
   */
  getSignedUrl(storagePath: string, options?: SignedUrlOptions): Promise<string>;

  /**
   * Get file metadata without downloading
   * @param storagePath - The path/key
   */
  getMetadata(storagePath: string): Promise<{
    size: number;
    contentType: string;
    lastModified: Date;
  } | null>;
}

/**
 * Storage configuration for different providers
 */
export interface LocalStorageConfig {
  type: 'local';
  basePath: string;
  baseUrl?: string;
}

export interface S3StorageConfig {
  type: 's3';
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  bucket: string;
  endpoint?: string;
}

export interface R2StorageConfig {
  type: 'r2';
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicUrl?: string;
}

export type StorageConfig =
  | LocalStorageConfig
  | S3StorageConfig
  | R2StorageConfig;

/**
 * Storage categories for organizing files
 */
export type StorageCategory =
  | 'node-attachments'
  | 'group-documents'
  | 'user-avatars'
  | 'invoices'
  | 'exports'
  | 'temp';

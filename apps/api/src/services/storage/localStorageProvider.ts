/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Local Storage Provider
 * Stores files on the local filesystem
 * Used for development and small deployments
 */

import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import {
  StorageProvider,
  StorageUploadResult,
  StorageDownloadResult,
  SignedUrlOptions,
  LocalStorageConfig,
  StorageCategory,
} from './types';

export class LocalStorageProvider implements StorageProvider {
  readonly name = 'local';
  private basePath: string;
  private baseUrl: string;

  constructor(config: LocalStorageConfig) {
    this.basePath = path.resolve(config.basePath);
    this.baseUrl = config.baseUrl || '/api/storage';

    // Ensure base directory exists
    this.ensureDirectory(this.basePath);
  }

  private ensureDirectory(dirPath: string): void {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  }

  private getFullPath(storagePath: string): string {
    return path.join(this.basePath, storagePath);
  }

  /**
   * Generate a unique storage path for a file
   * Format: {category}/{year}/{month}/{uuid}-{sanitizedFilename}
   */
  static generateStoragePath(
    category: StorageCategory,
    fileName: string
  ): string {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const uuid = uuidv4();

    // Sanitize filename: remove special chars, keep extension
    const ext = path.extname(fileName);
    const baseName = path.basename(fileName, ext)
      .replace(/[^a-zA-Z0-9-_]/g, '_')
      .substring(0, 50); // Limit length

    const safeFileName = `${uuid}-${baseName}${ext}`;

    return `${category}/${year}/${month}/${safeFileName}`;
  }

  async upload(
    file: Buffer | string,
    options: {
      path: string;
      fileName: string;
      contentType: string;
    }
  ): Promise<StorageUploadResult> {
    const fullPath = this.getFullPath(options.path);
    const dirPath = path.dirname(fullPath);

    // Ensure directory exists
    this.ensureDirectory(dirPath);

    // Get file buffer
    let buffer: Buffer;
    if (typeof file === 'string') {
      // File path provided, read it
      buffer = fs.readFileSync(file);
    } else {
      buffer = file;
    }

    // Write file
    fs.writeFileSync(fullPath, buffer);

    return {
      storagePath: options.path,
      fileName: options.fileName,
      fileType: options.contentType,
      fileSize: buffer.length,
    };
  }

  async download(storagePath: string): Promise<StorageDownloadResult> {
    const fullPath = this.getFullPath(storagePath);

    if (!fs.existsSync(fullPath)) {
      throw new Error(`File not found: ${storagePath}`);
    }

    const buffer = fs.readFileSync(fullPath);
    const ext = path.extname(storagePath).toLowerCase();

    // Determine content type from extension
    const contentType = this.getContentType(ext);

    return {
      buffer,
      contentType,
      fileName: path.basename(storagePath),
    };
  }

  async delete(storagePath: string): Promise<void> {
    const fullPath = this.getFullPath(storagePath);

    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }

    // Optionally clean up empty parent directories
    this.cleanupEmptyDirs(path.dirname(fullPath));
  }

  async exists(storagePath: string): Promise<boolean> {
    const fullPath = this.getFullPath(storagePath);
    return fs.existsSync(fullPath);
  }

  async getSignedUrl(
    storagePath: string,
    options?: SignedUrlOptions
  ): Promise<string> {
    // For local storage, we return the API download endpoint
    // In production, this would be a signed URL with expiry
    const disposition = options?.disposition || 'attachment';
    const fileName = options?.fileName || path.basename(storagePath);

    // URL-encode the storage path
    const encodedPath = encodeURIComponent(storagePath);

    return `${this.baseUrl}/download/${encodedPath}?disposition=${disposition}&filename=${encodeURIComponent(fileName)}`;
  }

  async getMetadata(storagePath: string): Promise<{
    size: number;
    contentType: string;
    lastModified: Date;
  } | null> {
    const fullPath = this.getFullPath(storagePath);

    if (!fs.existsSync(fullPath)) {
      return null;
    }

    const stats = fs.statSync(fullPath);
    const ext = path.extname(storagePath).toLowerCase();

    return {
      size: stats.size,
      contentType: this.getContentType(ext),
      lastModified: stats.mtime,
    };
  }

  private cleanupEmptyDirs(dirPath: string): void {
    // Don't delete beyond base path
    if (!dirPath.startsWith(this.basePath) || dirPath === this.basePath) {
      return;
    }

    try {
      const files = fs.readdirSync(dirPath);
      if (files.length === 0) {
        fs.rmdirSync(dirPath);
        // Recursively clean parent
        this.cleanupEmptyDirs(path.dirname(dirPath));
      }
    } catch {
      // Ignore errors during cleanup
    }
  }

  private getContentType(ext: string): string {
    const types: Record<string, string> = {
      '.pdf': 'application/pdf',
      '.doc': 'application/msword',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.xls': 'application/vnd.ms-excel',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.ppt': 'application/vnd.ms-powerpoint',
      '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.webp': 'image/webp',
      '.csv': 'text/csv',
      '.txt': 'text/plain',
      '.json': 'application/json',
      '.xml': 'application/xml',
      '.zip': 'application/zip',
    };

    return types[ext] || 'application/octet-stream';
  }
}

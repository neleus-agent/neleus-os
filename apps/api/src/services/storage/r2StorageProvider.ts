/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Cloudflare R2 Storage Provider
 * S3-compatible object storage with no egress fees
 * Used for production file storage
 */

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { v4 as uuidv4 } from 'uuid';
import path from 'path';
import {
  StorageProvider,
  StorageUploadResult,
  StorageDownloadResult,
  SignedUrlOptions,
  R2StorageConfig,
  StorageCategory,
} from './types';

export class R2StorageProvider implements StorageProvider {
  readonly name = 'r2';
  private client: S3Client;
  private bucket: string;
  private publicUrl?: string;

  constructor(config: R2StorageConfig) {
    this.bucket = config.bucket;
    this.publicUrl = config.publicUrl;

    // Cloudflare's endpoint format: https://<account_id>.r2.cloudflarestorage.com
    const endpoint = `https://${config.accountId}.r2.cloudflarestorage.com`;

    this.client = new S3Client({
      region: 'auto', // R2 uses 'auto' for region
      endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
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
      .substring(0, 50);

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
    // Get file buffer
    let buffer: Buffer;
    if (typeof file === 'string') {
      const fs = await import('fs');
      buffer = fs.readFileSync(file);
    } else {
      buffer = file;
    }

    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: options.path,
      Body: buffer,
      ContentType: options.contentType,
      Metadata: {
        'original-filename': options.fileName,
      },
    });

    await this.client.send(command);

    return {
      storagePath: options.path,
      fileName: options.fileName,
      fileType: options.contentType,
      fileSize: buffer.length,
      url: this.publicUrl ? `${this.publicUrl}/${options.path}` : undefined,
    };
  }

  async download(storagePath: string): Promise<StorageDownloadResult> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: storagePath,
    });

    const response = await this.client.send(command);

    if (!response.Body) {
      throw new Error(`File not found: ${storagePath}`);
    }

    // Convert stream to buffer
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
    }
    const buffer = Buffer.concat(chunks);

    return {
      buffer,
      contentType: response.ContentType || 'application/octet-stream',
      fileName: response.Metadata?.['original-filename'] || path.basename(storagePath),
    };
  }

  async delete(storagePath: string): Promise<void> {
    const command = new DeleteObjectCommand({
      Bucket: this.bucket,
      Key: storagePath,
    });

    await this.client.send(command);
  }

  async exists(storagePath: string): Promise<boolean> {
    try {
      const command = new HeadObjectCommand({
        Bucket: this.bucket,
        Key: storagePath,
      });

      await this.client.send(command);
      return true;
    } catch (error: any) {
      if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
        return false;
      }
      throw error;
    }
  }

  async getSignedUrl(
    storagePath: string,
    options?: SignedUrlOptions
  ): Promise<string> {
    const expiresIn = options?.expiresIn || 3600; // Default 1 hour

    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: storagePath,
      ResponseContentDisposition: options?.disposition === 'inline'
        ? 'inline'
        : `attachment; filename="${options?.fileName || path.basename(storagePath)}"`,
    });

    return getSignedUrl(this.client, command, { expiresIn });
  }

  async getMetadata(storagePath: string): Promise<{
    size: number;
    contentType: string;
    lastModified: Date;
  } | null> {
    try {
      const command = new HeadObjectCommand({
        Bucket: this.bucket,
        Key: storagePath,
      });

      const response = await this.client.send(command);

      return {
        size: response.ContentLength || 0,
        contentType: response.ContentType || 'application/octet-stream',
        lastModified: response.LastModified || new Date(),
      };
    } catch (error: any) {
      if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
        return null;
      }
      throw error;
    }
  }
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * S3 Storage Provider
 * Generic S3-compatible object storage provider
 * Works with AWS S3, MinIO, SeaweedFS, and any S3-compatible service
 */

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import path from 'path';
import {
  StorageProvider,
  StorageUploadResult,
  StorageDownloadResult,
  SignedUrlOptions,
  S3StorageConfig,
} from './types';

export class S3StorageProvider implements StorageProvider {
  readonly name = 's3';
  private client: S3Client;
  private bucket: string;

  constructor(config: S3StorageConfig) {
    this.bucket = config.bucket;

    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      // Use path-style access for self-hosted S3 services (MinIO, SeaweedFS)
      forcePathStyle: !!config.endpoint,
    });
  }

  async upload(
    file: Buffer | string,
    options: {
      path: string;
      fileName: string;
      contentType: string;
    }
  ): Promise<StorageUploadResult> {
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
    const expiresIn = options?.expiresIn || 3600;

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

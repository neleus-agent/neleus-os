/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response, NextFunction } from 'express';
import { logUsage } from '../services/usageService';

/**
 * Middleware that tracks API key usage after response is sent.
 * Only logs when the request was authenticated via API key (skip JWT sessions).
 * Non-blocking: fires and forgets the log insertion.
 */
export function apiKeyUsageMiddleware(req: Request, res: Response, next: NextFunction): void {
  // Record start time
  const startTime = Date.now();

  // Track request body size
  const requestBodySize = req.headers['content-length']
    ? parseInt(req.headers['content-length'], 10)
    : 0;

  // Track response body size by intercepting write
  let responseBodySize = 0;
  const originalWrite = res.write;
  const originalEnd = res.end;

  res.write = function (chunk: any, ...args: any[]): boolean {
    if (chunk) {
      responseBodySize += Buffer.isBuffer(chunk)
        ? chunk.length
        : Buffer.byteLength(typeof chunk === 'string' ? chunk : String(chunk));
    }
    return originalWrite.apply(res, [chunk, ...args] as any);
  };

  res.end = function (chunk: any, ...args: any[]): Response {
    if (chunk) {
      responseBodySize += Buffer.isBuffer(chunk)
        ? chunk.length
        : Buffer.byteLength(typeof chunk === 'string' ? chunk : String(chunk));
    }
    return originalEnd.apply(res, [chunk, ...args] as any);
  };

  // Log usage after response is finished
  res.on('finish', () => {
    // Only log if authenticated via API key
    if (!req.apiKey) return;

    const responseTimeMs = Date.now() - startTime;

    // Fire-and-forget — don't block the response
    logUsage({
      apiKeyId: req.apiKey.id,
      groupId: req.apiKey.groupId,
      method: req.method,
      path: (req.originalUrl || req.path).split('?')[0], // the path only: a query string can carry a one-time token
      statusCode: res.statusCode,
      responseTimeMs,
      requestBodySize,
      responseBodySize,
      ipAddress: req.ip || null, // the forwarded header counts only through `trust proxy`: a caller can write anything in it
      userAgent: req.headers['user-agent'] || null,
    }).catch((err) => {
      console.error('[UsageTracking] Failed to log usage:', err.message);
    });
  });

  next();
}

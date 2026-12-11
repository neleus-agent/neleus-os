/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Response } from 'express';

interface ApiResponseOptions<T> {
  res: Response;
  statusCode?: number;
  success?: boolean;
  message?: string;
  data?: T;
  error?: string;
  meta?: Record<string, unknown>;
}

/**
 * Standardized API response helper
 */
export function apiResponse<T>({
  res,
  statusCode = 200,
  success = true,
  message,
  data,
  error,
  meta,
}: ApiResponseOptions<T>): Response {
  const response: Record<string, unknown> = { success };

  if (message) response.message = message;
  if (data !== undefined) response.data = data;
  if (error) response.error = error;
  if (meta) response.meta = meta;

  return res.status(statusCode).json(response);
}

/**
 * Success response shorthand
 */
export function successResponse<T>(
  res: Response,
  data: T,
  message?: string,
  meta?: Record<string, unknown>
): Response {
  return apiResponse({
    res,
    statusCode: 200,
    success: true,
    message,
    data,
    meta,
  });
}

/**
 * Created response (201)
 */
export function createdResponse<T>(
  res: Response,
  data: T,
  message?: string
): Response {
  return apiResponse({
    res,
    statusCode: 201,
    success: true,
    message: message || 'Created successfully',
    data,
  });
}

/**
 * Error response shorthand
 */
export function errorResponse(
  res: Response,
  error: string,
  statusCode = 400
): Response {
  return apiResponse({
    res,
    statusCode,
    success: false,
    error,
  });
}

/**
 * Not found response
 */
export function notFoundResponse(res: Response, resource = 'Resource'): Response {
  return apiResponse({
    res,
    statusCode: 404,
    success: false,
    error: `${resource} not found`,
  });
}

/**
 * Unauthorized response
 */
export function unauthorizedResponse(res: Response, message = 'Unauthorized'): Response {
  return apiResponse({
    res,
    statusCode: 401,
    success: false,
    error: message,
  });
}

/**
 * Forbidden response
 */
export function forbiddenResponse(res: Response, message = 'Forbidden'): Response {
  return apiResponse({
    res,
    statusCode: 403,
    success: false,
    error: message,
  });
}

/**
 * Validation error response
 */
export function validationErrorResponse(
  res: Response,
  errors: Record<string, string> | string[]
): Response {
  return apiResponse({
    res,
    statusCode: 400,
    success: false,
    error: 'Validation failed',
    meta: { errors },
  });
}

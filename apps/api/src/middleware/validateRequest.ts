/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response, NextFunction } from 'express';
import { ZodSchema, ZodError } from 'zod';
import { validationErrorResponse } from '../utils/apiResponse';

/**
 * Middleware factory to validate request body against a Zod schema
 */
export function validateBody<T>(schema: ZodSchema<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      req.body = schema.parse(req.body);
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const errors = error.issues.map((e) => `${e.path.join('.')}: ${e.message}`);
        validationErrorResponse(res, errors);
        return;
      }
      next(error);
    }
  };
}

/**
 * Middleware factory to validate request params against a Zod schema
 * Note: In Express 5, req.params may be read-only, so we only validate without modifying
 */
export function validateParams<T>(schema: ZodSchema<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      // Just validate - don't try to modify req.params
      schema.parse(req.params);
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const errors = error.issues.map((e) => `${e.path.join('.')}: ${e.message}`);
        validationErrorResponse(res, errors);
        return;
      }
      next(error);
    }
  };
}

/**
 * Middleware factory to validate request query against a Zod schema
 * Note: In Express 5, req.query is read-only, so we only validate without modifying
 */
export function validateQuery<T>(schema: ZodSchema<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      // Just validate - don't try to modify req.query (read-only in Express 5)
      schema.parse(req.query);
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const errors = error.issues.map((e) => `${e.path.join('.')}: ${e.message}`);
        validationErrorResponse(res, errors);
        return;
      }
      next(error);
    }
  };
}

/**
 * Middleware factory to validate full request (body, params, query) against a Zod schema
 * Schema should be an object with optional body, params, and query properties
 */
export function validateRequest<T>(schema: ZodSchema<T>) {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      const result = schema.parse({
        body: req.body,
        params: req.params,
        query: req.query,
      }) as { body?: unknown; params?: unknown; query?: unknown };

      if (result.body) req.body = result.body;
      if (result.params) req.params = result.params as typeof req.params;
      if (result.query) req.query = result.query as typeof req.query;

      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const errors = error.issues.map((e) => `${e.path.join('.')}: ${e.message}`);
        validationErrorResponse(res, errors);
        return;
      }
      next(error);
    }
  };
}

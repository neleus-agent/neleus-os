/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Standardised API response helpers — status code + envelope shape. No DB.
 */
import { describe, it, expect, vi } from 'vitest';
import type { Response } from 'express';
import {
  successResponse,
  createdResponse,
  errorResponse,
  notFoundResponse,
  unauthorizedResponse,
  forbiddenResponse,
  validationErrorResponse,
} from '../../utils/apiResponse';

function mockRes() {
  const res = {} as Response & { status: ReturnType<typeof vi.fn>; json: ReturnType<typeof vi.fn> };
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

describe('apiResponse helpers', () => {
  it('successResponse → 200 + success:true + data (+ optional message/meta)', () => {
    const res = mockRes();
    successResponse(res, { a: 1 }, 'ok', { page: 1 });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ success: true, message: 'ok', data: { a: 1 }, meta: { page: 1 } });
  });

  it('createdResponse → 201 + default message', () => {
    const res = mockRes();
    createdResponse(res, { id: 'n1' });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ success: true, message: 'Created successfully', data: { id: 'n1' } });
  });

  it('errorResponse → custom status + success:false + error', () => {
    const res = mockRes();
    errorResponse(res, 'boom', 422);
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'boom' });
  });

  it('notFound/unauthorized/forbidden use 404/401/403', () => {
    let res = mockRes();
    notFoundResponse(res, 'Node');
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Node not found' });

    res = mockRes();
    unauthorizedResponse(res);
    expect(res.status).toHaveBeenCalledWith(401);

    res = mockRes();
    forbiddenResponse(res);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('validationErrorResponse → 400 + errors in meta', () => {
    const res = mockRes();
    validationErrorResponse(res, { email: 'required' });
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Validation failed', meta: { errors: { email: 'required' } } });
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { keepRlsContext } from '../../middleware/rlsContextMiddleware';
import { upload, ATTACHMENT_MAX_BYTES } from './shared';

/**
 * The upload filter's refusal of a declared type. The filter raises a plain Error whose text is its only mark,
 * so the text is matched, whatever the declared type contains (a type with a space or a line break in it is
 * refused like any other, not passed on as an unknown failure).
 */
export function isTypeRefusal(err: unknown): err is Error {
  return err instanceof Error && !(err instanceof multer.MulterError) && /^File type [\s\S]* not allowed$/.test(err.message);
}

/**
 * The one-file evidence upload, answering its own refusals. A refused upload is the caller's to correct, so it
 * gets the reason: 415 for a type the lane does not take, 413 for a file over the ceiling. Any other error goes
 * on to the application's error handler unchanged.
 */
export function uploadSingleFile(req: Request, res: Response, next: NextFunction): void {
  // keepRlsContext: multer calls next() from a stream event, outside the request's RLS context.
  keepRlsContext(upload.single('file'))(req, res, (err?: unknown) => {
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: `File too large: the limit is ${ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB` });
    } else if (isTypeRefusal(err)) {
      res.status(415).json({ error: err.message }); // the upload filter's refusal of a type
    } else {
      next(err);
    }
  });
}

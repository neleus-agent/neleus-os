/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * RLS — an upload handler keeps the request's RLS context.
 *
 * An upload parser calls `next()` from a stream event, which fires in the socket's async context. Multer
 * restores the caller's context itself from 2.5 on and did not before, so the routes do not rely on it: they
 * keep `keepRlsContext`. A real express app on an ephemeral port, a real multipart POST: `outsideRequest` calls
 * `next()` outside the request's context, the unwrapped route is the positive twin (the context really is
 * lost), and the `keepRlsContext` route shows it carried across.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import multer from 'multer';
import { AsyncResource } from 'node:async_hooks';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { currentRlsContext, tenantRlsContext, withRlsContext } from '../../lib/rlsContext';
import { keepRlsContext } from '../../middleware/rlsContextMiddleware';

let server: Server;
let base: string;

/** Created outside every request, as a socket is: what runs in its scope has no RLS context. */
const socketScope = new AsyncResource('socket');
const outsideRequest = (middleware: express.RequestHandler): express.RequestHandler =>
  (req, res, next) => middleware(req, res, (err?: unknown) => socketScope.runInAsyncScope(next, null, err));

beforeAll(async () => {
  const app = express();
  const upload = multer({ storage: multer.memoryStorage() });
  app.use((_req, _res, next) => withRlsContext(tenantRlsContext('tenant-a', 'test'), () => next()));
  const report = (req: express.Request, res: express.Response) =>
    res.json({ groupId: currentRlsContext()?.groupId ?? null, bytes: req.file?.size ?? 0 });
  app.post('/bare', outsideRequest(upload.single('file')), report);
  app.post('/kept', keepRlsContext(outsideRequest(upload.single('file'))), report);
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function post(path: string): Promise<{ groupId: string | null; bytes: number }> {
  const form = new FormData();
  form.append('file', new Blob([Buffer.alloc(256 * 1024, 7)]), 'evidence.bin');
  const res = await fetch(`${base}${path}`, { method: 'POST', body: form });
  return res.json() as Promise<{ groupId: string | null; bytes: number }>;
}

describe('multer and the RLS context', () => {
  it('positive twin: without keepRlsContext the handler loses the context', async () => {
    expect(await post('/bare')).toEqual({ groupId: null, bytes: 256 * 1024 });
  });

  it('keepRlsContext carries it into the handler', async () => {
    expect(await post('/kept')).toEqual({ groupId: 'tenant-a', bytes: 256 * 1024 });
  });
});

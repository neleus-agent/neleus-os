/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * A refused evidence upload tells the caller why. A type the attachment lane does not take answers 415 and a
 * file over the ceiling answers 413, each with its reason, instead of the generic 500 of the application's
 * error handler. Any other upload error still reaches that handler, which says nothing about the cause.
 * The group-document upload answers the same way. A real express app on an ephemeral port and real multipart
 * POSTs; no database.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import { ATTACHMENT_MAX_BYTES } from '../../routes/nodes/shared';
import multer from 'multer';
import { uploadSingleFile, isTypeRefusal } from '../../routes/nodes/attachmentUpload';
import os from 'node:os';
import path from 'node:path';
import { extensionRoot } from '../../extensions';
import { uploadGroupDocument, groupDocumentAdminOnly, dropTempUpload } from '../../routes/groups';

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.post('/upload', uploadSingleFile, (req, res) => {
    if (req.file) fs.rmSync(req.file.path, { force: true });
    res.json({ bytes: req.file?.size ?? 0 });
  });
  app.post('/group-document', uploadGroupDocument, (req, res) => {
    if (req.file) fs.rmSync(req.file.path, { force: true });
    res.json({ bytes: req.file?.size ?? 0 });
  });
  // The route's own order: the administrator check, then the upload. The caller's role comes in a test header.
  app.post('/group-document-as', (req, _res, next) => {
    const role = req.get('x-test-role');
    if (role) (req as unknown as { user: unknown }).user = { userId: 'u1', groupId: 'g1', role };
    next();
  }, groupDocumentAdminOnly, uploadGroupDocument, async (req, res) => {
    const name = req.file?.filename ?? '';
    const existed = !!req.file && fs.existsSync(req.file.path);
    await dropTempUpload(req.file);
    await dropTempUpload(req.file); // a second call on a file that is gone does not throw
    res.json({ name, existed, left: !!req.file && fs.existsSync(req.file.path) });
  });
  // The application's last handler, as the server mounts it: no cause in the answer.
  app.use((_err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ success: false, error: 'Internal server error' });
  });
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function post(bytes: number, type: string, field = 'file', route = '/upload'): Promise<{ status: number; body: Record<string, unknown> }> {
  const form = new FormData();
  form.append(field, new Blob([Buffer.alloc(bytes, 7)], { type }), 'evidence.bin');
  const res = await fetch(`${base}${route}`, { method: 'POST', body: form });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('a refused evidence upload answers with its reason', () => {
  it('REFUSAL: a type the lane does not take is a 415 naming the type', async () => {
    expect(await post(16, 'application/x-msdownload')).toEqual({ status: 415, body: { error: 'File type application/x-msdownload not allowed' } });
  });

  it('REFUSAL: a file over the ceiling is a 413 naming the limit', async () => {
    expect(await post(ATTACHMENT_MAX_BYTES + 1, 'application/pdf')).toEqual({ status: 413, body: { error: 'File too large: the limit is 25 MB' } });
  });

  it('CONTROL: an allowed type under the ceiling is accepted', async () => {
    expect(await post(1024, 'application/pdf')).toEqual({ status: 200, body: { bytes: 1024 } });
  });

  it('the refusal of a type is recognised whatever the type contains; nothing else is', () => {
    expect(isTypeRefusal(new Error('File type application/x-msdownload not allowed'))).toBe(true);
    expect(isTypeRefusal(new Error('File type application/x msdownload not allowed'))).toBe(true);
    expect(isTypeRefusal(new Error('File type  not allowed'))).toBe(true);
    expect(isTypeRefusal(new Error('File type a\tb\nc not allowed'))).toBe(true);
    expect(isTypeRefusal(new Error('Unexpected end of form'))).toBe(false);
    expect(isTypeRefusal(new Error('File type x not allowed, and more'))).toBe(false);
    expect(isTypeRefusal(new multer.MulterError('LIMIT_UNEXPECTED_FILE'))).toBe(false);
    expect(isTypeRefusal('File type x not allowed')).toBe(false);
  });

  it('CONTROL: any other upload error still reaches the application handler, with no cause in the answer', async () => {
    expect(await post(16, 'application/pdf', 'another-field')).toEqual({ status: 500, body: { success: false, error: 'Internal server error' } });
  });
});

describe('a refused group-document upload answers with its reason', () => {
  const groupDocument = (bytes: number, type: string) => post(bytes, type, 'file', '/group-document');

  it('REFUSAL: a type the lane does not take is a 415 naming the type', async () => {
    expect(await groupDocument(16, 'application/x-msdownload')).toEqual({ status: 415, body: { error: 'File type application/x-msdownload not allowed' } });
  });

  it('REFUSAL: a file over the ceiling is a 413 naming the limit', async () => {
    expect(await groupDocument(25 * 1024 * 1024 + 1, 'application/pdf')).toEqual({ status: 413, body: { error: 'File too large: the limit is 25 MB' } });
  });

  it('CONTROL: an allowed type under the ceiling is accepted', async () => {
    expect(await groupDocument(1024, 'application/pdf')).toEqual({ status: 200, body: { bytes: 1024 } });
  });

  const tempUploads = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('upload-')).sort();
  async function postAs(role: string | null) {
    const form = new FormData();
    form.append('file', new Blob([Buffer.alloc(2048, 7)], { type: 'application/pdf' }), 'board-minutes.pdf');
    const res = await fetch(`${base}/group-document-as`, { method: 'POST', body: form, headers: role ? { 'x-test-role': role } : {} });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it('REFUSAL: a caller who is not an administrator is answered before any byte is written to disk', async () => {
    const before = tempUploads();
    expect(await postAs('EDITOR')).toEqual({ status: 403, body: { error: 'Admin access required' } });
    expect(await postAs(null)).toEqual({ status: 401, body: { error: 'Authentication required' } });
    expect(tempUploads()).toEqual(before);
  });

  it('CONTROL: an administrator uploads to a temp file with a random name, which is removed afterwards', async () => {
    const first = await postAs('ADMIN');
    const second = await postAs('ADMIN');
    expect(first.status).toBe(200);
    expect(first.body.name).toMatch(/^upload-[0-9a-f]{32}$/);
    expect(String(first.body.name)).not.toContain('board-minutes');
    expect(second.body.name).not.toBe(first.body.name);
    expect(first.body).toMatchObject({ existed: true, left: false });
  });

  it('the route mounts the administrator check before the upload, and cleans up on every way out', () => {
    const src = fs.readFileSync(path.join(extensionRoot(), 'apps/api/src/routes/groups.ts'), 'utf8');
    expect(src).toMatch(/router\.post\('\/current\/documents', groupDocumentAdminOnly, uploadGroupDocument,/);
    const handler = src.slice(src.indexOf("router.post('/current/documents'"));
    expect(handler.slice(0, handler.indexOf('\n});'))).toMatch(/finally \{[\s\S]*dropTempUpload\(req\.file\)/);
  });
});

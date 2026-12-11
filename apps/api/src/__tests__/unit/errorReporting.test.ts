/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Error reporting, when an administrator switches it on, sends errors and nothing of the request. The real
 * initSentry against a collector on this machine, a real express app and real requests: a request that succeeds
 * sends nothing, and one that fails sends the kind of error and its stack, without the password, the keys, the
 * cookie, the query or the error text.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { Prisma } from '@prisma/client';
import { initSentry, reportedEvent, Sentry } from '../../lib/sentry';

const received: string[] = [];
let collector: http.Server;
let api: http.Server;
let base: string;
const listen = (s: http.Server) => new Promise<number>((resolve) => { s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)); });

beforeAll(async () => {
  collector = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c)).on('end', () => {
      const body = Buffer.concat(chunks);
      received.push((req.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(body) : body).toString('utf8'));
      res.end('{}');
    });
  });
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('SENTRY_DSN', `http://key@127.0.0.1:${await listen(collector)}/1`);
  vi.stubEnv('SENTRY_TRACES_SAMPLE_RATE', '1');
  initSentry();
  const app = express();
  app.use(express.json());
  app.post('/ok', (_req, res) => { res.json({ ok: true }); });
  app.post('/fails', (req) => {
    console.log('handling a login');
    throw new TypeError(`lookup failed for ${req.body.password}`, { cause: new RangeError(`cause ${req.body.password}`) });
  });
  Sentry.setupExpressErrorHandler(app);
  app.use((_err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(500).json({}); });
  api = http.createServer(app);
  base = `http://127.0.0.1:${await listen(api)}`;
});

afterAll(async () => {
  await Sentry.close(2000);
  vi.unstubAllEnvs();
  api.close();
  collector.close();
});

const post = (route: string) => fetch(`${base}${route}?token=QSECRET`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json', authorization: 'Bearer HSECRET', 'x-api-key': 'KSECRET', cookie: 'session=CSECRET',
    'sentry-trace': '0123456789abcdef0123456789abcdef-0123456789abcdef-1', // a caller asking for a trace gets none
  },
  body: JSON.stringify({ email: 'someone@example.com', password: 'PSECRET' }),
});

describe('error reporting', () => {
  it('a request that succeeds sends nothing', async () => {
    expect((await post('/ok')).status).toBe(200);
    await Sentry.flush(2000);
    expect(received).toEqual([]);
  });

  it('a request that fails sends the error and its stack, and nothing of the request', async () => {
    expect((await post('/fails')).status).toBe(500);
    await Sentry.flush(2000);
    const sent = received.join('\n');
    expect(sent).toContain('TypeError');
    expect(sent).toContain('RangeError');
    expect(sent).toContain('errorReporting.test');
    for (const secret of ['SECRET', 'someone@example.com', 'lookup failed', 'handling a login', '/fails']) expect(sent).not.toContain(secret);
  });

  // The library's parser reads a line of the error text that has "at" in it as a code position.
  const text = 'Invalid `create()` invocation:\n{\n  name: "Incident at NSECRET clinic",\n    at FSECRET (GSECRET.ts:1:2)\n}';
  const sentFor = (err: unknown) => JSON.stringify(reportedEvent({ type: undefined }, { originalException: err }));

  it.each([
    ['a database error', () => new Prisma.PrismaClientValidationError(text, { clientVersion: '0' })],
    ['an error with several lines', () => new Error(text)],
    ['a cause with several lines', () => new Error('outer', { cause: new Error(text) })],
  ])('%s keeps its text and sends its positions', (_name, make) => {
    const sent = sentFor(make());
    expect(sent).toContain('errorReporting.test');
    expect(sent).not.toContain('SECRET');
  });

  it('no position is sent when the text in the stack is not the text of the error', () => {
    const changed = new Error(text);
    const emptied = new Error(text);
    expect(`${changed.stack}${emptied.stack}`).toContain('FSECRET'); // a stack is written when it is first read
    changed.message = 'changed later';
    emptied.message = '';
    for (const err of [changed, emptied]) {
      expect(sentFor(err)).toContain('"frames":[]');
      expect(sentFor(err)).not.toContain('SECRET');
    }
  });

  it('a name that is not an identifier, and a thrown value that is no error, are sent as "Error"', () => {
    const named = Object.assign(new Error('x'), { name: 'NSECRET of someone' });
    for (const thrown of [named, 'TSECRET', { key: 'TSECRET' }, null]) {
      expect(sentFor(thrown)).toContain('"type":"Error"');
      expect(sentFor(thrown)).not.toContain('SECRET');
    }
  });

  it('an error that cannot be read is still reported by the filter, which never throws', () => {
    const unreadable = new Error('x');
    Object.defineProperty(unreadable, 'cause', { get() { throw new Error('CSECRET'); } });
    expect(sentFor(unreadable)).toContain('"type":"Error"');
    expect(sentFor(unreadable)).not.toContain('SECRET');
  });

  it('text after the positions is not read as a position', () => {
    const joined = new Error('x');
    joined.stack += '\nError: second\nseen at ASECRET clinic\n    at BSECRET (b.ts:1:2)';
    expect(sentFor(joined)).toContain('errorReporting.test');
    expect(sentFor(joined)).not.toContain('SECRET');
  });

  it('a position names no folder outside the installation, also from generated code', () => {
    let generated = new Error('not thrown');
    try { new Function('f', 'f()')(() => { throw new Error('x'); }); } catch (e) { generated = e as Error; }
    const outside = new Error('x');
    outside.stack = `Error: x\n    at run (${path.join(os.homedir(), 'elsewhere', 'tool.js')}:1:2)`;
    expect(generated.stack).toContain('eval at');
    expect(sentFor(generated)).toContain('<generated>');
    expect(sentFor(outside)).toContain('"filename":"tool.js"');
    for (const err of [new Error('x'), generated, outside]) {
      expect(sentFor(err)).not.toContain(JSON.stringify(os.homedir()).slice(1, -1));
      expect(sentFor(err)).not.toContain(JSON.stringify(process.cwd()).slice(1, -1));
    }
  });
});

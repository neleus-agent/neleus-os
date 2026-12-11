/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Setup's network steps retry with backoff and fail in plain language.
// Run: node --test tools/setup/net-retry.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import {
  RETRY_DELAYS_MS, retrySync, retryAsync, networkReason, retryableStatus, downloadFailedMessage, installFailedMessage, proxyEnv,
} from './net-retry.mjs';

const noSleep = () => {};

test('a step that fails twice then succeeds is retried, waiting the backoff between tries', () => {
  const waits = [];
  let calls = 0;
  const r = retrySync(() => (++calls < 3 ? { ok: false } : { ok: true, value: 'done' }), { sleep: (ms) => waits.push(ms) });
  assert.deepEqual(r, { ok: true, attempts: 3, value: 'done' });
  assert.deepEqual(waits, RETRY_DELAYS_MS.slice(0, 2));
});

test('three retries after the first try, then it gives up', () => {
  let calls = 0;
  const r = retrySync(() => { calls++; return { ok: false, code: 1 }; }, { sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(calls, 4);
  assert.equal(r.attempts, 4);
  assert.equal(r.last.code, 1);
});

test('a refusal a retry cannot change is not retried', () => {
  let calls = 0;
  const r = retrySync(() => { calls++; return { ok: false, retry: false }; }, { sleep: noSleep });
  assert.equal(calls, 1);
  assert.equal(r.ok, false);
});

test('the async form retries a thrown network error and stops on retry: false', async () => {
  let calls = 0;
  const v = await retryAsync(async () => { if (++calls < 2) throw new TypeError('fetch failed'); return 7; }, { sleep: async () => {} });
  assert.equal(v, 7);
  calls = 0;
  await assert.rejects(retryAsync(async () => { calls++; throw Object.assign(new Error('HTTP 404'), { retry: false }); }, { sleep: async () => {} }), /HTTP 404/);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(retryAsync(async () => { calls++; throw new TypeError('fetch failed'); }, { sleep: async () => {} }), /fetch failed/);
  assert.equal(calls, 4);
});

test('the reason names the system code under undici\'s "fetch failed"', () => {
  const e = new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND github.com'), { code: 'ENOTFOUND' }) });
  assert.equal(networkReason(e), 'ENOTFOUND');
  assert.equal(networkReason(new Error('HTTP 503')), 'HTTP 503');
});

test('only transient HTTP statuses are retried', () => {
  for (const s of [408, 429, 500, 502, 503]) assert.equal(retryableStatus(s), true, String(s));
  for (const s of [400, 403, 404]) assert.equal(retryableStatus(s), false, String(s));
});

test('the messages say what, from where, and what to do, with no stack trace', () => {
  const d = downloadFailedMessage('rg', 'https://github.com/BurntSushi/ripgrep/releases/download/14.1.1/x.zip', 'ENOTFOUND');
  assert.equal(d, 'could not download rg from github.com (ENOTFOUND); check your connection and run npm run setup again');
  const p = downloadFailedMessage('rg', 'https://github.com/x', 'ECONNREFUSED', { HTTPS_PROXY: 'http://proxy.example:8080' });
  assert.match(p, /HTTPS_PROXY or HTTP_PROXY/);
  assert.match(p, /NO_PROXY/);
  assert.match(p, /NODE_EXTRA_CA_CERTS/);
  assert.match(p, /\.neleus-runtime\/agent\/bin/, 'names the manual alternative');
  const i = installFailedMessage('apps/api', 'npm ci', 4);
  assert.match(i, /could not install apps\/api with npm ci after 4 tries/);
  assert.match(i, /run npm run setup again$/);
  for (const m of [d, i]) assert.doesNotMatch(m, /\n\s+at /);
});

test('no proxy set, nothing added; a proxy set, the download child is told to use it', () => {
  assert.deepEqual(proxyEnv({}), {});
  assert.deepEqual(proxyEnv({ HTTPS_PROXY: '' }), {});
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) assert.deepEqual(proxyEnv({ [k]: 'http://p:1' }), { NODE_USE_ENV_PROXY: '1' }, k);
});

// The real thing: a child fetch with setup's environment goes to the proxy (a local listener that records the
// CONNECT line), and NO_PROXY keeps a host away from it. Node.js uses the proxy variables from 22.21 on.
const [major, minor] = process.versions.node.split('.').map(Number);
const envProxyNode = major > 22 || (major === 22 && minor >= 21);
async function fetchThrough(extraEnv) {
  const seen = [];
  const srv = net.createServer((s) => s.once('data', (d) => { seen.push(d.toString().split(/\r?\n/)[0]); s.destroy(); srv.close(); }));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const proxy = { HTTPS_PROXY: `http://127.0.0.1:${srv.address().port}` };
  const env = { ...process.env, ...proxy, ...proxyEnv(proxy), ...extraEnv };
  for (const k of ['NO_PROXY', 'no_proxy', 'NODE_USE_ENV_PROXY']) if (!(k in extraEnv) && !(k in proxyEnv(proxy))) delete env[k];
  const child = spawn(process.execPath, ['-e', "fetch('https://example.invalid/').catch(() => {}).finally(() => process.exit(0))"], { env, stdio: 'ignore' });
  const guard = setTimeout(() => child.kill(), 15000);
  await new Promise((r) => child.on('exit', r));
  clearTimeout(guard);
  if (srv.listening) srv.close();
  return seen;
}
test('the download goes through HTTPS_PROXY', { skip: !envProxyNode && 'Node.js below 22.21 has no proxy support in fetch' }, async () => {
  assert.deepEqual(await fetchThrough({}), ['CONNECT example.invalid:443 HTTP/1.1']);
});
test('NO_PROXY keeps a host away from the proxy', { skip: !envProxyNode && 'Node.js below 22.21 has no proxy support in fetch' }, async () => {
  assert.deepEqual(await fetchThrough({ NO_PROXY: 'example.invalid' }), []);
});

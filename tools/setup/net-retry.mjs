/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Setup's network steps (the rg/fd download, the runtime's pnpm install, the npm ci calls) try again with a growing
 * wait, and when they still fail they say so in words a user can act on, never with a stack trace.
 * A refusal that a retry cannot change (a checksum mismatch, an HTTP 404) is not retried.
 */

/** Waits before each retry: 3 retries after the first try. */
export const RETRY_DELAYS_MS = [2000, 6000, 15000];

export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Run attempt(n) until it returns { ok: true }. A result with retry: false stops at once.
 * Returns { ok, attempts, value?, last? }.
 */
export function retrySync(attempt, { delays = RETRY_DELAYS_MS, sleep = sleepSync, onRetry = () => {} } = {}) {
  let last;
  for (let n = 1; n <= delays.length + 1; n++) {
    const r = attempt(n);
    if (r?.ok) return { ok: true, attempts: n, value: r.value };
    last = r;
    if (r?.retry === false || n > delays.length) return { ok: false, attempts: n, last };
    onRetry(n, delays[n - 1], r);
    sleep(delays[n - 1]);
  }
  return { ok: false, attempts: delays.length + 1, last };
}

/** The async form: fn(n) resolves to the value or throws; an error with retry === false stops at once. */
export async function retryAsync(fn, { delays = RETRY_DELAYS_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onRetry = () => {} } = {}) {
  for (let n = 1; ; n++) {
    try {
      return await fn(n);
    } catch (e) {
      if (e?.retry === false || n > delays.length) throw e;
      onRetry(n, delays[n - 1], e);
      await sleep(delays[n - 1]);
    }
  }
}

/** A short reason for a failed fetch: the system code when there is one (ENOTFOUND), else the message. */
export function networkReason(e) {
  return String(e?.cause?.code || e?.code || e?.cause?.message || e?.message || e || 'unknown error');
}

/** HTTP statuses worth another try: the server or a proxy was briefly unwell. */
export const retryableStatus = (status) => status === 408 || status === 429 || status >= 500;

export function hostOf(url) {
  try { return new URL(url).host; } catch { return String(url); }
}

const PROXY_VARS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'];
export const proxyConfigured = (env) => PROXY_VARS.some((k) => String(env[k] || '').trim() !== '');

/**
 * What a child that downloads with Node's own fetch needs behind a proxy. npm honours HTTPS_PROXY, HTTP_PROXY and
 * NO_PROXY by itself; Node's fetch does so only with NODE_USE_ENV_PROXY=1 (Node 22.21 or later, and 24).
 */
export function proxyEnv(env) {
  return proxyConfigured(env) ? { NODE_USE_ENV_PROXY: '1' } : {};
}

export function downloadFailedMessage(what, url, reason, env = {}) {
  const base = `could not download ${what} from ${hostOf(url)}${reason ? ` (${reason})` : ''}; check your connection and run npm run setup again`;
  if (!proxyConfigured(env)) return base;
  return `${base}. A proxy is set (HTTPS_PROXY or HTTP_PROXY; NO_PROXY lists what skips it): Node.js uses it from 22.21 on, `
    + 'when setup runs the download; a proxy that inspects TLS also needs its CA certificate in NODE_EXTRA_CA_CERTS. '
    + 'Without access, place the pinned rg and fd in .neleus-runtime/agent/bin yourself (INSTALL.md, "Behind a proxy")';
}

/** The desktop program's download failed: the host it needs, and behind a proxy what the download honours. */
export function desktopDownloadFailedMessage(env = {}) {
  const base = 'could not download the desktop program (Electron) from github.com; check your connection and run npm run setup again';
  if (!proxyConfigured(env)) return base;
  return `${base}. A proxy is set (HTTPS_PROXY or HTTP_PROXY; NO_PROXY lists what skips it): Node.js uses it from 22.21 on, `
    + 'when setup runs the download; a proxy that inspects TLS also needs its CA certificate in NODE_EXTRA_CA_CERTS. '
    + 'The proxy must allow github.com and the hosts its downloads come from (INSTALL.md, "Behind a proxy")';
}

export function installFailedMessage(what, tool, tries) {
  return `could not install ${what} with ${tool} after ${tries} tries. This is usually the network (the package registry `
    + 'could not be reached); check your connection and run npm run setup again';
}

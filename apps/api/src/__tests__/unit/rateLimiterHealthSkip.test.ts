/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The general and API-key rate limiters are mounted under /api and are meant to leave the health check alone. Mounted
 * the way the server mounts them, a health request is not counted (it carries no rate-limit headers) and any other
 * request is. Real express on a loopback port; no database.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { apiLimiter, apiKeyLimiter, callerKey, rememberApiKey, forgetApiKey, rememberedKeyCount, REMEMBER_KEY_MS } from '../../middleware/rateLimiter';
import { generateAccessToken } from '../../utils/jwt';

let server: http.Server;
let base = '';

beforeAll(async () => {
  const app = express();
  app.use('/api', apiLimiter);
  app.use('/api', apiKeyLimiter);
  app.use((_req, res) => { res.json({ ok: true }); });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.close(); });

describe('the rate limiters count per caller, not per address', () => {
  process.env.JWT_SECRET ||= 'unit-test-secret-unit-test-secret-0123456789';
  const bearer = (userId: string) => `Bearer ${generateAccessToken({ userId, email: `${userId}@example.test`, role: 'VIEWER', isPlatformStaff: false, groupId: 'g1' } as any)}`;
  const req = (headers: Record<string, string>) => ({ headers, ip: '127.0.0.1' }) as any;

  it('a signed-in member is counted by user id; a forged or missing token is counted by address', () => {
    expect(callerKey(req({ authorization: bearer('u1') }))).toBe('user:u1');
    expect(callerKey(req({ authorization: bearer('u2') }))).toBe('user:u2');
    const forged = bearer('u1').slice(0, -3) + 'AAA';
    expect(callerKey(req({ authorization: forged }))).toBe('ip:127.0.0.1');
    expect(callerKey(req({}))).toBe('ip:127.0.0.1');
  });

  it('a machine key is counted by key id once the API has accepted it, and by address before that', () => {
    expect(callerKey(req({ 'x-api-key': 'omni_unit_key_one' }))).toBe('ip:127.0.0.1');
    rememberApiKey('omni_unit_key_one', 'key-1');
    expect(callerKey(req({ 'x-api-key': 'omni_unit_key_one' }))).toBe('key:key-1');
    expect(callerKey(req({ authorization: 'ApiKey omni_unit_key_one' }))).toBe('key:key-1');
    expect(callerKey(req({ 'x-api-key': 'omni_unit_key_two' }))).toBe('ip:127.0.0.1');
    // a brain call carries the machine key and the member's token: it is the key's traffic, not the member's
    expect(callerKey(req({ 'x-api-key': 'omni_unit_key_one', authorization: bearer('u1') }))).toBe('key:key-1');
  });

  it('one member using up the per-caller limit does not refuse another member or a machine key', async () => {
    const hit = (headers: Record<string, string>) => fetch(`${base}/api/nodes`, { headers });
    const a = { authorization: bearer('member-a') };
    let last = 200;
    for (let i = 0; i < 61; i++) last = (await hit(a)).status;
    expect(last).toBe(429);
    expect((await hit({ authorization: bearer('member-b') })).status).toBe(200);
    rememberApiKey('omni_unit_key_three', 'key-3');
    expect((await hit({ 'x-api-key': 'omni_unit_key_three', ...a })).status).toBe(200);
  });

  it('a key is forgotten when it is refused or no longer used, and the memory is pruned', () => {
    const t0 = Date.now() + 24 * 60 * 60 * 1000; // a clock of its own, after every real acceptance in this file
    const key = (n: number) => ({ 'x-api-key': `omni_unit_prune_${n}` });
    rememberApiKey('omni_unit_prune_0', 'prune-0', t0);
    expect(callerKey(req(key(0)), t0 + 1000)).toBe('key:prune-0');
    // REFUSAL: the middleware refused the key (revoked or expired): it is counted by address again at once.
    forgetApiKey('omni_unit_prune_0');
    expect(callerKey(req(key(0)), t0 + 1000)).toBe('ip:127.0.0.1');
    // A key that was not accepted again within the interval has no bucket of its own any more ...
    rememberApiKey('omni_unit_prune_1', 'prune-1', t0);
    expect(callerKey(req(key(1)), t0 + REMEMBER_KEY_MS - 1)).toBe('key:prune-1');
    expect(callerKey(req(key(1)), t0 + REMEMBER_KEY_MS)).toBe('ip:127.0.0.1');
    // ... and one that is accepted again keeps it.
    rememberApiKey('omni_unit_prune_1', 'prune-1', t0 + REMEMBER_KEY_MS);
    expect(callerKey(req(key(1)), t0 + REMEMBER_KEY_MS + 1)).toBe('key:prune-1');
    // The memory does not grow with keys that are gone: many keys, then one acceptance much later.
    const before = rememberedKeyCount();
    const t1 = t0 + 10 * REMEMBER_KEY_MS;
    for (let i = 100; i < 600; i++) rememberApiKey(`omni_unit_prune_${i}`, `prune-${i}`, t1);
    expect(rememberedKeyCount()).toBeGreaterThanOrEqual(500);
    rememberApiKey('omni_unit_prune_last', 'prune-last', t1 + 3 * REMEMBER_KEY_MS);
    expect(rememberedKeyCount()).toBeLessThanOrEqual(before + 1);
    forgetApiKey('omni_unit_prune_last');
  });

  it('the refusal of the per-caller limiter reads true for a member and for a key', async () => {
    const who = { authorization: bearer('member-text') };
    let res = await fetch(`${base}/api/nodes`, { headers: who });
    for (let i = 0; i < 61 && res.status !== 429; i++) res = await fetch(`${base}/api/nodes`, { headers: who });
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('Too many requests: the limit is 60 a minute for each signed-in member and each API key. Try again in a minute.');
    expect(fs.readFileSync(path.join(__dirname, '../../middleware/apiKeyMiddleware.ts'), 'utf8')).toMatch(/if \(!result\) \{\s+forgetApiKey\(apiKey\);/);
  });

  it('the key middleware registers an accepted key, and the sign-in limiter still counts by address', () => {
    const read = (p: string) => fs.readFileSync(path.join(__dirname, '../../middleware', p), 'utf8');
    expect(read('apiKeyMiddleware.ts')).toMatch(/rememberApiKey\(apiKey, result\.id\);\s+\/\/ Set up the request with API key info/);
    const login = read('rateLimiter.ts').match(/export const loginLimiter = rateLimit\(\{[\s\S]*?\}\);/)?.[0] ?? '';
    expect(login).toMatch(/skipSuccessfulRequests: true/);
    expect(login).not.toMatch(/keyGenerator/);
  });
});

describe('the rate limiters skip the health check', () => {
  it('the server mounts both limiters under /api and serves health at /api/health', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../server.ts'), 'utf8');
    expect(src).toMatch(/app\.use\('\/api', apiLimiter\);/);
    expect(src).toMatch(/app\.use\('\/api', apiKeyLimiter\);/);
    expect(src).toMatch(/app\.get\('\/api\/health'/);
  });

  it('a health request is counted by neither limiter', async () => {
    expect((await fetch(`${base}/api/health`)).headers.get('ratelimit-limit')).toBeNull();
  });

  it('CONTROL: any other request is counted', async () => {
    expect((await fetch(`${base}/api/nodes`)).headers.get('ratelimit-limit')).not.toBeNull();
  });
});

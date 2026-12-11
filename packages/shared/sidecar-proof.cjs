/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The API (:3001) proves it is THIS installation's API before the desktop sends it a password, a session token
// or anything else. "Something answers 200 on /api/health" is not an identity: another local account can bind
// the port while the API is down and collect every credential the desktop sends.
//
// The contract: the API holds a per-boot secret (handed to it at spawn as NELEUS_SIDECAR_SECRET by the desktop
// that starts it, or minted at boot) and writes it to var/sidecar-proof-<port>, a file only the operating user
// can read. A client sends a fresh random challenge in a header on GET /api/health; the API answers with
// HMAC-SHA256(secret, challenge) in a response header. A listener that never held the secret cannot answer, and
// a recorded answer is useless against the next challenge.
//
// CJS on purpose: the desktop main process is CJS, and the API (TypeScript, CJS output) requires it from the
// installation root, like the other shared contracts.
// Connector import: unbundled, through sidecar-gate.mjs; CommonJS on purpose (packages/shared/README.md).
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { hardenSecretFile } = require('./harden-secret-file.cjs');

const CHALLENGE_HEADER = 'x-neleus-sidecar-challenge';
const PROOF_HEADER = 'x-neleus-sidecar-proof';
const SECRET_ENV = 'NELEUS_SIDECAR_SECRET';

const sidecarSecretPath = (root, port) => path.join(root, 'var', `sidecar-proof-${port}`);

function mintSidecarSecret(env = process.env) {
  const given = String(env[SECRET_ENV] || '').trim();
  return given || crypto.randomBytes(32).toString('hex');
}

// Written only after the API owns the port, so a duplicate boot that loses the bind cannot replace the live
// API's file on its way down. hardenSecretFile restricts the file to the operating user on both platforms.
function writeSidecarSecret(root, port, secret) {
  fs.mkdirSync(path.join(root, 'var'), { recursive: true });
  const p = sidecarSecretPath(root, port);
  fs.writeFileSync(p, secret, { mode: 0o600 });
  hardenSecretFile(p);
}

function readSidecarSecret(root, port) {
  try { return fs.readFileSync(sidecarSecretPath(root, port), 'utf8').trim() || null; } catch { return null; }
}

const proofFor = (secret, challenge) =>
  crypto.createHmac('sha256', String(secret)).update(`neleus-sidecar-proof-v1:${challenge}`).digest('hex');

// The API side: the proof header for a request's challenge, or nothing when the challenge is absent or malformed.
function proofHeaderFor(secret, challenge) {
  const c = String(challenge || '');
  if (!secret || !/^[0-9a-f]{32,128}$/.test(c)) return null;
  return proofFor(secret, c);
}

function equalHex(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

// The client side: { ok: true } when the listener on host:port answers this challenge with the right proof.
function proveSidecar({ host = '127.0.0.1', port, secret, timeoutMs = 1500 }) {
  if (!secret) return Promise.resolve({ ok: false, reason: 'no API secret to check against (the API writes var/sidecar-proof-<port> at boot)' });
  const challenge = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: '/api/health', headers: { [CHALLENGE_HEADER]: challenge } }, (res) => {
      res.resume();
      const proof = res.headers[PROOF_HEADER];
      if (res.statusCode === 200 && equalHex(proof, proofFor(secret, challenge))) resolve({ ok: true });
      else resolve({ ok: false, reason: proof ? 'the listener answered with a wrong proof' : 'the listener did not prove it holds the API secret' });
    });
    req.on('error', (e) => resolve({ ok: false, reason: `unreachable: ${e.message}` }));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ ok: false, reason: 'timeout' }); });
  });
}

module.exports = {
  CHALLENGE_HEADER,
  PROOF_HEADER,
  SECRET_ENV,
  sidecarSecretPath,
  mintSidecarSecret,
  writeSidecarSecret,
  readSidecarSecret,
  proofHeaderFor,
  proveSidecar,
};

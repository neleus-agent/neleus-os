/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Brain loopback authentication — the ONE contract for who may speak to the brain's :4180 API
// "It's loopback" is not an identity: without this, any local process — and, for the mutating
// POSTs, any drive-by browser page — could start turns, approve permission cards, arm
// auto-approve and read full chat history. The control: the brain mints a per-boot secret and writes
// it to a file only the operating user can read; every legitimate client (Electron main, tools,
// eval) reads THAT file and sends it back as a header. A browser page cannot read local files and a
// custom header forces a CORS preflight the brain never grants, so both real attack vectors close.
//
// CJS on purpose: apps/desktop/main/main.cjs is CJS and cannot import an .mjs; Node's ESM loader
// imports these named exports from CJS fine, so every caller shares this single file. Root is a
// parameter (never computed here) because CJS cannot use @neleus/repo-root — callers already hold
// their canonical ROOT.
// Connector import: unbundled, through proveBrain (delegate); node builtins and harden-secret-file.cjs only
// (packages/shared/README.md).
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { hardenSecretFile } = require('./harden-secret-file.cjs');

const LOOPBACK_HEADER = 'x-neleus-loopback-token';
// The member a call is made for, as the desktop states it from its own session store: the signed-in user's id, and
// '1' when the API reports that user an administrator. The brain binds chats, approvals and build mode to the id.
// A caller that sends neither is the machine lane (a tool holding the token file), which no member's chat answers to.
const MEMBER_HEADER = 'x-neleus-member-id';
const MEMBER_ADMIN_HEADER = 'x-neleus-member-admin';

// var/ is gitignored runtime state; per-PORT so a probe brain (:4193) and the live brain (:4180)
// never fight over one file.
const loopbackTokenPath = (root, port) => path.join(root, 'var', `brain-loopback-token-${port}`);

// NELEUS_LOOPBACK_TOKEN lets a harness pin a known token across a spawn boundary (worktree probes,
// CI); otherwise per-boot random. The brain calls this at boot and writes the file only AFTER it
// owns the port (server.listen callback) — writing earlier would let a duplicate boot that dies on
// EADDRINUSE clobber the LIVE brain's token file on its way down.
function mintLoopbackToken(env = process.env) {
  const pinned = String(env.NELEUS_LOOPBACK_TOKEN || '').trim();
  return pinned || crypto.randomBytes(24).toString('hex');
}

// This file IS the brain's :4180 credential: anything that
// can read it can start turns, approve permission cards, arm auto-approve and read full chat history.
// The `mode: 0o600` below does NOTHING on Windows (NTFS accepts and discards POSIX mode
// bits), so without hardening the token's protection would be whatever `var/`'s inherited ACL
// happens to grant, in the file the whole loopback control rests on. hardenSecretFile is
// best-effort and never throws, so a boot cannot fail on it; its effect is asserted separately.
function writeLoopbackToken(root, port, token) {
  fs.mkdirSync(path.join(root, 'var'), { recursive: true });
  const p = loopbackTokenPath(root, port);
  fs.writeFileSync(p, token, { mode: 0o600 });
  hardenSecretFile(p);
}

// Read fresh on every request rather than cached: a brain restart mints a new token, and a stale
// cache would strand every client on 401 until its own restart.
function readLoopbackToken(root, port, env = process.env) {
  const pinned = String(env.NELEUS_LOOPBACK_TOKEN || '').trim();
  if (pinned) return pinned;
  try { return fs.readFileSync(loopbackTokenPath(root, port), 'utf8').trim() || null; } catch { return null; }
}

function loopbackHeaders(root, port) {
  const token = readLoopbackToken(root, port);
  return token ? { [LOOPBACK_HEADER]: token } : {};
}

// Constant-time compare (`!==` leaks length/prefix timing). Empty never matches.
function tokenEquals(given, actual) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(String(actual ?? ''));
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- the brain proves who it is BEFORE a client sends it anything ----
// Sending the loopback token is itself the leak when the listener is not the brain: whoever holds the port
// (another local account, an orphaned process) collects the token, the user's session token and the prompt.
// So a client that holds a brain secret first sends a fresh random challenge on GET /api/health and the
// brain answers with HMAC-SHA256(secret, purpose + challenge) in a response header. A listener that never
// held the secret cannot answer, and a recorded answer is useless against the next challenge. Two purposes,
// two keys: `loopback` (the per-boot loopback token, held by the desktop that spawned the brain) and `gate`
// (the per-brain gate token, held by the runtime gateway the brain spawned). The secret never crosses the wire.
const BRAIN_CHALLENGE_HEADER = 'x-neleus-brain-challenge';
const BRAIN_PROOF_HEADER = 'x-neleus-brain-proof';
const BRAIN_GATE_PROOF_HEADER = 'x-neleus-brain-gate-proof';
const PROOF_PURPOSES = { loopback: BRAIN_PROOF_HEADER, gate: BRAIN_GATE_PROOF_HEADER };

const brainProofFor = (secret, purpose, challenge) =>
  crypto.createHmac('sha256', String(secret)).update(`neleus-brain-proof-v1:${purpose}:${challenge}`).digest('hex');

const wellFormedChallenge = (c) => /^[0-9a-f]{32,128}$/.test(String(c || ''));

// The brain side: the proof headers for a request's challenge, one per secret it holds; nothing for a missing
// or malformed challenge. `secrets` = { loopback, gate }; an absent secret yields no header for its purpose.
function brainProofHeaders(secrets, challenge) {
  if (!wellFormedChallenge(challenge)) return {};
  const out = {};
  for (const [purpose, header] of Object.entries(PROOF_PURPOSES)) {
    const s = secrets && secrets[purpose];
    if (s) out[header] = brainProofFor(s, purpose, String(challenge));
  }
  return out;
}

// The client side: { ok: true } only when the listener on host:port answers a fresh challenge with the proof
// for `secret` under `purpose`. Sends no credential of any kind: the request carries the challenge alone.
function proveBrain({ host = '127.0.0.1', port, secret, purpose = 'loopback', timeoutMs = 1500 }) {
  const header = PROOF_PURPOSES[purpose];
  if (!header) return Promise.resolve({ ok: false, reason: `unknown proof purpose ${purpose}` });
  if (!secret) return Promise.resolve({ ok: false, reason: 'no brain secret to check against' });
  const challenge = crypto.randomBytes(16).toString('hex');
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: '/api/health', headers: { [BRAIN_CHALLENGE_HEADER]: challenge } }, (res) => {
      res.resume();
      const proof = res.headers[header];
      if (res.statusCode === 200 && tokenEquals(proof, brainProofFor(secret, purpose, challenge))) resolve({ ok: true });
      else resolve({ ok: false, reason: proof ? 'the listener answered with a wrong proof' : 'the listener did not prove it holds the brain secret' });
    });
    req.on('error', (e) => resolve({ ok: false, reason: `unreachable: ${e.message}`, code: e.code }));
    req.setTimeout(timeoutMs, () => { req.destroy(); resolve({ ok: false, reason: 'timeout' }); });
  });
}

// ---- the Host a request names must be the brain's own loopback address ----
// DNS rebinding: a web page re-points its own name at 127.0.0.1 and then reads the brain's open routes as
// same-origin, because the browser still believes it talks to the page's site. The one thing the page cannot change
// is the Host header, which carries its own name. So the brain answers only a Host that is a loopback spelling
// (127.0.0.1, localhost, [::1]) with no port or with the brain's own port; every legitimate client connects that way.
function loopbackHostAllowed(host, port) {
  const h = String(host ?? '').trim().toLowerCase();
  if (!h) return false;
  const m = h.match(/^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/);
  if (!m || !['127.0.0.1', 'localhost', '[::1]'].includes(m[1])) return false;
  return m[2] === undefined || Number(m[2]) === Number(port);
}

module.exports = {
  LOOPBACK_HEADER,
  MEMBER_HEADER,
  MEMBER_ADMIN_HEADER,
  loopbackTokenPath,
  mintLoopbackToken,
  writeLoopbackToken,
  readLoopbackToken,
  loopbackHeaders,
  tokenEquals,
  BRAIN_CHALLENGE_HEADER,
  BRAIN_PROOF_HEADER,
  BRAIN_GATE_PROOF_HEADER,
  brainProofHeaders,
  proveBrain,
  loopbackHostAllowed,
};

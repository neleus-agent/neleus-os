/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The desktop's one way to the brain port, and the decisions that sit in front of it.
//
// Port possession is not identity. Whoever listens on the brain port when the desktop sends would collect the
// loopback token, the signed-in user's session token and the prompt. So nothing is sent to the port unless:
//   - the app runs a brain of its own (it spawned the child and still holds it) and no block reason is set, and
//   - the listener has answered a fresh challenge with the proof for the secret the app handed THAT child
//     (packages/shared/brain-loopback.cjs proveBrain).
// A passed proof is kept for the child it was made against, so a turn costs no extra round trip; a new child, a
// connection error or a failed health probe drops it and the next request proves again. A failure is never kept.
//
// Plain Node with the prover injected, so a plain Node test drives it without Electron.
const http = require('node:http');

const NOTHING_SENT = '(nothing was sent)';
const NOT_LISTENING = 'The brain is still starting; sending when it is ready.';

// ownBrain(): { child, secret } for the brain this app spawned and still holds, else null.
// blockReason(): why the app holds no usable brain, else null.
// prove({ host, port, secret }): -> { ok, reason, code? } (code = the connection error, e.g. ECONNREFUSED).
function createBrainGuard({ host = '127.0.0.1', port, ownBrain, blockReason, prove, loopbackHeader }) {
  let provenChild = null;

  async function ensure() {
    const why = blockReason ? blockReason() : null;
    if (why) return { ok: false, reason: `${why} ${NOTHING_SENT}` };
    const own = ownBrain();
    if (!own || !own.child || !own.secret) return { ok: false, reason: `the app runs no brain of its own; use Restart brain ${NOTHING_SENT}` };
    if (provenChild === own.child) return { ok: true, secret: own.secret };
    let r;
    try { r = await prove({ host, port, secret: own.secret }); } catch (e) { r = { ok: false, reason: e && e.message }; }
    // Nothing listening yet (the child is spawned but has not bound the port): not an impostor, so its own
    // wording and its code, which lets the caller wait for health and send once the brain is up.
    if (r && !r.ok && r.code === 'ECONNREFUSED') return { ok: false, code: 'ECONNREFUSED', reason: NOT_LISTENING };
    if (!r || !r.ok) return { ok: false, reason: `the listener on :${port} did not prove it is this app's brain: ${(r && r.reason) || 'no proof'} ${NOTHING_SENT}` };
    const now = ownBrain();
    if (!now || now.child !== own.child) return { ok: false, reason: `the brain changed while it was being checked ${NOTHING_SENT}` };
    provenChild = own.child;
    return { ok: true, secret: own.secret };
  }

  function invalidate() { provenChild = null; }

  // A fresh proof regardless of the cache: the liveness answer the UI shows. Success refreshes the cache;
  // failure drops it.
  async function probe() {
    invalidate();
    return (await ensure()).ok;
  }

  // The only request path to the brain port. The proof comes first; the loopback header and the body are
  // attached only after it. Resolves { ok: true, req } or { ok: false, reason, code? } (and then no request exists); code ECONNREFUSED
  // means nothing listens yet. `headers` = the member the call is made for (never able to replace the three below).
  async function request({ method, path, body = null, headers: extra = null, onResponse, onError }) {
    const g = await ensure();
    if (!g.ok) return { ok: false, reason: g.reason, ...(g.code ? { code: g.code } : {}) };
    const data = body == null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
    const headers = { ...(extra || {}), 'content-type': 'application/json', [loopbackHeader]: g.secret, ...(data ? { 'content-length': Buffer.byteLength(data) } : {}) };
    const req = http.request({ host, port, path, method, headers }, onResponse);
    req.on('error', (e) => { invalidate(); if (onError) onError(e); });
    if (data) req.write(data);
    req.end();
    return { ok: true, req };
  }

  return { ensure, invalidate, probe, request };
}

// A chat turn runs as the signed-in user and only then: no session, no turn.
function askRefusal(session) {
  if (session && typeof session.token === 'string' && session.token) return null;
  return 'Sign in to Neleus first: a chat turn needs a signed-in session. This message was not sent.';
}

// The model configuration decides where every turn, the stored provider key and EU-only go, for every user of
// this installation. Only an administrator or the owner of the installation's machine key may change it.
// `me` = the signed-in user as the API reports it; `keyOwnerId` = the machine key owner's user id, or null when
// it could not be established (then only an administrator passes).
function configWriteRefusal({ me, keyOwnerId } = {}) {
  if (!me || !me.id) return 'Sign in as an administrator to change the model settings.';
  if (me.role === 'ADMIN') return null;
  if (keyOwnerId && me.id === keyOwnerId) return null;
  return `Only an administrator or the owner of this installation's key can change the model settings. You are signed in as ${me.role || 'a member'}.`;
}

// The built-in terminal and the file view act with the rights of the operating-system user that runs the app, on
// the installation's own folder. Only an administrator may use them: the same signed-in role, read from the API, that
// the model settings check. `me` as for configWriteRefusal; no user, no id or any other role is refused.
const ADMIN_ONLY = {
  terminal: 'The terminal is available to administrators.',
  files: 'The file view is available to administrators.',
  autonomy: 'Changing what agents may do is available to administrators.',
  restart: 'Restarting the brain is available to administrators.',
};
function adminOnlyRefusal({ me } = {}, surface = 'terminal') {
  if (me && me.id && me.role === 'ADMIN') return null;
  return ADMIN_ONLY[surface] || ADMIN_ONLY.terminal;
}

module.exports = { createBrainGuard, askRefusal, configWriteRefusal, adminOnlyRefusal, NOT_LISTENING };

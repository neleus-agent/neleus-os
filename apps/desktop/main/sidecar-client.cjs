/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus desktop ↔ GRC sidecar (:3001) — auth + authenticated requests.
// Per-user JWT session. Email+password → access(1h)+refresh(7d);
// silent refresh on 401; logout. Tokens live in the injected `vault` (main wires an
// Electron safeStorage-backed vault so secrets are OS-encrypted at rest, never on disk
// in plaintext, and the password itself is never stored). SSO/OIDC can layer on later
// via the sidecar's existing /oauth/login — same JWT machinery, no re-architecture.
//
// Self-contained (only node:http) and vault-injected so it is testable without Electron.
const http = require('node:http');

function createSidecarClient({ host = '127.0.0.1', port = 3001, vault, prove = null, proofTtlMs = 10000 } = {}) {
  // state = { accessToken, refreshToken, user } | null
  let state = (vault && vault.load && vault.load()) || null;

  // Nothing leaves for the listener on host:port (no password, no token, no request at all) until it has
  // proved it is this installation's API (`prove` -> { ok, reason }; packages/shared/sidecar-proof.cjs). A
  // passed proof is reused for proofTtlMs; a failed one is never cached. No `prove` = no check (tests only).
  let provenAt = 0;
  async function proven() {
    if (!prove) return null;
    if (Date.now() - provenAt < proofTtlMs) return null;
    let r; try { r = await prove(); } catch (e) { r = { ok: false, reason: e && e.message }; }
    if (r && r.ok) { provenAt = Date.now(); return null; }
    return 'sidecar not verified: ' + ((r && r.reason) || 'no proof') + ' (nothing was sent)';
  }

  function persist() {
    try {
      if (!vault) return;
      if (state) vault.save && vault.save(state);
      else vault.clear && vault.clear();
    } catch { /* persistence is best-effort; session still works in-memory */ }
  }

  // The desktop shell names itself on every call. An authority act's audit row
  // records the user-agent, and the detection flags a human-only act that did NOT come from the shell,
  // e.g. a script holding the owner's Bearer token. A label, not a credential: it can be copied, which is
  // why the real fix is a step-up factor the agent cannot hold.
  const SHELL_UA = 'NeleusDesktop';

  async function httpJson(method, apiPath, body, bearer) {
    const refused = await proven();
    if (refused) return { status: 0, json: null, error: refused };
    return new Promise((resolve) => {
      const data = body ? JSON.stringify(body) : null;
      const req = http.request(
        {
          host,
          port,
          path: apiPath,
          method,
          headers: {
            'content-type': 'application/json',
            'user-agent': SHELL_UA,
            ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
            ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
          },
        },
        (res) => {
          let buf = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (buf += c));
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(buf || '{}'); } catch { /* non-JSON body */ }
            resolve({ status: res.statusCode || 0, json });
          });
        },
      );
      req.on('error', (e) => resolve({ status: 0, json: null, error: 'sidecar unreachable: ' + e.message }));
      req.setTimeout(15000, () => { req.destroy(); resolve({ status: 0, json: null, error: 'sidecar timeout' }); });
      if (data) req.write(data);
      req.end();
    });
  }

  async function login(email, password) {
    const r = await httpJson('POST', '/api/auth/login', { email, password });
    const d = r.json && r.json.data;
    if (r.status === 200 && r.json && r.json.success && d && d.tokens && d.tokens.accessToken) {
      state = { accessToken: d.tokens.accessToken, refreshToken: d.tokens.refreshToken, user: d.user };
      persist();
      return { ok: true, user: d.user };
    }
    // The STATUS travels with the failure. Without it the renderer cannot tell a rejected credential
    // (401) from a rate-limited one (429, loginLimiter = 5 per 15 min), and it showed "Email or
    // password is incorrect" for both — sending an operator whose password is perfectly correct off
    // to reset it. The status is not an enumeration risk: the limiter keys on IP, not on the account.
    return { ok: false, status: r.status, error: (r.json && r.json.error) || r.error || 'Login failed' };
  }

  // ---- Passkeys ----
  // `ceremony(kind, options)` runs the browser half (main's passkey-ceremony window) and resolves
  // { ok, response } | { ok:false, cancelled?, error }. Kept injectable so this stays Electron-free.

  async function passkeyLogin(ceremony) {
    const o = await httpJson('POST', '/api/auth/passkey/login/options', {});
    const od = o.json && o.json.data;
    if (o.status !== 200 || !od || !od.challengeId) {
      return { ok: false, status: o.status, error: (o.json && o.json.error) || o.error || 'Passkey sign-in unavailable' };
    }
    const c = await ceremony('get', od.options);
    if (!c.ok) return { ok: false, cancelled: !!c.cancelled, error: c.error };
    const r = await httpJson('POST', '/api/auth/passkey/login/verify', { challengeId: od.challengeId, response: c.response });
    const d = r.json && r.json.data;
    if (r.status === 200 && r.json && r.json.success && d && d.tokens && d.tokens.accessToken) {
      state = { accessToken: d.tokens.accessToken, refreshToken: d.tokens.refreshToken, user: d.user };
      persist();
      return { ok: true, user: d.user, credentialId: c.response.id };
    }
    // `rejected` = the server refused THIS credential (revoked, unknown, counter regression): the
    // device's quick sign-in no longer works and the caller should forget it. Not so for 0 / 429 / 5xx.
    return { ok: false, status: r.status, rejected: r.status === 401, error: (r.json && r.json.error) || r.error || 'Passkey sign-in failed' };
  }

  async function passkeyRegister(currentPassword, ceremony, label) {
    const o = await apiRequest('POST', '/api/auth/passkey/register/options', { currentPassword });
    const od = o.json && o.json.data;
    if (o.status !== 200 || !od || !od.challengeId) {
      return { ok: false, status: o.status, error: (o.json && o.json.error) || o.error || 'Passkey set-up failed' };
    }
    const c = await ceremony('create', od.options);
    if (!c.ok) return { ok: false, cancelled: !!c.cancelled, error: c.error };
    const r = await apiRequest('POST', '/api/auth/passkey/register/verify', { challengeId: od.challengeId, response: c.response, label });
    const d = r.json && r.json.data;
    if ((r.status === 200 || r.status === 201) && d && d.passkey) return { ok: true, passkey: d.passkey, credentialId: c.response.id };
    return { ok: false, status: r.status, error: (r.json && r.json.error) || r.error || 'Passkey set-up failed' };
  }

  async function passkeyList() {
    const r = await apiRequest('GET', '/api/auth/passkeys');
    const d = r.json && r.json.data;
    if (r.status === 200 && d) return { ok: true, passkeys: d.passkeys || [] };
    return { ok: false, status: r.status, error: (r.json && r.json.error) || r.error || 'Could not list passkeys' };
  }

  // The sidecar signs out every session on revoke, so the local session ends too.
  async function passkeyRevoke(id) {
    const r = await apiRequest('DELETE', `/api/auth/passkeys/${encodeURIComponent(String(id))}`);
    if (r.status !== 200) return { ok: false, status: r.status, error: (r.json && r.json.error) || r.error || 'Could not remove passkey' };
    state = null;
    persist();
    return { ok: true };
  }

  // Change the signed-in member's password (current password + new one). The API then retires every refresh
  // token and every passkey of the account, so the local session ends too: the member signs in again with the
  // new password. A refusal (wrong current password, a weak new one, too many attempts) leaves the session as it is.
  async function changePassword(currentPassword, newPassword) {
    const r = await apiRequest('POST', '/api/auth/change-password', { currentPassword, newPassword });
    if (r.status !== 200) {
      const detail = r.json && r.json.meta && Array.isArray(r.json.meta.errors) ? r.json.meta.errors.join('; ') : '';
      return { ok: false, status: r.status, error: detail || (r.json && r.json.error) || r.error || 'The password was not changed' };
    }
    state = null;
    persist();
    return { ok: true };
  }

  async function refresh() {
    if (!state || !state.refreshToken) return { ok: false, error: 'not logged in' };
    const r = await httpJson('POST', '/api/auth/refresh', { refreshToken: state.refreshToken });
    const t = r.json && r.json.data && r.json.data.tokens;
    if (r.status === 200 && r.json && r.json.success && t && t.accessToken) {
      // /refresh rotates the refresh token — keep the new pair.
      state = { ...state, accessToken: t.accessToken, refreshToken: t.refreshToken };
      persist();
      return { ok: true };
    }
    // Only a DEFINITIVE rejection from the sidecar (the refresh token is invalid/expired) kills the
    // session. A transport failure (status 0 — unreachable/timeout) or a server error (5xx) must NOT
    // clear the stored token: launching before the sidecar is up would otherwise log the user out and
    // delete their safeStorage token file. Keep the session and signal a transient failure
    // so callers can proceed on the stored token and let per-request 401-refresh recover later.
    const rejected = r.status === 401 || r.status === 403;
    if (rejected) {
      state = null;
      persist();
      return { ok: false, error: (r.json && r.json.error) || 'session expired' };
    }
    return { ok: false, transient: true, error: r.error || (r.json && r.json.error) || 'sidecar unavailable' };
  }

  async function logout() {
    const rt = state && state.refreshToken;
    state = null;
    persist();
    if (rt) { try { await httpJson('POST', '/api/auth/logout', { refreshToken: rt }); } catch { /* best-effort */ } }
    return { ok: true };
  }

  function status() {
    return { loggedIn: !!(state && state.accessToken), user: (state && state.user) || null };
  }

  // the session as forwardable context for the brain: every chat turn carries
  // { token, groupId } so the brain's vault tools act AS the logged-in user in the LOGGED-IN tenant
  // (the sidecar verifies the token server-side; the brain never treats these fields as authority).
  function session() {
    if (!state || !state.accessToken) return null;
    return { token: state.accessToken, groupId: (state.user && state.user.groupId) || null, email: (state.user && state.user.email) || null };
  }

  // Authenticated call to the sidecar. Attaches the Bearer access token; on a 401 it
  // refreshes once and retries — the channel the desktop uses for ops + vault data.
  async function apiRequest(method, apiPath, body) {
    if (!state || !state.accessToken) return { status: 401, json: null, error: 'not logged in' };
    let r = await httpJson(method, apiPath, body, state.accessToken);
    if (r.status === 401) {
      const ref = await refresh();
      if (!ref.ok) return { status: 401, json: null, error: 'session expired' };
      r = await httpJson(method, apiPath, body, state.accessToken);
    }
    return r;
  }

  // Binary GET (e.g. verify-on-read attachment download). Uses global fetch (Node 18+ / Electron main).
  // Same one-shot 401→refresh→retry as apiRequest. Returns the raw bytes as a Node Buffer.
  async function apiDownloadBinary(apiPath) {
    if (!state || !state.accessToken) return { status: 401, buffer: null, error: 'not logged in' };
    const doFetch = () => fetch(`http://${host}:${port}${apiPath}`, {
      method: 'GET',
      headers: { authorization: 'Bearer ' + state.accessToken, 'user-agent': SHELL_UA },
    });
    const refused = await proven();
    if (refused) return { status: 0, buffer: null, error: refused };
    try {
      let res = await doFetch();
      if (res.status === 401) {
        const ref = await refresh();
        if (!ref.ok) return { status: 401, buffer: null, error: 'session expired' };
        res = await doFetch();
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      return { status: res.status, buffer, contentType: res.headers.get('content-type') || '' };
    } catch (e) {
      return { status: 0, buffer: null, error: 'sidecar unreachable: ' + (e && e.message) };
    }
  }

  // Multipart POST (e.g. upload a derived-render PDF). Builds FormData with a Blob file + string fields.
  // Do NOT set content-type manually — fetch sets the multipart boundary. Same 401→refresh→retry pattern.
  async function apiUploadMultipart(apiPath, { fileBuffer, fileName, contentType, fields } = {}) {
    if (!state || !state.accessToken) return { status: 401, json: null, error: 'not logged in' };
    const build = () => {
      const fd = new FormData();
      fd.append('file', new Blob([fileBuffer], { type: contentType || 'application/octet-stream' }), fileName || 'file');
      for (const [k, v] of Object.entries(fields || {})) fd.append(k, String(v));
      return fd;
    };
    const doFetch = () => fetch(`http://${host}:${port}${apiPath}`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + state.accessToken, 'user-agent': SHELL_UA },
      body: build(),
    });
    const refused = await proven();
    if (refused) return { status: 0, json: null, error: refused };
    try {
      let res = await doFetch();
      if (res.status === 401) {
        const ref = await refresh();
        if (!ref.ok) return { status: 401, json: null, error: 'session expired' };
        res = await doFetch();
      }
      let json = null;
      try { json = await res.json(); } catch { /* non-JSON body */ }
      return { status: res.status, json };
    } catch (e) {
      return { status: 0, json: null, error: 'sidecar unreachable: ' + (e && e.message) };
    }
  }

  return { login, refresh, logout, status, session, apiRequest, apiDownloadBinary, apiUploadMultipart,
    passkeyLogin, passkeyRegister, passkeyList, passkeyRevoke, changePassword };
}

module.exports = { createSidecarClient };

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Passkey ceremony host.
//
// WebAuthn refuses file:// origins, and the renderer loads from file://. So the browser half of a
// passkey ceremony runs in a HIDDEN window on a private session whose protocol handler answers ONE
// host, http://neleus.localhost, with ONE bundled page. Nothing listens on the network: the handler
// is in-process, and every other host on this session gets a 404. Main drives the page with
// executeJavaScript and receives only the credential JSON the server needs to verify; the page
// never sees a token.
//
// The origin and rpId here MUST equal PASSKEY_ORIGIN / PASSKEY_RP_ID in the sidecar's
// services/auth/passkeyService.ts — the server checks them against its own fixed allow-list.
const { BrowserWindow, session } = require('electron');

const RP_HOST = 'neleus.localhost';
const ORIGIN = `http://${RP_HOST}`;
const PARTITION = 'neleus-passkey'; // in-memory: no cookies or storage outlive the process
const CEREMONY_TIMEOUT_MS = 120000;

const PAGE = `<!doctype html><meta charset="utf-8"><title>Neleus sign-in</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
<script>
window.passkeyAvailable = async () =>
  !!window.PublicKeyCredential && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
window.ceremony = async (kind, options) => {
  try {
    const publicKey = kind === 'create'
      ? PublicKeyCredential.parseCreationOptionsFromJSON(options)
      : PublicKeyCredential.parseRequestOptionsFromJSON(options);
    const credential = await navigator.credentials[kind]({ publicKey });
    return { ok: true, response: credential.toJSON() };
  } catch (e) {
    // NotAllowedError = the person cancelled or Windows Hello timed out. Not a failure to report.
    return { ok: false, name: e && e.name, message: e && e.message };
  }
};
</script>`;

function createPasskeyCeremony({ getParentWindow } = {}) {
  let ses = null;
  let win = null;
  let busy = null; // one ceremony at a time: Windows Hello shows one prompt anyway

  function ensureSession() {
    if (ses) return ses;
    ses = session.fromPartition(PARTITION);
    ses.protocol.handle('http', (req) => {
      const url = new URL(req.url);
      if (url.hostname !== RP_HOST || url.pathname !== '/') return new Response('Not found', { status: 404 });
      return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    });
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    return ses;
  }

  async function ensureWindow() {
    if (win && !win.isDestroyed()) return win;
    const parent = getParentWindow && getParentWindow();
    win = new BrowserWindow({
      show: false,
      width: 1,
      height: 1,
      skipTaskbar: true,
      ...(parent && !parent.isDestroyed() ? { parent } : {}),
      webPreferences: { session: ensureSession(), contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => { win = null; });
    await win.loadURL(`${ORIGIN}/`);
    return win;
  }

  /** Is a user-verifying platform authenticator (Windows Hello) usable here? Windows only. */
  async function available() {
    if (process.platform !== 'win32') return false;
    try {
      const w = await ensureWindow();
      return !!(await w.webContents.executeJavaScript('passkeyAvailable()', true));
    } catch {
      return false;
    }
  }

  /**
   * Run navigator.credentials[kind] with server-issued options.
   * @param {'create'|'get'} kind
   * @returns {Promise<{ok:true,response:object}|{ok:false,cancelled?:boolean,error:string}>}
   */
  function run(kind, options) {
    if (kind !== 'create' && kind !== 'get') return Promise.resolve({ ok: false, error: 'bad ceremony kind' });
    if (busy) return Promise.resolve({ ok: false, error: 'A Windows Hello prompt is already open' });
    busy = (async () => {
      try {
        const w = await ensureWindow();
        const js = `ceremony(${JSON.stringify(kind)}, ${JSON.stringify(options)})`;
        const timeout = new Promise((resolve) =>
          setTimeout(() => resolve({ ok: false, name: 'TimeoutError', message: 'Windows Hello timed out' }), CEREMONY_TIMEOUT_MS));
        const r = await Promise.race([w.webContents.executeJavaScript(js, true), timeout]);
        if (r && r.ok) return { ok: true, response: r.response };
        if (r && (r.name === 'NotAllowedError' || r.name === 'AbortError' || r.name === 'TimeoutError')) {
          return { ok: false, cancelled: true, error: r.message || 'cancelled' };
        }
        return { ok: false, error: (r && r.message) || 'Windows Hello failed' };
      } catch (e) {
        return { ok: false, error: e && e.message ? e.message : String(e) };
      } finally {
        busy = null;
      }
    })();
    return busy;
  }

  function dispose() {
    if (win && !win.isDestroyed()) win.destroy();
    win = null;
  }

  return { available, run, dispose, ORIGIN, RP_HOST };
}

module.exports = { createPasskeyCeremony, PASSKEY_ORIGIN: ORIGIN, PASSKEY_RP_HOST: RP_HOST };

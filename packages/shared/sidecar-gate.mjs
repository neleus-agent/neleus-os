/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The gate every process that sends the API (:3001) a machine key or a user token puts in front of each request:
// nothing leaves until the listener has proved it holds this installation's per-boot API secret
// (sidecar-proof.cjs, var/sidecar-proof-<port> under the installation root). "Something answers 200 on
// /api/health" is not an identity: another local account that binds the port while the API is down would
// collect the key. A passed proof is reused for ttlMs; a failed one is never cached, so the next call proves again.
//
// A loopback URL is always proved. A non-loopback URL is an API deliberately configured elsewhere
// (NELEUS_SIDECAR_URL); the per-boot file exists only beside a local API, so there is nothing to prove against.
// Connector import: unbundled, ESM, node builtins and sidecar-proof.cjs only (packages/shared/README.md).
import sidecarProof from './sidecar-proof.cjs';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/** Returns `ensureProven()`: resolves when the listener at `url` is this installation's API, else throws. */
export function sidecarGate({ root, url, ttlMs = 10000 }) {
  const u = new URL(url);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const loopback = LOOPBACK.has(host.toLowerCase());
  let provenAt = 0;
  return async function ensureProven() {
    if (!loopback) return;
    if (Date.now() - provenAt < ttlMs) return;
    let r;
    try {
      r = await sidecarProof.proveSidecar({ host, port, secret: sidecarProof.readSidecarSecret(root, port) });
    } catch (e) {
      r = { ok: false, reason: (e && e.message) || 'the proof check failed' };
    }
    if (!r || !r.ok) throw new Error(`API on :${port} not verified as this installation's: ${(r && r.reason) || 'no proof'}; nothing was sent`);
    provenAt = Date.now();
  };
}

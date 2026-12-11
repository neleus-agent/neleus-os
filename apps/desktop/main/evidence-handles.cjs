/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The bulk-upload handle rules, out of main.cjs so a test
// can drive them without Electron. main.cjs supplies the native dialog, the
// governed upload and readiness; fs and the clock are injectable so the guard can plant a vanished file,
// a file that grows between stat and read, and an expired handle.
//
// Main reads only paths its own native dialog returned (held here behind opaque handles); dropped
// files arrive as bytes, so no path from the renderer is ever trusted.
'use strict';

const nodeFs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const EVIDENCE_MAX_BYTES = 25 * 1024 * 1024; // the API's per-file cap (ATTACHMENT_MAX_BYTES, routes/nodes/shared.ts)
const PICK_TTL_MS = 60 * 60 * 1000;
const tooLarge = (size) => ({ ok: false, error: `Over the ${EVIDENCE_MAX_BYTES / 1024 / 1024} MB per-file limit (${(size / 1024 / 1024).toFixed(1)} MB)` });

/**
 * pick()                 -> the native dialog result { canceled, filePaths }
 * upload(nodeId, name, buf) -> the governed attachment route's result
 * ready()                -> false while the sidecar is not initialised
 */
function createEvidenceLane({ pick, upload, ready, fs = nodeFs, now = Date.now, newHandle = randomUUID }) {
  // handle -> { path, at }. Handles are deleted one by one on use, never cleared wholesale: a second pick
  // must not void a batch still running. An unused handle expires after an hour.
  const picked = new Map();

  async function pickMany() {
    const res = await pick();
    if (res.canceled || !res.filePaths?.length) return { ok: false, canceled: true };
    const at = now();
    for (const [h, v] of picked) if (at - v.at > PICK_TTL_MS) picked.delete(h);
    const files = res.filePaths.map((p) => {
      // One unreadable file is refused on its own, not the whole pick.
      let size;
      try { size = fs.statSync(p).size; } catch (e) { return { handle: null, fileName: path.basename(p), size: 0, error: (e && e.message) || 'could not read the file' }; }
      const handle = newHandle();
      picked.set(handle, { path: p, at });
      return { handle, fileName: path.basename(p), size };
    });
    return { ok: true, files };
  }

  async function uploadPicked(nodeId, handle) {
    if (!ready()) return { ok: false, error: 'sidecar not initialised' };
    const entry = picked.get(handle);
    picked.delete(handle); // single use
    const filePath = entry && now() - entry.at <= PICK_TTL_MS ? entry.path : undefined;
    if (!nodeId || !filePath) return { ok: false, error: 'nodeId and a picked file are required' };
    try {
      const size = fs.statSync(filePath).size;
      if (size > EVIDENCE_MAX_BYTES) return tooLarge(size);
      const buf = fs.readFileSync(filePath);
      if (buf.length > EVIDENCE_MAX_BYTES) return tooLarge(buf.length); // it grew between the stat and the read
      return await upload(nodeId, path.basename(filePath), buf);
    } catch (e) {
      return { ok: false, error: (e && e.message) || 'upload failed' };
    }
  }

  async function uploadBytes(nodeId, fileName, bytes) {
    if (!ready()) return { ok: false, error: 'sidecar not initialised' };
    // path.win32.basename strips BOTH separators on every OS; path.basename on Linux/macOS keeps a backslash
    // path whole, so a dropped '..\..\x.pdf' kept its traversal there (red on the Linux runner).
    const name = path.win32.basename(String(fileName || ''));
    if (!nodeId || !name || !(bytes instanceof Uint8Array)) return { ok: false, error: 'nodeId, fileName and bytes are required' };
    if (bytes.byteLength > EVIDENCE_MAX_BYTES) return tooLarge(bytes.byteLength);
    try {
      return await upload(nodeId, name, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    } catch (e) {
      return { ok: false, error: (e && e.message) || 'upload failed' };
    }
  }

  return { pickMany, uploadPicked, uploadBytes, heldCount: () => picked.size };
}

module.exports = { createEvidenceLane, EVIDENCE_MAX_BYTES, PICK_TTL_MS };

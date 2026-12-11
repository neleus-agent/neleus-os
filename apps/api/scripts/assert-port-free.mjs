/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// assert-port-free.mjs — duplicate-boot guard.
//
// Runs as api's `predev` hook, so EVERY `npm run dev` lane (dev.mjs,
// an agent boot, bare terminal) is guarded mechanically — not by prose doctrine.
// The Electron lane has its own equivalent guard (apps/desktop/main/main.cjs startSidecar health check).
//
// Exit 0 = port free, boot proceeds. Exit 1 = something already listening → REFUSE:
// a second ts-node-dev --respawn stack would lose the EADDRINUSE race and linger as a
// ~800MB zombie that still triple-respawns on every file save.
//
// Dependency-free (node built-ins only), same rule as tools/dev.mjs.
import fs from 'node:fs';
import net from 'node:net';

// The port the server will bind: an explicit argument, else PORT from the environment or apps/api/.env
// (the server reads the same), else the server's own default.
function envFilePort() {
  try { return (fs.readFileSync('.env', 'utf8').match(/^\s*PORT\s*=\s*"?(\d+)"?\s*$/m) || [])[1]; } catch { return undefined; }
}
const port = Number(process.argv[2] || process.env.PORT || envFilePort() || 3001);
const sock = net.connect({ port, host: '127.0.0.1' });
const finish = (code, msg) => { process.stderr.write(msg + '\n'); sock.destroy(); process.exit(code); };

sock.setTimeout(1500);
sock.on('connect', () =>
  finish(1,
    `[predev] REFUSING to boot: something is already listening on :${port} (a live api server).\n` +
    `[predev] A duplicate ts-node-dev stack would leak, not serve.\n` +
    `[predev] If you meant to restart: stop the running stack first, or kill the :${port} owner.`));
sock.on('error', () => finish(0, `[predev] :${port} free — booting.`));
sock.on('timeout', () => finish(0, `[predev] :${port} probe timeout — assuming free, booting.`));

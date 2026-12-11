/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// make a secret file readable only by its owner, on both platforms.
//
// CJS on purpose, and SHARED on purpose. Two callers need it: apps/brain/runtime-neleus.mjs
// (ESM) for the runtime gate token, and packages/shared/brain-loopback.cjs for the brain's
// LOOPBACK token — and a CJS module cannot
// import an .mjs. The alternative would be a second hand-written copy of the icacls call, and two
// copies of an ACL rule drift apart. Node's ESM loader
// imports named exports from CJS fine, so one file serves both callers.
// Connector import: unbundled, through sidecar-proof.cjs; CommonJS on purpose (packages/shared/README.md).
//
// ⚠ POSIX MODE BITS ARE A NO-OP ON NTFS. `fs.writeFileSync(p, d, { mode: 0o600 })` is ACCEPTED AND
// DISCARDED on Windows; the file inherits the parent directory's ACL. So a file that looks 0600 in the
// source is whatever the parent directory says — which under a shared drive or C:\Program Files is
// every local Administrator.
//
// `/inheritance:r` is the half that matters: it strips the inherited ACEs so no other principal keeps
// access. Deliberately NOT the stricter `/grant:r "%USERNAME%":R` — read-only
// would make the file unwritable by the brain that has to rewrite it on the NEXT boot, so the owner
// gets F. The security property asked for is "no one else", not "not even us", and an ACL the producer
// cannot maintain would be reverted the first time a boot failed.
//
// WHAT THIS DOES NOT BUY, stated because the evidence says so: SYSTEM and the local Administrators
// group can read any file regardless of ACL (backup / take-ownership privilege), and under
// %LOCALAPPDATA% the inherited set is already owner-only. The property gained is that the ACL no
// longer DEPENDS ON WHERE THE FILE LIVES — which is what bites under C:\Program Files, C:\Neleus or a
// shared drive.
//
// Best-effort by design: it must never turn a working boot into a failed one, so its effect has to be
// asserted separately: a chmod that quietly does nothing is exactly the failure this module exists to prevent.
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

function hardenSecretFile(p) {
  try { fs.chmodSync(p, 0o600); } catch { /* POSIX-only; never fatal */ }
  if (process.platform !== 'win32') return;
  const user = process.env.USERNAME || process.env.USER;
  if (!user) return;
  try {
    const r = spawnSync('icacls', [p, '/inheritance:r', '/grant:r', `${user}:F`],
      { windowsHide: true, stdio: 'ignore', timeout: 10000 });
    // Still not fatal, but said: a file left with the access it inherited is not protected, and nobody would know.
    if (r.status !== 0) console.warn(`[secrets] could not restrict access to ${p} (icacls ${r.error ? r.error.code || 'did not run' : 'exit ' + r.status}): it keeps the access of its folder`);
  } catch { /* never fatal */ }
}

module.exports = { hardenSecretFile };

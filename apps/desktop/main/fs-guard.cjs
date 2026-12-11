/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The path guard of the file bridge (the editor and the folder tree): which paths the desktop's main
// process will read, write or list for the window. No Electron here, so a test drives it on real folders.
//
// Confined: every path resolves INSIDE the workspace root, and the protected trees are refused: `.env`
// files, `.git`, `secrets`, `creds`, and the folders the caller names as protected (the app's profile
// folder, which holds the stored session and the model keys). A footgun guard, since the built-in terminal
// is a full shell. The check runs on the path as written AND on the real path (links resolved), so a
// junction or symlink inside the workspace that points outside it, or at a protected tree, is refused
// too, as is the same folder written in another case or by a Windows short name.
// A listing leaves out every entry the guard would refuse to open.
'use strict';

const FS_DENY = [/(^|[\\/])\.env($|[.\\/])/i, /(^|[\\/])\.git([\\/]|$)/i, /(^|[\\/])secrets([\\/]|$)/i, /(^|[\\/])creds([\\/]|$)/i];
const REFUSED_PROTECTED = 'The file view does not open, save or list this path. Protected here: the secrets and creds folders, .env files, the .git folder and the app\'s profile folder.';
const REFUSED_OUTSIDE = 'The file view works inside the workspace folder only, and this path is outside it.';
const REFUSED_STREAM = 'The file view does not open a path with a colon in it (an alternate data stream).';

/**
 * @param {{ fs: typeof import('node:fs'), path: typeof import('node:path'), workspace: () => string,
 *           protectedDirs?: () => Array<string|null|undefined>, platform?: string }} deps
 */
function createFsGuard({ fs, path, workspace, protectedDirs = () => [], platform = process.platform }) {
  // The real path of p: links resolved on the longest part that exists (a file about to be written does not yet).
  function realOf(p) {
    const tail = [];
    for (let cur = p; ; ) {
      try { return path.join(fs.realpathSync.native(cur), ...tail.reverse()); }
      catch { const up = path.dirname(cur); if (up === cur) return p; tail.push(path.basename(cur)); cur = up; }
    }
  }
  function confined(abs, root) {
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error(REFUSED_OUTSIDE);
    // A ':' below the root names an NTFS stream (.env::$DATA opens .env), which no pattern below would see.
    if (abs.slice(root.length).includes(':')) throw new Error(REFUSED_STREAM);
    if (FS_DENY.some((re) => re.test(abs.slice(root.length)))) throw new Error(REFUSED_PROTECTED);
  }
  // Windows file names do not tell case apart, so a protected folder is compared without it there.
  const fold = (p) => (platform === 'win32' ? p.toLowerCase() : p);
  const within = (abs, dir) => fold(abs) === fold(dir) || fold(abs).startsWith(fold(dir).replace(/[\\/]+$/, '') + path.sep);

  /** The real path to use for `rel` (relative to the workspace), or a thrown refusal. */
  function safeResolve(rel) {
    const root = workspace();
    const abs = path.resolve(root, rel || '.');
    confined(abs, root);
    const real = realOf(abs);
    confined(real, realOf(root));
    for (const dir of protectedDirs()) {
      if (dir && within(real, realOf(path.resolve(dir)))) throw new Error(REFUSED_PROTECTED);
    }
    return real;
  }

  /** May the entry `name` of the listed folder `rel` be shown? Exactly when it could be opened. */
  function listable(rel, name) {
    try { safeResolve(path.join(rel || '.', name)); return true; } catch { return false; }
  }

  return { safeResolve, listable };
}

module.exports = { createFsGuard, FS_DENY, REFUSED_PROTECTED, REFUSED_OUTSIDE, REFUSED_STREAM };

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The extension seam of the desktop shell.
 *
 * The app knows nothing about any module or add-on. Whatever is INSTALLED beside it is found at start-up and
 * plugs itself in; whatever is not installed is simply not there: no IPC channel, no bridge on window.neleus,
 * no menu row, no page, no child process.
 *
 * AN EXTENSION is a folder `<root>/<kind>/<name>/` (kind: modules, addons, or a folder carrying a
 * `.neleus-extension-kind` marker; root: the folder that holds apps/). It may bring any of:
 *   desktop/index.cjs     main process. `module.exports = { register(ctx) }`: its IPC handlers and child
 *                         processes. ctx is described at createMainContext below.
 *   desktop/preload.cjs   preload. `module.exports = (ipcRenderer) => ({ bridges, capabilities })`: `bridges`
 *                         are merged onto window.neleus (one key each), `capabilities` onto
 *                         window.neleus.capabilities. It runs in the SANDBOXED preload, so it may use only
 *                         the ipcRenderer it is handed and `process` (env, platform, versions): no require.
 *   ui/shell.js           renderer (ES module). `export function register(shell)`: nav entries, pages and
 *                         controls, through the shell API in renderer/extensions.js.
 *   ui/omnivault/index.jsx  the vault island (bundled at build time; see tools/build-omnivault.mjs).
 *   ui/omnivault/dist/island.js  OR a prebuilt island chunk, loaded by the island at start (renderer/omnivault/app/chunks.js),
 *                         with `"neleus": { "islandApi": "^x.y.z" }` in the package.json of its ui folder. Used only when it ships no island source.
 *
 * This file is plain Node (fs + path) and runs in the main process only; the sandboxed preload cannot load it,
 * so main builds the preload the window runs (buildPreloadSource below).
 */
const fs = require('node:fs');
const path = require('node:path');
const moduleVerify = require('../../../packages/shared/module-verify.cjs');

/** The extension kinds (packages/shared/module-verify.cjs, the one discovery every loader shares). */
const extensionKinds = (root) => moduleVerify.extensionKinds(root);

/**
 * Every installed extension that brings something to the desktop, in a stable order. The folders come from the
 * module verifier: a folder it refuses (an unsigned module outside a development tree, a tampered or unknown-key
 * package) brings no main, preload or shell part; when it ships an island chunk it is still listed, with
 * `islandRefused` naming the reason, so the island shows it as refused instead of losing it.
 */
function findDesktopExtensions(root) {
  const out = [];
  for (const v of moduleVerify.listExtensions(root)) {
    const { kind, name, dir } = v;
    const at = (...p) => { const f = path.join(dir, ...p); return fs.existsSync(f) ? f : null; };
    if (!v.load) {
      const chunk = at('ui', 'omnivault', 'dist', 'island.js');
      if (chunk) out.push({ kind, name, dir, main: null, preload: null, shell: null, islandChunk: chunk, islandApi: null, islandRefused: `refused by the module verifier: ${v.reason}` });
      continue;
    }
    const ext = { kind, name, dir, main: at('desktop', 'index.cjs'), preload: at('desktop', 'preload.cjs'), shell: at('ui', 'shell.js'), islandChunk: null, islandApi: null, islandRefused: null };
    // A prebuilt island chunk counts only when the extension ships no island source: a source tree is bundled
    // into the island at build time (tools/build-omnivault.mjs) and must not register twice.
    if (!at('ui', 'omnivault', 'index.jsx') && at('ui', 'omnivault', 'dist', 'island.js')) {
      ext.islandChunk = at('ui', 'omnivault', 'dist', 'island.js');
      // islandRefused: a reason the listing already knows the chunk must not load. The loader refuses it by name
      // (app/chunks.js), so a chunk dropped here is never silent. The module verifier's refusal is set the same way, above.
      try { ext.islandApi = JSON.parse(fs.readFileSync(path.join(dir, 'ui', 'package.json'), 'utf8')).neleus?.islandApi ?? null; } catch { ext.islandRefused = 'the package.json of its ui folder is missing or not valid JSON'; }
    }
    if (ext.main || ext.preload || ext.shell || ext.islandChunk) out.push(ext);
  }
  return out.sort((a, b) => `${a.kind}/${a.name}`.localeCompare(`${b.kind}/${b.name}`));
}

/**
 * Load the main-process half of every installed extension.
 *
 * `base` is what the app hands every extension:
 *   electron          the electron module (ipcMain, dialog, shell, app, globalShortcut, ...)
 *   root              the folder that holds apps/
 *   nodeBin           the system node used for child processes
 *   getWindow()       the app window, or null
 *   sendWin(ch, p)    send to the renderer; a no-op while there is no window
 *   laneDown(lane, m) report a child process that could not start (shown to the operator)
 *   sidecar()         the authenticated API client, or null before sign-in wiring exists
 *   treeKill(proc)    kill a child and its descendants
 *   contentTypes      the app's extension -> content-type table for uploads
 * and each extension additionally gets:
 *   onStart(fn)       run once the app is ready (start child processes here)
 *   onStop(fn)        run when the app quits (stop them here)
 *   allowPermission(name)  let the renderer be granted a browser permission (the app grants none itself)
 */
function loadMainExtensions(root, base) {
  const starts = [];
  const stops = [];
  const permissions = new Set();
  const loaded = [];
  for (const ext of findDesktopExtensions(root)) {
    if (!ext.main) continue;
    const mod = require(ext.main);
    if (!mod || typeof mod.register !== 'function') throw new Error(`${ext.main} does not export register(ctx)`);
    mod.register({
      ...base,
      extension: { kind: ext.kind, name: ext.name, dir: ext.dir },
      onStart: (fn) => starts.push(fn),
      onStop: (fn) => stops.push(fn),
      allowPermission: (name) => permissions.add(name),
    });
    loaded.push(`${ext.kind}/${ext.name}`);
  }
  const each = (list, what) => { for (const fn of list) { try { fn(); } catch (e) { console.warn(`[neleus] an extension failed to ${what}:`, e && e.message); } } };
  return { loaded, permissions, startAll: () => each(starts, 'start'), stopAll: () => each(stops, 'stop') };
}

/** `file` as a URL relative to `fromDir`, each segment percent-encoded, so a folder named with `#`, `%` or `%2e%2e`
 *  names exactly the file that was listed. */
function relativeUrl(fromDir, file) {
  return path.relative(fromDir, file).split(path.sep).map(encodeURIComponent).join('/');
}

/**
 * The preload script the app window runs. The window is sandboxed, so a preload can require nothing but
 * 'electron' and cannot read an extension's file itself. Main therefore joins them here: the core preload
 * (`corePreload`), preceded by `__neleusExtensions`, one entry per installed extension, in the same order as
 * before: { kind, name, shell (URL relative to `rendererDir`, or null), factory (its desktop/preload.cjs export,
 * or null), islandChunk (URL relative to `rendererDir`, or null), islandApi, refused (the reason the chunk must
 * not load, or null) }. Each extension source runs in its own function scope with a fresh `module`, so the
 * contract above is unchanged. With nothing installed the result is the core preload behind an empty list.
 */
function buildPreloadSource(root, corePreload, rendererDir) {
  const entries = (root ? findDesktopExtensions(root) : []).map((ext) => {
    const factory = ext.preload
      ? `(function () { const module = { exports: {} }; (function (module, exports) {\n${fs.readFileSync(ext.preload, 'utf8')}\n})(module, module.exports); return module.exports; })()`
      : 'null';
    const shell = ext.shell ? relativeUrl(rendererDir, ext.shell) : null;
    const islandChunk = ext.islandChunk ? relativeUrl(rendererDir, ext.islandChunk) : null;
    return `  { kind: ${JSON.stringify(ext.kind)}, name: ${JSON.stringify(ext.name)}, shell: ${JSON.stringify(shell)}, factory: ${factory}, islandChunk: ${JSON.stringify(islandChunk)}, islandApi: ${JSON.stringify(ext.islandApi ?? null)}, refused: ${JSON.stringify(ext.islandRefused ?? null)} },`;
  });
  return `// GENERATED by apps/desktop/main/extensions.cjs at app start; never edit.\nconst __neleusExtensions = [\n${entries.join('\n')}\n];\n${fs.readFileSync(corePreload, 'utf8')}`;
}

module.exports = { extensionKinds, findDesktopExtensions, loadMainExtensions, buildPreloadSource, relativeUrl };

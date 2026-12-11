/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * OmniVault island bundler.
 *
 * Bundles the React island `apps/desktop/renderer/omnivault/mount.jsx` (+ its component tree and the
 * bundled `react`/`react-dom`) into a single IIFE `apps/desktop/renderer/omnivault/dist/omnivault.js` the
 * vanilla renderer loads like the vendored xterm scripts — no Next.js, no webpack, no dev
 * server in the shipped app. The IIFE exposes `window.OmniVault.{mountOmniVault,unmountOmniVault}`,
 * which `apps/desktop/renderer/app.js` calls when the OmniVault page becomes active.
 *
 *   node tools/build-omnivault.mjs           one-shot production build
 *   node tools/build-omnivault.mjs --watch   rebuild on change (dev)
 *   node tools/build-omnivault.mjs --hosted <outfile>
 *                                            standalone browser build (a static page outside the desktop
 *                                            app) written to <outfile> (relative to the root): minified,
 *                                            NO sourcemap, evergreen-browser targets, for serving the vault
 *                                            views as a static page. Setup and the desktop app do not use it;
 *                                            the default (desktop) invocation is untouched by this flag.
 *
 * WHAT GOES IN. The island's own views (mount.jsx and what it imports), plus the island entry of every
 * extension that is INSTALLED beside the app: `<kind>/<name>/ui/omnivault/index.jsx` for each extension
 * kind the build scans. Each entry registers its views with app/extensions.js when the bundle loads. A tree with
 * nothing installed builds the core island and nothing else, so the bundle always matches the tree it was
 * built from. Setup runs this build for a fresh install.
 *
 *   --root <dir>   build the tree at <dir> instead of this one (same layout)
 *   --out <file>   write the desktop bundle to <file> instead of apps/desktop/renderer/omnivault/dist/omnivault.js
 *
 * An extension that ships no island source but a prebuilt chunk (`ui/omnivault/dist/island.js`, made by the module
 * build where the module is packaged) is NOT bundled here: the island loads it at start (app/chunks.js). Island code
 * imports the island contract as `@neleus/island` (app/island-api.js), aliased below.
 *
 * Target: chrome130, a floor: the Electron the root package.json names ships a newer Chromium, so the bundle
 * runs there unchanged. Runs against the root node_modules react.
 */
import * as esbuild from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import moduleVerify from '../packages/shared/module-verify.cjs';

const argRoot = process.argv.indexOf('--root');
const root = argRoot >= 0 ? path.resolve(process.argv[argRoot + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The island entries of the installed extensions the module verifier lets load (packages/shared/module-verify.cjs),
 *  in a stable order. A refused folder (an unsigned module outside a development tree, a tampered package) is not
 *  bundled; the build names it. */
function extensionEntries() {
  for (const x of moduleVerify.refusedExtensions(root)) {
    if (fs.existsSync(path.join(x.dir, 'ui', 'omnivault', 'index.jsx'))) console.warn(`[omnivault] REFUSED ${x.kind}/${x.name}: ${x.reason}`);
  }
  return moduleVerify.loadableExtensions(root).map((x) => path.join(x.dir, 'ui', 'omnivault', 'index.jsx')).filter((e) => fs.existsSync(e));
}
const mount = path.join(root, 'apps/desktop/renderer/omnivault/mount.jsx');
const extensions = extensionEntries();
const spec = (abs) => JSON.stringify('./' + path.relative(root, abs).split(path.sep).join('/'));
// The generated entry: the mount contract, then each installed extension (imported for its registrations).
const entry = [`export * from ${spec(mount)};`, ...extensions.map((e) => `import ${spec(e)};`)].join('\n') + '\n';
const watch = process.argv.includes('--watch');
const argHosted = process.argv.indexOf('--hosted');
const hosted = argHosted >= 0 ? process.argv[argHosted + 1] : null;
if (argHosted >= 0 && (!hosted || hosted.startsWith('--'))) throw new Error('--hosted needs an output file');
const argOut = process.argv.indexOf('--out');
if (argOut >= 0 && (!process.argv[argOut + 1] || process.argv[argOut + 1].startsWith('--'))) throw new Error('--out needs an output file');
const desktopOut = argOut >= 0 ? process.argv[argOut + 1] : 'apps/desktop/renderer/omnivault/dist/omnivault.js';

/** @type {import('esbuild').BuildOptions} */
const options = {
  stdin: { contents: entry, resolveDir: root, sourcefile: 'omnivault-entry.js', loader: 'js' },
  outfile: path.resolve(root, desktopOut),
  bundle: true,
  format: 'iife',
  globalName: 'OmniVault',
  platform: 'browser',
  target: 'chrome130',
  jsx: 'automatic',
  loader: { '.js': 'jsx', '.jsx': 'jsx', '.json': 'json' },
  // An extension lives outside the app folder; its `react` must be the app's one copy.
  nodePaths: [path.join(root, 'node_modules')],
  // nodePaths is only a fallback: an extension folder carries a node_modules link to the api's packages (the api's
  // extension loader makes it), and the api tree holds a react of its own. Alias pins the one copy for every importer.
  // `@neleus/island` is the island contract an extension imports (the same names a prebuilt chunk gets from the global).
  alias: { react: path.join(root, 'node_modules', 'react'), 'react-dom': path.join(root, 'node_modules', 'react-dom'), '@neleus/island': path.join(root, 'apps/desktop/renderer/omnivault/app/island-api.js') },
  define: { 'process.env.NODE_ENV': '"production"' },
  sourcemap: true,
  minify: false, // keep readable for Electron devtools; the bundle ships local, size is not the constraint
  legalComments: 'none',
  logLevel: 'info',
};

// Browser variant: served to browsers over the wire, so minify and drop
// the sourcemap (no .map, no sourceMappingURL comment — nothing to leak, nothing to 404).
if (hosted) {
  Object.assign(options, {
    outfile: path.resolve(root, hosted),
    target: ['chrome120', 'firefox128', 'safari17'],
    sourcemap: false,
    minify: true,
  });
}

const outRel = hosted ?? desktopOut;
if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  console.log('[omnivault] watching for changes…');
} else {
  await esbuild.build(options);
  console.log(`[omnivault] built ${outRel} (${extensions.length ? 'core + ' + extensions.map((e) => path.relative(root, e).split(path.sep).slice(0, 2).join('/')).join(', ') : 'core only'})`);
}

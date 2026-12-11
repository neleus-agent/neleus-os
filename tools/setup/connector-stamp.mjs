/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// A connector's build stamp: "dist/index.js exists" is not "dist is current". Setup hashes what
// a connector's dist is built from and writes the hash into dist/.build-stamp after a build; a dist whose stamp is
// missing or differs is rebuilt. packages/shared is not an input: connectors import it unbundled, at runtime.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import moduleVerify from '../../packages/shared/module-verify.cjs';

export const STAMP_FILE = path.join('dist', '.build-stamp');

// The connector's own build inputs besides src/: its manifest and lockfile, its build configuration, and the
// installed dependency tree's lockfile (npm writes node_modules/.package-lock.json).
const INPUTS = ['package.json', 'package-lock.json', 'tsup.config.ts', 'tsconfig.json', path.join('node_modules', '.package-lock.json')];

/** sha256 over src/** and INPUTS (relative path and bytes, in a stable order). */
export function buildHash(dir) {
  const h = createHash('sha256');
  const files = [];
  const src = path.join(dir, 'src');
  if (fs.existsSync(src)) {
    for (const f of fs.readdirSync(src, { recursive: true }).map(String).sort()) {
      if (fs.statSync(path.join(src, f)).isFile()) files.push(path.join('src', f));
    }
  }
  for (const f of INPUTS) if (fs.existsSync(path.join(dir, f))) files.push(f);
  for (const f of files) {
    h.update(`${f.split(path.sep).join('/')}\0`);
    h.update(fs.readFileSync(path.join(dir, f)));
    h.update('\0');
  }
  return h.digest('hex');
}

/** True when dist/index.js exists and its stamp matches the current inputs. */
export function isCurrent(dir) {
  if (!fs.existsSync(path.join(dir, 'dist', 'index.js'))) return false;
  try { return fs.readFileSync(path.join(dir, STAMP_FILE), 'utf8').trim() === buildHash(dir); } catch { return false; }
}

export function writeStamp(dir) {
  fs.writeFileSync(path.join(dir, STAMP_FILE), `${buildHash(dir)}\n`);
}

// The vault views bundle's build stamp, the same idea for tools/build-omnivault.mjs: "the bundle exists" is not "the
// bundle is current". Setup hashes what the bundle is built from and writes the hash beside the bundle after a build;
// a bundle whose stamp is missing or differs is rebuilt, so an update over an existing install does not keep views
// built from older sources.
const RENDERER = path.join('apps', 'desktop', 'renderer');
export const VAULT_BUNDLE = path.join(RENDERER, 'omnivault', 'dist', 'omnivault.js');
export const VAULT_STAMP_FILE = path.join(RENDERER, 'omnivault', 'dist', '.build-stamp');

// Single files the bundle is built from besides the island's own folder: the build script, the root lockfile (the
// react and esbuild it bundles with), and the renderer files the island imports from outside its folder.
const VAULT_FILES = [path.join('tools', 'build-omnivault.mjs'), 'package-lock.json', path.join(RENDERER, 'sanitize-policy.js'), path.join('packages', 'shared', 'public-contact.json')];

function walk(root, rel, out, skip) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return;
  for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const r = path.join(rel, e.name);
    if (skip && skip(r)) continue;
    if (e.isDirectory()) walk(root, r, out, skip);
    else if (e.isFile()) out.push(r);
  }
}

/** sha256 over the island's sources (not its dist/), VAULT_FILES, and the island entry folder of every extension the build
 *  bundles (relative path and bytes, in a stable order). */
export function vaultBundleHash(root) {
  const files = [];
  const island = path.join(RENDERER, 'omnivault');
  walk(root, island, files, (r) => r === path.join(island, 'dist'));
  for (const f of VAULT_FILES) if (fs.existsSync(path.join(root, f))) files.push(f);
  for (const x of moduleVerify.loadableExtensions(root)) {
    const ui = path.relative(root, path.join(x.dir, 'ui', 'omnivault'));
    walk(root, ui, files, (r) => r === path.join(ui, 'dist'));
  }
  const h = createHash('sha256');
  for (const f of files) {
    h.update(`${f.split(path.sep).join('/')}\0`);
    h.update(fs.readFileSync(path.join(root, f)));
    h.update('\0');
  }
  return h.digest('hex');
}

/** True when the vault views bundle exists and its stamp matches the current inputs. */
export function vaultBundleCurrent(root) {
  if (!fs.existsSync(path.join(root, VAULT_BUNDLE))) return false;
  try { return fs.readFileSync(path.join(root, VAULT_STAMP_FILE), 'utf8').trim() === vaultBundleHash(root); } catch { return false; }
}

export function writeVaultBundleStamp(root) {
  fs.writeFileSync(path.join(root, VAULT_STAMP_FILE), `${vaultBundleHash(root)}\n`);
}

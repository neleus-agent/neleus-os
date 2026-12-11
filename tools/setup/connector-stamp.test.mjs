/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// A connector dist, and the vault views bundle, are current only while their build inputs are unchanged; setup
// rebuilds them otherwise.
// Run: node --test tools/setup/connector-stamp.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCurrent, writeStamp, vaultBundleCurrent, writeVaultBundleStamp } from './connector-stamp.mjs';

const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function connector() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-stamp-'));
  made.push(dir);
  fs.mkdirSync(path.join(dir, 'src', 'sub'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'dist'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  fs.writeFileSync(path.join(dir, 'tsup.config.ts'), 'export default {}');
  fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export {}');
  fs.writeFileSync(path.join(dir, 'src', 'sub', 'a.ts'), 'export const a = 1');
  fs.writeFileSync(path.join(dir, 'dist', 'index.js'), '');
  return dir;
}

test('a dist with no stamp (an install from before stamps) is not current', () => {
  const dir = connector();
  assert.equal(isCurrent(dir), false);
  writeStamp(dir);
  assert.equal(isCurrent(dir), true);
});

for (const [what, file, body] of [
  ['a source file deep in src/', path.join('src', 'sub', 'a.ts'), 'export const a = 2'],
  ['a new source file', path.join('src', 'b.ts'), 'export {}'],
  ['the build config', 'tsup.config.ts', 'export default { external: [] }'],
  ['the lockfile', 'package-lock.json', '{"lockfileVersion":3}'],
]) {
  test(`changing ${what} makes the dist stale`, () => {
    const dir = connector();
    writeStamp(dir);
    fs.writeFileSync(path.join(dir, file), body);
    assert.equal(isCurrent(dir), false);
  });
}

test('a stamp without dist/index.js is not current', () => {
  const dir = connector();
  writeStamp(dir);
  fs.rmSync(path.join(dir, 'dist', 'index.js'));
  assert.equal(isCurrent(dir), false);
});

// ---- the vault views bundle ----
const ISLAND = path.join('apps', 'desktop', 'renderer', 'omnivault');

function tree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-bundle-stamp-'));
  made.push(root);
  const put = (rel, body) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), body); };
  put(path.join(ISLAND, 'mount.jsx'), 'export {}');
  put(path.join(ISLAND, 'app', 'View.jsx'), 'export const v = 1');
  put(path.join(ISLAND, 'dist', 'omnivault.js'), '');
  put(path.join('tools', 'build-omnivault.mjs'), '// build');
  put('package-lock.json', '{}');
  put(path.join('apps', 'desktop', 'renderer', 'sanitize-policy.js'), 'export {}');
  return { root, put };
}

test('a bundle with no stamp (an install from before stamps) is not current', () => {
  const { root } = tree();
  assert.equal(vaultBundleCurrent(root), false);
  writeVaultBundleStamp(root);
  assert.equal(vaultBundleCurrent(root), true);
});

test('a re-run with nothing changed stays current, and writing the stamp again changes nothing', () => {
  const { root } = tree();
  writeVaultBundleStamp(root);
  const stamp = path.join(root, ISLAND, 'dist', '.build-stamp');
  const before = fs.readFileSync(stamp, 'utf8');
  assert.equal(vaultBundleCurrent(root), true);
  writeVaultBundleStamp(root);
  assert.equal(fs.readFileSync(stamp, 'utf8'), before);
});

for (const [what, file, body] of [
  ['a view deep in the island', path.join(ISLAND, 'app', 'View.jsx'), 'export const v = 2'],
  ['a new view', path.join(ISLAND, 'app', 'New.jsx'), 'export {}'],
  ['the island entry', path.join(ISLAND, 'mount.jsx'), 'export const m = 1'],
  ['the build script', path.join('tools', 'build-omnivault.mjs'), '// build v2'],
  ['the root lockfile', 'package-lock.json', '{"lockfileVersion":3}'],
  ['a renderer file the island imports', path.join('apps', 'desktop', 'renderer', 'sanitize-policy.js'), 'export const p = 1'],
]) {
  test(`changing ${what} makes the bundle stale`, () => {
    const { root, put } = tree();
    writeVaultBundleStamp(root);
    put(file, body);
    assert.equal(vaultBundleCurrent(root), false);
  });
}

test('installing an extension with views, or changing its views, makes the bundle stale', () => {
  const { root, put } = tree();
  writeVaultBundleStamp(root);
  put(path.join('addons', 'notes', 'ui', 'omnivault', 'index.jsx'), 'export {}');
  assert.equal(vaultBundleCurrent(root), false);
  writeVaultBundleStamp(root);
  put(path.join('addons', 'notes', 'ui', 'omnivault', 'index.jsx'), 'export const n = 1');
  assert.equal(vaultBundleCurrent(root), false);
});

test('the build output itself is not an input', () => {
  const { root, put } = tree();
  writeVaultBundleStamp(root);
  put(path.join(ISLAND, 'dist', 'omnivault.js'), 'rebuilt');
  put(path.join(ISLAND, 'dist', 'omnivault.js.map'), '{}');
  assert.equal(vaultBundleCurrent(root), true);
});

test('a stamp without the bundle is not current', () => {
  const { root } = tree();
  writeVaultBundleStamp(root);
  fs.rmSync(path.join(root, ISLAND, 'dist', 'omnivault.js'));
  assert.equal(vaultBundleCurrent(root), false);
});

test('setup reuses the bundle only while its stamp is current, and stamps what it builds', () => {
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'neleus-setup.mjs'), 'utf8');
  const body = src.slice(src.indexOf('function vaultBundle()'), src.indexOf('\n}', src.indexOf('function vaultBundle()')));
  assert.match(body, /if \(vaultBundleCurrent\(ROOT\)\)/, 'setup must check the stamp, not only that the bundle exists');
  assert.doesNotMatch(body, /if \(fs\.existsSync\(out\)\) \{[^}]*return;/, 'an existing bundle alone must not end the step');
  assert.match(body, /writeVaultBundleStamp\(ROOT\)/, 'setup must stamp the bundle it built');
});

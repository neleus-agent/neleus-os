#!/usr/bin/env node
/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The agent runtime (vendor/openclaw-runtime): installed and built in place, from its own pinned lockfile.
 *
 *   npm run runtime:install    pnpm install --frozen-lockfile in the runtime (registry only)
 *   npm run runtime:build      the runtime-only build (upstream's build:docker: bundle, stamps, plugin assets)
 *   node tools/setup/runtime.mjs ensure   both, skipped when the stamp says nothing changed (setup calls this)
 *
 * WHY. The brain starts the runtime's gateway on the first agent turn (apps/brain/runtime-neleus.mjs), and the
 * gateway runs from dist/, which is build output and never committed. Without this step a fresh install has no
 * agent at all.
 *
 * TOOLCHAIN. The runtime is a pnpm workspace; its package.json pins the exact pnpm version (packageManager).
 * That version is used through corepack when Node ships it (corepack checks the pinned hash), otherwise through
 * `npx pnpm@<version>`, and only after the registry's integrity for that version is found equal to the pinned
 * hash (npm then checks the download against that same integrity). Nothing is installed globally and no admin
 * rights are needed.
 *
 * IDEMPOTENT. dist/.neleus-build-stamp records what the build was made from: the git tree id of the runtime
 * folder in a git checkout, otherwise the hashes of its lockfile and package.json. A matching stamp and an
 * existing dist/entry file mean nothing to do.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import { retrySync, installFailedMessage } from './net-retry.mjs';

const ROOT = repoRoot();
export const RUNTIME_DIR = path.join(ROOT, 'vendor', 'openclaw-runtime');
const STAMP = path.join(RUNTIME_DIR, 'dist', '.neleus-build-stamp');
const isWin = process.platform === 'win32';

function sh(cmd, args, { cwd = RUNTIME_DIR, env = {}, stream = true } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: stream ? 'inherit' : 'pipe', encoding: 'utf8', shell: isWin });
  return { code: r.status ?? 1, out: `${r.stdout || ''}${r.stderr || ''}` };
}

/** The pnpm version the runtime pins, e.g. "11.2.2". */
export function pinnedPnpm(dir = RUNTIME_DIR) {
  const pm = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).packageManager || '';
  const m = pm.match(/^pnpm@(\d+\.\d+\.\d+)/);
  if (!m) throw new Error(`the runtime's package.json pins no pnpm version (packageManager="${pm}")`);
  return m[1];
}

/** The sha512 (hex) the runtime pins for its pnpm (packageManager "pnpm@x.y.z+sha512.<hex>"), or null. */
export function pinnedPnpmSha512(dir = RUNTIME_DIR) {
  const pm = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).packageManager || '';
  return (pm.match(/\+sha512\.([0-9a-f]{128})$/) || [])[1] || null;
}

/** Does an npm `dist.integrity` ("sha512-<base64>") name the same bytes as a pinned sha512 hex digest? */
export function integrityMatchesPin(integrity, hex) {
  if (!hex || typeof integrity !== 'string') return false;
  return integrity.trim() === `sha512-${Buffer.from(hex, 'hex').toString('base64')}`;
}

const registryIntegrity = (version) => {
  const r = sh('npm', ['view', `pnpm@${version}`, 'dist.integrity'], { cwd: ROOT, stream: false });
  return r.code === 0 ? r.out.trim() : null;
};

/**
 * How to run the pinned pnpm here: corepack when it answers (it checks the pinned hash itself), otherwise npx with
 * the exact version, after checking that the registry's integrity for that version IS the pinned hash. npm checks
 * the tarball it downloads against that integrity, so the pnpm npx runs is the one the runtime pins.
 */
export function pnpmCommand({
  version = pinnedPnpm(), sha512 = pinnedPnpmSha512(),
  probe = (c, a) => sh(c, a, { cwd: ROOT, stream: false }).code === 0, integrity = registryIntegrity,
} = {}) {
  if (probe('corepack', ['--version'])) return { cmd: 'corepack', pre: ['pnpm'], label: `pnpm ${version} via corepack` };
  const got = integrity(version);
  if (!integrityMatchesPin(got, sha512)) {
    throw new Error(`the registry's pnpm ${version} does not match the hash the runtime pins (${got ? 'got ' + got : 'no integrity could be read'}); `
      + 'install corepack (npm install -g corepack) or check the network, then run setup again');
  }
  return { cmd: 'npx', pre: ['--yes', `pnpm@${version}`], label: `pnpm ${version} via npx (integrity checked)` };
}

/**
 * The runtime's own scripts call `pnpm` by name (build:docker runs `pnpm plugins:assets:...`), and neither corepack
 * nor npx puts it on PATH. A two-line shim in .neleus-runtime/pnpm-shim forwards to the same pinned pnpm.
 */
export function pnpmEnv(p = pnpmCommand()) {
  const dir = path.join(ROOT, '.neleus-runtime', 'pnpm-shim');
  fs.mkdirSync(dir, { recursive: true });
  const args = [p.cmd, ...p.pre].join(' ');
  fs.writeFileSync(path.join(dir, 'pnpm.cmd'), `@echo off
${args} %*
`);
  fs.writeFileSync(path.join(dir, 'pnpm'), `#!/bin/sh
exec ${args} "$@"
`, { mode: 0o755 });
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return { [key]: `${dir}${path.delimiter}${process.env[key] || ''}`, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' };
}

/** What the build is made from (see IDEMPOTENT above). */
export function buildInputs(dir = RUNTIME_DIR) {
  const tree = spawnSync('git', ['rev-parse', `HEAD:${path.relative(ROOT, dir).split(path.sep).join('/')}`], { cwd: ROOT, encoding: 'utf8' });
  const dirty = spawnSync('git', ['status', '--porcelain', '--', dir], { cwd: ROOT, encoding: 'utf8' });
  if (tree.status === 0 && dirty.status === 0 && !dirty.stdout.trim()) return `git-tree ${tree.stdout.trim()}`;
  const h = createHash('sha256');
  for (const f of ['package.json', 'pnpm-lock.yaml']) h.update(fs.readFileSync(path.join(dir, f)));
  return `files ${h.digest('hex')}`;
}

export function hasEntry(dir = RUNTIME_DIR) {
  return ['entry.js', 'entry.mjs'].some((f) => fs.existsSync(path.join(dir, 'dist', f)));
}

export function isCurrent(dir = RUNTIME_DIR) {
  const stamp = path.join(dir, 'dist', '.neleus-build-stamp');
  return hasEntry(dir) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8').trim() === buildInputs(dir);
}

/** The repository's core.hooksPath, or null when unset. */
function hooksPath() {
  const r = spawnSync('git', ['config', '--get', 'core.hooksPath'], { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function install(log = console.log) {
  const p = pnpmCommand();
  log(`  runtime: installing with ${p.label} (frozen lockfile; a few minutes on first install)`);
  // The runtime's own prepare script points core.hooksPath at its git-hooks folder. The runtime lives inside
  // this repository, so that would replace the repository's own hooks; whatever was set before is put back.
  const hooksBefore = hooksPath();
  // The install fetches from the package registry: a failure is retried with backoff before setup gives up.
  const r = retrySync(() => ({ ok: sh(p.cmd, [...p.pre, 'install', '--frozen-lockfile'], { env: { ...pnpmEnv(p), CI: '1' } }).code === 0 }),
    { onRetry: (n, ms) => log(`  runtime: install failed (try ${n}), trying again in ${ms / 1000} s`) });
  if (hooksPath() !== hooksBefore) {
    spawnSync('git', hooksBefore === null ? ['config', '--unset', 'core.hooksPath'] : ['config', 'core.hooksPath', hooksBefore], { cwd: ROOT });
    log(`  runtime: kept this repository's git hooks setting (${hooksBefore ?? 'unset'})`);
  }
  if (!r.ok) throw new Error(installFailedMessage('the agent runtime', 'pnpm', r.attempts));
}

export function build(log = console.log) {
  const p = pnpmCommand();
  log(`  runtime: building (upstream build:docker, the runtime-only build)`);
  // No TypeScript declaration files: the running runtime never reads them, and emitting them over the whole tree is
  // what drove the build past 8 GB of memory (measured: without them about 1 GB and under a minute).
  const r = sh(p.cmd, [...p.pre, 'run', 'build:docker'], { env: { ...pnpmEnv(p), OPENCLAW_RUN_NODE_SKIP_DTS_BUILD: '1' } });
  if (r.code !== 0 || !hasEntry()) throw new Error('the agent runtime did not build a dist/entry file (see the output above)');
  fs.writeFileSync(STAMP, buildInputs() + '\n');
}

/** Install and build unless the stamp says the runtime is current. Returns what it did. */
export function ensure(log = console.log) {
  if (isCurrent()) { log('  runtime: built and current'); return 'current'; }
  install(log); // quick when node_modules already matches the lockfile; required when the lockfile moved
  build(log);
  log('  runtime: built');
  return 'built';
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2] || 'ensure';
  try {
    if (cmd === 'install') install();
    else if (cmd === 'build') build();
    else if (cmd === 'ensure') ensure();
    else { console.error('usage: node tools/setup/runtime.mjs <install|build|ensure>'); process.exit(2); }
  } catch (e) { console.error(`[runtime] ${e.message}`); process.exit(1); }
}

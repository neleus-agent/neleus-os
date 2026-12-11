#!/usr/bin/env node
/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * tools/selfcheck/run-checks.mjs — the checks this checkout can run on itself.
 *
 *   npm run check [-- --only typecheck,unit]
 *
 * Hermetic: no database, no running service, no network. It needs the dependencies installed
 * (`npm run setup -- --check` does that) and nothing else:
 *   typecheck    the API compiles (tsc --noEmit)
 *   unit         the API unit suite
 *   brain        the brain's own tests (node --test)
 *   desktop      the desktop app's main-process tests (every *.test.mjs in apps/desktop/main, node --test)
 *   shared       the shared packages' own tests (every *.test.mjs in packages/shared, node --test)
 *   connectors   each connector's own tests, where it has any
 *   connector-dists  no built connector inlines packages/shared or calls esbuild's require shim (connector-dists.mjs)
 *   tools        the tools' own tests (every *.test.mjs under tools/, node --test)
 *   gates        the runtime deny gate's refusals and the dev launcher's database start (their own scripts)
 *   bundle       the vault views build
 * Whatever is installed beside the core (an extension) is compiled and tested with it. Exit 0 only when
 * every selected check passed; a check that cannot run is a failure, never a skip.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import { checkConnectorDists } from './connector-dists.mjs';

const ROOT = repoRoot();
const API = path.join(ROOT, 'apps', 'api');
const isWin = process.platform === 'win32';
const node = process.execPath;

function run(cmd, args, cwd) {
  const shell = isWin && !path.isAbsolute(cmd);
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell, maxBuffer: 256 * 1024 * 1024, env: { ...process.env, CI: 'true' } });
  return { code: r.error ? -1 : r.status, out: `${r.stdout || ''}${r.stderr || ''}${r.error ? `\n${r.error.message}` : ''}` };
}
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const tail = (s, n = 25) => plain(s).trim().split(/\r?\n/).slice(-n).join('\n');
const need = (file, hint) => (fs.existsSync(file) ? null : { ok: false, detail: `${path.relative(ROOT, file)} is missing: ${hint}` });

const CHECKS = {
  typecheck() {
    const tsc = path.join(API, 'node_modules', 'typescript', 'bin', 'tsc');
    const miss = need(tsc, 'install the dependencies first (npm run setup -- --check)');
    if (miss) return miss;
    const r = run(node, [tsc, '--noEmit'], API);
    return r.code === 0 ? { ok: true, detail: 'the API compiles' } : { ok: false, detail: tail(r.out) };
  },
  unit() {
    const vitest = path.join(API, 'node_modules', 'vitest', 'vitest.mjs');
    const miss = need(vitest, 'install the dependencies first (npm run setup -- --check)');
    if (miss) return miss;
    const r = run(node, [vitest, 'run', '__tests__/unit', '--reporter=dot'], API);
    const line = (plain(r.out).match(/Tests\s+(.+)/) || [])[1];
    return r.code === 0 ? { ok: true, detail: (line || 'passed').trim() } : { ok: false, detail: tail(r.out) };
  },
  brain() {
    const dir = path.join(ROOT, 'apps', 'brain');
    const tests = fs.readdirSync(dir).filter((f) => f.endsWith('.test.mjs'));
    if (!tests.length) return { ok: true, detail: 'no brain test files' };
    const miss = need(path.join(ROOT, 'catalogue', 'connectors', 'llm', 'dist', 'sovereignty.js'), 'build the connectors first (npm run setup -- --check)');
    if (miss) return miss;
    const r = run(node, ['--test', ...tests], dir);
    const pass = (r.out.match(/^# pass (\d+)/m) || r.out.match(/pass (\d+)/) || [])[1];
    return r.code === 0 ? { ok: true, detail: `${pass ?? '?'} test(s) passed` } : { ok: false, detail: tail(r.out) };
  },
  desktop() {
    const dir = path.join(ROOT, 'apps', 'desktop', 'main');
    const tests = fs.readdirSync(dir).filter((f) => f.endsWith('.test.mjs'));
    if (!tests.length) return { ok: false, detail: 'apps/desktop/main has no test files (the terminal environment filter test is missing)' };
    // Every desktop script must parse: a syntax error in a renderer module would fail only when the app loads it.
    const scripts = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        // omnivault/app is JSX build source: the vault-view build compiles (and so checks) it.
        if (e.isDirectory()) { if (!['node_modules', 'vendor', 'dist'].includes(e.name) && !(e.name === 'app' && path.basename(d) === 'omnivault')) walk(path.join(d, e.name)); continue; }
        if (/\.(?:m|c)?js$/.test(e.name)) scripts.push(path.join(d, e.name));
      }
    };
    walk(path.join(ROOT, 'apps', 'desktop', 'main'));
    walk(path.join(ROOT, 'apps', 'desktop', 'renderer'));
    for (const f of scripts) {
      const c = run(node, ['--check', f], ROOT);
      if (c.code !== 0) return { ok: false, detail: `${path.relative(ROOT, f)} does not parse: ${tail(c.out)}` };
    }
    const r = run(node, ['--test', ...tests], dir);
    const pass = (r.out.match(/^# pass (\d+)/m) || r.out.match(/pass (\d+)/) || [])[1];
    return r.code === 0 ? { ok: true, detail: `${pass ?? '?'} test(s) passed; ${scripts.length} script(s) parse` } : { ok: false, detail: tail(r.out) };
  },
  shared() {
    const dir = path.join(ROOT, 'packages', 'shared');
    const tests = fs.readdirSync(dir).filter((f) => f.endsWith('.test.mjs'));
    if (!tests.length) return { ok: false, detail: 'packages/shared has no test files (the command denylist test is missing)' };
    const r = run(node, ['--test', ...tests], dir);
    const pass = (r.out.match(/^# pass (\d+)/m) || r.out.match(/pass (\d+)/) || [])[1];
    return r.code === 0 ? { ok: true, detail: `${pass ?? '?'} test(s) passed` } : { ok: false, detail: tail(r.out) };
  },
  connectors() {
    const dir = path.join(ROOT, 'catalogue', 'connectors');
    const done = [];
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
      const pkgPath = path.join(dir, name, 'package.json');
      if (!fs.existsSync(pkgPath) || !JSON.parse(fs.readFileSync(pkgPath, 'utf8')).scripts?.test) continue;
      const miss = need(path.join(dir, name, 'node_modules'), `install the ${name} connector first (npm run setup -- --check)`);
      if (miss) return miss;
      const r = run('npm', ['test'], path.join(dir, name));
      if (r.code !== 0) return { ok: false, detail: `${name}:\n${tail(r.out)}` };
      done.push(name);
    }
    return { ok: true, detail: done.length ? `${done.join(', ')}: passed` : 'no connector has tests' };
  },
  'connector-dists'() {
    const { checked, problems } = checkConnectorDists(ROOT);
    return problems.length
      ? { ok: false, detail: problems.map((p) => `${path.relative(ROOT, p.file)}: ${p.problem}`).join('\n') }
      : { ok: true, detail: `${checked.join(', ')}: no inlined shared code, no require shim call` };
  },
  tools() {
    const dir = path.join(ROOT, 'tools');
    const tests = fs.readdirSync(dir, { recursive: true }).map(String)
      .filter((f) => f.endsWith('.test.mjs') && !f.split(/[\\/]/).includes('node_modules')).sort();
    if (!tests.length) return { ok: true, detail: 'no tool test files' };
    const r = run(node, ['--test', ...tests], dir);
    const pass = (r.out.match(/^# pass (\d+)/m) || r.out.match(/pass (\d+)/) || [])[1];
    return r.code === 0 ? { ok: true, detail: `${pass ?? '?'} test(s) passed in ${tests.length} file(s)` } : { ok: false, detail: tail(r.out) };
  },
  gates() {
    for (const script of ['test-runtime-gate.mjs', 'test-dev-db.mjs']) {
      const r = run(node, [path.join(ROOT, 'tools', script)], ROOT);
      if (r.code !== 0) return { ok: false, detail: `${script}:
${tail(r.out)}` };
    }
    return { ok: true, detail: 'runtime gate and dev launcher tests passed' };
  },
  bundle() {
    const r = run(node, [path.join(ROOT, 'tools', 'build-omnivault.mjs')], ROOT);
    return r.code === 0 ? { ok: true, detail: 'the vault views build' } : { ok: false, detail: tail(r.out) };
  },
};

const argv = process.argv.slice(2);
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1].split(',') : Object.keys(CHECKS);
const unknown = only.filter((id) => !CHECKS[id]);
if (unknown.length) { console.error(`unknown check(s): ${unknown.join(', ')}; known: ${Object.keys(CHECKS).join(', ')}`); process.exit(2); }
let failed = 0;
for (const id of only) {
  const t0 = Date.now();
  let r;
  try { r = CHECKS[id](); } catch (e) { r = { ok: false, detail: `threw: ${e.message}` }; }
  if (!r.ok) failed++;
  console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${id.padEnd(11)} (${((Date.now() - t0) / 1000).toFixed(1)}s) ${r.ok ? r.detail : ''}`);
  if (!r.ok) console.log(r.detail.split('\n').map((l) => `       ${l}`).join('\n'));
}
console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);

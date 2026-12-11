/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The broker's run_command gate: the no-prompt floor never reads a PowerShell drive such as env:, and the working
// directory is judged like a path argument (a protected or outside cwd is refused, relative arguments are judged
// under it, and the cwd is recorded with the command).
// Run: node --test apps/brain/broker-run-command.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.NELEUS_APPROVAL_TIMEOUT_MS ||= '150';
process.env.NELEUS_AUDIT_KEY ||= Buffer.from([...Array(32).keys()]).toString('hex'); // a non-production key: this harness never signs a real chain
const { createBroker, execReadsShellDrive } = await import('./broker.mjs');

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-run-command-test-'));
fs.mkdirSync(path.join(ROOT, 'secrets'));
fs.mkdirSync(path.join(ROOT, 'apps'));
fs.writeFileSync(path.join(ROOT, 'x.js'), '');
const hookFor = (opts = {}) => createBroker({ ROOT, sse: () => {}, allowedTools: ['mcp__neleus__run_command'], execRoot: ROOT, ...opts })
  .hooksFor(() => {}, () => 'test-session').PreToolUse[0].hooks[0];
const hook = hookFor();
test.after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** The broker's decision for one run_command call: { allow, reason }. */
async function run(command, cwd, h = hook) {
  const out = await h({ tool_name: 'mcp__neleus__run_command', tool_input: { command, ...(cwd ? { cwd } : {}) }, tool_use_id: 't' }, undefined, {});
  const d = out?.hookSpecificOutput || {};
  return { allow: d.permissionDecision !== 'deny', reason: String(d.permissionDecisionReason || '') };
}

test('the no-prompt floor still runs plain read-only commands', async () => {
  for (const c of ['ls', 'ls apps', 'dir apps', 'git status', 'echo hello', 'pwd']) assert.equal((await run(c)).allow, true, c);
});

test('a PowerShell drive read (env:, Variable:, HKCU:, cert:) is never on the floor', async () => {
  const forms = ['ls env:', 'dir Env:\\NELEUS_AUDIT_KEY', 'ls ENV:', "ls 'env:'", 'dir "Env:/X"', 'ls -Path:env:', 'dir -Path env:',
    'ls variable:', 'dir HKCU:\\Software', 'ls cert:\\CurrentUser', 'echo env:X'];
  for (const c of forms) {
    assert.equal(execReadsShellDrive(c), true, c);
    const r = await run(c);
    assert.equal(r.allow, false, `auto-allowed: ${c}`); // off the floor: with build mode off it is refused, else it asks
  }
  for (const c of ['ls', 'dir C:\\work', 'git log --format=%H -3', 'ls apps']) assert.equal(execReadsShellDrive(c), false, c);
});

test('a working directory that is protected or outside the workspace is refused', async () => {
  for (const cwd of ['secrets', 'secrets/', '.\\secrets', '"secrets"', '..', path.dirname(ROOT), '.env']) {
    const r = await run('ls', cwd);
    assert.equal(r.allow, false, cwd);
    assert.match(r.reason, /working directory/, cwd);
  }
});

test('a relative argument is judged under the working directory', async () => {
  const r = await run('Get-Content grc-api-key', 'apps/../secrets');
  assert.equal(r.allow, false);
  const r2 = await run('ls ../secrets/grc-api-key', 'apps');
  assert.equal(r2.allow, false);
  assert.match(r2.reason, /protected or out-of-workspace path/);
});

test('a harmless working directory is allowed and recorded with the command', async () => {
  const r = await run('ls', 'apps');
  assert.equal(r.allow, true);
  const file = path.join(ROOT, 'var', 'audit', 'build-audit.jsonl');
  let line = null;
  for (let i = 0; i < 100 && !line; i++) {
    const rows = (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
    line = rows.find((x) => x.tool === 'run_command' && String(x.target).includes('[cwd: apps]')) || null;
    if (!line) await new Promise((res) => setTimeout(res, 20));
  }
  assert.ok(line, 'the audit target names the working directory');
});

test('a path carried by a flag, in a comma list, on another machine or in another home is judged and refused', async () => {
  const outside = path.dirname(ROOT);
  const forms = [
    `ls -Path:${outside}`, 'dir -LiteralPath:..\\..', `ls -Path ${outside}`, 'ls --file=../x', `ls README.md,${outside}`,
    'ls x,\\\\host\\share', 'ls \\\\host\\share', 'ls //host/share', 'ls ~otheruser', 'ls -Path:secrets', 'ls apps,secrets',
    `Get-Content -Path:${path.join(outside, 'x.txt')}`,
  ];
  for (const c of forms) {
    const r = await run(c);
    assert.equal(r.allow, false, `allowed: ${c}`);
    assert.match(r.reason, /protected or out-of-workspace path/, c);
  }
  for (const c of ['ls -Path:apps', 'ls apps,x.js', 'git log --format=%h,%s -3', 'ls -Force']) assert.equal((await run(c)).allow, true, c);
});

test('node is on the floor only as `node --version` or `node --check <file>` with no other flag', async () => {
  for (const c of ['node --version', 'node --check x.js']) assert.equal((await run(c)).allow, true, c);
  for (const c of ['node --check -r ./pre.js x.js', 'node --check --import ./pre.mjs x.js', 'node --check --env-file=.envx x.js',
    'node --check --require ./pre.js x.js', 'node --check --loader ./l.mjs x.js', 'node --version --inspect', 'node --check x.js y.js']) {
    assert.equal((await run(c)).allow, false, c);
  }
});

test('the cwd and paths are judged in the folder the command runs in, and a run folder outside the root is refused', async () => {
  const inner = hookFor({ execRoot: path.join(ROOT, 'apps') });
  assert.equal((await run('ls', '..', inner)).allow, true);              // apps/.. is the root: inside
  const r = await run('ls', '../secrets', inner);
  assert.equal(r.allow, false);
  assert.match(r.reason, /working directory/);
  assert.equal((await run('cat ../secrets/k', undefined, inner)).allow, false);
  const away = hookFor({ execRoot: path.dirname(ROOT) });
  const r2 = await run('ls', undefined, away);
  assert.equal(r2.allow, false);
  assert.match(r2.reason, /outside the workspace the broker guards/);
});

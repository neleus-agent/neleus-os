/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// hardenSecretFile never fails a boot, but it says so when Windows did not restrict the file: a secret left with
// the access of its folder is not protected, and a silent failure would hide that. The warning names the file and
// the result, never what the file holds. icacls is a fake here, so this runs the same on every platform.
// Run: node --test packages/shared/harden-secret-file.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const childProcess = require('node:child_process');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-harden-test-'));
const FILE = path.join(DIR, 'token');
const CONTENT = 'not-a-real-secret-0123456789';
fs.writeFileSync(FILE, CONTENT);
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

/** Run hardenSecretFile as on Windows with icacls answering `result`; returns the warnings and the icacls calls. */
function harden(t, result) {
  const calls = [];
  t.mock.method(childProcess, 'spawnSync', (cmd, args) => { calls.push([cmd, ...args]); if (result instanceof Error) throw result; return result; });
  const warn = t.mock.method(console, 'warn', () => {});
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const user = process.env.USERNAME;
  process.env.USERNAME = 'someone';
  const id = require.resolve('./harden-secret-file.cjs');
  delete require.cache[id]; // the module binds spawnSync when it loads
  try { require(id).hardenSecretFile(FILE); } finally {
    Object.defineProperty(process, 'platform', platform);
    if (user === undefined) delete process.env.USERNAME; else process.env.USERNAME = user;
  }
  return { calls, warnings: warn.mock.calls.map((c) => c.arguments.map(String).join(' ')) };
}

test('a non-zero icacls exit is warned about, with the file and the exit status and not its contents', (t) => {
  const { calls, warnings } = harden(t, { status: 5 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'icacls');
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes(FILE) && warnings[0].includes('exit 5'), warnings[0]);
  assert.ok(!warnings[0].includes(CONTENT));
});

test('an icacls that did not run at all is warned about too', (t) => {
  const { warnings } = harden(t, { status: null, error: Object.assign(new Error('spawnSync icacls ENOENT'), { code: 'ENOENT' }) });
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes('ENOENT'), warnings[0]);
});

test('a clean icacls exit says nothing, and a throwing one is still never fatal', (t) => {
  assert.deepEqual(harden(t, { status: 0 }).warnings, []);
  t.mock.restoreAll();
  assert.doesNotThrow(() => harden(t, new Error('boom')));
});

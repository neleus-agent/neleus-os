/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The profile folder name of an install (profile-dir.cjs). Run: node --test apps/desktop/main/profile-dir.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import profileDir from './profile-dir.cjs';

const { newProfileName, profileFolder } = profileDir;

test('a new profile name is the product name and 12 hex characters, and the app accepts it', () => {
  const name = newProfileName();
  assert.match(name, /^neleus-[0-9a-f]{12}$/);
  assert.equal(profileFolder(name), name);
  assert.equal(newProfileName(() => Buffer.from('00112233aabb', 'hex')), 'neleus-00112233aabb');
});

test('two installs get two names', () => {
  const names = new Set(Array.from({ length: 50 }, () => newProfileName()));
  assert.equal(names.size, 50);
});

test('no recorded value keeps the default folder', () => {
  for (const v of [undefined, null, '', '   ']) assert.equal(profileFolder(v), null);
});

test('a recorded value is a plain folder name, never a path', () => {
  assert.equal(profileFolder(' neleus-ab12cd34ef56 '), 'neleus-ab12cd34ef56');
  for (const v of ['..', '../other', 'a/b', 'a\\b', 'C:\\Users\\x', '/etc', 'neleus-..', 'x:stream', '.hidden', 'ab', 'Neleus-AB', 'name with space', 'nul', 'con', 'com1', 'a'.repeat(64)]) {
    assert.equal(profileFolder(v), null, `${JSON.stringify(v)} is refused`);
  }
});

// The order in main.cjs carries the fix: the folder is set after .env is read and before the single-instance
// lock is taken (the lock is per profile folder), and a --user-data-dir on the command line wins.
test('main sets the profile folder after reading .env, before the single-instance lock, and yields to --user-data-dir', () => {
  const main = fs.readFileSync(new URL('./main.cjs', import.meta.url), 'utf8');
  const env = main.indexOf('process.loadEnvFile(envFile)');
  const set = main.indexOf("app.setPath('userData'");
  const lock = main.indexOf('app.requestSingleInstanceLock()');
  assert.ok(env > 0 && set > env, 'setPath comes after the .env is loaded');
  assert.ok(lock > set, 'and before the single-instance lock');
  const yields = main.indexOf("!app.commandLine.hasSwitch('user-data-dir')");
  assert.ok(yields > env && yields < set, 'a --user-data-dir switch is not overridden');
  const early = main.slice(0, set).split(/\r?\n/).filter((l) => l.includes("app.getPath('userData')"));
  assert.ok(early.every((l) => l.includes('=>')), 'nothing reads the folder at load time before it is set');
});

test('setup records the name once, in the root .env it writes for a new install', () => {
  const setup = fs.readFileSync(new URL('../../../tools/setup/neleus-setup.mjs', import.meta.url), 'utf8');
  const start = setup.indexOf('writeEnvFile(rootEnv,');
  assert.ok(start > 0, 'setup writes the root .env in one place');
  assert.match(setup.slice(start, setup.indexOf(']);', start)), /\['NELEUS_PROFILE', newProfileName\(\)\]/);
  assert.equal(setup.split("'NELEUS_PROFILE'").length - 1, 1, 'and nowhere else, so an existing .env is never given one');
});

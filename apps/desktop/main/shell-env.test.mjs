/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The terminal's environment filter (shell-env.cjs). Run: node --test apps/desktop/main/shell-env.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import shellEnv from './shell-env.cjs';

const { terminalEnv, dotenvNames } = shellEnv;

const OS = {
  Path: 'C:\\Windows\\system32;C:\\Program Files\\nodejs;C:\\Program Files\\Git\\cmd',
  PATH: '/usr/bin:/bin', HOME: '/home/u', USERPROFILE: 'C:\\Users\\u', TEMP: 'C:\\Temp', TMP: 'C:\\Temp',
  SystemRoot: 'C:\\Windows', ComSpec: 'C:\\Windows\\system32\\cmd.exe', LANG: 'en_GB.UTF-8', PATHEXT: '.COM;.EXE',
  CONTAINER_HOST: 'npipe:////./pipe/podman-machine-default',
};

test('the OS environment a shell needs passes unchanged', () => {
  assert.deepEqual(terminalEnv(OS), OS);
});

test('every name the .env set is dropped, whatever it is called', () => {
  const env = { ...OS, OWNER_EMAIL: 'a@b.c', GRC_API_URL: 'http://127.0.0.1:3001' };
  const out = terminalEnv(env, dotenvNames('OWNER_EMAIL=a@b.c\n# a comment\nGRC_API_URL=http://127.0.0.1:3001\n'));
  assert.deepEqual(out, OS);
});

test('secret-shaped and app names are dropped even when no .env named them', () => {
  const secrets = {
    NELEUS_AUDIT_KEY: 'a'.repeat(64), NELEUS_SHELL: 'pwsh', neleus_lower: 'x', JWT_SECRET: 's', GITHUB_TOKEN: 't',
    OPENAI_API_KEY: 'k', PGPASSWORD: 'p', DB_PASSWORD_FILE: 'f', DATABASE_URL: 'postgres://u:p@h/db',
    MIGRATION_DATABASE_URL: 'postgres://o:p@h/db', SENTRY_DSN: 'https://k@s/1',
  };
  const out = terminalEnv({ ...OS, ...secrets });
  assert.deepEqual(out, OS);
  for (const k of Object.keys(secrets)) assert.equal(k in out, false, `${k} must not reach a terminal`);
});

test('names compare case-insensitively (Windows environment names are)', () => {
  const out = terminalEnv({ ...OS, Owner_Email: 'a@b.c', database_url: 'x' }, ['OWNER_EMAIL']);
  assert.deepEqual(out, OS);
});

test('a name in keepNames passes even when it matches, and only that one', () => {
  const env = { ...OS, NELEUS_PTY_JOB_MEMORY_MB: '4096', NELEUS_AUDIT_KEY: 'k' };
  const out = terminalEnv(env, ['NELEUS_PTY_JOB_MEMORY_MB'], ['NELEUS_PTY_JOB_MEMORY_MB']);
  assert.equal(out.NELEUS_PTY_JOB_MEMORY_MB, '4096');
  assert.equal('NELEUS_AUDIT_KEY' in out, false);
});

test('the input is not changed, and an empty or missing input gives an empty environment', () => {
  const env = { ...OS, NELEUS_AUDIT_KEY: 'k' };
  terminalEnv(env);
  assert.equal(env.NELEUS_AUDIT_KEY, 'k');
  assert.deepEqual(terminalEnv({}), {});
  assert.deepEqual(terminalEnv(undefined), {});
});

test('dotenvNames reads the names of a .env text and survives junk', () => {
  assert.deepEqual(dotenvNames('A=1\nexport B="two"\n\n# C=3\n').sort(), ['A', 'B']);
  assert.deepEqual(dotenvNames(''), []);
  assert.deepEqual(dotenvNames(undefined), []);
});

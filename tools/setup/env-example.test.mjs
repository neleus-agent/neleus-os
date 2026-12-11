/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Every key setup writes into apps/api/.env is documented in apps/api/.env.example, so an install by hand
// can set what setup sets. Run: node --test tools/setup/env-example.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../../packages/repo-root/index.mjs';

const ROOT = repoRoot();
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

/** The keys of the env file setup writes for the API: the [KEY, value] pairs of its writeEnvFile(apiEnv, ...) call. */
export function apiEnvKeys(setupText) {
  const start = setupText.indexOf('writeEnvFile(apiEnv,');
  if (start < 0) throw new Error('setup no longer calls writeEnvFile(apiEnv, ...): update this test');
  const end = setupText.indexOf(']);', start);
  return [...setupText.slice(start, end).matchAll(/\[\s*'([A-Z][A-Z0-9_]*)'\s*,/g)].map((m) => m[1]);
}
/** The keys .env.example documents, set or commented out (KEY=... or # KEY=...). */
export function documentedKeys(exampleText) {
  return new Set([...exampleText.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]));
}

test('every key setup writes to apps/api/.env is in apps/api/.env.example', () => {
  const keys = apiEnvKeys(read('tools/setup/neleus-setup.mjs'));
  assert.ok(keys.length >= 10, `found only ${keys.length} keys in setup's API env list`);
  const documented = documentedKeys(read('apps/api/.env.example'));
  assert.deepEqual(keys.filter((k) => !documented.has(k)), []);
});

test('a key missing from the example is reported', () => {
  const keys = apiEnvKeys("writeEnvFile(apiEnv, ['x'], [\n  ['PORT', '1'],\n  ['PLANTED_KEY', 'y'],\n]);");
  assert.deepEqual(keys.filter((k) => !documentedKeys('PORT=1\n# OTHER=2\n').has(k)), ['PLANTED_KEY']);
});

/** What setup connects to: its database name, default port and the two roles' names. */
export function setupDbTarget(setupText) {
  const db = (setupText.match(/^const APP_DB = '([^']+)'/m) ?? [])[1];
  const port = (setupText.match(/^const DEFAULTS = \{[^}\n]*\bdbPort: (\d+)\b/m) ?? [])[1];
  const app = (setupText.match(/\['DATABASE_URL', dbUrl\('([^']+)'/) ?? [])[1];
  const owner = (setupText.match(/const ownerUrl = dbUrl\('([^']+)'/) ?? [])[1];
  if (!db || !port || !app || !owner) throw new Error('setup no longer names APP_DB / db-port / the roles as this test reads them: update it');
  return { db, port, app, owner };
}
/** The database URLs .env.example shows (DATABASE_URL and the commented MIGRATION_DATABASE_URL), as { user, port, db }. */
export function exampleDbTargets(exampleText) {
  return Object.fromEntries([...exampleText.matchAll(/^#?\s*(DATABASE_URL|MIGRATION_DATABASE_URL)="?([^"\r\n]+)/gm)].map(([, k, v]) => {
    const u = new URL(v);
    return [k, { user: u.username, port: u.port, db: u.pathname.replace(/^\//, '') }];
  }));
}

test('the example names the database, port and roles setup creates', () => {
  const s = setupDbTarget(read('tools/setup/neleus-setup.mjs'));
  const e = exampleDbTargets(read('apps/api/.env.example'));
  assert.deepEqual(e.DATABASE_URL, { user: s.app, port: s.port, db: s.db });
  assert.deepEqual(e.MIGRATION_DATABASE_URL, { user: s.owner, port: s.port, db: s.db });
});

test('an example naming another database is reported', () => {
  const e = exampleDbTargets('DATABASE_URL="postgresql://user:password@localhost:5432/neleus"\n');
  assert.notDeepEqual(e.DATABASE_URL, { user: 'neleus_app', port: '5433', db: 'neleus_grc' });
});

/** The install mode setup writes (its INSTALL_MODE constant) and how many env files it writes it to. */
export function setupInstallMode(setupText) {
  const mode = (setupText.match(/^const INSTALL_MODE = '([^']+)'/m) ?? [])[1] ?? null;
  const literal = [...setupText.matchAll(/\['NELEUS_INSTALL_MODE',\s*'([^']*)'\]/g)].map((m) => m[1]);
  const uses = (setupText.match(/\['NELEUS_INSTALL_MODE',\s*INSTALL_MODE\]/g) ?? []).length;
  return { mode, literal, uses };
}
const exampleMode = (t) => (t.match(/^NELEUS_INSTALL_MODE=(\S+)/m) ?? [])[1] ?? null;

test('setup writes ONE install mode to both the API and the brain, the example shows it, and it admits the Personal floor', () => {
  const s = setupInstallMode(read('tools/setup/neleus-setup.mjs'));
  assert.equal(s.mode, 'full');
  assert.deepEqual(s.literal, [], 'no env file gets its own literal mode');
  assert.equal(s.uses, 2, 'apps/api/.env and the root .env both carry it');
  assert.equal(exampleMode(read('apps/api/.env.example')), s.mode);
});

test('plant: a business-only stamp on one file is reported', () => {
  const planted = "const INSTALL_MODE = 'full';\n['NELEUS_INSTALL_MODE', INSTALL_MODE],\n['NELEUS_INSTALL_MODE', 'business'],\n";
  const s = setupInstallMode(planted);
  assert.notDeepEqual(s.literal, []);
  assert.notEqual(s.uses, 2);
  assert.notEqual(exampleMode('NELEUS_INSTALL_MODE=business\n'), s.mode);
});

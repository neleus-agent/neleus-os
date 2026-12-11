/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The install's state checks: the supported Node.js range, an install that never finished, stale audit anchors,
// the API port the desktop is told, and the Linux sandbox decision. Run: node --test tools/setup/install-checks.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  nodeVersionProblem, installState, writeInstallStamp, INSTALL_STAMP, archiveStaleAnchors, ANCHOR_FILE,
  envFileText, apiPortProblem, linuxSandboxAction, readLinuxSandboxState, apparmorProfileName, apparmorProfileText,
  legacyInstallComplete, adoptLegacyInstall, neleusRunning, RUNNING_NEXT, envWithAdded,
  unknownArgs, unknownArgsProblem, resolveInstall, withDbAddress, installRecordEntries, withInstallRecord,
  emptyDatabaseProblem, unfinishedMigrationProblem, seedOrgName,
  apiPortTakenProblem, NPM_CI_ARGS, desktopBinaryState, desktopBinaryAction, licenceAcceptanceRecord,
} from './install-checks.mjs';
import { desktopDownloadFailedMessage } from './net-retry.mjs';
import { parseEnvText, apiPort } from '../dev.mjs';
import { repoRoot } from '../../packages/repo-root/index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const setupSrc = fs.readFileSync(path.join(HERE, 'neleus-setup.mjs'), 'utf8');

test('the first owner password is stored before the owner is created', () => {
  const stored = setupSrc.indexOf("writeSecret('owner-password'");
  assert.ok(stored > 0 && stored < setupSrc.indexOf("'prisma/seed.ts'"), 'a setup stopped in between must leave the password on disk');
  assert.equal(setupSrc.split("writeSecret('owner-password'").length, 2, 'written in one place');
});
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `neleus-${name}-`));

test('Node.js: 22.19 up to 24.x are supported; 22.18 and 25.0 are refused', () => {
  for (const v of ['22.19.0', '22.21.1', '23.0.0', '24.0.0', '24.16.0', 'v24.1.0']) assert.equal(nodeVersionProblem(v), null, v);
  for (const v of ['20.18.0', '22.0.0', '22.18.0', '22.18.9']) assert.match(nodeVersionProblem(v), /too old/, v);
  for (const v of ['25.0.0', '26.1.0']) assert.match(nodeVersionProblem(v), /newer than this release supports/, v);
  assert.match(nodeVersionProblem('22.18.0'), /22\.19 or later, below 25 \(24 LTS recommended\)/, 'the message names the range');
  assert.match(nodeVersionProblem('x'), /cannot read/);
});

test('setup preflight uses the range check, not the major alone', () => {
  assert.match(setupSrc, /const nodeProblem = nodeVersionProblem\(process\.versions\.node\);\s*if \(nodeProblem\) fail\(/);
});

test('every first-party package that ships declares the same Node.js range', () => {
  const root = repoRoot();
  const pkgs = ['package.json', ...['llm', 'grc-write', 'analytics-read', 'delegate'].map((c) => `catalogue/connectors/${c}/package.json`)];
  for (const p of pkgs) {
    const f = path.join(root, p);
    if (!fs.existsSync(f)) continue;
    assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).engines?.node, '>=22.19 <25', p);
  }
});

test('an install with no stamp (stopped half way) is incomplete; the stamp makes it complete; a new lockfile makes it stale', () => {
  const dir = tmp('install');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}\n');
  assert.equal(installState(dir), 'absent');
  fs.mkdirSync(path.join(dir, 'node_modules', 'electron'), { recursive: true });
  assert.equal(installState(dir), 'incomplete', 'a node_modules without the stamp is not installed');
  writeInstallStamp(dir);
  assert.ok(fs.existsSync(path.join(dir, 'node_modules', INSTALL_STAMP)));
  assert.equal(installState(dir), 'complete');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3}\r\n');
  assert.equal(installState(dir), 'complete', 'line endings alone do not change the lockfile');
  fs.writeFileSync(path.join(dir, 'package-lock.json'), '{"lockfileVersion":3,"x":1}\n');
  assert.equal(installState(dir), 'stale');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('setup writes the install stamp only after npm ci succeeded, and installs whatever is not complete', () => {
  assert.match(setupSrc, /if \(r\.ok\) \{ writeInstallStamp\(cwd\); return; \}/);
  assert.equal(setupSrc.split('writeInstallStamp(').length - 1, 1, 'one writer of the stamp');
  assert.match(setupSrc, /const state = installState\(dir\);\s*if \(state === 'complete'\) \{ info\(`\$\{label\}: installed`\); continue; \}/);
});

test('an install from before the stamp is stamped when npm\'s own record shows it complete, reinstalled otherwise', () => {
  const dir = tmp('legacy');
  const lock = { lockfileVersion: 3, packages: { '': { name: 'x' }, 'node_modules/a': { version: '1.0.0' }, 'node_modules/b/node_modules/c': { version: '2.0.0' }, 'node_modules/opt': { version: '3.0.0', optional: true } } };
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify(lock));
  for (const p of ['node_modules/a', 'node_modules/b/node_modules/c']) { fs.mkdirSync(path.join(dir, p), { recursive: true }); fs.writeFileSync(path.join(dir, p, 'package.json'), '{}'); }
  assert.equal(installState(dir), 'incomplete');
  assert.equal(adoptLegacyInstall(dir), false, 'no record of a finished install: not adopted');
  const done = { lockfileVersion: 3, packages: { 'node_modules/a': { version: '1.0.0' }, 'node_modules/b/node_modules/c': { version: '2.0.0' } } };
  const record = path.join(dir, 'node_modules', '.package-lock.json');
  fs.writeFileSync(record, JSON.stringify({ ...done, packages: { ...done.packages, 'node_modules/a': { version: '0.9.0' } } }));
  assert.equal(legacyInstallComplete(dir), false, 'a package at another version: not complete');
  fs.writeFileSync(record, JSON.stringify(done));
  fs.rmSync(path.join(dir, 'node_modules/b/node_modules/c/package.json'));
  assert.equal(legacyInstallComplete(dir), false, 'a recorded package missing on disk: not complete');
  fs.writeFileSync(path.join(dir, 'node_modules/b/node_modules/c/package.json'), '{}');
  assert.equal(legacyInstallComplete(dir), true, 'complete; an optional package that is absent does not count');
  assert.equal(adoptLegacyInstall(dir), true);
  assert.equal(installState(dir), 'complete', 'stamped, so the next run does not reinstall');
  assert.equal(adoptLegacyInstall(dir), false, 'only an unstamped install is adopted');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a reinstall is refused while Neleus runs: the API port, or a brain on a port its token file names', async () => {
  const root = tmp('running');
  const openPorts = new Set();
  const open = async (p) => openPorts.has(p);
  assert.equal(await neleusRunning({ root, apiPort: 3999, open }), null, 'nothing listening, no var/: not running');
  fs.mkdirSync(path.join(root, 'var'));
  fs.writeFileSync(path.join(root, 'var', 'brain-loopback-token-4777'), 'x');
  assert.equal(await neleusRunning({ root, apiPort: 3999, open }), null, 'a token file whose brain is gone does not count');
  openPorts.add(4777);
  assert.match(await neleusRunning({ root, apiPort: 3999, open }), /a brain answers on port 4777/);
  openPorts.clear(); openPorts.add(3999);
  assert.match(await neleusRunning({ root, apiPort: 3999, open }), /API port 3999/);
  assert.equal(RUNNING_NEXT, 'Close Neleus, then run setup again.');
  fs.rmSync(root, { recursive: true, force: true });
});

test('setup adopts a complete unstamped install, and checks Neleus is not running before any reinstall', () => {
  const main = /const state = installState\(dir\);[\s\S]{0,200}?if \(adoptLegacyInstall\(dir\)\) \{[^\n]*continue; \}\s*await notWhileRunning\(\);[\s\S]{0,200}?npmCi\(dir, label/;
  assert.match(setupSrc, main, 'root and apps/api: adopt, else check, then install');
  assert.match(setupSrc, /state !== 'complete' && !adoptLegacyInstall\(cwd\)\)\) \{[\s\S]{0,250}?await notWhileRunning\(\);[\s\S]{0,120}?npmCi\(cwd, /, 'connectors: the same');
  assert.match(setupSrc, /if \(why\) fail\([^\n]*, RUNNING_NEXT\);/, 'the refusal says to close Neleus');
  assert.equal(setupSrc.split('npmCi(').length - 1, 3, 'the definition and two calls: no install path skips the check');
});

test('a --no-compose re-run declares the database on an existing .env, adding one line and changing nothing else', () => {
  const crlf = '# written by setup\r\n\r\nNELEUS_INSTALL_MODE="full"\r\nNELEUS_AUDIT_KEY="abc"\r\n';
  assert.equal(envWithAdded(crlf, 'NELEUS_DB_EXTERNAL', '1'), `${crlf}NELEUS_DB_EXTERNAL="1"\r\n`);
  assert.equal(envWithAdded('A=1', 'NELEUS_DB_EXTERNAL', '1'), 'A=1\nNELEUS_DB_EXTERNAL="1"\n', 'a file without a final newline gets one first');
  assert.equal(envWithAdded('A=1\nNELEUS_DB_EXTERNAL=0\n', 'NELEUS_DB_EXTERNAL', '1'), null, 'a value already set is left as it is');
  // The line is part of the install record, which setup adds once the database has answered.
  assert.deepEqual(installRecordEntries({ dbHost: 'db.example', dbPort: 5432, external: true, org: 'Acme' }).find(([k]) => k === 'NELEUS_DB_EXTERNAL'), ['NELEUS_DB_EXTERNAL', '1']);
});

// ── the install record: setup remembers how the install was made ────────────────────────────────────────────
const DEFAULTS = { org: 'My Organisation', dbHost: '127.0.0.1', dbPort: 5433, container: 'neleus-db', project: 'neleus' };
const URL_5433 = 'postgresql://neleus_app:abc@127.0.0.1:5433/neleus_grc?schema=public';
const RECORD = { NELEUS_DB_HOST: '127.0.0.1', NELEUS_DB_PORT: '5544', NELEUS_DB_CONTAINER: 'acme-db', NELEUS_COMPOSE_PROJECT: 'acme', NELEUS_CONTAINER_ENGINE: 'docker', NELEUS_ORG_NAME: 'Acme Ltd' };
const resolve = (given, over = {}) => resolveInstall({ given, defaults: DEFAULTS, rootEnv: {}, apiEnv: {}, reached: false, ...over });

test('an option setup does not know is refused with the list of the ones it knows', () => {
  assert.deepEqual(unknownArgs(['--owner-email', 'a@b.co', '--no-compose', '--org', 'Your company', '--db-port', '5434']), []);
  assert.deepEqual(unknownArgs(['--no-compos']), ['--no-compos'], 'a misspelt switch');
  assert.deepEqual(unknownArgs(['--db-port=5434']), ['--db-port=5434'], 'the = form is not read, so it is not accepted');
  assert.deepEqual(unknownArgs(['--org', 'Your', 'company']), ['company'], 'a value with a space that was not quoted');
  assert.deepEqual(unknownArgs(['--org', '--check']), [], 'an option without its value does not swallow the next one');
  assert.equal(unknownArgsProblem(['--check', '--accept-licence']), null);
  const lines = unknownArgsProblem(['--no-compos', '--dbport', '5434']);
  assert.match(lines[0], /--no-compos --dbport 5434/);
  for (const known of ['--owner-email <value>', '--db-port <value>', '--db-container <value>', '--compose-project <value>', '--no-compose', '--skip-install', '--check', '--accept-licence']) assert.ok(lines[1].includes(known), known);
  assert.match(setupSrc, /const unknown = unknownArgsProblem\(argv\);\s*if \(unknown\) \{[\s\S]{0,120}?process\.exit\(1\);/, 'setup stops on it before anything else');
  assert.ok(setupSrc.indexOf('unknownArgsProblem(argv)') < setupSrc.indexOf('async function main()'), 'at start, before the licence prompt');
});

test('a run without options reads every option from the install record', () => {
  const r = resolve({}, { rootEnv: RECORD, apiEnv: { DATABASE_URL: URL_5433.replace('5433', '5544') }, reached: true });
  assert.equal(r.problem, null);
  assert.equal(r.reconcile, false);
  assert.deepEqual(r.opt, { dbHost: '127.0.0.1', dbPort: 5544, container: 'acme-db', project: 'acme', external: false, engine: 'docker', orgTyped: false, org: 'Acme Ltd' });
  const ext = resolve({}, { rootEnv: { NELEUS_DB_HOST: 'db.example', NELEUS_DB_PORT: '5432', NELEUS_DB_EXTERNAL: '1' }, reached: true });
  assert.equal(ext.opt.external, true, 'a database you run yourself stays one without --no-compose');
  assert.deepEqual([ext.opt.dbHost, ext.opt.dbPort], ['db.example', 5432]);
  assert.deepEqual(resolve({}).opt, { dbHost: '127.0.0.1', dbPort: 5433, container: 'neleus-db', project: 'neleus', external: false, engine: undefined, orgTyped: false, org: 'My Organisation' }, "a first run: setup's defaults");
  // An install from before the record: the address in apps/api/.env is the one it was made with.
  assert.equal(resolve({}, { apiEnv: { DATABASE_URL: URL_5433.replace('5433', '5544') }, reached: true }).opt.dbPort, 5544);
});

test('REFUSAL: an option that disagrees with the record names both values and how to change it on purpose', () => {
  const on = (given) => resolve(given, { rootEnv: RECORD, reached: true }).problem;
  assert.match(on({ dbPort: '5434' }).msg, /the database port 5544 \(\.env NELEUS_DB_PORT\), not --db-port 5434/);
  assert.match(on({ dbPort: '5434' }).next, /without --db-port\. To move this install on purpose: change the address in NELEUS_DB_HOST and NELEUS_DB_PORT in \.env[^,]*, in DATABASE_URL in apps\/api\/\.env and in secrets\/system-database-url/);
  assert.match(on({ dbHost: 'db.example' }).msg, /the database host 127\.0\.0\.1 .*not --db-host db\.example/);
  assert.match(on({ container: 'neleus-db' }).msg, /the database container acme-db \(\.env NELEUS_DB_CONTAINER\), not --db-container neleus-db/);
  assert.match(on({ project: 'neleus' }).msg, /the compose project acme \(\.env NELEUS_COMPOSE_PROJECT\), not --compose-project neleus/);
  assert.match(on({ project: 'neleus' }).next, /change NELEUS_COMPOSE_PROJECT in \.env/);
  assert.match(on({ noCompose: true }).msg, /its own database container, not --no-compose/);
  assert.equal(on({ dbPort: '5544', container: 'acme-db', project: 'acme', dbHost: '127.0.0.1' }), null, 'the same values typed again are fine');
  assert.equal(on({ org: 'New name' }), null, 'a typed organisation name is a rename, not a conflict');
  // Before the record: the address a reached database was set up with binds the same way.
  const legacy = resolve({ dbPort: '5434' }, { apiEnv: { DATABASE_URL: URL_5433 }, reached: true });
  assert.match(legacy.problem.msg, /the database port 5433 \(DATABASE_URL in apps\/api\/\.env\), not --db-port 5434/);
  assert.equal(legacy.reconcile, false, 'a working install is never rewritten');
  assert.match(resolve({ dbPort: 'abc' }).problem.msg, /--db-port abc is not a port number/);
  assert.match(setupSrc, /if \(!OPT\.check && INSTALL\.problem\) fail\(INSTALL\.problem\.msg, INSTALL\.problem\.next\);/, 'setup refuses in preflight, before it writes anything');
});

test('a first run that failed on a taken port is not frozen: the address follows the next run until a database answers', () => {
  // Run 1 wrote apps/api/.env for 5433 and never reached a database. Run 2 is typed with --db-port 5434.
  const r = resolve({ dbPort: '5434' }, { apiEnv: { DATABASE_URL: URL_5433 } });
  assert.equal(r.problem, null);
  assert.equal(r.opt.dbPort, 5434);
  assert.equal(r.reconcile, true, 'apps/api/.env is brought to this run');
  assert.equal(resolve({}, { apiEnv: { DATABASE_URL: URL_5433 } }).reconcile, false, 'nothing typed: the earlier address stands');
  assert.equal(resolve({ dbPort: '5433' }, { apiEnv: { DATABASE_URL: URL_5433 } }).reconcile, false);
  assert.equal(withDbAddress(URL_5433, 'db.example', 5434), 'postgresql://neleus_app:abc@db.example:5434/neleus_grc?schema=public');
  assert.equal(withDbAddress(`${URL_5433}&sslmode=verify-full&sslrootcert=C%3A%5Cca.pem`, '127.0.0.1', 5434), `${URL_5433.replace('5433', '5434')}&sslmode=verify-full&sslrootcert=C%3A%5Cca.pem`);
  // In setup: the rewrite happens only on reconcile, and the record is written only after the database answered.
  assert.match(setupSrc, /if \(fs\.existsSync\(apiEnv\) && INSTALL\.reconcile\) \{[\s\S]{0,500}?setEnvKeys\(text, \{\s*EXPECTED_DB_HOST: OPT\.dbHost, DATABASE_URL: withDbAddress\(/);
  assert.match(setupSrc, /info\('database answers'\);\s*recordInstall\(compose\);/);
  assert.equal(setupSrc.split('recordInstall(').length - 1, 2, 'the definition and that one call: nothing records earlier');
  assert.doesNotMatch(setupSrc.slice(setupSrc.indexOf('function secretsAndEnv()'), setupSrc.indexOf('function recordInstall(')), /NELEUS_DB_EXTERNAL'|NELEUS_DB_PORT'/, 'the env step writes no part of the record');
});

test('the record is written once into the existing .env, keeping its lines and line endings', () => {
  const entries = installRecordEntries({ dbHost: '127.0.0.1', dbPort: 5544, container: 'acme-db', project: 'acme', external: false, engine: 'docker', org: 'Acme Ltd' });
  assert.deepEqual(entries, [['NELEUS_DB_HOST', '127.0.0.1'], ['NELEUS_DB_PORT', '5544'], ['NELEUS_DB_CONTAINER', 'acme-db'], ['NELEUS_COMPOSE_PROJECT', 'acme'], ['NELEUS_CONTAINER_ENGINE', 'docker'], ['NELEUS_ORG_NAME', 'Acme Ltd']]);
  const before = '# written by setup\r\n\r\nNELEUS_AUDIT_KEY="abc"\r\nMY_OWN_LINE=1\r\n';
  const text = withInstallRecord(before, entries);
  assert.ok(text.startsWith(before), 'every existing line is kept');
  assert.ok(!/[^\r]\n/.test(text), 'CRLF kept');
  // What a later run reads back is what this run used.
  const again = resolveInstall({ given: {}, defaults: DEFAULTS, rootEnv: parseEnvText(text), apiEnv: {}, reached: true });
  assert.deepEqual([again.opt.dbPort, again.opt.container, again.opt.project, again.opt.engine, again.opt.org], [5544, 'acme-db', 'acme', 'docker', 'Acme Ltd']);
  // Written once: another run with other values changes nothing.
  const other = installRecordEntries({ dbHost: 'x', dbPort: 1, container: 'c', project: 'p', external: false, engine: 'podman', org: 'Other' });
  assert.equal(withInstallRecord(text, other), text);
  // Only a typed organisation name replaces the recorded one.
  assert.match(withInstallRecord(text, other, { orgTyped: true }), /\r\nNELEUS_ORG_NAME="Other"\r\n/);
  assert.equal(withInstallRecord(text, other, { orgTyped: true }).replace('NELEUS_ORG_NAME="Other"', 'NELEUS_ORG_NAME="Acme Ltd"'), text, 'and nothing else');
  // A database you run yourself has no container; a name the file cannot hold safely is left out.
  assert.deepEqual(installRecordEntries({ dbHost: 'db.example', dbPort: 5432, container: 'neleus-db', project: 'neleus', external: true, engine: undefined, org: 'Say "hi"' }).map(([k]) => k), ['NELEUS_DB_HOST', 'NELEUS_DB_PORT', 'NELEUS_DB_EXTERNAL']);
});

test('REFUSAL: an empty database is not a first install when this folder already holds one', () => {
  assert.equal(emptyDatabaseProblem({ applied: 0, earlierInstall: false, where: '127.0.0.1:5433' }), null, 'a first install');
  assert.equal(emptyDatabaseProblem({ applied: 41, earlierInstall: true, where: '127.0.0.1:5433' }), null, 'a re-run on its own database');
  const p = emptyDatabaseProblem({ applied: 0, earlierInstall: true, where: '127.0.0.1:5433' });
  assert.match(p.msg, /the database at 127\.0\.0\.1:5433 is empty, but this folder already holds a Neleus install/);
  assert.match(p.next, /nothing was changed/);
  assert.match(p.next, /"Start over" in INSTALL\.md/);
  // In setup: judged before the run is called a first install, so before anything is seeded or an anchor moves.
  const guard = setupSrc.indexOf('const empty = emptyDatabaseProblem({ applied: applied.length, earlierInstall: !!readSecret(\'system-database-url\')');
  const first = setupSrc.indexOf('firstInstall = applied.length === 0;');
  assert.ok(guard > 0 && guard < first && setupSrc.slice(guard, first).includes('if (empty) fail(empty.msg, empty.next);'));
  assert.ok(first < setupSrc.indexOf("writeSecret('system-database-url'"), 'the marker is written only after the first migration');
});

test('a migration that never finished stops setup with what to do, by whether the database holds data', () => {
  assert.equal(unfinishedMigrationProblem({ unfinished: [], applied: 3 }), null);
  const first = unfinishedMigrationProblem({ unfinished: ['0_init'], applied: 0 });
  assert.match(first.msg, /stopped in the middle of a database change \(0_init\)/);
  assert.match(first.next, /"Start over" in INSTALL\.md/);
  assert.match(unfinishedMigrationProblem({ unfinished: ['20270101_x'], applied: 3 }).next, /restore the backup setup took before that update/);
  assert.match(setupSrc, /const unfinished = unfinishedMigrationProblem\(\{ unfinished: migrations\.filter\(\(r\) => r\.finished_at === null\)[^\n]*\n\s*if \(unfinished\) fail\(unfinished\.msg, unfinished\.next\);/);
});

test('a later run never renames the organisation; a first install and a typed --org name it', () => {
  assert.equal(seedOrgName({ typed: false, tenantExists: true, org: 'My Organisation' }), undefined, 'a re-run without --org passes no name');
  assert.equal(seedOrgName({ typed: false, tenantExists: false, org: 'Acme Ltd' }), 'Acme Ltd', 'a first install names it');
  assert.equal(seedOrgName({ typed: true, tenantExists: true, org: 'New name' }), 'New name', 'a typed name renames');
  assert.match(setupSrc, /\.\.\.\(orgName \? \{ SEED_GROUP_NAME: orgName \} : \{\}\),/);
  assert.doesNotMatch(setupSrc, /SEED_GROUP_NAME: OPT\.org/);
  const seed = fs.readFileSync(path.join(repoRoot(), 'apps', 'api', 'prisma', 'seed.ts'), 'utf8');
  assert.match(seed, /update: GROUP_NAME \? \{ name: GROUP_NAME \} : \{\},/, 'the seed keeps the name of an existing tenant when none is given');
});

test('what setup and the API tell the user is true: the owner default, the closing lines, the licence record, a drifted database', () => {
  assert.match(setupSrc, /ownerEmail: normaliseEmail\(flag\('owner-email', process\.env\.NELEUS_OWNER_EMAIL \|\| storedOwnerEmail\)\)/, 'a later run needs no --owner-email');
  assert.match(setupSrc, /open Settings > Brain and pick a model server on this machine or add a model provider's API key/);
  assert.match(setupSrc, /firstInstall \? 'in secrets\/owner-password \(change it after your first sign-in\)' : 'the one you use now/);
  assert.match(setupSrc, /a random number for the record \(this is not your\r?\nInstall ID\)/);
  assert.doesNotMatch(setupSrc, /this installation's ID/);
  const guard = fs.readFileSync(path.join(repoRoot(), 'apps', 'api', 'src', 'config', 'envGuard.ts'), 'utf8');
  const drift = guard.split('\n').find((l) => l.includes('MIGRATION DRIFT'));
  assert.match(drift, /npm run setup/);
  assert.doesNotMatch(drift, /prisma migrate/);
});

test('stale anchors are moved aside to a timestamped .stale file, never deleted', () => {
  const api = tmp('anchors');
  assert.equal(archiveStaleAnchors(api), null, 'no file, nothing to do');
  fs.mkdirSync(path.join(api, 'var'));
  const body = '{"v":1,"anchors":{"_system":{"tipSeq":3}}}';
  fs.writeFileSync(path.join(api, 'var', ANCHOR_FILE), body);
  const now = new Date('2026-12-05T10:11:12.345Z');
  const moved = archiveStaleAnchors(api, now);
  assert.equal(path.basename(moved), 'audit-chain-anchors.2026-12-05T10-11-12-345Z.stale');
  assert.equal(fs.existsSync(path.join(api, 'var', ANCHOR_FILE)), false, 'the live file is gone, so the next verify starts fresh');
  assert.equal(fs.readFileSync(moved, 'utf8'), body, 'the old anchors are kept byte for byte');
  fs.writeFileSync(path.join(api, 'var', ANCHOR_FILE), 'second');
  const again = archiveStaleAnchors(api, now);
  assert.notEqual(again, moved, 'a second archive in the same millisecond does not overwrite the first');
  assert.equal(fs.readFileSync(moved, 'utf8'), body);
  fs.rmSync(api, { recursive: true, force: true });
});

test('setup archives the anchors when it writes a new audit key and when the database is new', () => {
  const env = setupSrc.indexOf("if (fs.existsSync(apiEnv)) info('apps/api/.env: existing, left unchanged');");
  const newKeyArchive = setupSrc.indexOf('archiveStaleAnchors(API)', env);
  assert.ok(env > 0 && newKeyArchive > env && newKeyArchive < setupSrc.indexOf("['AUDIT_CHAIN_KEY'"), 'before the new apps/api/.env is written');
  assert.match(setupSrc, /firstInstall = applied\.length === 0;[\s\S]{0,300}if \(firstInstall\) \{\s*const moved = archiveStaleAnchors\(API\);/);
});

test('a non-default API port round-trips: setup writes it, the desktop and dev read the same port', () => {
  assert.match(setupSrc, /\['NELEUS_SIDECAR_PORT', String\(apiListenPort\(\)\)\]/, 'the root .env carries the API port');
  const dir = tmp('port');
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, envFileText(['written by setup'], [['NELEUS_INSTALL_MODE', 'full'], ['NELEUS_SIDECAR_PORT', '3002']]));
  // The desktop reads it exactly so: process.loadEnvFile, then Number(NELEUS_SIDECAR_PORT || 3001).
  const env = { ...process.env };
  delete env.NELEUS_SIDECAR_PORT;
  const r = spawnSync(process.execPath, ['-e', 'process.loadEnvFile(process.argv[1]); process.stdout.write(String(Number(process.env.NELEUS_SIDECAR_PORT || 3001)))', file], { env, encoding: 'utf8' });
  assert.equal(r.stdout, '3002');
  assert.equal(apiPort(parseEnvText(envFileText([], [['PORT', '3002']]))), 3002, 'dev reads the API port setup wrote');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the API port and the desktop port must agree; --api-port never silently differs from the install', () => {
  assert.equal(apiPortProblem({ requested: 3002, explicit: true, apiEnv: null, rootEnv: null }), null, 'first install');
  assert.equal(apiPortProblem({ requested: 3001, explicit: false, apiEnv: { PORT: '3001' }, rootEnv: {} }), null, 'an older install on the default port');
  assert.equal(apiPortProblem({ requested: 3001, explicit: false, apiEnv: { PORT: '3002' }, rootEnv: { NELEUS_SIDECAR_PORT: '3002' } }), null);
  const drift = apiPortProblem({ requested: 3001, explicit: false, apiEnv: { PORT: '3002' }, rootEnv: {} });
  assert.match(drift.msg, /listens on port 3002/);
  assert.match(drift.next, /NELEUS_SIDECAR_PORT="3002"/);
  const changed = apiPortProblem({ requested: 3005, explicit: true, apiEnv: { PORT: '3002' }, rootEnv: { NELEUS_SIDECAR_PORT: '3002' } });
  assert.match(changed.msg, /already sets PORT=3002, not --api-port 3005/);
});

test('Linux sandbox: the profile is needed only on Linux, with the restriction on, an unprivileged chrome-sandbox and no profile', () => {
  const need = { platform: 'linux', electronPresent: true, restrictUserns: '1\n', sandboxOwner: 1000, sandboxMode: 0o100755, profileInstalled: false };
  assert.equal(linuxSandboxAction(need), 'profile');
  assert.equal(linuxSandboxAction({ ...need, platform: 'win32' }), 'none', 'not Linux');
  assert.equal(linuxSandboxAction({ ...need, electronPresent: false }), 'none', 'no Electron binary (setup was told to leave it out)');
  assert.equal(linuxSandboxAction({ ...need, restrictUserns: '0\n' }), 'none', 'namespaces not restricted');
  assert.equal(linuxSandboxAction({ ...need, restrictUserns: null }), 'none', 'a kernel without the switch');
  assert.equal(linuxSandboxAction({ ...need, sandboxOwner: 0, sandboxMode: 0o104755 }), 'none', 'chrome-sandbox is setuid root 4755');
  assert.equal(linuxSandboxAction({ ...need, sandboxOwner: 0, sandboxMode: 0o100755 }), 'profile', 'root-owned but not setuid');
  assert.equal(linuxSandboxAction({ ...need, sandboxOwner: 1000, sandboxMode: 0o104755 }), 'profile', 'setuid but not root-owned');
  assert.equal(linuxSandboxAction({ ...need, profileInstalled: true }), 'none', 'the profile is in place');
});

test('Linux sandbox: the state is read from this machine, and the profile names the real Electron path', () => {
  const root = tmp('sandbox root');
  const etc = tmp('apparmor');
  const proc = tmp('proc');
  const dist = path.join(root, 'node_modules', 'electron', 'dist');
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(path.join(dist, 'electron'), '');
  fs.writeFileSync(path.join(dist, 'chrome-sandbox'), '');
  fs.writeFileSync(path.join(proc, 'apparmor_restrict_unprivileged_userns'), '1\n');
  let st = readLinuxSandboxState(root, { platform: 'linux', etc, proc });
  assert.equal(st.electron, path.join(dist, 'electron'));
  assert.equal(st.electronPresent, true);
  assert.equal(st.profileInstalled, false);
  if (process.platform === 'linux') assert.equal(linuxSandboxAction(st), 'profile');
  const text = apparmorProfileText(st.electron);
  const name = apparmorProfileName(st.electron);
  assert.ok(text.includes(`profile ${name} "${st.electron}" flags=(unconfined) {`), 'the profile names the absolute path, quoted');
  assert.match(text, /^abi <abi\/4\.0>,$/m);
  assert.match(text, /^ {2}userns,$/m);
  assert.notEqual(name, apparmorProfileName('/other/install/node_modules/electron/dist/electron'), 'one profile per install folder');
  fs.writeFileSync(path.join(etc, name), text);
  st = readLinuxSandboxState(root, { platform: 'linux', etc, proc });
  assert.equal(st.profileInstalled, true);
  assert.equal(linuxSandboxAction(st), 'none');
  fs.writeFileSync(path.join(etc, name), apparmorProfileText('/moved/node_modules/electron/dist/electron'));
  assert.equal(readLinuxSandboxState(root, { platform: 'linux', etc, proc }).profileInstalled, false, 'a profile for another path does not count');
  for (const d of [root, etc, proc]) fs.rmSync(d, { recursive: true, force: true });
});

test('setup hands the proxy variables to the rg/fd download', () => {
  assert.match(setupSrc, /'provision-sovereign-tools\.mjs'\)\], \{ stream: true, allowFail: true, env: proxyEnv\(process\.env\) \}\)/);
});

test('setup checks the sandbox after the root install and never switches it off', () => {
  const dep = setupSrc.indexOf('async function dependencies()');
  const call = setupSrc.indexOf('linuxSandbox();', dep);
  assert.ok(call > setupSrc.indexOf("npmCi(dir, label, { stream: true });", dep), 'after the root install');
  assert.ok(call < setupSrc.indexOf("run(process.execPath, [prismaCli, 'generate']", dep));
  assert.doesNotMatch(setupSrc, /--no-sandbox/);
});

// The electron package downloads its binary at the first start unless something fetched it before. Setup does.
test('desktop program: the binary counts as installed only the way the electron package itself decides at start', () => {
  const root = tmp('desktop binary');
  const pkg = path.join(root, 'node_modules', 'electron');
  fs.mkdirSync(path.join(pkg, 'dist'), { recursive: true });
  for (const [platform, exe] of [['linux', 'electron'], ['win32', 'electron.exe']]) {
    const file = path.join(pkg, 'dist', exe);
    let st = desktopBinaryState(root, { platform });
    assert.equal(st.file, file);
    assert.equal(st.installScript, path.join(pkg, 'install.js'));
    assert.equal(st.present, false, 'after npm ci: no binary');
    fs.writeFileSync(file, '');
    assert.equal(desktopBinaryState(root, { platform }).present, false, 'a binary the package does not name would still be downloaded at start');
    fs.writeFileSync(path.join(pkg, 'path.txt'), exe);
    assert.equal(desktopBinaryState(root, { platform }).present, true);
    fs.rmSync(file);
    assert.equal(desktopBinaryState(root, { platform }).present, false, 'named but missing');
    fs.rmSync(path.join(pkg, 'path.txt'));
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('desktop program: setup downloads a missing binary, unless told to leave it out or not to install', () => {
  assert.equal(desktopBinaryAction({ present: true, skipEnv: undefined, install: true }), 'present');
  assert.equal(desktopBinaryAction({ present: true, skipEnv: '1', install: false }), 'present');
  assert.equal(desktopBinaryAction({ present: false, skipEnv: undefined, install: true }), 'fetch', 'a normal install fetches it');
  assert.equal(desktopBinaryAction({ present: false, skipEnv: '', install: true }), 'fetch', 'an empty variable is not a choice');
  assert.equal(desktopBinaryAction({ present: false, skipEnv: '1', install: true }), 'skip');
  assert.equal(desktopBinaryAction({ present: false, skipEnv: undefined, install: false }), 'refuse', '--skip-install never downloads, and never passes without the binary');
});

test('desktop program: setup fetches it in the install step, checks it is there, and only then checks the sandbox', () => {
  const dep = setupSrc.indexOf('async function dependencies()');
  const fetchCall = setupSrc.indexOf('desktopBinary();', dep);
  assert.ok(fetchCall > setupSrc.indexOf('npmCi(dir, label, { stream: true });', dep), 'after the root install');
  assert.ok(fetchCall < setupSrc.indexOf('linuxSandbox();', dep), 'before the sandbox check, which reads the binary');
  const fn = setupSrc.slice(setupSrc.indexOf('function desktopBinary()'), setupSrc.indexOf('function linuxSandbox()'));
  assert.match(fn, /run\(process\.execPath, \[st\.installScript\], \{ stream: true, allowFail: true, env: proxyEnv\(process\.env\) \}\)\.code === 0 && desktopBinaryState\(ROOT\)\.present/,
    'the package\'s own install script, through node, with the proxy variables; then the binary must be there');
  assert.match(fn, /if \(!r\.ok\) fail\(desktopDownloadFailedMessage\(process\.env\)\)/, 'a failed download stops setup');
  assert.match(fn, /skipEnv: process\.env\.ELECTRON_SKIP_BINARY_DOWNLOAD, install: OPT\.install/);
});

test('desktop program: a failed download names the host in plain words, and what a proxy must allow', () => {
  const plain = desktopDownloadFailedMessage({});
  assert.match(plain, /could not download the desktop program \(Electron\) from github\.com/);
  assert.match(plain, /run npm run setup again$/);
  const proxied = desktopDownloadFailedMessage({ HTTPS_PROXY: 'http://proxy.example:3128' });
  assert.match(proxied, /NODE_EXTRA_CA_CERTS/);
  assert.match(proxied, /Behind a proxy/);
  for (const m of [plain, proxied]) assert.doesNotMatch(m, /[\u2013\u2014]|\bat \w+ \(|Error:/, 'no dash, no stack trace');
});

test('every install-time download and its host is listed in setup --help and in INSTALL.md', () => {
  const help = setupSrc.split('*/')[1];
  const install = fs.readFileSync(path.join(repoRoot(), 'INSTALL.md'), 'utf8');
  const proxy = install.slice(install.indexOf('### Behind a proxy'), install.indexOf('## Update'));
  for (const text of [help, proxy]) {
    for (const host of ['registry.npmjs.org', 'github.com', 'release-assets.githubusercontent.com', 'binaries.prisma.sh', 'docker.io']) assert.ok(text.includes(host), host);
    for (const what of ['ripgrep', 'fd', 'Electron', 'node-pty', 'pnpm', 'prisma']) assert.ok(text.includes(what), what);
  }
  assert.doesNotMatch(install, /nothing else is fetched at run time/, 'the old sentence named two downloads only');
});

test('npm ci always installs the devDependencies, whatever the environment says, and the advice says the same', () => {
  assert.ok(NPM_CI_ARGS.includes('--include=dev'));
  assert.equal(NPM_CI_ARGS[0], 'ci');
  assert.match(setupSrc, /run\('npm', NPM_CI_ARGS, /);
  assert.doesNotMatch(setupSrc, /\['ci',/, 'no npm ci beside the one that names the devDependencies');
  for (const advice of setupSrc.match(/run: npm ci [^']*/g) || []) assert.match(advice, /--include=dev/, advice);
});

test('a busy API port on an install that never ran is another program, not Neleus', () => {
  assert.equal(apiPortTakenProblem({ apiEnvPresent: false, apiPort: 3001, portBusy: false }), null);
  assert.equal(apiPortTakenProblem({ apiEnvPresent: true, apiPort: 3001, portBusy: true }), null, 'an existing install: the running check decides');
  const p = apiPortTakenProblem({ apiEnvPresent: false, apiPort: 3001, portBusy: true });
  assert.match(p.msg, /port 3001 is already in use by another program/);
  assert.match(p.next, /--api-port 3002/);
  assert.doesNotMatch(`${p.msg} ${p.next}`, /Close Neleus|Neleus is running/);
  const at = setupSrc.indexOf('async function notWhileRunning()');
  const stop = setupSrc.indexOf('if (taken) fail(taken.msg, taken.next);', at);
  assert.ok(stop > setupSrc.indexOf('apiPortTakenProblem(', at) && stop < setupSrc.indexOf('neleusRunning(', at), 'setup stops on it before the running check');
});

test('the licence record calls its random number recordId, never installId', () => {
  const r = licenceAcceptanceRecord({ acceptedAt: '2000-01-01T00:00:00.000Z', licence: 'L', recordId: 'abc', how: 'flag', licenceSha256: null });
  assert.deepEqual(Object.keys(r), ['acceptedAt', 'licence', 'recordId', 'how', 'licenceSha256']);
  assert.equal(r.recordId, 'abc');
  assert.doesNotMatch(setupSrc, /installId/);
  assert.match(setupSrc, /licenceAcceptanceRecord\(\{/);
});

// Setup installs the devDependencies on every machine, so NOTICE's statement about the licences in the dependency
// closure covers them too, and a package without a licence field is recorded by name.
test('NOTICE names the one licence in the closure that is not permissive, and the packages without a licence field', () => {
  const notice = fs.readFileSync(path.join(repoRoot(), 'NOTICE'), 'utf8').replace(/\r\n/g, '\n');
  const closure = notice.slice(notice.indexOf('PERMISSIVE LICENCES PRESENT IN THE DEPENDENCY CLOSURE'));
  assert.match(closure, /MPL-2\.0:\nlightningcss 1\.32\.0/);
  assert.match(closure, /development-only/);
  assert.match(closure, /unmodified/);
  assert.match(closure, /not bundled with or redistributed/);
  for (const entry of [/busboy 1\.6\.0 +MIT\. Copyright Brian White\./, /streamsearch 1\.1\.0 +MIT\. Copyright Brian White\./, /seq-queue 0\.0\.5 +MIT\. Copyright \(c\) 2012 Netease, Inc\./]) assert.match(notice, entry);
});

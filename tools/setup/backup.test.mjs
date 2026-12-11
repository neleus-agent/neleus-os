/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The backup set and its restore, on a scratch install folder (no database: the dump is given as bytes). A backup
// holds the dump, apps/api/var (the audit anchors), the uploads and the two keys; a restore puts each back, moves the
// current copy aside, and refuses a damaged dump or keys from another install. Before the database is dropped, restore
// writes a backup set of the current install, and drops nothing when it cannot (the database tools are replaced by a
// recorder here). Setup's pre-update backup is the same set. Run: node --test tools/setup/backup.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  writeBackupSet, readBackupSet, restoreFiles, restoreDatabase, setEnvKeys, parseEnvText, KEYS_FILE,
  databaseAccess, engine, goBack, readRestored, restoreIdentity, setAsideUnknownKeys, restoreClosing,
} from './backup.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const KEYS = { MASTER_ENCRYPTION_KEY: 'a'.repeat(64), AUDIT_CHAIN_KEY: 'audit-key-one' };

function install(keys = KEYS) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-backup-'));
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  put('apps/api/.env', `PORT="3001"\r\nDATABASE_URL="postgresql://neleus_app:x@127.0.0.1:5433/neleus_grc"\r\n${Object.entries(keys).map(([k, v]) => `${k}="${v}"`).join('\r\n')}\r\n`);
  put('apps/api/var/audit-chain-anchors.json', '{"v":1,"anchors":{"group:g1":"tip-1"}}');
  put('apps/api/uploads/g1/evidence.bin', 'ciphertext-1');
  return { root, put, read: (rel) => fs.readFileSync(path.join(root, rel), 'utf8') };
}

test('a backup holds the dump, the anchors, the uploads and the keys, with a manifest and a README', () => {
  const { root } = install();
  const dir = writeBackupSet(root, Buffer.from('DUMP-BYTES'), { now: new Date('2026-12-05T10:00:00Z') });
  assert.equal(path.relative(root, dir), path.join('var', 'backups', 'neleus-2026-12-05T10-00-00-000Z'));
  assert.equal(fs.readFileSync(path.join(dir, 'database.dump'), 'utf8'), 'DUMP-BYTES');
  assert.equal(fs.readFileSync(path.join(dir, 'api-var', 'audit-chain-anchors.json'), 'utf8'), '{"v":1,"anchors":{"group:g1":"tip-1"}}');
  assert.equal(fs.readFileSync(path.join(dir, 'uploads', 'api', 'g1', 'evidence.bin'), 'utf8'), 'ciphertext-1');
  assert.deepEqual(parseEnvText(fs.readFileSync(path.join(dir, KEYS_FILE), 'utf8')), KEYS);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.folders, ['api-var', 'uploads/api']);
  assert.ok(!JSON.stringify(manifest).includes(KEYS.AUDIT_CHAIN_KEY), 'the manifest carries fingerprints, never a key');
  assert.match(fs.readFileSync(path.join(dir, 'README.txt'), 'utf8'), new RegExp(`Keep ${KEYS_FILE} somewhere else`));
});

test('restore puts the anchors and uploads of the backup back, keeping the current ones aside', () => {
  const { root, put, read } = install();
  const dir = writeBackupSet(root, Buffer.from('D'));
  // Activity after the backup: the anchors move on, a file changes.
  put('apps/api/var/audit-chain-anchors.json', '{"v":1,"anchors":{"group:g1":"tip-2"}}');
  put('apps/api/uploads/g1/evidence.bin', 'changed');
  const set = readBackupSet(dir, path.join(dir, KEYS_FILE));
  const moved = restoreFiles(root, dir, set, { now: new Date('2026-12-05T11:00:00Z') });
  assert.equal(read('apps/api/var/audit-chain-anchors.json'), '{"v":1,"anchors":{"group:g1":"tip-1"}}');
  assert.equal(read('apps/api/uploads/g1/evidence.bin'), 'ciphertext-1');
  assert.equal(read('apps/api/var.before-restore-2026-12-05T11-00-00-000Z/audit-chain-anchors.json'), '{"v":1,"anchors":{"group:g1":"tip-2"}}');
  assert.ok(moved.includes('apps/api/uploads.before-restore-2026-12-05T11-00-00-000Z'));
  assert.ok(!moved.some((m) => m.startsWith('apps/api/.env')), 'the same keys: .env untouched');
});

test('restore into a new install writes the backup keys into apps/api/.env and keeps the old file', () => {
  const a = install();
  const dir = writeBackupSet(a.root, Buffer.from('D'));
  const b = install({ MASTER_ENCRYPTION_KEY: 'b'.repeat(64), AUDIT_CHAIN_KEY: 'audit-key-two' });
  const moved = restoreFiles(b.root, dir, readBackupSet(dir, path.join(dir, KEYS_FILE)));
  const env = parseEnvText(b.read('apps/api/.env'));
  assert.equal(env.MASTER_ENCRYPTION_KEY, KEYS.MASTER_ENCRYPTION_KEY);
  assert.equal(env.AUDIT_CHAIN_KEY, KEYS.AUDIT_CHAIN_KEY);
  assert.equal(env.PORT, '3001', 'the other settings stay');
  assert.ok(b.read('apps/api/.env').includes('\r\n'), 'line endings kept');
  assert.ok(moved.some((m) => m.startsWith('apps/api/.env.before-restore-')));
});

// A stand-in for pg_dump, psql and pg_restore: records each call in order; pg_dump returns `current` (or fails).
function recorder({ current = Buffer.from('CURRENT-DB'), dumpFails = false } = {}) {
  const calls = [];
  const run = (_opt, tool, args, input) => {
    calls.push({ tool, sql: tool === 'psql' ? args[args.length - 1] : null, input: input ? String(input) : null });
    if (tool === 'pg_dump') return dumpFails ? { status: 1, stderr: 'connection refused' } : { status: 0, stdout: current };
    return { status: 0, stdout: Buffer.alloc(0) };
  };
  return { calls, run };
}

test('restore backs up the current database, folders and keys before it drops the database', () => {
  const { root } = install();
  const { calls, run } = recorder();
  const now = new Date('2026-12-05T12:00:00Z');
  const safety = restoreDatabase({ root }, Buffer.from('BACKUP-DB'), { now, run });
  assert.equal(path.relative(root, safety), path.join('var', 'backups', 'before-restore-2026-12-05T12-00-00-000Z'));
  assert.equal(fs.readFileSync(path.join(safety, 'database.dump'), 'utf8'), 'CURRENT-DB', 'the safety set holds the current database');
  assert.equal(fs.readFileSync(path.join(safety, 'api-var', 'audit-chain-anchors.json'), 'utf8'), '{"v":1,"anchors":{"group:g1":"tip-1"}}');
  assert.deepEqual(parseEnvText(fs.readFileSync(path.join(safety, KEYS_FILE), 'utf8')), KEYS);
  const drop = calls.findIndex((c) => /DROP DATABASE/.test(c.sql || ''));
  assert.ok(drop > 0 && calls.slice(0, drop).some((c) => c.tool === 'pg_dump'), `pg_dump runs before the drop: ${calls.map((c) => c.sql || c.tool).join(' > ')}`);
  assert.deepEqual(readBackupSet(safety, path.join(safety, KEYS_FILE)).keys, KEYS, 'the safety set is a whole backup set that restore accepts');
  assert.equal(calls[calls.length - 1].tool, 'pg_restore');
  assert.equal(calls[calls.length - 1].input, 'BACKUP-DB');
});

test('REFUSAL: restore drops nothing when the safety backup cannot be made', () => {
  const a = install();
  const failing = recorder({ dumpFails: true });
  assert.throws(() => restoreDatabase({ root: a.root }, Buffer.from('BACKUP-DB'), { run: failing.run }), /pg_dump failed/);
  assert.ok(!failing.calls.some((c) => c.tool !== 'pg_dump'), 'no psql or pg_restore after a failed dump');
  const noKeys = install({});
  const r = recorder();
  assert.throws(() => restoreDatabase({ root: noKeys.root }, Buffer.from('BACKUP-DB'), { run: r.run }), /no MASTER_ENCRYPTION_KEY or AUDIT_CHAIN_KEY/);
  assert.ok(!r.calls.some((c) => c.tool !== 'pg_dump'), 'no psql or pg_restore when the safety set cannot be written');
});

test('REFUSAL: a damaged dump, keys from another install, and no keys at all are refused', () => {
  const a = install();
  const dir = writeBackupSet(a.root, Buffer.from('D'));
  const other = path.join(a.root, 'other.env');
  fs.writeFileSync(other, 'MASTER_ENCRYPTION_KEY="c"\nAUDIT_CHAIN_KEY="z"\n');
  assert.throws(() => readBackupSet(dir, other), /other keys than this backup was made with/);
  fs.renameSync(path.join(dir, KEYS_FILE), path.join(a.root, 'kept.env'));
  assert.throws(() => readBackupSet(dir, undefined, { AUDIT_CHAIN_KEY: 'another' }), /no keys file/);
  assert.deepEqual(readBackupSet(dir, undefined, KEYS).keys, KEYS, 'the same install may restore without --keys');
  fs.writeFileSync(path.join(dir, 'database.dump'), 'X');
  assert.throws(() => readBackupSet(dir, path.join(a.root, 'kept.env')), /does not match its manifest/);
});

test('REFUSAL: an install with no keys in apps/api/.env makes no backup', () => {
  const { root } = install({});
  assert.throws(() => writeBackupSet(root, Buffer.from('D')), /no MASTER_ENCRYPTION_KEY or AUDIT_CHAIN_KEY/);
});

test('setEnvKeys replaces a key in place and appends a missing one', () => {
  assert.equal(setEnvKeys('A="1"\nB="2"\n', { B: '3', C: '4' }), 'A="1"\nB="3"\nC="4"\n');
});

test("setup's pre-update backup is the whole set, and no message sends a user to pg_restore alone", () => {
  const setup = fs.readFileSync(path.join(HERE, 'neleus-setup.mjs'), 'utf8');
  const fn = setup.slice(setup.indexOf('function backup(compose, pw)'), setup.indexOf('async function schema('));
  assert.match(fn, /writeBackupSet\(ROOT, res\.stdout\)/);
  for (const f of ['neleus-setup.mjs', 'module-cli.mjs']) {
    assert.doesNotMatch(fs.readFileSync(path.join(HERE, f), 'utf8'), /[Rr]estore[^\n]{0,40}with pg_restore/, f);
  }
});

// ── backup follows how the install was made ─────────────────────────────────────────────────────────────────

test('backup reaches the database the way the install record says; an option typed on the command wins', () => {
  const record = { NELEUS_DB_CONTAINER: 'acme-db', NELEUS_COMPOSE_PROJECT: 'acme', NELEUS_CONTAINER_ENGINE: 'docker' };
  assert.deepEqual(databaseAccess({}, record), { compose: true, container: 'acme-db', engine: 'docker' });
  assert.deepEqual(databaseAccess({}, { NELEUS_DB_EXTERNAL: '1' }), { compose: false, container: 'neleus-db', engine: undefined }, 'a database you run yourself needs no --no-compose');
  assert.deepEqual(databaseAccess({}, {}), { compose: true, container: 'neleus-db', engine: undefined }, 'no record: the defaults');
  assert.equal(databaseAccess({ container: 'other-db' }, record).container, 'other-db');
  assert.equal(databaseAccess({ noCompose: true }, record).compose, false);
  const src = fs.readFileSync(path.join(HERE, 'backup.mjs'), 'utf8');
  assert.match(src, /engine: compose \? engine\(access\.engine\) : null, container: access\.container,/, 'the command uses it');
});

test('the container engine is the one setup used, not whichever binary exists', () => {
  const calls = [];
  const only = (works) => (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { status: works.includes(cmd) ? 0 : 1 }; };
  assert.equal(engine('docker', only(['podman', 'docker'])), 'docker', 'the recorded engine, though podman is there too');
  assert.equal(calls.length, 0, 'nothing is probed when the record names it');
  // No record: the engine whose compose answers, as setup chooses. A podman binary without compose is not it.
  assert.equal(engine(undefined, only(['docker'])), 'docker');
  assert.deepEqual(calls, ['podman compose version', 'docker compose version']);
  assert.equal(engine(undefined, only(['podman', 'docker'])), 'podman');
  assert.throws(() => engine(undefined, only([])), /neither "podman compose" nor "docker compose" works/);
});

// ── a restore gives a working install ───────────────────────────────────────────────────────────────────────

test('a restore that fails after the database was dropped says where the install as it was is, and the way back', () => {
  const { root } = install();
  const calls = [];
  const run = (_opt, tool) => { calls.push(tool); return tool === 'pg_dump' ? { status: 0, stdout: Buffer.from('CURRENT-DB') } : tool === 'pg_restore' ? { status: 1, stderr: 'role "x" does not exist' } : { status: 0, stdout: Buffer.alloc(0) }; };
  let err;
  try { restoreDatabase({ root }, Buffer.from('BACKUP-DB'), { now: new Date('2026-12-05T12:00:00Z'), run }); } catch (e) { err = e; }
  assert.ok(calls.includes('pg_restore'));
  assert.match(err.message, /pg_restore failed: role "x" does not exist/);
  const safety = 'var/backups/before-restore-2026-12-05T12-00-00-000Z';
  assert.ok(err.message.includes(`is saved in ${safety}. To go back to it, run: node tools/setup/backup.mjs restore ${safety}`), err.message);
  assert.match(err.message, /do not start Neleus and do not run setup on it/);
  assert.ok(fs.existsSync(path.join(root, safety, 'database.dump')), 'the folder it names is there');
  assert.equal(goBack(root, path.join(root, 'var', 'backups', 'x')).includes('\\'), false, 'the path is printed with forward slashes on every system');
});

test('the restored database is asked who the install is, and which service keys it accepts', () => {
  const asked = [];
  const run = (_opt, tool, args) => {
    const sql = args[args.length - 1];
    asked.push([tool, args.slice(0, 2).join(' '), sql]);
    const out = /"User"/.test(sql) ? 'ada@example.com\r\n' : /"Group"/.test(sql) ? 'ACME\n' : 'omni_AAAAAAA\nomni_BBBBBBB\n';
    return { status: 0, stdout: Buffer.from(out) };
  };
  assert.deepEqual(readRestored({}, run), { owners: ['ada@example.com'], codes: ['ACME'], keyPrefixes: ['omni_AAAAAAA', 'omni_BBBBBBB'] });
  assert.ok(asked.every(([tool, db]) => tool === 'psql' && db === '-d neleus_grc'));
  assert.match(asked[2][2], /"isActive" AND "revokedAt" IS NULL AND \("expiresAt" IS NULL OR "expiresAt" > now\(\)\)/, 'only keys that work today count as known');
});

test('after a restore the owner e-mail and the organisation code of the install follow the restored database', () => {
  const { root, put, read } = install();
  put('secrets/owner-email', 'new@example.com\n');
  put('.env', '# written by setup\r\nNELEUS_VAULT_TENANT_CODE="NEWCO"\r\nNELEUS_AUDIT_KEY="k"\r\n');
  const now = new Date('2026-12-05T13:00:00Z');
  const r = restoreIdentity(root, { owners: ['ada@example.com'], codes: ['ACME'] }, { now });
  assert.equal(r.ownerEmail, 'ada@example.com');
  assert.equal(read('secrets/owner-email'), 'ada@example.com\n', 'a later setup run finds the restored owner, so it creates no second administrator');
  assert.equal(read('.env'), '# written by setup\r\nNELEUS_VAULT_TENANT_CODE="ACME"\r\nNELEUS_AUDIT_KEY="k"\r\n', 'one line changed, line endings kept: no second organisation');
  assert.match(read('.env.before-restore-2026-12-05T13-00-00-000Z'), /NEWCO/, 'the earlier file is kept');
  assert.equal(r.notes.length, 2);
  assert.match(r.notes[0], /secrets\/owner-email now names ada@example\.com.*\(it named new@example\.com\)/);
  assert.match(r.notes[1], /organisation code of the restored database, ACME \(it named NEWCO\)/);
  // The same install restored into itself: nothing differs, nothing is written.
  const again = restoreIdentity(root, { owners: ['ada@example.com'], codes: ['ACME'] }, { now: new Date('2026-12-05T14:00:00Z') });
  assert.deepEqual(again, { ownerEmail: 'ada@example.com', notes: [] });
  assert.ok(!fs.existsSync(path.join(root, '.env.before-restore-2026-12-05T14-00-00-000Z')));
  // More than one owner: the stored one stays when the database holds it. Nothing to follow: left alone, and said.
  assert.deepEqual(restoreIdentity(root, { owners: ['ada@example.com', 'bo@example.com'], codes: ['ACME'] }).notes, []);
  const odd = restoreIdentity(root, { owners: [], codes: ['A', 'B'] });
  assert.equal(read('secrets/owner-email'), 'ada@example.com\n');
  assert.match(odd.notes.join(' | '), /holds no owner account.*\| .*holds 2 organisations/);
});

test('after a restore a service key the restored database does not know is moved aside, and only that', () => {
  const { root, put, read } = install();
  const known = 'omni_' + 'A'.repeat(27);
  const unknown = 'omni_' + 'B'.repeat(27);
  put('secrets/grc-api-key', `${known}\n`);
  put('secrets/analytics-read-key', `${unknown}\n`);
  put('secrets/module-key', `${unknown}\r\n`);
  put('secrets/owner-password', 'Not-a-key-1!\n');
  put('secrets/db-passwords.json', '{"owner":"x"}\n');
  put('secrets/old-key.before-restore-2026-01-01T00-00-00-000Z', `${unknown}\n`);
  const now = new Date('2026-12-05T13:00:00Z');
  const moved = setAsideUnknownKeys(root, [known.slice(0, 12)], { now });
  assert.deepEqual(moved, ['analytics-read-key', 'module-key'], 'core keys and a module key alike');
  assert.ok(!fs.existsSync(path.join(root, 'secrets', 'analytics-read-key')), 'the file is gone, so setup makes a fresh key for it');
  assert.equal(read('secrets/analytics-read-key.before-restore-2026-12-05T13-00-00-000Z'), `${unknown}\n`, 'moved, never deleted');
  assert.equal(read('secrets/grc-api-key'), `${known}\n`, 'a key the database knows stays');
  assert.equal(read('secrets/owner-password'), 'Not-a-key-1!\n');
  assert.equal(read('secrets/db-passwords.json'), '{"owner":"x"}\n');
  assert.deepEqual(setAsideUnknownKeys(root, [known.slice(0, 12)], { now }), [], 'a second pass moves nothing, the set-aside copies included');
  assert.deepEqual(setAsideUnknownKeys(path.join(root, 'nowhere'), []), [], 'no secrets folder is not an error');
});

test('restore finishes with setup and its last lines are true about the password', () => {
  const src = fs.readFileSync(path.join(HERE, 'backup.mjs'), 'utf8');
  const flow = src.slice(src.indexOf("if (opt.cmd === 'restore')"));
  const order = ['restoreDatabase(opt, set.dump', 'restoreFiles(opt.root', 'restoreIdentity(opt.root', 'setAsideUnknownKeys(opt.root', 'runSetup(opt.root)', 'restoreClosing(identity.ownerEmail)'].map((s) => flow.indexOf(s));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1])), `the order of a restore: ${order}`);
  assert.match(flow, /if \(!runSetup\(opt\.root\)\) \{\s*throw new Error\(`the data is back, but setup did not finish/, 'a setup that fails is not reported as done');
  assert.doesNotMatch(src, /Start Neleus with npm run dev\.'\);\s*return 0;/, 'no closing line that skips setup');
  const lines = restoreClosing('ada@example.com').join('\n');
  assert.match(lines, /Sign in as ada@example\.com with the password that account had when this backup was made/);
  assert.match(lines, /secrets\/owner-password holds the first password of the install in this folder/);
  assert.match(lines, /npm run set-password/);
});

test('the README in a backup says the database file is not encrypted and what the backup leaves out', () => {
  const { root } = install();
  const readme = fs.readFileSync(path.join(writeBackupSet(root, Buffer.from('D')), 'README.txt'), 'utf8');
  assert.match(readme, /database\.dump\) is NOT encrypted/);
  assert.match(readme, /The keys protect only the evidence files/);
  assert.match(readme, /On Windows the file\s+permissions of this folder do not protect it/);
  assert.match(readme, /Not in this backup: the secrets folder/);
  assert.doesNotMatch(readme, /[\u2013\u2014]/);
});

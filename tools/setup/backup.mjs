#!/usr/bin/env node
/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Back up and restore a Neleus install.
 *
 *   node tools/setup/backup.mjs backup                     write a backup folder under var/backups/
 *   node tools/setup/backup.mjs restore <folder> [--keys <file>]
 *                                                          put that backup back, then verify the audit chain
 *   No option is needed: how the install reaches its database (the container and its engine, or a database you run
 *   yourself) is read from the install record setup keeps in .env.
 *   options: --db-container <name> (another container than the recorded one), --no-compose (use pg_dump,
 *   pg_restore and psql on this machine against the database apps/api/.env names; the owner password comes from
 *   secrets/db-passwords.json or NELEUS_DB_OWNER_PASSWORD; the default for an install set up with --no-compose),
 *   --root <folder> (the install, default this checkout)
 *
 * A database dump alone cannot be restored into a working install. A backup is four things, and this writes all
 * of them into one folder:
 *   database.dump                the whole vault database (pg_dump, custom format)
 *   api-var/                     apps/api/var: the signed tips of the audit chains. Without them a restored
 *                                database reads as tampered, because the anchors moved on after the dump.
 *   uploads/                     the stored evidence files (apps/api/uploads, and uploads/ when present)
 *   KEYS-KEEP-SEPARATELY.env     the audit chain key and the encryption key. Without them no evidence file can be
 *                                read and the audit chain cannot be verified. Keep this file apart from the rest.
 * README.txt in the folder says the same in plain words. The dump is NOT encrypted: it holds every record, and the
 * keys file protects only the evidence files. NOT in a backup: the secrets folder, the root .env, the other settings
 * in apps/api/.env, chat history, the agent action log, and the code and local state of modules.
 *
 * Restore first writes a backup set of the current install (var/backups/before-restore-<stamp>) and stops before
 * anything is dropped when it cannot. It then puts the database, the anchors and the uploads back (the current
 * folders are moved aside, never deleted) and writes the keys into apps/api/.env when they differ. Then it makes the
 * install fit the restored database: secrets/owner-email and the organisation code in .env follow the restored data,
 * and a service key file in secrets that the restored database does not know is moved aside. Last it runs setup,
 * which brings the database to this release, makes the missing service keys and checks the audit chain. Stop Neleus
 * first: a running API would write behind the restore.
 *
 * Dependency-free (node built-ins); the database tools run inside the database container unless --no-compose.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoRoot } from '../../packages/repo-root/index.mjs';

export const APP_DB = 'neleus_grc';
/** The keys a backup must carry: the encryption key, the audit chain key, and the audit keys it retired. */
export const KEY_NAMES = ['MASTER_ENCRYPTION_KEY', 'AUDIT_CHAIN_KEY', 'AUDIT_CHAIN_KEYS_RETIRED'];
export const KEYS_FILE = 'KEYS-KEEP-SEPARATELY.env';
const DUMP = 'database.dump';
const MANIFEST = 'manifest.json';
/** Folders a backup copies, as [name in the backup, path under the install root]. */
export const FOLDERS = [['api-var', 'apps/api/var'], ['uploads/api', 'apps/api/uploads'], ['uploads/root', 'uploads']];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const stamp = (now) => now.toISOString().replace(/[:.]/g, '-');

/** KEY=value pairs of an env file text (quotes removed). */
export function parseEnvText(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/** A short fingerprint of each key that is set, so a backup and an install can be compared without the keys. */
export function keyFingerprints(keys) {
  return Object.fromEntries(KEY_NAMES.filter((k) => keys[k]).map((k) => [k, sha256(keys[k]).slice(0, 16)]));
}

/** The env text with each given key set to its value: an existing line is replaced, a missing one appended. */
export function setEnvKeys(text, keys) {
  const eol = String(text).includes('\r\n') ? '\r\n' : '\n';
  let lines = String(text).split(/\r?\n/);
  for (const [k, v] of Object.entries(keys)) {
    const line = `${k}="${v}"`;
    const i = lines.findIndex((l) => l.startsWith(`${k}=`));
    if (i >= 0) lines[i] = line;
    else {
      if (lines.length && lines[lines.length - 1] === '') lines = [...lines.slice(0, -1), line, ''];
      else lines.push(line);
    }
  }
  return lines.join(eol);
}

const README = (name) => `Neleus backup ${name}

This folder holds everything needed to bring this install back:
  ${DUMP}              the database
  api-var/                   the signed tips of the audit chains (apps/api/var)
  uploads/                   the stored evidence files
  ${KEYS_FILE}   the encryption key and the audit chain key

Keep ${KEYS_FILE} somewhere else than the rest, for example in your password
manager or on a separate drive, and keep both safe and private. Without the keys
no evidence file can be read and the audit chain cannot be checked. Anyone who has
the keys and the rest can read your evidence.

The database file (${DUMP}) is NOT encrypted. It holds all your records, the
user accounts and the password hashes, and anyone who has it can read them
without the keys file. The keys protect only the evidence files. So keep this
whole folder somewhere protected, such as an encrypted drive. On Windows the file
permissions of this folder do not protect it: it has the access rights of the
folder you put it in.

Not in this backup: the secrets folder, the settings in .env and apps/api/.env
(mail, sign-in provider), chat history, the agent action log, and the code of
installed modules. INSTALL.md ("Back up and restore") says what to keep or redo.

To restore, stop Neleus, then run from the Neleus folder:
  node tools/setup/backup.mjs restore <this folder> --keys <where you keep ${KEYS_FILE}>
`;

function copyDir(src, dest) {
  fs.cpSync(src, dest, { recursive: true, errorOnExist: false, force: true, preserveTimestamps: true });
}

/**
 * Writes a backup folder under <root>/var/backups/ from a database dump already taken: the dump, the folders, the
 * keys (0600), a manifest and the README. `name` is the folder name (default neleus-<stamp>). Returns the folder.
 */
export function writeBackupSet(root, dump, { now = new Date(), name = `neleus-${stamp(now)}` } = {}) {
  if (!dump?.length) throw new Error('the database dump is empty');
  const dir = path.join(root, 'var', 'backups', name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, DUMP), dump, { mode: 0o600 });
  const folders = [];
  for (const [as, rel] of FOLDERS) {
    const src = path.join(root, rel);
    if (!fs.existsSync(src)) continue;
    copyDir(src, path.join(dir, as));
    folders.push(as);
  }
  const envFile = path.join(root, 'apps', 'api', '.env');
  const env = fs.existsSync(envFile) ? parseEnvText(fs.readFileSync(envFile, 'utf8')) : {};
  const keys = Object.fromEntries(KEY_NAMES.filter((k) => env[k]).map((k) => [k, env[k]]));
  if (!keys.MASTER_ENCRYPTION_KEY || !keys.AUDIT_CHAIN_KEY) throw new Error('apps/api/.env holds no MASTER_ENCRYPTION_KEY or AUDIT_CHAIN_KEY: there is nothing to back up the keys from');
  fs.writeFileSync(path.join(dir, KEYS_FILE), `# Neleus keys for backup ${name}. Keep this file apart from the backup.\n${Object.entries(keys).map(([k, v]) => `${k}="${v}"`).join('\n')}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify({ v: 1, name, created: now.toISOString(), database: APP_DB, dumpSha256: sha256(dump), folders, keys: keyFingerprints(keys) }, null, 2) + '\n', { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'README.txt'), README(name));
  return dir;
}

/**
 * The manifest and keys of a backup folder, checked: the dump is whole and the keys are the ones it was made with.
 * The keys come from --keys, else from the keys file still in the folder, else from the install's own apps/api/.env
 * when those are the same keys (a restore into the install the backup came from).
 */
export function readBackupSet(dir, keysFile, installKeys = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8'));
  if (manifest?.v !== 1) throw new Error(`${dir} is not a Neleus backup (no manifest)`);
  const dump = fs.readFileSync(path.join(dir, DUMP));
  if (sha256(dump) !== manifest.dumpSha256) throw new Error(`${DUMP} does not match its manifest: the backup is damaged`);
  const want = manifest.keys || {};
  const same = (keys) => { const got = keyFingerprints(keys); return Object.keys(want).length > 0 && KEY_NAMES.every((k) => want[k] === got[k]); };
  const kf = keysFile || path.join(dir, KEYS_FILE);
  if (!fs.existsSync(kf)) {
    const own = Object.fromEntries(KEY_NAMES.filter((k) => installKeys[k]).map((k) => [k, installKeys[k]]));
    if (!keysFile && same(own)) return { manifest, dump, keys: own };
    throw new Error(`no keys file: pass --keys <the ${KEYS_FILE} you kept for this backup>`);
  }
  const keys = Object.fromEntries(Object.entries(parseEnvText(fs.readFileSync(kf, 'utf8'))).filter(([k]) => KEY_NAMES.includes(k)));
  if (!same(keys)) throw new Error(`${kf} holds other keys than this backup was made with`);
  return { manifest, dump, keys };
}

/**
 * Puts the backup's folders back under <root> (each current folder moved aside to <path>.before-restore-<stamp>, never
 * deleted) and sets its keys in apps/api/.env when they differ (the old file kept beside it). Returns what moved.
 */
export function restoreFiles(root, dir, { manifest, keys }, { now = new Date() } = {}) {
  const tag = `before-restore-${stamp(now)}`;
  const moved = [];
  for (const [as, rel] of FOLDERS) {
    const dest = path.join(root, rel);
    if (fs.existsSync(dest)) { fs.renameSync(dest, `${dest}.${tag}`); moved.push(`${rel}.${tag}`); }
    if (manifest.folders.includes(as)) copyDir(path.join(dir, as), dest);
  }
  const envFile = path.join(root, 'apps', 'api', '.env');
  const text = fs.readFileSync(envFile, 'utf8');
  const current = parseEnvText(text);
  if (Object.entries(keys).some(([k, v]) => current[k] !== v)) {
    fs.copyFileSync(envFile, `${envFile}.${tag}`);
    fs.writeFileSync(envFile, setEnvKeys(text, keys), { mode: 0o600 });
    moved.push(`apps/api/.env.${tag}`);
  }
  return moved;
}

// ── the database ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * How backup and restore reach the database: as the install record in the root .env says (`rootEnv`, parsed); an
 * option typed on this command wins. `compose` false is a database you run yourself (the client tools of this
 * machine are used); `engine` is the one setup made the container with, undefined on an install without the record.
 */
export function databaseAccess({ noCompose = false, container } = {}, rootEnv = {}, processEnv = {}) {
  return {
    compose: !noCompose && rootEnv.NELEUS_DB_EXTERNAL !== '1',
    container: container || processEnv.NELEUS_DB_CONTAINER || rootEnv.NELEUS_DB_CONTAINER || 'neleus-db',
    engine: rootEnv.NELEUS_CONTAINER_ENGINE || undefined,
  };
}

/**
 * The container engine that holds this install's database: the one setup recorded. Without a record, the first whose
 * "compose version" answers, podman before docker, which is how setup chooses (a podman binary alone does not mean
 * the container is in podman). `run` replaces spawnSync in tests.
 */
export function engine(recorded, run = spawnSync) {
  if (recorded === 'podman' || recorded === 'docker') return recorded;
  for (const cmd of ['podman', 'docker']) if (run(cmd, ['compose', 'version'], { stdio: 'ignore' }).status === 0) return cmd;
  throw new Error('neither "podman compose" nor "docker compose" works: start Podman Desktop or Docker, or use --no-compose with the PostgreSQL client tools');
}

/**
 * Why the PostgreSQL client tool `tool` on this machine may not be handed the owner password, or null. The password
 * goes only with PGREQUIREAUTH=scram-sha-256, which makes the client refuse a server that does not prove it holds
 * the password's verifier; a client older than 16 ignores that setting and would hand the password to whatever
 * answers on the port. `run` replaces spawnSync in tests.
 */
export function pgClientVersionProblem(tool, run = spawnSync) {
  const r = run(tool, ['--version'], { encoding: 'utf8', shell: false, windowsHide: true });
  const m = /\(PostgreSQL\)\s+(\d+)/.exec(String(r?.stdout || ''));
  if (!r || r.error || r.status !== 0 || !m) return `${tool} was not found or did not say its version, so the database password was not given to it. Install the PostgreSQL client tools, version 16 or newer, or use the database container`;
  if (Number(m[1]) < 16) return `${tool} is version ${m[1]}. A PostgreSQL client older than 16 cannot be told to refuse a server that is not the database, so the database password was not given to it. Install the PostgreSQL client tools, version 16 or newer, or use the database container`;
  return null;
}

/** Runs pg_dump, pg_restore or psql as the owner `neleus`: inside the database container, or on this machine. */
function pgTool(opt, tool, args, input) {
  const common = { maxBuffer: 8 * 1024 ** 3, shell: false, ...(input ? { input } : {}) };
  if (opt.compose) return spawnSync(opt.engine, ['exec', '-i', opt.container, tool, '-U', 'neleus', ...args], common);
  const tooOld = pgClientVersionProblem(tool);
  if (tooOld) return { error: new Error(tooOld) };
  const u = new URL(opt.databaseUrl);
  const tls = u.searchParams.get('sslmode') ? { PGSSLMODE: u.searchParams.get('sslmode'), ...(u.searchParams.get('sslrootcert') ? { PGSSLROOTCERT: u.searchParams.get('sslrootcert') } : {}) } : {};
  return spawnSync(tool, ['-h', u.hostname, '-p', u.port || '5432', '-U', 'neleus', ...args],
    { ...common, env: { ...process.env, PGPASSWORD: opt.ownerPassword, PGREQUIREAUTH: 'scram-sha-256', ...tls } });
}
function check(res, what) {
  if (res.error || res.status !== 0) throw new Error(`${what} failed: ${res.error?.message || String(res.stderr || '').trim().split('\n').slice(-4).join(' | ')}`);
  return res;
}

/** `run` replaces pgTool in tests. */
export function dumpDatabase(opt, run = pgTool) {
  const res = check(run(opt, 'pg_dump', ['-d', APP_DB, '-Fc']), 'pg_dump');
  if (!res.stdout?.length) throw new Error('pg_dump wrote nothing');
  return res.stdout;
}

/**
 * Replaces the database with the backup's dump. First it writes a backup set of the current install (the dump of the
 * current database, the folders and the keys) to <root>/var/backups/before-restore-<stamp>; when that fails, it throws
 * before anything is dropped. Returns that folder. `run` replaces pgTool in tests.
 */
export function restoreDatabase(opt, dump, { now = new Date(), run = pgTool } = {}) {
  const safety = writeBackupSet(opt.root, dumpDatabase(opt, run), { now, name: `before-restore-${stamp(now)}` });
  const psql = (sql) => check(run(opt, 'psql', ['-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-c', sql]), 'psql');
  try {
    psql(`DROP DATABASE IF EXISTS ${APP_DB} WITH (FORCE)`);
    psql(`CREATE DATABASE ${APP_DB} OWNER neleus`);
    check(run(opt, 'pg_restore', ['-d', APP_DB, '--exit-on-error'], dump), 'pg_restore');
  } catch (e) {
    throw new Error(`${e.message}. ${goBack(opt.root, safety)}`);
  }
  return safety;
}

/** What to say when a restore fails after the database was replaced: where the install as it was is, and the way back. */
export function goBack(root, safety) {
  return `The database was already being replaced, so it may now be empty or incomplete: do not start Neleus and do not run setup on it. ${asItWas(root, safety)}`;
}
/** Where the install as it was before a restore is kept, and the command that puts it back. */
export function asItWas(root, safety) {
  const rel = path.relative(root, safety).split(path.sep).join('/');
  return `The install as it was before this restore is saved in ${rel}. To go back to it, run: node tools/setup/backup.mjs restore ${rel}`;
}

// ── after the database is back: the install must fit it ───────────────────────────────────────────────────────

/** The lines a query prints, one value per row. `run` replaces pgTool in tests. */
function queryLines(opt, sql, run) {
  return String(check(run(opt, 'psql', ['-d', APP_DB, '-At', '-v', 'ON_ERROR_STOP=1', '-c', sql]), 'psql').stdout || '').split(/\r?\n/).filter(Boolean);
}

/** What the restored database says about who this install is: its owner accounts, its organisation codes, and the
 *  first characters of every service key it accepts today. `run` replaces pgTool in tests. */
export function readRestored(opt, run = pgTool) {
  return {
    owners: queryLines(opt, 'SELECT lower(email) FROM "User" WHERE "isOwner" ORDER BY 1', run),
    codes: queryLines(opt, 'SELECT code FROM "Group" ORDER BY 1', run),
    keyPrefixes: queryLines(opt, 'SELECT "keyPrefix" FROM "ApiKey" WHERE "isActive" AND "revokedAt" IS NULL AND ("expiresAt" IS NULL OR "expiresAt" > now())', run),
  };
}

/**
 * Makes the install's local identity follow the restored database: secrets/owner-email names an owner the database
 * holds, and NELEUS_VAULT_TENANT_CODE in the root .env is its organisation's code. Otherwise the next setup run
 * would add a second administrator or a second organisation to the restored data. Changes only what differs (the
 * old .env is kept beside it) and returns { ownerEmail, notes }, the notes in plain words.
 */
export function restoreIdentity(root, { owners, codes }, { now = new Date() } = {}) {
  const notes = [];
  const emailFile = path.join(root, 'secrets', 'owner-email');
  let ownerEmail = null;
  try { ownerEmail = fs.readFileSync(emailFile, 'utf8').trim().toLowerCase() || null; } catch { /* none yet */ }
  if (!owners.length) notes.push('the restored database holds no owner account, so secrets/owner-email was left as it is');
  else if (!owners.includes(ownerEmail)) {
    notes.push(`secrets/owner-email now names ${owners[0]}, the owner in the restored database${ownerEmail ? ` (it named ${ownerEmail})` : ''}`);
    ownerEmail = owners[0];
    fs.mkdirSync(path.dirname(emailFile), { recursive: true });
    fs.writeFileSync(emailFile, `${ownerEmail}\n`, { encoding: 'utf8', mode: 0o600 });
  }
  const envFile = path.join(root, '.env');
  const text = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : null;
  const current = text === null ? undefined : parseEnvText(text).NELEUS_VAULT_TENANT_CODE;
  if (codes.length !== 1) notes.push(`the restored database holds ${codes.length} organisations, so NELEUS_VAULT_TENANT_CODE in .env was left as it is`);
  else if (text !== null && current !== codes[0]) {
    fs.copyFileSync(envFile, `${envFile}.before-restore-${stamp(now)}`);
    fs.writeFileSync(envFile, setEnvKeys(text, { NELEUS_VAULT_TENANT_CODE: codes[0] }), 'utf8');
    notes.push(`.env now names the organisation code of the restored database, ${codes[0]}${current ? ` (it named ${current})` : ''}; the earlier file is kept beside it`);
  }
  return { ownerEmail, notes };
}

// What a service key file holds: one key, as the API makes them. Its first 12 characters are stored in the database.
const KEY_SHAPE = /^omni_[A-Za-z0-9_-]{20,}$/;
const KEY_PREFIX_LENGTH = 12;

/**
 * Moves aside every service key file in secrets/ whose key the restored database does not accept (`knownPrefixes`,
 * from readRestored): a key made for another database, as after a restore onto a new computer. The files are
 * renamed, never deleted, and no key is read out of or written into a backup. Setup then makes a fresh key for each
 * missing file. Returns the names it moved.
 */
export function setAsideUnknownKeys(root, knownPrefixes, { now = new Date() } = {}) {
  const dir = path.join(root, 'secrets');
  const moved = [];
  let names = [];
  try { names = fs.readdirSync(dir).sort(); } catch { /* no secrets folder */ }
  for (const name of names) {
    if (name.includes('.before-restore-')) continue;
    const file = path.join(dir, name);
    let key;
    try {
      const st = fs.statSync(file);
      if (!st.isFile() || st.size > 1024) continue;
      key = fs.readFileSync(file, 'utf8').trim();
    } catch { continue; }
    if (!KEY_SHAPE.test(key) || knownPrefixes.includes(key.slice(0, KEY_PREFIX_LENGTH))) continue;
    fs.renameSync(file, `${file}.before-restore-${stamp(now)}`);
    moved.push(name);
  }
  return moved;
}

/** The last lines of a restore that finished: how to start, and which password signs in. */
export function restoreClosing(ownerEmail) {
  return [
    'done: the data is back, the database is at this release and the audit chain verifies. Start Neleus with npm run dev.',
    `Sign in${ownerEmail ? ` as ${ownerEmail}` : ''} with the password that account had when this backup was made.`,
    'The file secrets/owner-password holds the first password of the install in this folder; it is your password only if this backup comes from this same install and you never changed it.',
    'If you do not know the password, set a new one with: npm run set-password',
  ];
}

const portOpen = (port) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
  s.setTimeout(1500, () => { s.destroy(); resolve(false); });
});

/**
 * Setup, run on the install a restore just filled. It reads how the install was made from its record, so it needs no
 * options. It backs up and migrates a database that comes from an older release, makes a service key for every key
 * file that is missing, and walks the audit chain against the restored keys and anchors (its last step).
 */
function runSetup(root) {
  const script = path.join(root, 'tools', 'setup', 'neleus-setup.mjs');
  if (!fs.existsSync(script)) return false;
  return spawnSync(process.execPath, [script], { cwd: root, stdio: 'inherit', shell: false }).status === 0;
}

// ── the command ───────────────────────────────────────────────────────────────────────────────────────────────

function options(argv) {
  const flag = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt; };
  const root = path.resolve(flag('root', repoRoot()));
  const envFile = path.join(root, 'apps', 'api', '.env');
  if (!fs.existsSync(envFile)) throw new Error(`${envFile} is missing: run setup first`);
  const env = parseEnvText(fs.readFileSync(envFile, 'utf8'));
  const rootEnvFile = path.join(root, '.env');
  const access = databaseAccess({ noCompose: argv.includes('--no-compose'), container: flag('db-container', undefined) },
    fs.existsSync(rootEnvFile) ? parseEnvText(fs.readFileSync(rootEnvFile, 'utf8')) : {}, process.env);
  const compose = access.compose;
  let ownerPassword = process.env.NELEUS_DB_OWNER_PASSWORD;
  if (!compose && !ownerPassword) {
    try { ownerPassword = JSON.parse(fs.readFileSync(path.join(root, 'secrets', 'db-passwords.json'), 'utf8')).owner; } catch { /* reported below */ }
    if (!ownerPassword) throw new Error('--no-compose needs the database owner password: secrets/db-passwords.json or NELEUS_DB_OWNER_PASSWORD');
  }
  return {
    cmd: argv[0], target: argv[1] && !argv[1].startsWith('--') ? path.resolve(argv[1]) : null, keysFile: flag('keys', null),
    root, env, compose, engine: compose ? engine(access.engine) : null, container: access.container,
    databaseUrl: env.DATABASE_URL, ownerPassword, port: Number(env.PORT || 3001),
  };
}

async function main(argv) {
  const opt = options(argv);
  if (opt.cmd === 'backup') {
    const dir = writeBackupSet(opt.root, dumpDatabase(opt));
    console.log(`[backup] written: ${path.relative(opt.root, dir)}`);
    console.log(`[backup] move ${KEYS_FILE} out of that folder to a separate safe place (README.txt says why).`);
    console.log(`[backup] the database file in that folder is not encrypted and holds all your records: keep the folder somewhere protected.`);
    return 0;
  }
  if (opt.cmd === 'restore') {
    if (!opt.target) throw new Error('name the backup folder: node tools/setup/backup.mjs restore var/backups/<folder> --keys <file>');
    if (await portOpen(opt.port)) throw new Error(`something listens on port ${opt.port}: stop Neleus before a restore`);
    const set = readBackupSet(opt.target, opt.keysFile && path.resolve(opt.keysFile), opt.env);
    const now = new Date();
    const safety = restoreDatabase(opt, set.dump, { now });
    console.log(`[restore] the install as it was before this restore is backed up in ${path.relative(opt.root, safety)}`);
    console.log(`[restore] database ${APP_DB} restored from ${set.manifest.name}`);
    let identity;
    try {
      for (const m of restoreFiles(opt.root, opt.target, set, { now })) console.log(`[restore] kept the earlier copy: ${m}`);
      // The install must fit the database it now holds: its owner, its organisation, and the service keys it accepts.
      const restored = readRestored(opt);
      identity = restoreIdentity(opt.root, restored, { now });
      for (const note of identity.notes) console.log(`[restore] ${note}`);
      const aside = setAsideUnknownKeys(opt.root, restored.keyPrefixes, { now });
      if (aside.length) console.log(`[restore] the restored database does not know the service key(s) in secrets/${aside.join(', secrets/')}: moved aside; setup makes new ones`);
    } catch (e) {
      throw new Error(`${e.message}. ${goBack(opt.root, safety)}`);
    }
    console.log('[restore] running setup: it updates a database from an older release (after its own backup), makes the missing service keys and checks the audit chain');
    if (!runSetup(opt.root)) {
      throw new Error(`the data is back, but setup did not finish (see above), so the install is not ready: do not start Neleus yet. Fix what setup reported and run npm run setup. ${asItWas(opt.root, safety)}`);
    }
    for (const line of restoreClosing(identity.ownerEmail)) console.log(`[restore] ${line}`);
    return 0;
  }
  throw new Error('usage: node tools/setup/backup.mjs backup | restore <folder> [--keys <file>]');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`[backup] ${e.message}`); process.exit(1); });
}

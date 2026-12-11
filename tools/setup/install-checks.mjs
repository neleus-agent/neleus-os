/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The install's own state, judged in functions a test can call without running setup: the Node.js version, a
// dependency install that finished, the audit anchors a new key or a new database makes stale, the API port the
// desktop is told, and the Linux sandbox the desktop needs.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

// ── Node.js ─────────────────────────────────────────────────────────────────────────────────────────────────
// The vendored agent runtime refuses to start below 22.19, and the desktop's terminal (a native module) ships
// prebuilt binaries only below 25: from 25 on, npm ci has to compile it and fails without a compiler.
export const NODE_SUPPORTED = 'Node.js 22.19 or later, below 25 (24 LTS recommended)';

/** null when this Node.js version is supported, else the sentence to fail with. */
export function nodeVersionProblem(version) {
  const [major, minor] = String(version).replace(/^v/, '').split('.').map(Number);
  if (!Number.isInteger(major) || !Number.isInteger(minor)) return `cannot read the Node.js version "${version}"`;
  if (major < 22 || (major === 22 && minor < 19)) return `Node ${version} is too old: this release needs ${NODE_SUPPORTED}`;
  if (major >= 25) return `Node ${version} is newer than this release supports: it needs ${NODE_SUPPORTED}`;
  return null;
}

// ── a dependency install that finished ──────────────────────────────────────────────────────────────────────
// npm ci empties node_modules first and fills it over minutes; stopped half way (Ctrl+C, a closed window), it
// leaves a folder that looks installed. Setup writes this stamp only after npm ci succeeds, holding the hash of
// the lockfile it installed, so "installed" means "installed completely, from this lockfile".
export const INSTALL_STAMP = '.neleus-install';
const lockHash = (dir) => sha256(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8').replace(/\r\n/g, '\n'));

/** 'absent' (no node_modules), 'incomplete' (no stamp: an install that never finished), 'stale' (the lockfile
 *  changed since) or 'complete'. */
export function installState(dir) {
  if (!fs.existsSync(path.join(dir, 'node_modules'))) return 'absent';
  let stamp;
  try { stamp = fs.readFileSync(path.join(dir, 'node_modules', INSTALL_STAMP), 'utf8').trim(); } catch { return 'incomplete'; }
  try { return stamp === lockHash(dir) ? 'complete' : 'stale'; } catch { return 'incomplete'; }
}
export function writeInstallStamp(dir) {
  fs.writeFileSync(path.join(dir, 'node_modules', INSTALL_STAMP), `${lockHash(dir)}\n`);
}

// An install from before the stamp has none, so it reads as 'incomplete' and would be reinstalled in full. npm writes
// its own record of a finished install last (node_modules/.package-lock.json); when that record holds every
// package package-lock.json requires (optional ones aside, they depend on the platform), at the locked version,
// and each of those packages is on disk, the install is complete and only lacks the stamp.
export function legacyInstallComplete(dir) {
  let lock, done;
  try {
    lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
    done = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', '.package-lock.json'), 'utf8'));
  } catch { return false; }
  const want = lock?.packages, have = done?.packages;
  if (!want || !have) return false;
  for (const [key, p] of Object.entries(want)) {
    if (!key.startsWith('node_modules/') || p.optional || p.devOptional) continue;
    if (!have[key] || have[key].version !== p.version) return false;
    if (!fs.existsSync(path.join(dir, key, 'package.json'))) return false;
  }
  return true;
}
/** Stamps an install from before the stamp when it is complete; true when it did. */
export function adoptLegacyInstall(dir) {
  if (installState(dir) !== 'incomplete' || !legacyInstallComplete(dir)) return false;
  writeInstallStamp(dir);
  return true;
}

// ── Neleus running ──────────────────────────────────────────────────────────────────────────────────────────
// A reinstall replaces node_modules; on Windows the running app and brain hold files in it open, so the install stops
// half way (EBUSY). Setup checks first: the API port answers, or a brain whose loopback token file is in var/
// answers on its port. `open(port)` resolves to true when something accepts a connection there.
export async function neleusRunning({ root, apiPort, open }) {
  if (await open(apiPort)) return `something answers on the API port ${apiPort}`;
  let names = [];
  try { names = fs.readdirSync(path.join(root, 'var')); } catch { /* no var/ yet */ }
  for (const n of names) {
    const m = /^brain-loopback-token-(\d+)$/.exec(n);
    if (m && (await open(Number(m[1])))) return `a brain answers on port ${m[1]}`;
  }
  return null;
}
export const RUNNING_NEXT = 'Close Neleus, then run setup again.';

/**
 * An install that has no apps/api/.env yet has never run from this folder, so a listener on its API port is another
 * program, not Neleus. Returns null, or { msg, next } to fail with.
 */
export function apiPortTakenProblem({ apiEnvPresent, apiPort, portBusy }) {
  if (apiEnvPresent || !portBusy) return null;
  return { msg: `port ${apiPort} is already in use by another program, and the Neleus API needs it`,
    next: `close that program, or run setup again with another port for the API, for example --api-port ${apiPort + 1}` };
}

// ── installing the packages ─────────────────────────────────────────────────────────────────────────────────
// Every tree setup installs runs from its devDependencies as well (the desktop program, the build tools, the
// database tools). npm leaves those out when the environment says production (NODE_ENV=production, or omit=dev in
// an npm config), so the install names them.
export const NPM_CI_ARGS = ['ci', '--include=dev', '--no-audit', '--no-fund'];

// ── the desktop program ─────────────────────────────────────────────────────────────────────────────────────
// The electron package does not bring its binary with the npm install: it downloads it the first time it is
// started. Setup fetches it during the install instead, with the package's own install script (which checks the
// download against the checksums the package carries), so that starting Neleus downloads nothing.

/** The binary of the electron package under `root`: its install script, its path, and whether it is in place the
 *  way the package itself decides at start (path.txt names the executable, and the executable is there). */
export function desktopBinaryState(root, { platform = process.platform } = {}) {
  const pkg = path.join(root, 'node_modules', 'electron');
  const exe = platform === 'win32' ? 'electron.exe' : platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron';
  const file = path.join(pkg, 'dist', ...exe.split('/'));
  let named = null;
  try { named = fs.readFileSync(path.join(pkg, 'path.txt'), 'utf8'); } catch { /* not installed */ }
  return { installScript: path.join(pkg, 'install.js'), file, present: named === exe && fs.existsSync(file) };
}

/**
 * What setup does about the desktop binary: 'present' (nothing), 'skip' (ELECTRON_SKIP_BINARY_DOWNLOAD is set: the
 * person running setup chose to leave it out), 'refuse' (--skip-install, so setup may not download), or 'fetch'.
 */
export function desktopBinaryAction({ present, skipEnv, install }) {
  if (present) return 'present';
  if (String(skipEnv ?? '').trim() !== '') return 'skip';
  return install ? 'fetch' : 'refuse';
}

/** The licence acceptance record setup saves. `recordId` is a random number for this record only; it is not the
 *  Install ID of the installation. */
export function licenceAcceptanceRecord({ acceptedAt, licence, recordId, how, licenceSha256 }) {
  return { acceptedAt, licence, recordId, how, licenceSha256 };
}

// ── a database you run yourself, on an install from before NELEUS_DB_EXTERNAL ───────────────────────────────
/** The text of an existing env file with KEY="value" added at the end when the key is not set, else null. Every
 *  other line is kept as it is. */
export function envWithAdded(text, key, value) {
  if (new RegExp(`^${key}=`, 'm').test(text)) return null;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return `${text}${text.length && !text.endsWith('\n') ? eol : ''}${key}="${value}"${eol}`;
}

// ── how this install was made ───────────────────────────────────────────────────────────────────────────────
// Setup's options are typed once. Once the database has answered, setup records them in the root .env (the install
// record), and every later run and tool reads them from there: setup, npm run dev, backup and restore, the module
// command. An option typed later that disagrees with the record is refused, never silently followed.
export const SETUP_VALUE_FLAGS = ['owner-email', 'owner-first', 'owner-last', 'org', 'db-host', 'db-port', 'api-port', 'db-container', 'compose-project', 'db-sslmode', 'db-ssl-ca'];
export const SETUP_SWITCHES = ['no-compose', 'skip-install', 'check', 'accept-licence', 'help'];

/** The arguments setup does not know: a misspelt option, or a loose word (a value with a space that was not quoted). */
export function unknownArgs(argv, valueFlags = SETUP_VALUE_FLAGS, switches = SETUP_SWITCHES) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].startsWith('--') ? argv[i].slice(2) : null;
    if (name !== null && valueFlags.includes(name)) { if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) i++; }
    else if (name === null || !switches.includes(name)) out.push(argv[i]);
  }
  return out;
}
/** null, or the lines to stop with: what was not understood, then every option setup knows. */
export function unknownArgsProblem(argv) {
  const unknown = unknownArgs(argv);
  if (!unknown.length) return null;
  return [
    `setup does not know: ${unknown.join(' ')}`,
    `the options are: ${[...SETUP_VALUE_FLAGS.map((f) => `--${f} <value>`), ...SETUP_SWITCHES.map((f) => `--${f}`)].join(', ')}`,
    'a value with a space needs quotes, for example --org "Your company"',
  ];
}

// Each recorded option: its name here, the option that sets it, its key in the root .env, and what it is called.
const RECORDED = [
  ['dbHost', '--db-host', 'NELEUS_DB_HOST', 'the database host'],
  ['dbPort', '--db-port', 'NELEUS_DB_PORT', 'the database port'],
  ['container', '--db-container', 'NELEUS_DB_CONTAINER', 'the database container'],
  ['project', '--compose-project', 'NELEUS_COMPOSE_PROJECT', 'the compose project'],
];
const ADDRESS_HOW = 'change the address in NELEUS_DB_HOST and NELEUS_DB_PORT in .env (where .env has them), in DATABASE_URL in apps/api/.env and in secrets/system-database-url, then run setup again';

/**
 * The options this run of setup uses. `given` holds only what was typed ({ dbHost, dbPort, container, project, org,
 * noCompose }), `defaults` setup's own, `rootEnv` and `apiEnv` the parsed env files ({} when absent), `reached`
 * whether this install ever reached its database. An option that was not typed comes from the install record in the
 * root .env; on an install from before the record, the host and port come from DATABASE_URL in apps/api/.env.
 * Returns { opt, problem, reconcile }:
 *   problem    { msg, next } when a typed option disagrees with what the install already is, else null
 *   reconcile  true when apps/api/.env names another address than this run and no database was ever reached there:
 *              that address was never more than a guess, so setup rewrites it to this run's
 */
export function resolveInstall({ given, defaults, rootEnv = {}, apiEnv = {}, reached = false }) {
  const recorded = !!rootEnv.NELEUS_DB_PORT;
  let url = null;
  try { url = new URL(apiEnv.DATABASE_URL); } catch { /* no env file yet */ }
  const fromUrl = url ? { dbHost: url.hostname, dbPort: String(Number(url.port) || 5432) } : {};
  const opt = {};
  let problem = null;
  if (given.dbPort !== undefined && !/^\d+$/.test(String(given.dbPort))) problem = { msg: `--db-port ${given.dbPort} is not a port number`, next: 'give the port as a number, for example --db-port 5433' };
  for (const [name, flag, key, what] of RECORDED) {
    const typed = given[name] === undefined ? undefined : String(given[name]);
    const inRecord = rootEnv[key] || undefined;
    const stored = inRecord ?? fromUrl[name];
    // The record always binds. DATABASE_URL binds once a database was reached there: before that it is a guess.
    if (typed !== undefined && stored !== undefined && typed !== stored && (inRecord !== undefined || reached)) {
      problem ??= {
        msg: `this install was set up with ${what} ${stored} (${inRecord !== undefined ? `.env ${key}` : 'DATABASE_URL in apps/api/.env'}), not ${flag} ${typed}`,
        next: `run setup again without ${flag}. To move this install on purpose: ${name === 'dbHost' || name === 'dbPort' ? ADDRESS_HOW : `change ${key} in .env, then run setup again`}`,
      };
    }
    opt[name] = typed ?? stored ?? String(defaults[name]);
  }
  opt.dbPort = Number(opt.dbPort);
  // A database you run yourself (--no-compose). Once recorded, an install with its own container stays one.
  opt.external = !!given.noCompose || rootEnv.NELEUS_DB_EXTERNAL === '1';
  if (given.noCompose && recorded && rootEnv.NELEUS_DB_EXTERNAL !== '1') {
    problem ??= {
      msg: 'this install was set up with its own database container, not --no-compose (a database you run yourself)',
      next: 'run setup again without --no-compose. To move this install on purpose: add NELEUS_DB_EXTERNAL="1" to .env, remove NELEUS_DB_CONTAINER, NELEUS_COMPOSE_PROJECT and NELEUS_CONTAINER_ENGINE from it, then run setup again',
    };
  }
  opt.engine = rootEnv.NELEUS_CONTAINER_ENGINE || undefined;
  opt.orgTyped = given.org !== undefined;
  opt.org = given.org ?? (rootEnv.NELEUS_ORG_NAME || defaults.org);
  const reconcile = !problem && !reached && !recorded && !!url && (opt.dbHost !== fromUrl.dbHost || String(opt.dbPort) !== fromUrl.dbPort);
  return { opt, problem, reconcile };
}

/** A database URL with its host and port replaced; the user, password, database and settings stay. */
export const withDbAddress = (url, host, port) => String(url).replace(/@[^@/]*\//, () => `@${host}:${port}/`);

// A value the env file can hold between double quotes, whatever reads the file.
const ENV_SAFE = /^[^"\\\r\n]+$/;

/** The install record as [KEY, value] pairs. `external` is a database you run yourself; `engine` podman or docker. */
export function installRecordEntries({ dbHost, dbPort, container, project, external, engine, org }) {
  return [
    ['NELEUS_DB_HOST', dbHost],
    ['NELEUS_DB_PORT', String(dbPort)],
    ...(external ? [['NELEUS_DB_EXTERNAL', '1']] : [['NELEUS_DB_CONTAINER', container], ['NELEUS_COMPOSE_PROJECT', project], ['NELEUS_CONTAINER_ENGINE', engine]]),
    ['NELEUS_ORG_NAME', org],
  ].filter(([, v]) => typeof v === 'string' && ENV_SAFE.test(v));
}

/**
 * The text of the root .env with the install record in it. A key the file already sets is left as it is, so the
 * record is written once; only the organisation's name follows a name typed on this run (`orgTyped`). Every other
 * line and the file's line endings are kept.
 */
export function withInstallRecord(text, entries, { orgTyped = false } = {}) {
  let out = text;
  for (const [key, value] of entries) {
    const line = `${key}="${value}"`;
    if (key === 'NELEUS_ORG_NAME' && orgTyped && /^NELEUS_ORG_NAME=/m.test(out)) out = out.replace(/^NELEUS_ORG_NAME=.*$/m, () => line);
    else out = envWithAdded(out, key, value) ?? out;
  }
  return out;
}

/**
 * A database with no applied migration is a first install only when this folder holds no earlier one. `applied` is
 * the number of applied migrations, `earlierInstall` whether this folder's secrets were made for a database that was
 * set up before. Returns null, or { msg, next } to fail with: setup never seeds a second, empty install over one
 * whose data is somewhere else, and never moves its audit anchors aside.
 */
export function emptyDatabaseProblem({ applied, earlierInstall, where }) {
  if (applied > 0 || !earlierInstall) return null;
  return {
    msg: `the database at ${where} is empty, but this folder already holds a Neleus install whose database had data`,
    next: 'nothing was changed. If the database of this install is somewhere else, start it, or check NELEUS_DB_HOST, NELEUS_DB_PORT, NELEUS_DB_CONTAINER and NELEUS_COMPOSE_PROJECT in .env. To put your data back, follow "Restore on a new computer" in INSTALL.md. To begin again with nothing, follow "Start over" in INSTALL.md',
  };
}

/**
 * A migration that started and never finished (setup was stopped, or the change failed) blocks every later one.
 * `unfinished` is their names, `applied` the number that finished. Returns null, or { msg, next } to fail with.
 */
export function unfinishedMigrationProblem({ unfinished, applied }) {
  if (!unfinished.length) return null;
  return {
    msg: `an earlier run stopped in the middle of a database change (${unfinished.join(', ')}), so the database is half way between two versions`,
    next: applied > 0
      ? 'restore the backup setup took before that update, then run setup again: node tools/setup/backup.mjs restore var/backups/<the newest folder made before the update>'
      : 'this database was never finished and holds no data yet: follow "Start over" in INSTALL.md, then run setup again',
  };
}

/** The organisation name setup hands the owner step: on a first install, and when one was typed on this run.
 *  Otherwise none, so a later run never renames the organisation. */
export const seedOrgName = ({ typed, tenantExists, org }) => (typed || !tenantExists ? org : undefined);

// ── stale audit anchors ─────────────────────────────────────────────────────────────────────────────────────
// The API keeps the signed tip of every audit chain in apps/api/var/audit-chain-anchors.json, signed with the
// install's audit key. A new key (a new apps/api/.env) or a new database makes every entry fail verification
// forever. They are moved aside beside the file, never deleted: they are evidence of the earlier install.
export const ANCHOR_FILE = 'audit-chain-anchors.json';

/** Renames the anchor file to a timestamped .stale file beside it; returns its new path, or null when none. */
export function archiveStaleAnchors(apiDir, now = new Date()) {
  const file = path.join(apiDir, 'var', ANCHOR_FILE);
  if (!fs.existsSync(file)) return null;
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  let dest = path.join(apiDir, 'var', `audit-chain-anchors.${stamp}.stale`);
  for (let n = 1; fs.existsSync(dest); n++) dest = path.join(apiDir, 'var', `audit-chain-anchors.${stamp}-${n}.stale`);
  fs.renameSync(file, dest);
  return dest;
}

// ── the API port ────────────────────────────────────────────────────────────────────────────────────────────
export const DEFAULT_API_PORT = 3001;

/** The text of an env file setup writes: comment lines, a blank line, then KEY="value" lines. */
export function envFileText(header, entries) {
  return [...header.map((h) => `# ${h}`), '', ...entries.map(([k, v]) => (k ? `${k}="${v}"` : v)), ''].join('\n');
}

/**
 * The API listens on apps/api/.env PORT; the desktop, the brain and the connectors call NELEUS_SIDECAR_PORT from
 * the root .env (default 3001). They must agree. `apiEnv` and `rootEnv` are the parsed files, null when absent.
 * Returns null, or { msg, next } to fail with.
 */
export function apiPortProblem({ requested, explicit, apiEnv, rootEnv }) {
  const apiPort = apiEnv ? Number(apiEnv.PORT) || DEFAULT_API_PORT : requested;
  if (explicit && apiEnv && apiPort !== requested) {
    return { msg: `apps/api/.env already sets PORT=${apiPort}, not --api-port ${requested}`,
      next: `to change the port, edit PORT and BACKEND_URL in apps/api/.env and NELEUS_SIDECAR_PORT in .env to ${requested}; or re-run without --api-port` };
  }
  if (rootEnv) {
    const desktopPort = Number(rootEnv.NELEUS_SIDECAR_PORT) || DEFAULT_API_PORT;
    if (desktopPort !== apiPort) {
      return { msg: `the API listens on port ${apiPort} (apps/api/.env) but .env sends the desktop to port ${desktopPort}`,
        next: `set NELEUS_SIDECAR_PORT="${apiPort}" in .env, then re-run` };
    }
  }
  return null;
}

// ── the Linux sandbox ───────────────────────────────────────────────────────────────────────────────────────
// Electron's renderer sandbox needs unprivileged user namespaces. Ubuntu 23.10 and later restrict them with
// AppArmor (kernel.apparmor_restrict_unprivileged_userns=1), and the npm copy of chrome-sandbox is not setuid
// root, so the desktop aborts at launch. The sandbox is never switched off; instead an AppArmor profile grants
// this install's Electron binary the namespace. A profile names the binary's path, so it survives npm ci, which
// replaces chrome-sandbox (and any chown or chmod on it) every time.

/** 'none' when the desktop can start its sandbox as it is, 'profile' when the AppArmor profile is needed. */
export function linuxSandboxAction({ platform, electronPresent, restrictUserns, sandboxOwner, sandboxMode, profileInstalled }) {
  if (platform !== 'linux' || !electronPresent) return 'none';
  if (String(restrictUserns ?? '').trim() !== '1') return 'none';
  if (sandboxOwner === 0 && (sandboxMode & 0o7777) === 0o4755) return 'none';
  if (profileInstalled) return 'none';
  return 'profile';
}

/** One profile per install folder, so two installs on one machine never overwrite each other's. */
export const apparmorProfileName = (electronPath) => `neleus-electron-${sha256(electronPath).slice(0, 12)}`;

export function apparmorProfileText(electronPath) {
  const name = apparmorProfileName(electronPath);
  return [
    '# Lets this Neleus install\'s Electron use its renderer sandbox under the user-namespace restriction.',
    'abi <abi/4.0>,',
    'include <tunables/global>',
    '',
    `profile ${name} "${electronPath}" flags=(unconfined) {`,
    '  userns,',
    `  include if exists <local/${name}>`,
    '}',
    '',
  ].join('\n');
}

/** The inputs of linuxSandboxAction, read from this machine. */
export function readLinuxSandboxState(root, { platform = process.platform, etc = '/etc/apparmor.d', proc = '/proc/sys/kernel' } = {}) {
  const dist = path.join(root, 'node_modules', 'electron', 'dist');
  const electron = path.join(dist, 'electron');
  const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
  let st = null;
  try { st = fs.statSync(path.join(dist, 'chrome-sandbox')); } catch { /* not there */ }
  const profile = read(path.join(etc, apparmorProfileName(electron)));
  return {
    electron,
    platform,
    electronPresent: fs.existsSync(electron),
    restrictUserns: read(path.join(proc, 'apparmor_restrict_unprivileged_userns')),
    sandboxOwner: st ? st.uid : null,
    sandboxMode: st ? st.mode : 0,
    profileInstalled: !!profile && profile.includes(`"${electron}"`),
  };
}

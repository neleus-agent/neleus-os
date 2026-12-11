#!/usr/bin/env node
/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * neleus setup — the scripted, LLM-free install of a local Neleus.
 *
 *   npm run setup -- --owner-email you@example.com [--owner-first Ada] [--owner-last Lovelace]
 *                    [--org "Your company"] [--db-port 5433] [--no-compose] [--skip-install] [--check]
 *                    [--accept-licence]
 *
 *   The options are typed once. When the database has answered, setup records how the install was made in the root
 *   .env (database host and port, container, compose project and engine, or a database you run yourself, and the
 *   organisation's name). A later run needs no options: it reads the record, and --owner-email from
 *   secrets/owner-email. An option that disagrees with the record is refused, and so is one setup does not know.
 *
 *   Before anything else, setup asks you to accept the licence (PolyForm Internal Use License 1.0.0, LICENSE.md)
 *   by typing "accept"; --accept-licence accepts it without the prompt (and is the only flag that does). The
 *   record is kept on this machine only, in var/licence/acceptance.json; later runs read it and do not ask again.
 *
 *   --no-compose uses a Postgres you already run on --db-host/--db-port (the pinned pgvector image; superuser
 *   `neleus`); give its password once as NELEUS_DB_OWNER_PASSWORD.
 *   --db-ssl-ca <file> (with --no-compose) connects to that database over TLS with sslmode=verify-full: the server
 *   certificate must chain to the CA in <file> and name --db-host. --db-sslmode verify-full alone uses the system
 *   CAs. Every database connection signs in with SCRAM (SHA-256) only (packages/shared/pg-scram-only.cjs).
 *   --check runs steps 1 and 2 only (preflight and dependencies: installs, the generated database client, the
 *   built connectors, the agent tools) and stops before anything is written to secrets/ or a database.
 *
 * One command from a fresh clone to an empty, logged-in-able Neleus with exactly one owner:
 *    1 preflight       Node 22.19 or later and below 25, npm, and (unless --no-compose) podman compose or docker compose
 *    2 dependencies    npm ci at the root and in apps/api (skipped when a finished install of the same lockfile is
 *                      there), on Linux the desktop's sandbox (an AppArmor profile when the system needs one), prisma generate, the
 *                      connectors built (catalogue/connectors/<name>/dist, which the brain loads; rebuilt when
 *                      their sources changed) and the core ones started once to list their tools, the vault
 *                      views bundled, and the
 *                      agent runtime's pinned rg/fd (tools/provision-sovereign-tools.mjs, checksum-verified), and the
 *                      agent runtime installed and built (tools/setup/runtime.mjs)
 *    3 secrets         generated once into secrets/ (gitignored, 0600); never printed, never overwritten
 *    4 env files       apps/api/.env and the root .env, written only when absent
 *    5 database        ops/db/compose.yaml up (pinned pgvector image, 127.0.0.1 only), wait until it answers,
 *                      then record how the install was made in the root .env
 *    6 schema          the vault database, the runtime roles, prisma migrate deploy, then the role grants
 *    7 reference data  the domains and the agents (the personas in catalogue/agents)
 *    8 owner           one tenant and its owner (seed.ts), password generated into secrets/owner-password
 *    9 domains         the tenant's domains switched on, all layers (apps/api/prisma/setup-tenant-domains.ts)
 *   10 org unit        the organisation unit every record belongs to, named after --org, at the ORG domain's
 *                      root layer (apps/api/prisma/setup-org-unit.ts)
 *   11 agents          the roster bound to the tenant; the main agent gets the owner's use grant and role per
 *                      domain, audited (apps/api/prisma/setup-agent-grants.ts)
 *   12 machine keys    the brain's and connectors' keys for that owner (apps/api/prisma/setup-machine-keys.ts)
 *   13 verify         counts the result, walks the audit chain, prints how to start Neleus
 *
 * DESIGN RULES:
 *  - Idempotent and resumable. Every step checks the state it would create and skips if it is there. A re-run
 *    after a failure continues; a re-run on a working install changes nothing.
 *  - Never overwrites a secret, and writes an env file only when it is absent. Two exceptions, both narrow: the
 *    install record is added to the root .env once the database has answered, and while no database has answered
 *    yet the database address in apps/api/.env follows the latest run. To start over, remove the install (see
 *    INSTALL.md), not the file.
 *  - Never takes an empty database for a first install when this folder already holds an install: it stops.
 *  - Loud on failure: a step that fails stops setup with what failed and what to do next; nothing is guessed.
 *  - No LLM. Network only for these downloads, all during the install (INSTALL.md, "Behind a proxy"):
 *      registry.npmjs.org    the npm packages, pnpm itself (via corepack or npx) and the agent runtime's packages
 *      github.com            the two hash-pinned tool binaries (ripgrep, fd), the desktop program (Electron,
 *                            checked against the checksums in its package) and, on Windows, the prebuilt
 *                            terminal binary (node-pty); GitHub serves these from
 *                            release-assets.githubusercontent.com or objects.githubusercontent.com
 *      binaries.prisma.sh    the database migration engine of the prisma package
 *      docker.io             the pinned database image (not with --no-compose)
 *  - Dependency-free here (node built-ins); database access borrows `pg` from apps/api once it is installed.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import moduleVerify from '../../packages/shared/module-verify.cjs';
import pgScram from '../../packages/shared/pg-scram-only.cjs';
import profileDir from '../../apps/desktop/main/profile-dir.cjs';
import { TOOL_BINARY_SHA256 } from '../../apps/brain/sovereign-tool-pins.mjs';
import { ensure as ensureRuntime, isCurrent as runtimeCurrent } from './runtime.mjs';
import { describePgError } from './pg-errors.mjs';
import { retrySync, installFailedMessage } from './net-retry.mjs';
import { compose as composeExtensionSchema, ensureSdkLinks } from './extension-schema.mjs';
import { installCountsProblem, ownerPasswordPlan } from './install-counts.mjs';
import { writeBackupSet, pgClientVersionProblem, setEnvKeys } from './backup.mjs';
import { isCurrent as connectorCurrent, writeStamp as writeConnectorStamp, STAMP_FILE, vaultBundleCurrent, writeVaultBundleStamp, VAULT_BUNDLE } from './connector-stamp.mjs';
import { CORE_CONNECTORS, smokeConnectors } from './connector-smoke.mjs';
import { LICENCE } from '../../packages/shared/licence.mjs';
import {
  nodeVersionProblem, installState, writeInstallStamp, archiveStaleAnchors, envFileText, apiPortProblem,
  linuxSandboxAction, readLinuxSandboxState, apparmorProfileName, apparmorProfileText,
  adoptLegacyInstall, neleusRunning, RUNNING_NEXT, apiPortTakenProblem,
  NPM_CI_ARGS, desktopBinaryState, desktopBinaryAction, licenceAcceptanceRecord,
  unknownArgsProblem, resolveInstall, withDbAddress, installRecordEntries, withInstallRecord,
  emptyDatabaseProblem, unfinishedMigrationProblem, seedOrgName,
} from './install-checks.mjs';
import { proxyEnv, desktopDownloadFailedMessage } from './net-retry.mjs';

const ROOT = repoRoot();
// One install mode for the API and the brain: 'full' admits every floor, the Personal (private) one included,
// still only to a same-tenant administrator. 'business' leaves the agents and people of the Personal floor out of the listings (edit both .env files to choose that); it does not switch the Personal document domain off.
const INSTALL_MODE = 'full';
const API = path.join(ROOT, 'apps', 'api');
const SECRETS = path.join(ROOT, 'secrets');
const COMPOSE_FILE = path.join(ROOT, 'ops', 'db', 'compose.yaml');
const ROLE_DIR = path.join(ROOT, 'ops', 'db', 'roles');
const APP_DB = 'neleus_grc';
const isWin = process.platform === 'win32';

// ── arguments ──────────────────────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes(`--${name}`);
if (has('help') || has('h')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[1].split('\n').filter((l) => l.startsWith(' *')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
// A misspelt option was once ignored without a word, and setup then ran with a default in its place.
const unknown = unknownArgsProblem(argv);
if (unknown) {
  for (const line of unknown) console.error(`[setup] ${line}`);
  process.exit(1);
}
/** A user e-mail is stored and looked up in one form, trimmed and lower case, as the API's sign-in does. */
const normaliseEmail = (e) => (e == null ? e : String(e).trim().toLowerCase());
const DEFAULTS = { org: 'My Organisation', dbHost: '127.0.0.1', dbPort: 5433, container: 'neleus-db', project: 'neleus' };
// How this install was made: what was typed on this run, else what the install recorded (install-checks.mjs,
// resolveInstall). The owner of an existing install is the one in secrets/owner-email.
const INSTALL = resolveInstall({
  given: {
    dbHost: flag('db-host', undefined), dbPort: flag('db-port', undefined), container: flag('db-container', undefined),
    project: flag('compose-project', undefined), org: flag('org', undefined), noCompose: has('no-compose'),
  },
  defaults: DEFAULTS,
  rootEnv: parseEnv(path.join(ROOT, '.env')),
  apiEnv: parseEnv(path.join(API, '.env')),
  reached: fs.existsSync(path.join(SECRETS, 'system-database-url')),
});
const storedOwnerEmail = (() => { try { return fs.readFileSync(path.join(SECRETS, 'owner-email'), 'utf8').trim() || undefined; } catch { return undefined; } })();
const OPT = {
  ownerEmail: normaliseEmail(flag('owner-email', process.env.NELEUS_OWNER_EMAIL || storedOwnerEmail)),
  ownerFirst: flag('owner-first', undefined),
  ownerLast: flag('owner-last', undefined),
  org: INSTALL.opt.org,
  dbHost: INSTALL.opt.dbHost,
  dbPort: INSTALL.opt.dbPort,
  apiPort: Number(flag('api-port', '3001')),
  container: INSTALL.opt.container,
  project: INSTALL.opt.project,
  compose: !INSTALL.opt.external && !has('check'),
  check: has('check'),
  install: !has('skip-install'),
  dbSslmode: flag('db-sslmode', undefined),
  dbSslCa: flag('db-ssl-ca', undefined),
};

// ── output ─────────────────────────────────────────────────────────────────────────────────────────────────
const TOTAL = 13;
let stepNo = 0;
// True when the database held no applied migration before this run: the first install, not a re-run.
let firstInstall = false;
const step = (title) => console.log(`\n[setup] ${++stepNo}/${TOTAL} ${title}`);
const info = (msg) => console.log(`  ${msg}`);
class SetupError extends Error {
  constructor(msg, next) { super(msg); this.next = next; }
}
const fail = (msg, next) => { throw new SetupError(msg, next); };

/**
 * Run a command; stream its output only when it fails (or always, with stream). On Windows a BARE command
 * (npm, podman, docker) needs the shell to resolve its .cmd shim, and the shell joins argv unescaped, so an
 * argument with a space (a home folder like "C:\Users\Ada Lovelace") is quoted. An absolute path (node
 * itself) runs without the shell: "C:\Program Files\..." would otherwise split at the space.
 */
const shellQuote = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
function run(cmd, args, { cwd = ROOT, env = {}, stream = false, allowFail = false } = {}) {
  const shell = isWin && !path.isAbsolute(cmd);
  const res = spawnSync(cmd, shell ? args.map(shellQuote) : args, {
    cwd, env: { ...process.env, ...env }, encoding: 'utf8', shell,
    stdio: stream ? 'inherit' : 'pipe', maxBuffer: 64 * 1024 * 1024,
  });
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  if (res.error) {
    if (allowFail) return { code: -1, out: String(res.error.message) };
    fail(`could not run ${cmd}: ${res.error.message}`);
  }
  if (res.status !== 0 && !allowFail) {
    if (!stream) console.log(out.trim().split('\n').slice(-25).map((l) => `    | ${l}`).join('\n'));
    fail(`${cmd} ${args.join(' ')} exited ${res.status}`);
  }
  return { code: res.status, out };
}

// ── secrets ────────────────────────────────────────────────────────────────────────────────────────────────
const { newProfileName } = profileDir;
const hex = (bytes) => randomBytes(bytes).toString('hex');
const b64 = (bytes) => randomBytes(bytes).toString('base64');
function writeSecret(name, value) {
  const p = path.join(SECRETS, name);
  fs.writeFileSync(p, value, { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(p, 0o600); } catch { /* best-effort on Windows */ }
}
const readSecret = (name) => {
  try { return fs.readFileSync(path.join(SECRETS, name), 'utf8').trim(); } catch { return undefined; }
};
/** The install's generated passwords, one JSON file so a re-run reads exactly what the first run wrote. */
function loadOrCreateDbSecrets() {
  const existing = readSecret('db-passwords.json');
  if (existing) return { created: false, value: JSON.parse(existing) };
  // Hex only: no character in a password can need escaping in a URL or an SQL literal. With --no-compose the
  // database already exists, so its owner password is given once via NELEUS_DB_OWNER_PASSWORD.
  const given = process.env.NELEUS_DB_OWNER_PASSWORD?.trim();
  if (given && !/^[A-Za-z0-9._~-]+$/.test(given)) fail('NELEUS_DB_OWNER_PASSWORD may only hold letters, digits and . _ ~ -');
  if (!OPT.compose && !given) fail('--no-compose needs the existing database owner password', 'set NELEUS_DB_OWNER_PASSWORD for the first run');
  // The core's roles only. An installed extension's own login roles keep their passwords in secrets/db-role-<role>
  // (extensionLoginRoles). An older file may still hold `ro` and `backup` keys; nothing reads them.
  const value = { owner: given || hex(24), app: hex(24), system: hex(24) };
  writeSecret('db-passwords.json', JSON.stringify(value, null, 2) + '\n');
  return { created: true, value };
}

// TLS to a database this install does not run: verify-full only (CA chain and host name), never a weaker mode. A
// re-run without the flags keeps what apps/api/.env already says. Resolved on first use (preflight), so a bad
// flag stops setup through its own error path.
let dbTlsMemo;
function dbTls() {
  if (dbTlsMemo !== undefined) return dbTlsMemo;
  let { dbSslmode: mode, dbSslCa: ca } = OPT;
  if (mode === undefined && ca === undefined) {
    try {
      const u = new URL(parseEnv(path.join(API, '.env')).DATABASE_URL);
      if (u.searchParams.get('sslmode') === 'verify-full') { mode = 'verify-full'; ca = u.searchParams.get('sslrootcert') || undefined; }
    } catch { /* no env file yet */ }
  }
  if (mode === undefined && ca === undefined) return (dbTlsMemo = null);
  if (mode !== undefined && mode !== 'verify-full') fail(`--db-sslmode ${mode} is not supported`, 'use --db-sslmode verify-full (or --db-ssl-ca <file>, which implies it)');
  if (OPT.compose) fail('--db-ssl-ca and --db-sslmode are for a database you run yourself', 'add --no-compose and --db-host <server>');
  if (ca !== undefined) {
    ca = path.resolve(ca);
    if (!fs.existsSync(ca)) fail(`--db-ssl-ca ${ca} does not exist`, 'give the CA certificate (PEM) that signed the database server certificate');
  }
  return (dbTlsMemo = { ca });
}
const tlsQuery = (prisma) => {
  const DB_TLS = dbTls();
  if (!DB_TLS) return '';
  // pg (the API, setup): sslmode=verify-full + sslrootcert. Prisma Migrate's own driver reads sslmode=require +
  // sslcert (the CA) + sslaccept=strict, which verifies the chain and the host name; it falls back to a
  // non-verifying mode on a value it does not know, so it never gets verify-full.
  if (prisma) return `&sslmode=require&sslaccept=strict${DB_TLS.ca ? `&sslcert=${encodeURIComponent(DB_TLS.ca)}` : ''}`;
  return `&sslmode=verify-full${DB_TLS.ca ? `&sslrootcert=${encodeURIComponent(DB_TLS.ca)}` : ''}`;
};
const dbUrl = (user, password, db) =>
  `postgresql://${user}:${password}@${OPT.dbHost}:${OPT.dbPort}/${db}?schema=public${tlsQuery(false)}`;
const migrateUrl = (user, password, db) =>
  `postgresql://${user}:${password}@${OPT.dbHost}:${OPT.dbPort}/${db}?schema=public${tlsQuery(true)}`;

// ── env files ──────────────────────────────────────────────────────────────────────────────────────────────
function parseEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}
function writeEnvFile(file, header, entries) {
  fs.writeFileSync(file, envFileText(header, entries), { encoding: 'utf8', mode: 0o600 });
}

// ── database ───────────────────────────────────────────────────────────────────────────────────────────────
function pgClient(user, password, database) {
  const req = createRequire(path.join(API, 'package.json'));
  // SCRAM (SHA-256) only, with the server's proof checked: a listener on the port that is not the database gets no
  // password and no hash of it. The connection string carries the TLS settings, parsed as the API parses them.
  const Client = pgScram.scramOnlyClient(req('pg'));
  return new Client({ connectionString: dbUrl(user, password, database) });
}
async function withPg(user, password, database, fn) {
  const c = pgClient(user, password, database);
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}
// The server-level connection (readiness, CREATE DATABASE) goes to the maintenance database every Postgres has,
// never to a database named after the role: a server whose superuser has no database of its own name is fine.
const MAINTENANCE_DB = 'postgres';
const portOpen = (port, host = '127.0.0.1') => new Promise((resolve) => {
  const s = net.connect({ port, host });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
  s.setTimeout(1500, () => { s.destroy(); resolve(false); });
});
/** SQL literal for a role file's :'name' variable. Values are hex, but quote properly anyway. */
const sqlLiteral = (v) => `'${String(v).replace(/'/g, "''")}'`;
/** <kind>/<name>/<...rel> of every installed extension that has it, in a stable order. Only folders the module
 *  verifier lets load (packages/shared/module-verify.cjs): setup applies no role or SQL of a refused folder. */
function extensionFiles(...rel) {
  return moduleVerify.loadableExtensions(ROOT).map((x) => path.join(x.dir, ...rel)).filter((f) => fs.existsSync(f));
}
/** <kind>/<name>/db/roles/neleus_app.sql of every installed extension, in a stable order, then the clamp a removed
 *  module left behind (var/modules/<key>/roles): its tables stay, so their append-only clamp must stay too. */
function extensionRoleFiles() {
  return [...extensionFiles('db', 'roles', 'neleus_app.sql'), ...moduleVerify.retainedModules(ROOT).map((r) => r.roleFile).filter(Boolean)];
}
/** The LOGIN roles an installed extension brings: every other <kind>/<name>/db/roles/<role>.sql (not a *_drop.sql).
 *  The file sets its password with :'password'. The core creates no role for an extension that is not installed. */
function extensionLoginRoles() {
  const out = [];
  for (const dir of extensionFiles('db', 'roles')) {
    for (const f of fs.readdirSync(dir).sort()) {
      if (f.endsWith('.sql') && f !== 'neleus_app.sql' && !f.endsWith('_drop.sql')) out.push({ role: f.slice(0, -4), file: path.join(dir, f) });
    }
  }
  return out;
}
/** An extension role's password: generated once into secrets/db-role-<role>, then read back on every run. */
function extensionRolePassword(role) {
  const name = `db-role-${role}`;
  const existing = readSecret(name);
  if (existing) return existing;
  const value = hex(24);
  writeSecret(name, `${value}
`);
  info(`generated the ${role} password -> secrets/${name}`);
  return value;
}

function roleSql(file, vars) {
  let sql = fs.readFileSync(path.isAbsolute(file) ? file : path.join(ROLE_DIR, file), 'utf8');
  for (const [k, v] of Object.entries(vars)) sql = sql.split(`:'${k}'`).join(sqlLiteral(v));
  return sql;
}

// ── the steps ──────────────────────────────────────────────────────────────────────────────────────────────
function composeCmd() {
  // The engine the install was made with first: the other one does not hold this install's container.
  const order = INSTALL.opt.engine === 'docker' ? ['docker', 'podman'] : ['podman', 'docker'];
  for (const [cmd, pre] of order.map((c) => [c, ['compose']])) {
    const r = run(cmd, [...pre, 'version'], { allowFail: true });
    if (r.code === 0) return { cmd, pre };
  }
  return null;
}

function preflight() {
  step('preflight');
  const nodeProblem = nodeVersionProblem(process.versions.node);
  if (nodeProblem) fail(nodeProblem, 'install Node.js 24 LTS from nodejs.org, then re-run');
  info(`node ${process.versions.node}`);
  if (!OPT.check && dbTls()) info(`database TLS: verify-full${dbTls().ca ? ` against ${dbTls().ca}` : ' against the system CAs'}`);
  if (run('npm', ['--version'], { allowFail: true }).code !== 0) fail('npm is not on PATH', 'reinstall Node.js with npm');
  if (!fs.existsSync(path.join(ROOT, '.neleus-root'))) fail(`${ROOT} is not a Neleus checkout (.neleus-root missing)`);
  if (!OPT.check && INSTALL.problem) fail(INSTALL.problem.msg, INSTALL.problem.next);
  if (OPT.check) info('check mode: preflight and dependencies only');
  else if (!OPT.ownerEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(OPT.ownerEmail)) {
    fail('no owner email', 'pass --owner-email you@example.com (the first account; it becomes the owner)');
  }
  if (!OPT.check) info(`owner ${OPT.ownerEmail}`);
  let compose = null;
  if (OPT.compose) {
    compose = composeCmd();
    if (!compose) fail('neither "podman compose" nor "docker compose" works', 'install Podman Desktop or Docker, or pass --no-compose with a database already on --db-port');
    info(`containers via ${compose.cmd} compose`);
  }
  return compose;
}

async function dependencies() {
  step('dependencies');
  if (!OPT.install) { info('skipped (--skip-install)'); }
  else {
    for (const [dir, label] of [[ROOT, 'root'], [API, 'apps/api']]) {
      const state = installState(dir);
      if (state === 'complete') { info(`${label}: installed`); continue; }
      if (adoptLegacyInstall(dir)) { info(`${label}: installed (checked complete, stamped)`); continue; }
      await notWhileRunning();
      info(`${label}: ${INSTALL_REASON[state]}npm ci (a few minutes on first install)`);
      npmCi(dir, label, { stream: true });
    }
  }
  desktopBinary();
  linuxSandbox();
  const prismaCli = path.join(API, 'node_modules', 'prisma', 'build', 'index.js');
  const tsx = path.join(API, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (!fs.existsSync(prismaCli) || !fs.existsSync(tsx)) fail('apps/api/node_modules lacks prisma or tsx', 'run: npm ci --include=dev --prefix apps/api');
  // An installed module that brings its own schema is composed onto the core one first; the
  // client is generated from the composed schema when there is one (apps/api/prisma.config.ts).
  const composed = composeExtensionSchema(ROOT);
  for (const e of composed.add) info(`schema: ${e.id} composed onto the core schema`);
  if (ensureSdkLinks(ROOT)) info('plugin-sdk linked into the installed extensions');
  run(process.execPath, [prismaCli, 'generate'], { cwd: API });
  info('prisma client generated');
  await connectors();
  vaultBundle();
  sovereignTools();
  agentRuntime();
  return { prismaCli, tsx };
}

// A reinstall while Neleus runs fails half way on Windows (files in use) and then removes node_modules: refuse first.
// Checked once, before the first install this run does.
let runningChecked = false;
async function notWhileRunning() {
  if (runningChecked) return;
  runningChecked = true;
  const apiPort = apiListenPort();
  const taken = apiPortTakenProblem({ apiEnvPresent: fs.existsSync(path.join(API, '.env')), apiPort, portBusy: await portOpen(apiPort) });
  if (taken) fail(taken.msg, taken.next);
  const why = await neleusRunning({ root: ROOT, apiPort, open: (port) => portOpen(port) });
  if (why) fail(`Neleus is running (${why}); its files cannot be replaced while it runs`, RUNNING_NEXT);
}

// Why an install runs, by installState: a folder without the stamp is an install that never finished.
const INSTALL_REASON = { absent: '', incomplete: 'the last install did not finish, installing again: ', stale: 'the lockfile changed, ' };

// npm ci fetches from the package registry: a failure is retried with backoff (3 retries). When it still fails, the
// half-made node_modules goes, so the re-run the message asks for installs again instead of skipping as "installed".
function npmCi(cwd, label, { stream = false, env = {} } = {}) {
  const r = retrySync(() => {
    const res = run('npm', NPM_CI_ARGS, { cwd, stream, env, allowFail: true });
    return { ok: res.code === 0, out: res.out };
  }, { onRetry: (n, ms) => info(`${label}: npm ci failed (try ${n}), trying again in ${ms / 1000} s`) });
  // The stamp is written only here, after npm ci succeeded: an install stopped half way has none.
  if (r.ok) { writeInstallStamp(cwd); return; }
  if (!stream) console.log(String(r.last?.out || '').trim().split('\n').slice(-25).map((l) => `    | ${l}`).join('\n'));
  fs.rmSync(path.join(cwd, 'node_modules'), { recursive: true, force: true });
  fail(installFailedMessage(label, 'npm ci', r.attempts));
}

// The brain loads each connector's BUILT output (catalogue/connectors/<name>/dist), and dist/ is never committed.
// So setup builds every connector the checkout carries: without this a fresh install has no brain at all (its
// driving-model gate is imported from the llm connector's dist). A dist is reused only while its build stamp
// (dist/.build-stamp, tools/setup/connector-stamp.mjs) matches its sources, so an update over an existing install
// rebuilds it. A connector's third-party dependencies load from its own node_modules at runtime, so those are
// installed even when the dist is current. Then every core connector is started the way the runtime starts it and
// must list its tools (tools/setup/connector-smoke.mjs): a bundle that exists but cannot start fails here, with its
// own error, not on the user's first turn.
async function connectors() {
  const dir = path.join(ROOT, 'catalogue', 'connectors');
  const names = fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && fs.existsSync(path.join(dir, d.name, 'package.json'))).map((d) => d.name).sort()
    : [];
  for (const name of names) {
    const cwd = path.join(dir, name);
    const state = installState(cwd);
    // --skip-install trusts an existing node_modules, as it does at the root.
    if (state === 'absent' || (OPT.install && state !== 'complete' && !adoptLegacyInstall(cwd))) {
      if (!OPT.install) fail(`the ${name} connector is not installed`, 're-run setup without --skip-install: it installs and builds every connector');
      await notWhileRunning();
      info(`connector ${name}: ${INSTALL_REASON[state]}installing`);
      npmCi(cwd, `the ${name} connector`);
    }
    if (connectorCurrent(cwd)) { info(`connector ${name}: built and current`); continue; }
    const stale = fs.existsSync(path.join(cwd, 'dist', 'index.js'));
    if (!OPT.install) fail(`the ${name} connector is ${stale ? 'built from older sources' : 'not built'}`, 're-run setup without --skip-install: it installs and builds every connector');
    info(`connector ${name}: ${stale ? 'sources changed since the last build, rebuilding' : 'building'}`);
    run('npm', ['run', 'build'], { cwd });
    if (!fs.existsSync(path.join(cwd, 'dist', 'index.js'))) fail(`the ${name} connector built no dist/index.js`);
    writeConnectorStamp(cwd);
  }
  const missing = CORE_CONNECTORS.filter((n) => !names.includes(n));
  if (missing.length) fail(`core connector(s) missing from catalogue/connectors: ${missing.join(', ')}`, 'this tree is incomplete; restore it from the release');
  for (const r of await smokeConnectors(ROOT)) {
    if (r.ok) { info(`connector ${r.name}: starts and lists ${r.tools.length} tool(s)`); continue; }
    if (r.stderr) console.log(r.stderr.split(/\r?\n/).slice(-25).map((l) => `    | ${l}`).join('\n'));
    fail(`the ${r.name} connector does not start: ${r.detail}`, `read the error above; to force a rebuild, delete catalogue/connectors/${r.name}/${STAMP_FILE.split(path.sep).join('/')} and re-run setup`);
  }
}

// The agent runtime (vendor/openclaw-runtime) runs from its build output, which is never committed: the brain
// starts its gateway on the first agent turn. tools/setup/runtime.mjs installs it from its pinned lockfile and
// builds it, and skips both when nothing changed.
function agentRuntime() {
  if (runtimeCurrent()) { info('agent runtime: built and current'); return; }
  if (!OPT.install) fail('the agent runtime is not built', 'run: npm run runtime:install && npm run runtime:build');
  info('agent runtime: installing and building (a few minutes on first install)');
  try { ensureRuntime(info); } catch (e) { fail(e.message, 'see the output above; then re-run setup (it resumes here)'); }
}

// The desktop program. The electron package leaves its binary out of the npm install and would download it at the
// first start (install-checks.mjs, desktopBinaryState). Setup fetches it here, so starting Neleus downloads nothing
// and the sandbox check after this one sees the binary it is about. A download that fails stops setup.
function desktopBinary() {
  const st = desktopBinaryState(ROOT);
  const action = desktopBinaryAction({ present: st.present, skipEnv: process.env.ELECTRON_SKIP_BINARY_DOWNLOAD, install: OPT.install });
  if (action === 'present') { info('desktop program (Electron): installed'); return; }
  if (action === 'skip') { info('desktop program (Electron): not downloaded, because ELECTRON_SKIP_BINARY_DOWNLOAD is set; the desktop app downloads it at its first start'); return; }
  if (action === 'refuse') fail('the desktop program (Electron) is not installed', 're-run setup without --skip-install: it downloads it');
  info('desktop program (Electron): downloading from github.com and checking its checksum');
  // Behind a proxy, Node's own fetch uses HTTPS_PROXY / HTTP_PROXY / NO_PROXY only when told to (proxyEnv).
  const r = retrySync(() => ({
    ok: run(process.execPath, [st.installScript], { stream: true, allowFail: true, env: proxyEnv(process.env) }).code === 0 && desktopBinaryState(ROOT).present,
  }), { onRetry: (n, ms) => info(`desktop program (Electron): the download failed (try ${n}), trying again in ${ms / 1000} s`) });
  if (!r.ok) fail(desktopDownloadFailedMessage(process.env));
  info('desktop program (Electron): installed');
}

// On Linux with the user-namespace restriction (Ubuntu 23.10 and later) the desktop aborts at launch unless its
// Electron binary may use a user namespace (install-checks.mjs, linuxSandboxAction). Setup runs without root, so
// it writes the AppArmor profile for this install's real path into var/apparmor/ and stops with the two commands
// that load it. The sandbox is never switched off.
function linuxSandbox() {
  const st = readLinuxSandboxState(ROOT);
  if (linuxSandboxAction(st) === 'none') return;
  const name = apparmorProfileName(st.electron);
  const file = path.join(ROOT, 'var', 'apparmor', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, apparmorProfileText(st.electron));
  console.log([
    '  This Linux restricts user namespaces (kernel.apparmor_restrict_unprivileged_userns=1), so the desktop cannot',
    '  start its sandbox. Setup wrote an AppArmor profile for this install. Load it once with:',
    '',
    `    sudo install -m 0644 '${file.replace(/'/g, `'\\''`)}' /etc/apparmor.d/${name}`,
    `    sudo apparmor_parser -r /etc/apparmor.d/${name}`,
    '',
  ].join('\n'));
  fail('the desktop sandbox needs an AppArmor profile on this system', 'run the two sudo commands above, then run npm run setup again');
}

// The vault views are one bundle, built from the views this checkout carries; the built file is never committed here.
// The bundle is reused only while its build stamp (tools/setup/connector-stamp.mjs) matches its sources, so an
// update over an existing install rebuilds it.
function vaultBundle() {
  const out = path.join(ROOT, VAULT_BUNDLE);
  if (vaultBundleCurrent(ROOT)) { info('vault views: built and current'); return; }
  const stale = fs.existsSync(out);
  if (!OPT.install) fail(`the vault views are ${stale ? 'built from older sources' : 'not built'}`, 're-run setup without --skip-install: it builds the vault views');
  info(`vault views: ${stale ? 'sources changed since the last build, rebuilding' : 'building'}`);
  run(process.execPath, [path.join(ROOT, 'tools', 'build-omnivault.mjs')]);
  if (!fs.existsSync(out)) fail('the vault views built no bundle');
  writeVaultBundleStamp(ROOT);
}

// The agent runtime refuses to start without the PINNED rg/fd (runtime-neleus.mjs assertToolsPinned),
// and v0.0 has no packaging step to ship them, so setup provisions them:
// the provisioner downloads the pinned release archives, checks their SHA-256, and installs the binaries into
// .neleus-runtime/agent/bin. Setup then checks each binary against its own pin, exactly as the runtime will.
function sovereignToolsPinned() {
  const plat = `${process.platform}-${process.arch}`;
  const pins = TOOL_BINARY_SHA256[plat];
  if (!pins) fail(`no pinned rg/fd for this platform (${plat})`, 'v0.0 supports Windows x64 and Linux x64');
  const exe = process.platform === 'win32' ? '.exe' : '';
  return ['rg', 'fd'].every((bin) => {
    const p = path.join(ROOT, '.neleus-runtime', 'agent', 'bin', bin + exe);
    return fs.existsSync(p) && createHash('sha256').update(fs.readFileSync(p)).digest('hex') === pins[bin];
  });
}
function sovereignTools() {
  if (sovereignToolsPinned()) { info('agent tools (rg, fd): installed and pinned'); return; }
  if (!OPT.install) fail('the agent tools (rg, fd) are not installed', 'run: node tools/provision-sovereign-tools.mjs');
  info('agent tools (rg, fd): downloading the pinned releases and checking their checksums');
  // The provisioner retries its downloads and prints the plain reason itself; setup only names the step.
  // Behind a proxy, Node's own fetch uses HTTPS_PROXY / HTTP_PROXY / NO_PROXY only when told to (proxyEnv).
  const prov = run(process.execPath, [path.join(ROOT, 'tools', 'provision-sovereign-tools.mjs')], { stream: true, allowFail: true, env: proxyEnv(process.env) });
  if (prov.code !== 0) fail('the agent tools (rg, fd) could not be installed (the reason is printed above)', 'check your connection and run npm run setup again');
  if (!sovereignToolsPinned()) fail('the installed rg/fd do not match their pins', 'inspect .neleus-runtime/agent/bin, then re-run setup');
  info('agent tools (rg, fd): installed and pinned');
}

function secretsAndEnv() {
  step('secrets');
  fs.mkdirSync(SECRETS, { recursive: true });
  const db = loadOrCreateDbSecrets();
  info(db.created ? 'generated database passwords -> secrets/db-passwords.json' : 'database passwords: existing');
  if (!readSecret('db.env')) {
    writeSecret('db.env', `# Read by ops/db/compose.yaml. Only initialises an EMPTY volume.\nPOSTGRES_PASSWORD=${db.value.owner}\n`);
    info('wrote secrets/db.env');
  }
  // An address an earlier run stored with capitals names the same owner: rewrite it in the stored form.
  if (readSecret('owner-email') && normaliseEmail(readSecret('owner-email')) === OPT.ownerEmail) writeSecret('owner-email', `${OPT.ownerEmail}\n`);
  if (!readSecret('owner-email')) writeSecret('owner-email', `${OPT.ownerEmail}\n`);
  else if (readSecret('owner-email') !== OPT.ownerEmail) {
    fail(`secrets/owner-email names ${readSecret('owner-email')}, not ${OPT.ownerEmail}`, 'this install already has an owner; re-run with that --owner-email');
  }

  step('env files');
  const apiEnv = path.join(API, '.env');
  const rootEnv = path.join(ROOT, '.env');
  const portProblem = apiPortProblem({
    requested: OPT.apiPort, explicit: has('api-port'),
    apiEnv: fs.existsSync(apiEnv) ? parseEnv(apiEnv) : null, rootEnv: fs.existsSync(rootEnv) ? parseEnv(rootEnv) : null,
  });
  if (portProblem) fail(portProblem.msg, portProblem.next);
  if (fs.existsSync(apiEnv) && INSTALL.reconcile) {
    // No database has answered for this install yet, so the address an earlier run wrote was never more than a
    // guess (a port that was taken, a host that was wrong). It follows this run's; nothing else in the file changes.
    const text = fs.readFileSync(apiEnv, 'utf8');
    fs.writeFileSync(apiEnv, setEnvKeys(text, {
      EXPECTED_DB_HOST: OPT.dbHost, DATABASE_URL: withDbAddress(parseEnv(apiEnv).DATABASE_URL, OPT.dbHost, OPT.dbPort),
    }), 'utf8');
    info(`apps/api/.env: database address set to ${OPT.dbHost}:${OPT.dbPort} (no database had answered at the earlier one)`);
  } else if (fs.existsSync(apiEnv)) info('apps/api/.env: existing, left unchanged');
  else {
    // A new file holds a new AUDIT_CHAIN_KEY: anchors signed with an earlier key can never verify again.
    const moved = archiveStaleAnchors(API);
    if (moved) info(`audit anchors of an earlier install moved aside -> ${path.relative(ROOT, moved)}`);
    writeEnvFile(apiEnv, [
      'Neleus API environment, written by npm run setup. Secrets are unique to this install: never copy them.',
      'SYSTEM_DATABASE_URL must never appear here (it lives in secrets/system-database-url).',
      'Neither does the owner MIGRATION_DATABASE_URL: setup passes it to Prisma Migrate only while migrating.',
    ], [
      ['NODE_ENV', 'production'],
      ['PORT', String(OPT.apiPort)],
      ['EXPECTED_DB_HOST', OPT.dbHost],
      ['DATABASE_URL', dbUrl('neleus_app', db.value.app, APP_DB)],
      ['JWT_SECRET', b64(48)],
      ['JWT_REFRESH_SECRET', b64(48)],
      ['AUDIT_CHAIN_KEY', b64(48)],
      ['MASTER_ENCRYPTION_KEY', hex(32)],
      ['OMNIVAULT_TWO_LOCK', 'true'],
      ['OMNIVAULT_DOMAIN_PRINCIPALS', 'true'],
      ['BACKEND_URL', `http://localhost:${OPT.apiPort}`],
      ['STORAGE_TYPE', 'local'],
      ['STORAGE_LOCAL_PATH', './uploads'],
      ['STORAGE_BASE_URL', '/api/storage'],
      // The same install mode as the brain's (root .env below): every floor, the Personal one included.
      ['NELEUS_INSTALL_MODE', INSTALL_MODE],
    ]);
    info('wrote apps/api/.env');
  }
  if (fs.existsSync(rootEnv)) info('.env: existing, left unchanged');
  else {
    writeEnvFile(rootEnv, [
      'Neleus desktop and brain environment, written by npm run setup.',
      'Your model provider key is added in the app (Settings), not here.',
    ], [
      ['NELEUS_INSTALL_MODE', INSTALL_MODE],
      ['NELEUS_BRAIN_DRIVER', 'neleus'],
      ['NELEUS_VAULT_TENANT_CODE', orgCode()],
      // The brain signs its local action log with this key and refuses to start without one.
      ['NELEUS_AUDIT_KEY', hex(32)],
      // The port the desktop, the brain and the connectors call: the API's own (apps/api/.env PORT).
      ['NELEUS_SIDECAR_PORT', String(apiListenPort())],
      // The desktop app's profile folder for this install (stored session, quick sign-in, window state), so
      // two installs under one operating-system user do not share one. Written here only: an existing .env
      // without it keeps the default folder and what it already holds.
      ['NELEUS_PROFILE', newProfileName()],
    ]);
    info('wrote .env');
  }
  return db.value;
}

/**
 * The install record: how this install was made, added to the root .env once its database has answered (never
 * before: a first run that fails on a taken port must not fix a wrong value). Setup, npm run dev, backup and the
 * module command read it. npm run dev starts the api against a loopback database only when this install's container
 * runs it; a database you run yourself is declared here (NELEUS_DB_EXTERNAL). A key already there is left as it is.
 */
function recordInstall(compose) {
  const file = path.join(ROOT, '.env');
  const text = fs.readFileSync(file, 'utf8');
  const next = withInstallRecord(text, installRecordEntries({
    dbHost: OPT.dbHost, dbPort: OPT.dbPort, container: OPT.container, project: OPT.project,
    external: !compose, engine: compose?.cmd, org: OPT.org,
  }), { orgTyped: INSTALL.opt.orgTyped });
  if (next === text) return;
  fs.writeFileSync(file, next, 'utf8');
  info('.env: recorded how this install was made (the database and the organisation); later runs read it from there');
}

/** The port the API listens on: apps/api/.env PORT once written, else --api-port. */
const apiListenPort = () => Number(parseEnv(path.join(API, '.env')).PORT) || OPT.apiPort;

/** The tenant code: from the root .env when setup already ran, else derived from --org. */
function orgCode() {
  const fromEnv = parseEnv(path.join(ROOT, '.env')).NELEUS_VAULT_TENANT_CODE;
  if (fromEnv) return fromEnv;
  const code = OPT.org.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 16);
  return code || 'ORG';
}

async function database(compose, pw) {
  step('database');
  if (compose) {
    run(compose.cmd, [...compose.pre, '-f', COMPOSE_FILE, '-p', OPT.project, 'up', '-d'], {
      env: { NELEUS_DB_PORT: String(OPT.dbPort), NELEUS_DB_CONTAINER: OPT.container },
    });
    info(`container ${OPT.container} up (127.0.0.1:${OPT.dbPort})`);
  }
  const where = { host: OPT.dbHost, port: OPT.dbPort, database: MAINTENANCE_DB };
  let last = null;
  for (let i = 0; i < 60; i++) {
    try {
      await withPg('neleus', pw.owner, MAINTENANCE_DB, (c) => c.query('SELECT 1'));
      info('database answers');
      recordInstall(compose);
      return;
    } catch (e) {
      if (/password authentication failed/.test(String(e.message))) {
        fail('the database refused the generated owner password', 'the volume was initialised by an earlier install with another password; see INSTALL.md "Start over"');
      }
      // A server that answers but lacks the maintenance database will not grow one by waiting: say so now.
      if (e?.code === '3D000') fail(describePgError(e, where), 'point --db-host/--db-port at a standard Postgres server (it always has a "postgres" database)');
      last = e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  fail(`no database server ready after 2 minutes: ${describePgError(last, where)}`, compose ? `check: ${compose.cmd} compose -f ops/db/compose.yaml -p ${OPT.project} logs` : 'start your database server and re-run');
}

/**
 * A backup set in var/backups/ (gitignored): a full custom-format dump of the vault, the audit anchors, the uploads
 * and the keys (tools/setup/backup.mjs writeBackupSet). With compose, pg_dump runs inside the
 * database container, so the host needs no Postgres client; without, it must be on PATH. A failed backup
 * stops setup before anything migrates.
 */
function backup(compose, pw) {
  const args = ['-U', 'neleus', '-d', APP_DB, '-Fc'];
  // The password goes to pg_dump on this machine only with PGREQUIREAUTH, which a client older than 16 ignores.
  const tooOld = compose ? null : pgClientVersionProblem('pg_dump');
  if (tooOld) fail(`the backup before the update failed: ${tooOld}`, 'install the PostgreSQL client tools, version 16 or newer, or use compose, then re-run');
  const res = compose
    ? spawnSync(compose.cmd, [...compose.pre, '-f', COMPOSE_FILE, '-p', OPT.project, 'exec', '-T', 'db', 'pg_dump', ...args],
      { env: { ...process.env, NELEUS_DB_PORT: String(OPT.dbPort), NELEUS_DB_CONTAINER: OPT.container }, maxBuffer: 4 * 1024 ** 3, shell: false })
    : spawnSync('pg_dump', ['-h', OPT.dbHost, '-p', String(OPT.dbPort), ...args],
      { env: { ...process.env, PGPASSWORD: pw.owner, PGREQUIREAUTH: 'scram-sha-256',
        ...(dbTls() ? { PGSSLMODE: 'verify-full', ...(dbTls().ca ? { PGSSLROOTCERT: dbTls().ca } : {}) } : {}) },
      maxBuffer: 4 * 1024 ** 3, shell: false });
  if (res.error || res.status !== 0 || !res.stdout?.length) {
    fail(`the backup before the update failed: ${res.error?.message || String(res.stderr || '').trim() || 'empty dump'}`,
      compose ? 'check that the database container is running, then re-run' : 'install the PostgreSQL client (pg_dump) or use compose, then re-run');
  }
  // The whole backup set, not the dump alone: the audit anchors move on after the dump, and the keys and the
  // uploads are not in the database. tools/setup/backup.mjs writes it and restores it.
  let dir;
  try { dir = writeBackupSet(ROOT, res.stdout); } catch (e) { fail(`the backup before the update failed: ${e.message}`); }
  info(`backup: ${path.relative(ROOT, dir)} (database ${(res.stdout.length / 1024 / 1024).toFixed(1)} MB, audit anchors, uploads, keys). If the update goes wrong, restore it with: node tools/setup/backup.mjs restore ${path.relative(ROOT, dir)}`);
  info('that folder holds an unencrypted copy of the database and the keys file: keep it protected, or move it somewhere safe once the update works (its README.txt says how)');
}

async function schema(compose, pw, { prismaCli }) {
  step('schema');
  await withPg('neleus', pw.owner, MAINTENANCE_DB, async (c) => {
    const { rowCount } = await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [APP_DB]);
    if (!rowCount) { await c.query(`CREATE DATABASE ${APP_DB} OWNER neleus`); info(`created database ${APP_DB}`); }
    // Migrations GRANT to and REVOKE from neleus_app, so the role must exist before migrate deploy. Its full
    // grants and the immutability clamp come from ops/db/roles/neleus_app.sql AFTER the tables exist.
    await c.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'neleus_app') THEN
        CREATE ROLE neleus_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
      END IF; END $$;`);
  });
  const ownerUrl = dbUrl('neleus', pw.owner, APP_DB);
  // UPDATE PATH. An install that already holds applied migrations and now has new ones on disk (the next
  // release) is backed up BEFORE anything migrates. The verify step then walks the audit chain.
  const migrations = await withPg('neleus', pw.owner, APP_DB, async (c) => {
    const t = await c.query(`SELECT to_regclass('public._prisma_migrations') AS t`);
    if (!t.rows[0].t) return [];
    return (await c.query('SELECT migration_name, finished_at FROM _prisma_migrations WHERE rolled_back_at IS NULL')).rows;
  });
  const applied = migrations.filter((r) => r.finished_at !== null).map((r) => r.migration_name);
  // A migration that started and never finished: Prisma Migrate refuses every later one, so say what to do now.
  const unfinished = unfinishedMigrationProblem({ unfinished: migrations.filter((r) => r.finished_at === null).map((r) => r.migration_name), applied: applied.length });
  if (unfinished) fail(unfinished.msg, unfinished.next);
  const migDir = fs.existsSync(path.join(API, 'prisma', 'composed', 'migrations')) ? path.join(API, 'prisma', 'composed', 'migrations') : path.join(API, 'prisma', 'migrations');
  const onDisk = fs.readdirSync(migDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  const pending = onDisk.filter((n) => !applied.includes(n));
  // A module's migrations carry `_ext_` in their names. One this database applied that is no longer on disk means
  // its module was removed: its tables and data stay, and the core's blanket grant would hand UPDATE and DELETE on
  // its append-only records back to the runtime. The module CLI's remove keeps the fragment (retained): only a folder
  // deleted by hand gets here. Refuse.
  const orphaned = applied.filter((n) => n.includes('_ext_') && !onDisk.includes(n));
  if (orphaned.length) {
    fail(`this database holds the migrations of a module that is no longer installed (${orphaned.join(', ')})`,
      'put the module back in place and re-run setup, then remove it with `npm run module -- remove <code>`, which keeps its data, schema and clamp; never delete a module folder by hand');
  }
  // An empty database is a first install only when this folder holds no earlier one. secrets/system-database-url is
  // written after the first migration, so with it present the data of this install is somewhere else (another
  // port, container or server, or a volume that was removed): refuse before anything is seeded or moved aside.
  const empty = emptyDatabaseProblem({ applied: applied.length, earlierInstall: !!readSecret('system-database-url'), where: `${OPT.dbHost}:${OPT.dbPort}` });
  if (empty) fail(empty.msg, empty.next);
  firstInstall = applied.length === 0;
  // A database with no applied migration is new: anchors of the chains an earlier
  // database held can never verify against it. Moved aside before anything here writes an audited row.
  if (firstInstall) {
    const moved = archiveStaleAnchors(API);
    if (moved) info(`new database: audit anchors of an earlier one moved aside -> ${path.relative(ROOT, moved)}`);
  }
  if (applied.length && pending.length) {
    info(`update: ${pending.length} new migration(s) for an install with ${applied.length} applied; backing up first`);
    backup(compose, pw);
  }
  const mig = run(process.execPath, [prismaCli, 'migrate', 'deploy'], {
    cwd: API, env: { DATABASE_URL: ownerUrl, MIGRATION_DATABASE_URL: migrateUrl('neleus', pw.owner, APP_DB) },
  });
  info(`migrate deploy: ${(mig.out.match(/(\d+) migrations? found/) || [])[1] || '?'} migrations, ${/No pending migrations/.test(mig.out) ? 'none pending' : 'applied'}`);
  // Order matters: neleus_system inherits neleus_app's grants by membership.
  const roles = [
    ['neleus_app.sql', { app_password: pw.app }],
    ['neleus_system.sql', { system_password: pw.system }],
  ];
  await withPg('neleus', pw.owner, APP_DB, async (c) => {
    for (const [file, vars] of roles) { await c.query(roleSql(file, vars)); info(`roles: ${file}`); }
    // An installed extension that owns tables clamps them in its own role file, applied after the core grant.
    for (const file of extensionRoleFiles()) { await c.query(fs.readFileSync(file, 'utf8')); info(`roles: ${path.relative(ROOT, file)}`); }
    // An installed extension's own login roles, after the grants they may build on.
    for (const { role, file } of extensionLoginRoles()) { await c.query(roleSql(file, { password: extensionRolePassword(role) })); info(`roles: ${path.relative(ROOT, file)}`); }
  });
  if (!readSecret('system-database-url')) {
    writeSecret('system-database-url', `${dbUrl('neleus_system', pw.system, APP_DB)}\n`);
    info('wrote secrets/system-database-url (never into apps/api/.env)');
  }
  await withPg('neleus_app', pw.app, APP_DB, (c) => c.query('SELECT 1'));
  info('the runtime role neleus_app logs in');
  return ownerUrl;
}

function referenceData(ownerUrl, { tsx }) {
  step('reference data');
  const env = { DATABASE_URL: ownerUrl, MIGRATION_DATABASE_URL: ownerUrl, PG_POOL_MAX: '4' };
  run(process.execPath, [tsx, 'prisma/seed-domains.ts'], { cwd: API, env });
  info('domains seeded');
  run(process.execPath, [tsx, 'prisma/seed-agents.ts'], { cwd: API, env });
  info('agents seeded (the personas in catalogue/agents)');
}

async function owner(ownerUrl, { tsx }, pw) {
  step('owner');
  const stored = readSecret('owner-password');
  // Whether the owner is already in THIS database: secrets/ can outlive the database it was made for. The same for
  // the organisation (the tenant, found by its code).
  const { ownerExists, tenantExists } = await withPg('neleus', pw.owner, APP_DB, async (c) => {
    const t = await c.query(`SELECT to_regclass('public."User"') AS t`);
    if (!t.rows[0].t) return { ownerExists: false, tenantExists: false };
    return {
      ownerExists: (await c.query('SELECT 1 FROM "User" WHERE lower(email) = $1', [OPT.ownerEmail])).rowCount > 0,
      tenantExists: (await c.query('SELECT 1 FROM "Group" WHERE code = $1', [orgCode()])).rowCount > 0,
    };
  });
  // The organisation is named on a first install and renamed only when --org was typed on this run.
  const orgName = seedOrgName({ typed: INSTALL.opt.orgTyped, tenantExists, org: OPT.org });
  const plan = ownerPasswordPlan({ storedPassword: stored, ownerExists });
  const password = plan.pass === 'stored' ? stored : plan.pass === 'generate' ? b64(18).replace(/[+/=]/g, '').slice(0, 20) + '-' + hex(2) : undefined;
  // Stored before the owner is made: a setup that stops halfway never leaves an owner whose password is nowhere.
  if (plan.write) writeSecret('owner-password', `${password}\n`);
  run(process.execPath, [tsx, 'prisma/seed.ts'], {
    cwd: API,
    env: {
      DATABASE_URL: ownerUrl, MIGRATION_DATABASE_URL: ownerUrl,
      SEED_ADMIN_EMAIL: OPT.ownerEmail,
      ...(OPT.ownerFirst ? { SEED_ADMIN_FIRST: OPT.ownerFirst } : {}),
      ...(OPT.ownerLast ? { SEED_ADMIN_LAST: OPT.ownerLast } : {}),
      ...(orgName ? { SEED_GROUP_NAME: orgName } : {}),
      SEED_GROUP_CODE: orgCode(),
      // Only as the plan says (ownerPasswordPlan): seed.ts treats a given password as an explicit reset.
      ...(password ? { SEED_ADMIN_PASSWORD: password } : {}),
    },
  });
  if (plan.write) info('owner created; password -> secrets/owner-password');
  else if (plan.pass === 'stored') info('owner created with the password already in secrets/owner-password');
  else info('owner exists; password left unchanged');
}

function tenantDomains(ownerUrl, { tsx }) {
  step('domains');
  const r = run(process.execPath, [tsx, 'prisma/setup-tenant-domains.ts'], {
    cwd: API, env: { DATABASE_URL: ownerUrl, SETUP_OWNER_EMAIL: OPT.ownerEmail },
  });
  for (const l of r.out.split('\n').filter((x) => /^\s+domains:/.test(x))) info(l.trim().replace(/^domains: /, ''));
}

function orgUnit(ownerUrl, { tsx }) {
  step('org unit');
  const r = run(process.execPath, [tsx, 'prisma/setup-org-unit.ts'], {
    cwd: API, env: { DATABASE_URL: ownerUrl, SETUP_OWNER_EMAIL: OPT.ownerEmail, SETUP_ORG_NAME: OPT.org },
  });
  for (const l of r.out.split('\n').filter((x) => /^\s+org unit:/.test(x))) info(l.trim());
}

function agentGrants(ownerUrl, { tsx }) {
  step('agents');
  const r = run(process.execPath, [tsx, 'prisma/setup-agent-grants.ts'], {
    cwd: API, env: { DATABASE_URL: ownerUrl, SETUP_OWNER_EMAIL: OPT.ownerEmail },
  });
  for (const l of r.out.split('\n').filter((x) => /^\s+(agents|main agent|use grant|domain grants):/.test(x))) info(l.trim());
}

function machineKeys(ownerUrl, { tsx }) {
  step('machine keys');
  // An installed extension that needs a key of its own declares it in <kind>/<name>/setup/machine-keys.json.
  const extensionKeyFiles = extensionFiles('setup', 'machine-keys.json');
  const r = run(process.execPath, [tsx, 'prisma/setup-machine-keys.ts'], {
    cwd: API, allowFail: true, env: { DATABASE_URL: ownerUrl, SETUP_OWNER_EMAIL: OPT.ownerEmail, SETUP_EXTENSION_KEY_FILES: extensionKeyFiles.join(path.delimiter) },
  });
  // Only the key's name and where it is stored are shown: never a character of the key itself.
  const lines = r.out.split('\n');
  if (r.code !== 0) {
    console.log(lines.filter((l) => !/^\s+minted\b/.test(l)).slice(-25).map((l) => `    | ${l}`).join('\n'));
    fail(`setup-machine-keys exited ${r.code}`);
  }
  for (const l of lines) {
    const m = /^\s+(minted|skip)\s+secrets\/([\w.-]+)/.exec(l);
    if (m) info(`${m[1] === 'minted' ? 'minted' : 'kept   '} key ${m[2]}, stored in secrets/${m[2]}`);
    // An earlier key that was revoked to make room: its name and prefix (the part the app shows), never the key.
    const v = /^\s+revoked\s+(.+?)\s*$/.exec(l);
    if (v) info(`revoked ${v[1]}`);
    const e = /^\s+expires\s+(\d{4}-\d{2}-\d{2})\s*$/.exec(l);
    if (e) serviceKeyExpiry = e[1];
  }
}
/** The date the first of the service keys setup minted expires (set by the machine keys step, printed by verify). */
let serviceKeyExpiry = null;

async function verify(pw, tools) {
  step('verify');
  const counts = await withPg('neleus', pw.owner, APP_DB, async (c) => {
    const q = async (sql) => Number((await c.query(sql)).rows[0].n);
    return {
      groups: await q('SELECT count(*) AS n FROM "Group"'),
      users: await q('SELECT count(*) AS n FROM "User"'),
      owners: await q('SELECT count(*) AS n FROM "User" WHERE "isOwner"'),
      agents: await q('SELECT count(*) AS n FROM "Agent"'),
      nodes: await q('SELECT count(*) AS n FROM "Node"'),
      orgUnits: await q(`SELECT count(*) AS n FROM "Node" WHERE "domainCode" = 'ORG'`),
    };
  });
  info(`tenants ${counts.groups}, users ${counts.users}, agents ${counts.agents}, records ${counts.nodes} (organisation units ${counts.orgUnits})`);
  if (counts.orgUnits < 1) fail('the tenant has no organisation unit, so nothing can be recorded', 're-run setup; the org unit step creates it from --org');
  // The same sweep the nightly cron runs, as the runtime role (apps/api/.env): every chain walked, every anchor.
  const chain = run(process.execPath, [tools.tsx, 'scripts/verify-audit-chains.ts'], { cwd: API, allowFail: true });
  if (chain.code !== 0) {
    console.log(chain.out.trim().split('\n').slice(-12).map((l) => `    | ${l}`).join('\n'));
    fail('the audit chain does not verify', 'do not use this install; if setup just updated it, restore the backup it took: node tools/setup/backup.mjs restore var/backups/<the newest folder>');
  }
  info('audit chain verified');
  // The service keys expire (365 days); nothing else says when. Printed on every run, so a routine update shows it.
  if (serviceKeyExpiry) {
    const days = Math.floor((new Date(`${serviceKeyExpiry}T00:00:00Z`).getTime() - Date.now()) / 86400000);
    const when = days < 0 ? `expired on ${serviceKeyExpiry}` : `expires on ${serviceKeyExpiry} (in ${days} days)`;
    info(`${days < 30 ? 'note: ' : ''}the first service key ${when}; to renew one, delete its file in secrets/ and re-run setup (INSTALL.md, "Your secrets")`);
  }
  const problem = installCountsProblem(counts, { firstInstall });
  if (problem) fail(problem);
  if (await portOpen(apiListenPort())) info(`note: port ${apiListenPort()} is already in use; stop whatever holds it before starting Neleus`);
  console.log(`
[setup] done. Neleus is installed.

  Start it:   npm run dev
  Sign in as: ${OPT.ownerEmail}
  Password:   ${firstInstall ? 'in secrets/owner-password (change it after your first sign-in)' : 'the one you use now (secrets/owner-password holds only the first one; if you forgot yours, run npm run set-password)'}
  Then choose the model the agents use: in the app, open Settings > Brain and pick a model server on this machine or add a model provider's API key.
`);
}

// licence: accepted before setup changes anything on this machine
const LICENCE_RECORD = path.join(ROOT, 'var', 'licence', 'acceptance.json');
const LICENCE_SCREEN = `
neleus-os licence
=================

Licence: neleus-os is licensed under the PolyForm Internal Use License 1.0.0
(LICENSE.md). In short: free for your own organisation's internal business
operations; you may not distribute it. No registration is needed.
Paid modules and partner services have their own terms: see LICENSING.md.
This summary is information only; LICENSE.md governs.

Please read LICENSE.md before you accept. By typing "accept" you confirm that
you may accept the licence for your organisation, and you accept it on its
behalf. Setup saves a record on this machine only: the date and time, the
licence identifier and a random number for the record (this is not your
Install ID). The record is sent to no one.

Type "accept" to accept the PolyForm Internal Use License 1.0.0, or press
Enter to quit setup: `;

/** The licence step: true when accepted (now or before); false when setup must stop. Writes only on acceptance. */
async function licence() {
  try {
    const prior = JSON.parse(fs.readFileSync(LICENCE_RECORD, 'utf8'));
    if (prior.licence === LICENCE.spdx) {
      console.log(`Licence accepted on ${String(prior.acceptedAt).slice(0, 10)} (PolyForm Internal Use License 1.0.0).`);
      return true;
    }
  } catch { /* no record yet */ }
  let how;
  if (has('accept-licence')) how = 'flag';
  else if (process.stdin.isTTY) {
    const { createInterface } = await import('node:readline/promises');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(LICENCE_SCREEN);
    rl.close();
    if (answer.trim().toLowerCase() !== 'accept') {
      console.log('Setup stopped. The licence was not accepted, so neleus-os was not set up and\nnothing on this machine was changed. Run "npm run setup" again when you are ready.');
      return false;
    }
    how = 'interactive';
  } else {
    console.log('Setup stopped. neleus-os needs you to accept its licence, the PolyForm Internal\nUse License 1.0.0 (LICENSE.md). Read it, then run setup again in a terminal, or\nadd --accept-licence to accept it for your organisation.');
    return false;
  }
  const licenceFile = path.join(ROOT, 'LICENSE.md');
  const record = licenceAcceptanceRecord({
    acceptedAt: new Date().toISOString(),
    licence: LICENCE.spdx,
    recordId: randomBytes(16).toString('hex'),
    how,
    licenceSha256: fs.existsSync(licenceFile) ? createHash('sha256').update(fs.readFileSync(licenceFile, 'utf8').replace(/\r\n/g, '\n')).digest('hex') : null,
  });
  fs.mkdirSync(path.dirname(LICENCE_RECORD), { recursive: true });
  fs.writeFileSync(LICENCE_RECORD, JSON.stringify(record, null, 2) + '\n');
  const where = path.relative(ROOT, LICENCE_RECORD).split(path.sep).join('/');
  console.log(how === 'flag'
    ? `Licence accepted with --accept-licence: PolyForm Internal Use License 1.0.0\n(LICENSE.md). Record saved to ${where}.`
    : `Licence accepted. Record saved to ${where}.`);
  return true;
}

async function main() {
  if (!(await licence())) { process.exitCode = 1; return; }
  console.log(`[setup] Neleus install in ${ROOT}`);
  const compose = preflight();
  const tools = await dependencies();
  if (OPT.check) { console.log('\n[setup] check passed: dependencies are installed and built. Nothing else was touched.'); return; }
  const pw = secretsAndEnv();
  await database(compose, pw);
  const ownerUrl = await schema(compose, pw, tools);
  referenceData(ownerUrl, tools);
  await owner(ownerUrl, tools, pw);
  tenantDomains(ownerUrl, tools);
  orgUnit(ownerUrl, tools);
  agentGrants(ownerUrl, tools);
  machineKeys(ownerUrl, tools);
  await verify(pw, tools);
}

main().catch((e) => {
  console.error(`\n[setup] FAILED at step ${stepNo}: ${e.message}`);
  if (e.next) console.error(`[setup] next: ${e.next}`);
  console.error('[setup] Fix that and run npm run setup again; finished steps are skipped.');
  process.exit(1);
});

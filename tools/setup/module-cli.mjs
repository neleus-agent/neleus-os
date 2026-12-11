#!/usr/bin/env node
/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * neleus module: install, remove, list, status and export the modules of this installation.
 *
 *   npm run module -- install <file.nmod> [setup options]   verify, check the licence, back up, migrate, generate
 *   npm run module -- remove <code|name> [setup options]     export the data first, keep tables and schema, remove
 *   npm run module -- list                                   installed packages, refused folders, removed modules
 *   npm run module -- status                                 this install's inst; per module code, version, lic,
 *                                                            state and exp
 *   npm run module -- export <code> [--out <dir>]            every table of the module as JSON and CSV
 *   npm run module -- feed import <file.nfeed>               verify a signed content feed and apply it to its module
 *   npm run module -- feed list | feed show <file.nfeed>     the feeds imported; who a feed file was issued to
 *   npm run module -- feed online [on --url <address> | off] online feeds: off by default, opt-in per install
 *   npm run module -- feed fetch <code>                      fetch and import the latest feed (only when on)
 * None of these needs a setup option: setup reads how the install was made from its record in .env, and this tool
 * reads the database address from apps/api/.env. Setup options given here are passed on to `npm run setup` (which
 * refuses one that disagrees with the record): --db-host, --db-port, --org, --compose-project, --db-container,
 * --api-port, --no-compose, --skip-install. --group <name> names the tenant a module is switched on for (default:
 * the one organisation of this install).
 *
 * INSTALL. The package file (packages/shared/module-package.cjs) is unpacked into var/modules/.staging/ and judged
 * there by the same verifier every loader uses (packages/shared/module-verify.cjs: release key, rollback floor,
 * revocation list, hashes); then its coreApi range against this core; then its licence (installDecision): a package
 * that needs one installs only when a valid licence token of this install lists its code with a `versions` range the
 * package version is inside, and the licence is active or in grace; on a lapsed (readonly) licence only a security
 * release (`security: true`) installs; with no licence (none) nothing installs. Only then is the folder placed
 * (a previous version is kept under var/modules/.previous/), and setup runs: it composes the schema, generates the
 * database client, BACKS UP the database before it applies the new migrations, applies them and the role files.
 * A module's own switch-on script (the activate script in its setup folder) then runs for the organisation. Restart Neleus to load it.
 *
 * REMOVE never runs a down-migration and never drops a table: it exports every table of the module first, keeps
 * the module's schema fragment and its role clamp under var/modules/<code>/ (so setup keeps the tables composed and
 * clamped), and only then deletes the package folder; setup then regenerates the client.
 *
 * EXPORT needs no licence and works after removal and in any licence state: it reads the module's schema
 * fragment (installed, or kept by remove) for the table names and writes <table>.json and <table>.csv for each one,
 * CSV cells neutralised against formula injection. It reads as the database owner, so it sees every row.
 *
 * FEEDS (packages/shared/content-feed.cjs). `feed import` verifies the feed file against this core's feed keys, finds
 * the installed module that owns its code, checks the watermark licence, the licence state (active or grace only:
 * no new feed after the grace period, under the Module EULA, except the withdrawal of a defective release) and the
 * feed's sequence (never backwards), then runs the
 * module's own feed script (the feed-apply script under setup in a package) on the verified content, and keeps the feed file and
 * its sequence under var/feeds/. Imported content belongs to the module and stays when the licence lapses.
 * ONLINE FEEDS are off by default and nothing in the core names a feed service. `feed online on --url <address>`
 * switches them on for this install: only then does `feed fetch` send this install's licence file
 * (Install ID, organisation name with company registration number and VAT number, licence id, modules, term and partner code) to that address, for that request only, and the service sees the install's
 * IP address; everything it receives goes through `feed import`. This is the core's only outbound call site for licence and feed data.
 *
 * Dependency-free here (node built-ins); database access borrows `pg` from apps/api, as setup does.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import moduleVerify from '../../packages/shared/module-verify.cjs';
import modulePackage from '../../packages/shared/module-package.cjs';
import licence from '../../packages/shared/licence.cjs';
import { loopbackOwnerGuard } from '../../packages/shared/model-listener-owner.mjs';
import pgScram from '../../packages/shared/pg-scram-only.cjs';
import contentFeed from '../../packages/shared/content-feed.cjs';
import { coreApiVersion, satisfiesCoreApi } from './extension-schema.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// pure decisions

/**
 * May the package with `manifest` be installed, given the licence tokens this install holds? `held` is the VERIFIED
 * tokens [{ claims, floor, retired? }], `inst` this install's id, `now` seconds (already max(wall, lastSeen)).
 * Returns { ok, why }.
 */
export function installDecision(manifest, held, inst, now) {
  if (manifest.licenceRequired === false || !manifest.code) return { ok: true, why: 'no licence required' };
  const code = manifest.code;
  const mine = held.map((h) => {
    const entry = h.claims.modules.find((m) => m.code === code);
    return entry ? { state: licence.tokenState(h.claims, code, inst, Math.max(now, h.floor ?? 0), !!h.retired), range: entry.versions, lic: h.claims.lic } : null;
  }).filter((x) => x && x.state !== 'none');
  if (!mine.length) return { ok: false, why: `no valid licence of this install lists ${code}: import the licence file first, then run this again` };
  const inRange = mine.filter((x) => licence.versionInRange(x.range, manifest.version));
  if (!inRange.length) return { ok: false, why: `${manifest.name} ${manifest.version} is outside the versions your licence covers (${[...new Set(mine.map((x) => x.range ?? '*'))].join(', ')})` };
  const live = inRange.find((x) => x.state === 'active' || x.state === 'grace');
  if (live) return { ok: true, why: `licence ${live.lic} (${live.state})` };
  if (manifest.security === true) return { ok: true, why: `security release on the lapsed licence ${inRange[0].lic} (readonly)` };
  return { ok: false, why: `the licence for ${code} has lapsed (readonly): only a security release installs; renew to install ${manifest.version}` };
}

/** The tables of a schema fragment: [{ model, table }] in declaration order (`@@map` wins over the model name). */
export function fragmentTables(text) {
  const out = [];
  for (const m of String(text).replace(/\r\n/g, '\n').matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const map = m[2].match(/^\s*@@map\(\s*"([^"]+)"\s*\)/m);
    out.push({ model: m[1], table: map ? map[1] : m[1] });
  }
  return out;
}

/** One CSV cell: RFC 4180 quoted, and never a formula (the same rule as apps/api/src/utils/cellSanitizer.ts). */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  const raw = value instanceof Date ? value.toISOString() : Buffer.isBuffer(value) ? value.toString('base64') : typeof value === 'object' ? JSON.stringify(value) : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** JSON-safe row: dates as ISO strings, bytes as base64, bigints as strings. */
const jsonRow = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : Buffer.isBuffer(v) ? v.toString('base64') : typeof v === 'bigint' ? String(v) : v]));

/** The status table. `inst` is the install id; `rows` [{ code, version, lic, state, exp }] (exp seconds|null). */
export function statusText(inst, rows) {
  const lines = [`inst ${inst ?? 'unknown (no database reachable and no cached inst)'}`];
  if (!rows.length) { lines.push('no modules installed'); return lines.join('\n'); }
  const cells = rows.map((r) => [r.code, r.version ?? '-', r.lic ?? '-', r.state, r.exp ? new Date(r.exp * 1000).toISOString().slice(0, 10) : '-']);
  const head = ['CODE', 'VERSION', 'LIC', 'STATE', 'EXP'];
  const w = head.map((h, i) => Math.max(h.length, ...cells.map((c) => String(c[i]).length)));
  for (const row of [head, ...cells]) lines.push(row.map((c, i) => String(c).padEnd(w[i])).join('  ').trimEnd());
  return lines.join('\n');
}

// ── the installation ─────────────────────────────────────────────────────────────────────────────────────────

/** Remove a folder tree without ever following a link or junction into its target (an installed package holds the
 *  loaders' plugin-sdk link, api/node_modules/@neleus/plugin-sdk, which points into the core). */
export function removeTree(dir) {
  let st;
  try { st = fs.lstatSync(dir); } catch { return; }
  if (st.isSymbolicLink()) { try { fs.unlinkSync(dir); } catch { fs.rmdirSync(dir); } return; }
  if (st.isDirectory()) {
    for (const d of fs.readdirSync(dir)) removeTree(path.join(dir, d));
    fs.rmdirSync(dir);
    return;
  }
  fs.unlinkSync(dir);
}

export function context(argv) {
  const root = repoRoot();
  const flag = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined; };
  const api = path.join(root, 'apps', 'api');
  let envUrl = null;
  try {
    const m = fs.readFileSync(path.join(api, '.env'), 'utf8').match(/^DATABASE_URL\s*=\s*"?([^"\r\n]+)"?/m);
    if (m) envUrl = new URL(m[1]);
  } catch { /* no env file yet */ }
  const host = flag('db-host') ?? envUrl?.hostname ?? '127.0.0.1';
  const port = Number(flag('db-port') ?? envUrl?.port ?? 5433);
  const database = envUrl?.pathname?.slice(1) || 'neleus_grc';
  // The TLS settings setup wrote (sslmode=verify-full, sslrootcert) travel with every owner connection.
  const tls = ['sslmode', 'sslrootcert'].filter((k) => envUrl?.searchParams.has(k)).map((k) => `&${k}=${encodeURIComponent(envUrl.searchParams.get(k))}`).join('');
  const setupArgs = [];
  for (const n of ['db-host', 'db-port', 'org', 'compose-project', 'db-container', 'api-port', 'db-sslmode', 'db-ssl-ca']) if (flag(n) !== undefined) setupArgs.push(`--${n}`, flag(n));
  for (const n of ['no-compose', 'skip-install']) if (argv.includes(`--${n}`)) setupArgs.push(`--${n}`);
  return { root, api, host, port, database, tls, setupArgs, flag };
}

function ownerPassword(root) {
  if (process.env.NELEUS_DB_OWNER_PASSWORD) return process.env.NELEUS_DB_OWNER_PASSWORD.trim();
  try { return JSON.parse(fs.readFileSync(path.join(root, 'secrets', 'db-passwords.json'), 'utf8')).owner; } catch { return null; }
}

const ownerUrl = (ctx) => `postgresql://neleus:${ownerPassword(ctx.root)}@${ctx.host}:${ctx.port}/${ctx.database}?schema=public${ctx.tls || ''}`;

async function withDb(ctx, fn) {
  const pw = ownerPassword(ctx.root);
  if (!pw) throw new Error('no database owner password (secrets/db-passwords.json): run npm run setup first');
  const req = createRequire(path.join(ctx.api, 'package.json'));
  let pg;
  try { pg = req('pg'); } catch { throw new Error('apps/api is not installed (no pg): run npm run setup first'); }
  // Prisma writes DateTime as UTC into `timestamp without time zone`; pg would read that as LOCAL time and shift
  // every exported date and lastSeen by the host's offset. Read it as the UTC it is.
  const types = { getTypeParser: (oid, format) => (oid === 1114 ? (v) => (v === null ? null : new Date(`${v.replace(' ', 'T')}Z`)) : pg.types.getTypeParser(oid, format)) };
  // SCRAM (SHA-256) only, with the server's proof checked: a listener on the port that is not the database gets no
  // password and no hash of it (packages/shared/pg-scram-only.cjs).
  const Client = pgScram.scramOnlyClient(pg);
  const c = new Client({ connectionString: ownerUrl(ctx), types });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

/** The install row (created as the API creates it on first boot when absent): { inst, lastSeen (s), tokens }. */
async function installRow(c) {
  const exists = (await c.query(`SELECT to_regclass('public."InstallLicence"') AS t`)).rows[0].t;
  if (!exists) throw new Error('this database has no InstallLicence table: run npm run setup first');
  await c.query(`INSERT INTO "InstallLicence" ("id", "inst", "lastSeen", "updatedAt") VALUES ('install', $1, now(), now()) ON CONFLICT ("id") DO NOTHING`, [crypto.randomUUID()]);
  const r = (await c.query(`SELECT "inst", "lastSeen", "tokens" FROM "InstallLicence" WHERE "id" = 'install'`)).rows[0];
  return { inst: r.inst, lastSeen: Math.floor(new Date(r.lastSeen).getTime() / 1000), tokens: Array.isArray(r.tokens) ? r.tokens : [] };
}

/** The verified tokens of this install: [{ claims, floor, retired }] (retired: a verify-only key, at most readonly). */
function verifiedTokens(root, row) {
  const { licence: keys, licenceRetired } = moduleVerify.readTrust(root);
  const out = [];
  for (const t of row.tokens) {
    if (typeof t?.token !== 'string') continue;
    const v = licence.verifyLicenceToken(t.token, keys, licenceRetired);
    if (v.ok && v.claims.inst === row.inst) out.push({ claims: v.claims, floor: Number.isInteger(t.floor) ? t.floor : 0, retired: v.retired, token: t.token });
  }
  return out;
}

const nowOf = (row) => licence.effectiveNow(Math.floor(Date.now() / 1000), row.lastSeen);

/** The installed package `key` (a code or a name) of this installation, or null. Packages only: a folder that came
 *  from source (a development tree) is not this tool's to remove. */
function findInstalled(root, key) {
  return moduleVerify.listExtensions(root).find((x) => x.name === key || x.manifest?.code === key || claimedManifest(x)?.code === key) ?? null;
}

/** The manifest a folder CLAIMS when it carries manifest.sig but no longer verifies (a rollback floor raised, its key
 *  revoked, a file changed): still a package this tool installed, so an upgrade or a removal may replace it. Read only
 *  to find and name it, never trusted for anything else. Null for a verified or an unsigned folder. */
function claimedManifest(x) {
  if (!x || x.signed || !fs.existsSync(path.join(x.dir, moduleVerify.SIGNATURE))) return null;
  try { return JSON.parse(fs.readFileSync(path.join(x.dir, moduleVerify.MANIFEST), 'utf8')) ?? {}; } catch { return {}; }
}

/** The seams a test replaces (no database, no setup run). */
const feedOwnerCheck = loopbackOwnerGuard('feed service');
const deps = (ctx) => ({ withDb, runSetup, activate, exportModule, readInstall, applyFeed, fetch: (...a) => globalThis.fetch(...a), feedOwnerCheck, ...ctx.deps });

/** The one organisation of this install, or the name given with --group. */
async function organisation(ctx) {
  const given = ctx.flag('group');
  if (given) return given;
  const names = await deps(ctx).withDb(ctx, async (c) => (await c.query('SELECT name FROM "Group" ORDER BY name')).rows.map((r) => r.name));
  if (names.length !== 1) throw new Error(`the install has ${names.length} organisations: name one with --group`);
  return names[0];
}

/** What to say when the setup run of an install or a removal fails. Setup backs up the database only right before it
 *  migrates, so a run that stopped earlier took no backup: the text never claims one. `kept` is the folder of the
 *  version installed before, relative to the install, or null. */
export function setupFailedMessage(kept) {
  return `setup failed (see above)${kept ? `; the version installed before is in ${kept}` : ''}. Fix the cause and run the same command again. `
    + 'Setup backs up the database only right before it changes it: when it did, the lines above name the folder under var/backups/. '
    + `To go back instead: when setup made that backup, restore it with node tools/setup/backup.mjs restore <that folder>${kept ? ', then move the kept version back into place' : ''}; when it made none, the database was not changed${kept ? ', so only move the kept version back into place' : ''}`;
}

async function runSetup(ctx) {
  const email = (() => { try { return fs.readFileSync(path.join(ctx.root, 'secrets', 'owner-email'), 'utf8').trim(); } catch { return null; } })();
  if (!email) throw new Error('no secrets/owner-email: run npm run setup first');
  // Setup reads how this install was made (database, container, compose project) from its record in .env, and
  // renames the organisation only when --org is typed: nothing has to be passed on for it to reproduce the install.
  console.log('[module] running setup (compose the schema, generate, back up before migrating, migrate, roles)');
  const r = spawnSync(process.execPath, [path.join(HERE, 'neleus-setup.mjs'), '--owner-email', email, ...ctx.setupArgs], { cwd: ctx.root, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(setupFailedMessage(ctx.kept ? path.relative(ctx.root, ctx.kept) : null));
}

async function activate(ctx, dir) {
  const script = path.join(dir, 'setup', 'activate.cjs');
  if (!fs.existsSync(script)) return;
  const group = await organisation(ctx);
  const tsx = path.join(ctx.api, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const url = ownerUrl(ctx);
  const r = spawnSync(process.execPath, [tsx, script, '--yes', '--group', group], { cwd: ctx.api, stdio: 'inherit', env: { ...process.env, DATABASE_URL: url, MIGRATION_DATABASE_URL: url } });
  if (r.status !== 0) throw new Error(`the module's switch-on script failed for "${group}"; the module is installed, re-run the install to retry`);
}

// ── the commands ─────────────────────────────────────────────────────────────────────────────────────────────

export async function install(ctx, file) {
  if (!file || !fs.existsSync(file)) throw new Error('usage: npm run module -- install <file.nmod>');
  const root = ctx.root;
  const staging = path.join(root, moduleVerify.RETAINED_DIR, '.staging', `${Date.now()}-${process.pid}`);
  try {
    const dir = modulePackage.unpackPackage(path.resolve(file), staging);
    const trust = moduleVerify.readTrust(root);
    if (trust.error) throw new Error(`this core's trust file is unreadable, so no package can verify: ${trust.error}`);
    const v = moduleVerify.verifyModulePackage(dir, trust.release, moduleVerify.sdkDirs(root), trust);
    if (!v.ok) throw new Error(`the package does not verify: ${v.reason}`);
    const m = v.manifest;
    if (!['modules', 'addons'].includes(m.kind)) throw new Error('the package names no kind (modules or addons)');
    const core = coreApiVersion(root);
    if (m.coreApi && core && !satisfiesCoreApi(String(m.coreApi), core)) throw new Error(`${m.name} ${m.version} needs core API ${m.coreApi}; this core provides ${core}: install a matching version`);
    if (m.licenceRequired !== false && m.code) {
      const d = await deps(ctx).withDb(ctx, async (c) => { const row = await installRow(c); return installDecision(m, verifiedTokens(root, row), row.inst, nowOf(row)); });
      if (!d.ok) throw new Error(d.why);
      console.log(`[module] licence: ${d.why}`);
    }
    const target = path.join(root, m.kind, m.name);
    const other = path.join(root, m.kind === 'modules' ? 'addons' : 'modules', m.name);
    if (fs.existsSync(other)) throw new Error(`${path.relative(root, other)} already exists: one name, one extension`);
    let keep = null;
    if (fs.existsSync(target)) {
      const cur = moduleVerify.judgeExtension(root, m.kind, m.name, trust);
      const claimed = claimedManifest(cur);
      if (!cur.signed && !claimed) throw new Error(`${m.kind}/${m.name} exists and is not an installed package (a local or source extension): move it away first`);
      // A refused package (its floor raised, its key revoked) is replaced by the verified one: that is what the floor
      // and the revocation are for. Only a VERIFIED installed version guards against a downgrade.
      if (cur.signed && moduleVerify.compareVersions(m.version, cur.manifest.version) < 0) throw new Error(`${m.name} ${cur.manifest.version} is installed; ${m.version} is older (no downgrade)`);
      const was = cur.signed ? cur.manifest.version : `${String(claimed.version ?? 'unknown').replace(/[^\w.-]/g, '')}-refused`;
      if (!cur.signed) console.log(`[module] the installed ${m.name} is refused (${cur.reason}); replacing it`);
      keep = path.join(root, moduleVerify.RETAINED_DIR, '.previous', `${m.name}-${was}-${Date.now()}`);
      fs.mkdirSync(path.dirname(keep), { recursive: true });
      fs.renameSync(target, keep);
      console.log(`[module] the installed ${was} is kept in ${path.relative(root, keep)}`);
    }
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(dir, target);
      const after = moduleVerify.judgeExtension(root, m.kind, m.name);
      if (!after.load) throw new Error(`${m.kind}/${m.name} was placed but does not verify in place: ${after.reason}`);
    } catch (e) {
      // Nothing has migrated yet: put the installation back exactly as it was.
      if (fs.existsSync(target) && !fs.existsSync(dir)) removeTree(target);
      if (keep) fs.renameSync(keep, target);
      throw e;
    }
    console.log(`[module] ${m.kind}/${m.name} ${m.version}${m.security ? ' (security release)' : ''} verified and placed`);
    await deps(ctx).runSetup({ ...ctx, kept: keep });
    await deps(ctx).activate(ctx, target);
    console.log(`[module] installed ${m.name} ${m.version}. Restart Neleus to load it.`);
  } finally {
    removeTree(staging); // the unpacked copy; a placed package was moved out of it already
  }
}

/** Export every table of module `key` into `out` (default var/modules/<key>/export-<time>/). Returns the folder. */
async function exportModule(ctx, key, out) {
  const root = ctx.root;
  const installed = findInstalled(root, key);
  const retained = moduleVerify.retainedModules(root).find((r) => r.key === key || r.code === key || r.name === key);
  const fragment = installed && fs.existsSync(path.join(installed.dir, 'api', 'prisma', 'module.prisma'))
    ? path.join(installed.dir, 'api', 'prisma', 'module.prisma')
    : retained?.schemaDir ? path.join(retained.schemaDir, 'module.prisma') : null;
  if (!fragment) throw new Error(`no schema fragment for ${key}: it is not installed, was not removed with this tool, or has no tables`);
  const code = installed?.manifest?.code ?? claimedManifest(installed)?.code ?? retained?.code ?? key;
  const tables = fragmentTables(fs.readFileSync(fragment, 'utf8'));
  const dir = path.resolve(out ?? path.join(root, moduleVerify.RETAINED_DIR, code, `export-${new Date().toISOString().replace(/[:.]/g, '-')}`));
  fs.mkdirSync(dir, { recursive: true });
  const index = { code, exportedAt: new Date().toISOString(), fragment: path.relative(root, fragment).split(path.sep).join('/'), tables: {} };
  await deps(ctx).withDb(ctx, async (c) => {
    for (const { model, table } of tables) {
      const exists = (await c.query('SELECT to_regclass($1) AS t', [`public."${table.replace(/"/g, '""')}"`])).rows[0].t;
      if (!exists) { index.tables[table] = { model, rows: null, missing: true }; continue; }
      const r = await c.query(`SELECT * FROM "${table.replace(/"/g, '""')}"`);
      const cols = r.fields.map((f) => f.name);
      fs.writeFileSync(path.join(dir, `${table}.json`), JSON.stringify(r.rows.map(jsonRow), null, 2) + '\n');
      fs.writeFileSync(path.join(dir, `${table}.csv`), [cols.map(csvCell).join(','), ...r.rows.map((row) => cols.map((k) => csvCell(row[k])).join(','))].join('\r\n') + '\r\n');
      index.tables[table] = { model, rows: r.rows.length };
    }
  });
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index, null, 2) + '\n');
  const missing = Object.entries(index.tables).filter(([, t]) => t.missing).map(([n]) => n);
  console.log(`[module] exported ${tables.length - missing.length} table(s) of ${code} to ${dir}${missing.length ? ` (not in the database: ${missing.join(', ')})` : ''}`);
  return dir;
}

export async function remove(ctx, key) {
  if (!key) throw new Error('usage: npm run module -- remove <code|name>');
  const root = ctx.root;
  const x = findInstalled(root, key);
  if (!x) throw new Error(`${key} is not installed`);
  // A verified package, or one this tool installed that a floor or a revocation now refuses (its data is kept the same).
  const claimed = claimedManifest(x);
  const m = x.signed ? x.manifest : claimed ? { ...claimed, name: x.name } : null;
  if (!m) throw new Error(`${x.kind}/${x.name} is not an installed package (a local or source extension): this tool removes packages only`);
  if (typeof m.code !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(m.code)) delete m.code; // names a var/modules folder
  const keep = path.join(root, moduleVerify.RETAINED_DIR, m.code ?? m.name);
  const prisma = path.join(x.dir, 'api', 'prisma');
  // 1. the data first: a failed export stops the removal with nothing changed.
  const exported = fs.existsSync(path.join(prisma, 'module.prisma')) ? await deps(ctx).exportModule(ctx, m.code ?? m.name) : null;
  // 2. keep the schema fragment and the clamp, so setup keeps the tables composed and clamped (never dropped).
  fs.mkdirSync(keep, { recursive: true });
  if (fs.existsSync(prisma)) { removeTree(path.join(keep, 'schema')); fs.cpSync(prisma, path.join(keep, 'schema'), { recursive: true }); }
  const clamp = path.join(x.dir, 'db', 'roles', 'neleus_app.sql');
  if (fs.existsSync(clamp)) { fs.mkdirSync(path.join(keep, 'roles'), { recursive: true }); fs.copyFileSync(clamp, path.join(keep, 'roles', 'neleus_app.sql')); }
  fs.writeFileSync(path.join(keep, moduleVerify.RETAINED_RECORD), JSON.stringify({ name: m.name, kind: x.kind, code: m.code ?? null, version: m.version, removedAt: new Date().toISOString(), export: exported ? path.relative(root, exported).split(path.sep).join('/') : null }, null, 2) + '\n');
  // 3. the package folder goes; nothing in the database is touched.
  removeTree(x.dir);
  console.log(`[module] removed ${x.kind}/${x.name} ${m.version}; its tables stay, its schema and clamp are kept in ${path.relative(root, keep)}`);
  await deps(ctx).runSetup(ctx);
  console.log(`[module] done. Restart Neleus. The data stays exportable: npm run module -- export ${m.code ?? m.name}`);
}

function list(ctx) {
  const root = ctx.root;
  const all = moduleVerify.listExtensions(root);
  for (const x of all) {
    const wm = x.signed ? modulePackage.readWatermark(x.dir) : null;
    const what = !x.load ? `REFUSED: ${x.reason}` : x.signed ? `package ${x.manifest.version}${x.manifest.code ? ` code ${x.manifest.code}` : ''}${x.manifest.security ? ' (security release)' : ''}${wm?.manifest ? ` licence copy ${wm.manifest}` : ''}` : 'from source (not a package)';
    console.log(`${x.kind}/${x.name}  ${what}`);
  }
  for (const r of moduleVerify.retainedModules(root)) console.log(`removed ${r.name} ${r.version ?? ''}  data kept: tables in the database, schema in ${path.relative(root, r.dir)}`);
  if (!all.length && !moduleVerify.retainedModules(root).length) console.log('no modules installed');
}

async function status(ctx) {
  const root = ctx.root;
  let row = null;
  try { row = await withDb(ctx, installRow); } catch (e) { console.error(`[module] the database is not reachable (${e.message}); showing the cached inst`); }
  const inst = row?.inst ?? (() => { try { return fs.readFileSync(path.join(ctx.api, 'var', 'licence-inst'), 'utf8').trim() || null; } catch { return null; } })();
  const held = row ? verifiedTokens(root, row) : [];
  const now = row ? nowOf(row) : Math.floor(Date.now() / 1000);
  const rows = [];
  for (const x of moduleVerify.listExtensions(root)) {
    const code = x.manifest?.code;
    if (!x.signed || !code) continue;
    const e = x.manifest.licenceRequired === false ? { state: 'active', lic: null, exp: null } : row ? licence.entitlementOf(held, code, inst, now) : { state: 'unknown', lic: null, exp: null };
    rows.push({ code, version: x.manifest.version, lic: e.lic, state: x.load ? e.state : 'refused', exp: e.exp });
  }
  for (const r of moduleVerify.retainedModules(root)) {
    if (!r.code) continue;
    const e = row ? licence.entitlementOf(held, r.code, inst, now) : { state: 'unknown', lic: null, exp: null };
    rows.push({ code: r.code, version: r.version, lic: e.lic, state: `removed (data kept; licence ${e.state})`, exp: e.exp });
  }
  console.log(statusText(inst, rows));
}

// ── content feeds ────────────────────────────────────────────────────────────────────────────────────────────

const FEEDS_DIR = path.join('var', 'feeds');
const FEED_STATE = 'state.json';
const FEED_ONLINE = 'online.json';

/** The install row and tokens, read as the database owner (a seam: tests pass their own). */
async function readInstall(ctx) { return withDb(ctx, installRow); }

/** The record of imported feeds: { schema: 1, feeds: { <feed id>: { seq, code, lic, kid, issuedAt, importedAt, file } } }.
 *  Missing is empty; unreadable REFUSES (the record is the rollback guard, so it never silently resets). */
export function readFeedState(root) {
  const f = path.join(root, FEEDS_DIR, FEED_STATE);
  if (!fs.existsSync(f)) return { schema: 1, feeds: {} };
  let s;
  try { s = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { throw new Error(`${path.join(FEEDS_DIR, FEED_STATE)} is unreadable (${e.message}): restore it from your backup; no feed is imported until it reads`); }
  if (s?.schema !== 1 || !s.feeds || typeof s.feeds !== 'object' || Array.isArray(s.feeds)) throw new Error(`${path.join(FEEDS_DIR, FEED_STATE)} is malformed: restore it from your backup; no feed is imported until it reads`);
  return s;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

/** The online feed setting of this install: { enabled, url }. Off when absent or unreadable. */
export function readFeedOnline(root) {
  try {
    const o = JSON.parse(fs.readFileSync(path.join(root, FEEDS_DIR, FEED_ONLINE), 'utf8'));
    return { enabled: o?.enabled === true && typeof o.url === 'string', url: typeof o?.url === 'string' ? o.url : null };
  } catch { return { enabled: false, url: null }; }
}

/** Why `url` may not be a feed address, or null: https only (plain http only to this machine, for a local test), no
 *  user name or password in it. */
export function feedUrlProblem(url) {
  let u;
  try { u = new URL(String(url)); } catch { return 'not an address'; }
  if (u.username || u.password) return 'the address may not hold a user name or password';
  if (u.search || u.hash) return 'the address may not hold a query or a fragment';
  const local = ['127.0.0.1', '[::1]'].includes(u.hostname); // literals only: a name can be made to resolve elsewhere
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return 'the address must start with https:// (plain http only to 127.0.0.1 or [::1])';
  return null;
}

/** The installed extension that owns module `code` (a verified package naming it; in a development tree also the
 *  source folder of that name) and its feed script, or a refusal. */
function feedModule(root, code) {
  const trust = moduleVerify.readTrust(root);
  const all = moduleVerify.listExtensions(root);
  const x = all.find((e) => e.load && e.signed && e.manifest.code === code)
    ?? (trust.devTree ? all.find((e) => e.load && !e.signed && e.kind === 'modules' && e.name === code.toLowerCase()) : null);
  if (!x) throw new Error(`module ${code} is not installed (or does not verify): install it first, then import the feed`);
  const built = path.join(x.dir, 'setup', 'feed-apply.cjs');
  if (fs.existsSync(built)) return { x, script: built };
  const src = path.join(x.dir, 'api', 'prisma');
  const dev = !x.signed && fs.existsSync(src) ? fs.readdirSync(src).find((n) => /^feed-apply-[\w-]+\.ts$/.test(n)) : null;
  if (dev) return { x, script: path.join(src, dev) };
  throw new Error(`${x.kind}/${x.name}${x.manifest ? ` ${x.manifest.version}` : ''} takes no content feeds: install a version that does`);
}

/** Run the module's feed script on the verified content file, as the database owner, for the organisation. */
async function applyFeed(ctx, script, contentFile) {
  const group = await organisation(ctx);
  const tsx = path.join(ctx.api, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const url = ownerUrl(ctx);
  const r = spawnSync(process.execPath, [tsx, script, '--file', contentFile, '--group', group], { cwd: ctx.api, stdio: 'inherit', env: { ...process.env, DATABASE_URL: url, MIGRATION_DATABASE_URL: url } });
  if (r.status !== 0) throw new Error(`the module's feed script failed for "${group}" (see above); the feed's sequence was not recorded; import the same file again after fixing the cause (content already applied stays and is not applied twice)`);
}

/** What a feed file says about itself WITHOUT trusting it: { feed, code, seq, lic, kid, issuedAt, title } (the
 *  watermark is `lic`). For tracing a copy found elsewhere; `feed show` also says whether this core's keys verify it. */
export function feedLabel(text) {
  const parts = String(text ?? '').trim().split('.');
  let h, p;
  try {
    if (parts.length !== 3) throw new Error();
    h = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    p = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch { throw new Error('not a feed file'); }
  // Unverified text from a file of unknown origin: printable characters only, capped (no terminal escapes).
  const safe = (v) => (v === undefined || v === null ? null : typeof v === 'number' ? v : String(v).replace(/[^\x20-\x7e]/g, '?').slice(0, 128));
  return { feed: safe(p?.feed), code: safe(p?.code), seq: safe(p?.seq), lic: safe(p?.lic), kid: safe(h?.kid), issuedAt: Number.isInteger(p?.issuedAt) ? p.issuedAt : null, title: safe(p?.title) };
}

function readFeedFile(file, usage) {
  if (!file || !fs.existsSync(file)) throw new Error(usage);
  if (fs.statSync(file).size > contentFeed.MAX_FEED_BYTES) throw new Error('the feed file is too large');
  return fs.readFileSync(file, 'utf8');
}

export async function feedImport(ctx, file) {
  const root = ctx.root;
  const text = readFeedFile(file, 'usage: npm run module -- feed import <file.nfeed>');
  const v = contentFeed.verifyFeed(text, moduleVerify.readTrust(root));
  if (!v.ok) throw new Error(`the feed does not verify: ${v.reason}`);
  const f = v.feed;
  const { script } = feedModule(root, f.code);
  // One import at a time: two at once could record their sequences out of order.
  const lock = path.join(root, FEEDS_DIR, '.import.lock');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); } catch { throw new Error(`another feed import is running (${path.join(FEEDS_DIR, '.import.lock')}); if none is, delete that file and try again`); }
  try { return await importLocked(ctx, text, v, script); } finally { fs.rmSync(lock, { force: true }); }
}

async function importLocked(ctx, text, v, script) {
  const root = ctx.root;
  const f = v.feed;
  const state = readFeedState(root);
  const row = await deps(ctx).readInstall(ctx);
  const d = contentFeed.importDecision(f, verifiedTokens(root, row), row.inst, nowOf(row), state.feeds[f.feed] ?? null);
  if (!d.ok) throw new Error(d.why);
  console.log(`[module] feed ${f.feed} ${f.seq} for ${f.code}, issued under licence ${f.lic}: ${d.why}`);
  const staging = path.join(root, FEEDS_DIR, '.staging');
  const contentFile = path.join(staging, `${Date.now()}-${process.pid}.json`);
  fs.mkdirSync(staging, { recursive: true });
  // provenance travels to the module (it marks what it imports); withdrawOnly: a read-only licence takes the withdrawal
  // of a defective edition and nothing new (content-feed.cjs importDecision).
  fs.writeFileSync(contentFile, JSON.stringify({ feed: f.feed, code: f.code, seq: f.seq, lic: f.lic, issuedAt: f.issuedAt, title: f.title ?? null, provenance: f.provenance, withdraws: f.withdraws ?? [], withdrawOnly: d.withdrawOnly === true, content: f.content }), { flag: 'wx' });
  try {
    await deps(ctx).applyFeed(ctx, script, contentFile);
  } finally {
    fs.rmSync(contentFile, { force: true });
  }
  // Applied: keep the signed file as delivered (its watermark travels with it) and move the sequence on.
  const keep = path.join(root, FEEDS_DIR, f.feed, `${f.seq}-${f.lic.replace(/[^A-Za-z0-9._-]/g, '_')}.nfeed`);
  fs.mkdirSync(path.dirname(keep), { recursive: true });
  fs.writeFileSync(keep, text);
  state.feeds[f.feed] = { seq: f.seq, code: f.code, lic: f.lic, kid: v.kid, issuedAt: f.issuedAt, importedAt: new Date().toISOString(), file: path.relative(root, keep).split(path.sep).join('/'), ...(f.withdraws ? { withdraws: f.withdraws } : {}), ...(d.withdrawOnly ? { withdrawOnly: true } : {}) };
  writeJson(path.join(root, FEEDS_DIR, FEED_STATE), state);
  console.log(`[module] feed ${f.feed} ${f.seq} imported; no restart needed.`);
  return state.feeds[f.feed];
}

function feedList(ctx) {
  const s = readFeedState(ctx.root);
  const ids = Object.keys(s.feeds).sort();
  if (!ids.length) console.log('no feeds imported');
  for (const id of ids) {
    const r = s.feeds[id];
    console.log(`${id}  seq ${r.seq}  module ${r.code}  licence ${r.lic}  issued ${new Date(r.issuedAt * 1000).toISOString().slice(0, 10)}  imported ${String(r.importedAt).slice(0, 10)}  file ${r.file}`);
  }
  const o = readFeedOnline(ctx.root);
  console.log(`online feeds: ${o.enabled ? `on (${o.url})` : 'off'}`);
}

export function feedShow(ctx, file) {
  const text = readFeedFile(file, 'usage: npm run module -- feed show <file.nfeed>');
  const label = feedLabel(text);
  const v = contentFeed.verifyFeed(text, moduleVerify.readTrust(ctx.root));
  console.log(`feed ${label.feed}  seq ${label.seq}  module ${label.code}  licence (watermark) ${label.lic}  key ${label.kid}  issued ${Number.isInteger(label.issuedAt) ? new Date(label.issuedAt * 1000).toISOString().slice(0, 10) : '-'}`);
  console.log(v.ok ? 'signature: verifies with this core\'s feed keys' : `signature: does NOT verify here (${v.reason})`);
  return { ...label, verifies: v.ok };
}

export function feedOnline(ctx, what) {
  const root = ctx.root;
  const file = path.join(root, FEEDS_DIR, FEED_ONLINE);
  if (what === 'on') {
    const url = ctx.flag('url');
    if (!url) throw new Error('usage: npm run module -- feed online on --url <address of the feed service>');
    const problem = feedUrlProblem(url);
    if (problem) throw new Error(`${url}: ${problem}`);
    writeJson(file, { schema: 1, enabled: true, url, changedAt: new Date().toISOString() });
    console.log(`[module] online feeds ON for this installation: feed fetch sends this installation's licence file (Install ID, organisation name with company registration number and VAT number, licence id, modules, term and partner code) to ${url}, which also sees this machine's IP address. Switch off with: npm run module -- feed online off`);
  } else if (what === 'off') {
    writeJson(file, { schema: 1, enabled: false, url: null, changedAt: new Date().toISOString() });
    console.log('[module] online feeds OFF: nothing is sent; import feed files with feed import');
  } else if (what === undefined) {
    const o = readFeedOnline(root);
    console.log(`online feeds: ${o.enabled ? `on (${o.url})` : 'off (the default)'}`);
  } else throw new Error('usage: npm run module -- feed online [on --url <address> | off]');
}

const FETCH_TIMEOUT_MS = 30000;

/** The reply body as text, never holding more than `max` bytes (a missing or false content-length included). */
async function readCapped(res, max) {
  if (!res.body?.getReader) { const t = await res.text(); if (Buffer.byteLength(t) > max) throw new Error('the feed service sent a feed that is too large'); return t; }
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel(); throw new Error('the feed service sent a feed that is too large'); }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function feedFetch(ctx, code) {
  if (!code || !/^[A-Z][A-Z0-9_]*$/.test(code)) throw new Error('usage: npm run module -- feed fetch <code>');
  const root = ctx.root;
  const o = readFeedOnline(root);
  // Off is the default: say so and touch nothing, not even the database.
  if (!o.enabled) throw new Error('online feeds are off (the default), so nothing was sent. Import a feed file with: npm run module -- feed import <file>. To switch online feeds on for this installation: npm run module -- feed online on --url <address>');
  const problem = feedUrlProblem(o.url);
  if (problem) throw new Error(`the online feed address ${o.url}: ${problem}`);
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('NODE_TLS_REJECT_UNAUTHORIZED=0 switches certificate checks off: nothing was sent. Unset it and try again');
  feedModule(root, code); // nothing to import into: send nothing
  const row = await deps(ctx).readInstall(ctx);
  const held = verifiedTokens(root, row);
  const now = nowOf(row);
  // Only a licence file that makes the code active or in grace is sent; in any other state no feed could be imported.
  const live = held.map((h) => ({ h, s: licence.tokenState(h.claims, code, row.inst, Math.max(now, h.floor ?? 0), !!h.retired) }))
    .filter((x) => x.s === 'active' || x.s === 'grace').sort((a, b) => b.h.claims.exp - a.h.claims.exp)[0];
  if (!live) throw new Error(`no active licence of this installation lists ${code}, so no feed can be imported and nothing was sent`);
  const target = `${o.url.replace(/\/+$/, '')}/${encodeURIComponent(code)}`;
  // A feed service on this machine gets the licence file only when every process on its port runs as this OS user:
  // another account's process that took the port first would collect it. A remote https address is not checked here.
  const notOurs = await deps(ctx).feedOwnerCheck(target);
  if (notOurs) throw new Error(notOurs);
  console.log(`[module] fetching the latest ${code} feed from ${target} (sending licence ${live.h.claims.lic})`);
  // redirect 'error': the licence file goes to the address the administrator switched on, never to one it points at.
  const res = await deps(ctx).fetch(target, { headers: { Authorization: `Bearer ${live.h.token}`, Accept: 'application/vnd.neleus.feed' }, redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (res.status === 204) { console.log('[module] no feed is available for this licence'); return null; }
  if (!res.ok) throw new Error(`the feed service answered ${res.status}`);
  if (Number(res.headers.get('content-length')) > contentFeed.MAX_FEED_BYTES) throw new Error('the feed service sent a feed that is too large');
  const text = await readCapped(res, contentFeed.MAX_FEED_BYTES);
  if (feedLabel(text).code !== code) throw new Error(`the feed service sent a feed for another module than ${code}`);
  const staging = path.join(root, FEEDS_DIR, '.staging');
  fs.mkdirSync(staging, { recursive: true });
  const file = path.join(staging, `fetched-${Date.now()}-${process.pid}.nfeed`);
  fs.writeFileSync(file, text, { flag: 'wx' });
  try { return await feedImport(ctx, file); } finally { fs.rmSync(file, { force: true }); }
}

async function feed(ctx, args) {
  const [sub, arg] = args;
  switch (sub) {
    case 'import': return feedImport(ctx, arg);
    case 'list': return feedList(ctx);
    case 'show': return feedShow(ctx, arg);
    case 'online': if (arg === '--url') throw new Error('usage: npm run module -- feed online on --url <address>'); return feedOnline(ctx, arg);
    case 'fetch': return feedFetch(ctx, arg);
    default: throw new Error('usage: npm run module -- feed import <file> | list | show <file> | online [on --url <address> | off] | fetch <code>');
  }
}

export async function main(argv = process.argv.slice(2)) {
  const [cmd, arg] = argv;
  const ctx = context(argv);
  switch (cmd) {
    case 'install': return install(ctx, arg);
    case 'remove': return remove(ctx, arg);
    case 'export': if (!arg) throw new Error('usage: npm run module -- export <code> [--out <dir>]'); return exportModule(ctx, arg, ctx.flag('out'));
    case 'list': return list(ctx);
    case 'status': return status(ctx);
    case 'feed': return feed(ctx, argv.slice(1));
    default:
      console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('*/')[1].split('\n').filter((l) => l.startsWith(' *')).slice(0, 18).map((l) => l.slice(3)).join('\n'));
      if (cmd && cmd !== 'help' && cmd !== '--help') process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => { console.error(`[module] FAILED: ${e.message}`); process.exit(1); });
}

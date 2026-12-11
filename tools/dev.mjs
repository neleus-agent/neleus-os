/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus dev orchestrator. Dependency-free (node built-ins only) so it
// adds nothing to the desktop's package.json / node_modules.
//
//   npm run dev   ->  the database -> sidecar (api) -> desktop shell (electron)
//
// The database and api ports come from apps/api/.env (DATABASE_URL, PORT), the file setup writes.
// The database is started only when it is not already reachable AND this install owns it: the compose
// project setup created (podman compose or docker compose with ops/db/compose.yaml). An install set up
// with --no-compose runs its own database; dev never starts it and says so.
// A port that accepts TCP is not "the database": on loopback, dev starts the api only when this install's own
// container is running and publishes that port. Anything else holding the port is refused, loudly.
//
// Env:
//   NELEUS_DEV_NO_DESKTOP=1   bring up the database and api only (skip the Electron window)
//   NELEUS_DEVTOOLS=1         offer the browser developer tools in the desktop window (off by default)
// How the install was made, which setup records in .env once its database has answered (so none of these needs
// setting by hand):
//   NELEUS_COMPOSE_PROJECT    the compose project setup used (--compose-project; default neleus)
//   NELEUS_DB_CONTAINER       the install's database container (--db-container; default neleus-db)
//   NELEUS_CONTAINER_ENGINE   the engine setup used, podman or docker: it is asked first
//   NELEUS_DB_EXTERNAL=1      the database is one you run yourself (setup --no-compose writes this)
//
// Ctrl+C tears down the child processes; the database is left running
// (the desktop uses it too).
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../packages/repo-root/index.mjs';

const DEFAULT_CONTAINER = 'neleus-db';

const ROOT = repoRoot();
const isWin = process.platform === 'win32';
const npm = isWin ? 'npm.cmd' : 'npm';
const NO_DESKTOP = process.env.NELEUS_DEV_NO_DESKTOP === '1';
const children = [];

const log = (tag, line) => process.stdout.write(`[${tag}] ${line}\n`);

/** KEY=value lines of an env file (comments and blanks skipped). */
export function parseEnvText(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m) out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}
const readEnv = (file) => (existsSync(file) ? parseEnvText(readFileSync(file, 'utf8')) : {});

/** Where the database is, from the api's DATABASE_URL; setup's defaults when there is none. */
export function dbTarget(apiEnv) {
  try {
    const u = new URL(apiEnv.DATABASE_URL);
    return { host: u.hostname || '127.0.0.1', port: Number(u.port) || 5432 };
  } catch {
    return { host: '127.0.0.1', port: 5433 };
  }
}

export const apiPort = (apiEnv) => Number(apiEnv.PORT) || 3001;

/** The compose command, the way setup finds it: the engine the install was made with (`preferred`) first, else
 *  podman compose, then docker compose. */
export async function detectCompose(exec, preferred) {
  const order = preferred === 'docker' ? ['docker', 'podman'] : ['podman', 'docker'];
  for (const [cmd, pre] of order.map((c) => [c, ['compose']])) {
    if ((await exec(cmd, [...pre, 'version'])) === 0) return { cmd, pre };
  }
  return null;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
export const isLoopbackHost = (host) => LOOPBACK_HOSTS.has(String(host || '').toLowerCase()) || /^127\./.test(String(host || ''));

/** `<engine> inspect --format '{{json .State.Running}} {{json .HostConfig.PortBindings}}'` -> { running, hostPorts } or null. */
export function parseInspect(out) {
  const m = String(out || '').trim().match(/^(true|false)\s+([\s\S]*)$/);
  if (!m) return null;
  let bindings;
  try { bindings = JSON.parse(m[2]); } catch { return null; }
  const hostPorts = [];
  for (const list of Object.values(bindings || {})) for (const b of list || []) { const p = Number(b?.HostPort); if (p) hostPorts.push(p); }
  return { running: m[1] === 'true', hostPorts };
}

/**
 * Make sure the container engine runs. On Windows and macOS, Podman runs containers in a virtual machine that is
 * stopped after every restart: it is started here. Docker Desktop is the user's own app: dev only says to start
 * it. Resolves true when the engine answers. `execOut(cmd, args)` resolves to { code, out }.
 */
export async function ensureEngine({ compose, platform = process.platform, exec, execOut, say }) {
  if (compose?.cmd === 'podman') {
    if (platform === 'linux') return true;
    const st = await execOut('podman', ['machine', 'inspect', '--format', '{{.State}}']);
    if (st.code !== 0) {
      say('no Podman machine to start: run podman machine init, then podman machine start, then npm run dev again');
      return false;
    }
    if (/running/i.test(st.out)) return true;
    say(`the Podman machine is ${String(st.out).trim() || 'not running'}: starting it (podman machine start)`);
    if ((await exec('podman', ['machine', 'start'])) === 0) { say('Podman machine started'); return true; }
    say('the Podman machine did not start: run podman machine start yourself, then npm run dev again');
    return false;
  }
  if (compose?.cmd === 'docker') {
    if ((await exec('docker', ['info'])) === 0) return true;
    say('Docker is not running: start Docker Desktop (on Linux, the docker service), then run npm run dev again');
    return false;
  }
  return true;
}

/**
 * Bring the database up when this install owns it. Returns what happened:
 *   'reachable'  it already answers (this install's running container, or a database you run yourself); nothing started
 *   'compose'    the compose project setup created was started
 *   'container'  the configured container was started by name
 *   'not-owned'  no database this install owns (a --no-compose install, or no compose at all); nothing started
 *   'refused'    something holds the loopback port but it is not this install's running container: the api must not start
 * `exec(cmd, args, env)` resolves to an exit code; `reachable(target)` and `waitReachable(target)` to a boolean;
 * `inspect(cmd, name)` to parseInspect's result, or null when the engine cannot say.
 */
export async function ensureDb({ target, compose, composeFile, project, container, external = false, exec, inspect, reachable, waitReachable, say, engineUp = async () => true }) {
  const where = `${target.host}:${target.port}`;
  const name = container || DEFAULT_CONTAINER;
  // A database this install does not run (remote, or --no-compose): nothing to start or inspect. The api still
  // signs in with SCRAM (SHA-256) only, and over verified TLS when setup configured it.
  if (external || !isLoopbackHost(target.host)) {
    if (await reachable(target)) { say(`database reachable at ${where} (one you run yourself)`); return 'reachable'; }
    say(`no database of this install to start: start the database you run at ${where}, then the api connects`);
    return 'not-owned';
  }
  // The container engine first (after a restart the Podman machine is stopped): only a running engine can vouch
  // that the listener on the port is this install's container, and only it can start that container.
  if (compose) await engineUp();
  const ours = async () => {
    if (!compose) return false;
    const st = await inspect(compose.cmd, name);
    return !!(st && st.running && st.hostPorts.includes(target.port));
  };
  const refuse = () => {
    if (!compose) {
      // No container engine at all, so nothing can vouch for the listener: the database is one you run yourself, and
      // the api meets a loopback port only when .env says so (a process that took the port first gets nothing).
      say(`REFUSING: something is listening on ${where}, and no container engine (podman or docker) is installed, so it is not this install's database container.`);
      say(`If it is a database you run yourself, set NELEUS_DB_EXTERNAL=1 in .env (npm run setup -- --no-compose adds it), then run npm run dev again.`);
      say('Until then the api is not started against it (it would send that listener the database password).');
      return 'refused';
    }
    say(`REFUSING: something is listening on ${where}, but this install's database container ${name} is not running there.`);
    say('That listener is not your database, so the api is not started against it (it would send it the database password).');
    say(`Stop whatever holds port ${target.port}, then run npm run dev again. If you run this database yourself, set NELEUS_DB_EXTERNAL=1 in .env.`);
    return 'refused';
  };
  if (await reachable(target)) {
    if (await ours()) { say(`database reachable at ${where} (container ${name})`); return 'reachable'; }
    return refuse();
  }
  if (compose) {
    const env = { NELEUS_DB_PORT: String(target.port), ...(container ? { NELEUS_DB_CONTAINER: container } : {}) };
    // `start`, never `up`: it starts the containers setup created and never creates or recreates one.
    const code = await exec(compose.cmd, [...compose.pre, '-f', composeFile, '-p', project, 'start', 'db'], env);
    if (code === 0 && (await waitReachable(target))) {
      if (!(await ours())) return refuse();
      say(`started the database (${compose.cmd} compose, ${where})`);
      return 'compose';
    }
    if (container && (await exec(compose.cmd, ['start', container], {})) === 0 && (await waitReachable(target))) {
      if (!(await ours())) return refuse();
      say(`started container ${container} (${where})`);
      return 'container';
    }
  }
  if (compose) {
    say(`this install's database did not start (${compose.cmd} compose start db): check that ${compose.cmd} runs, then npm run dev again. ` +
      `If you set up with --no-compose, start the database you run at ${where}; the api then connects`);
  } else {
    say(`no database of this install to start (set up with --no-compose, or no podman/docker compose): start the database you run at ${where}, then the api connects. ` +
      'Set NELEUS_DB_EXTERNAL=1 in .env (npm run setup -- --no-compose adds it), or npm run dev refuses that database while no container engine can vouch for it');
  }
  return 'not-owned';
}

/**
 * How to spawn `cmd args`, the way setup does: on Windows a BARE command (npm, podman, docker) needs the shell to
 * resolve its .cmd shim, and the shell joins argv unescaped, so an argument with a space (an install under
 * "C:\Users\Ada Lovelace") is quoted or it splits; an absolute path runs without the shell.
 */
const shellQuote = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
export function spawnPlan(cmd, args, win = isWin) {
  const shell = win && !path.isAbsolute(cmd);
  return { args: shell ? args.map(shellQuote) : args, shell };
}

function run(tag, cmd, args, cwd = ROOT) {
  const plan = spawnPlan(cmd, args);
  const p = spawn(cmd, plan.args, { cwd, shell: plan.shell, env: process.env });
  children.push(p);
  const pipe = (buf) => buf.toString().split(/\r?\n/).filter(Boolean).forEach((l) => log(tag, l));
  p.stdout.on('data', pipe);
  p.stderr.on('data', pipe);
  p.on('exit', (code) => log(tag, `exited (${code})`));
  p.on('error', (e) => log(tag, `spawn error: ${e.message}`));
  return p;
}

/** Exit code of a short command, its output dropped; a spawn error counts as failure. */
function execCode(cmd, args, env = {}) {
  return new Promise((resolve) => {
    const plan = spawnPlan(cmd, args);
    const p = spawn(cmd, plan.args, { shell: plan.shell, stdio: 'ignore', env: { ...process.env, ...env } });
    p.on('exit', (code) => resolve(code ?? 1));
    p.on('error', () => resolve(1));
  });
}

/** Exit code and output of a short command; a spawn error counts as failure. */
function execOut(cmd, args) {
  return new Promise((resolve) => {
    const plan = spawnPlan(cmd, args);
    const p = spawn(cmd, plan.args, { shell: plan.shell, stdio: ['ignore', 'pipe', 'ignore'], env: process.env });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('exit', (code) => resolve({ code: code ?? 1, out }));
    p.on('error', () => resolve({ code: 1, out: '' }));
  });
}

async function inspectContainer(cmd, name) {
  const r = await execOut(cmd, ['inspect', '--type', 'container', '--format', '{{json .State.Running}} {{json .HostConfig.PortBindings}}', name]);
  return r.code === 0 ? parseInspect(r.out) : null;
}

function portOpen({ host, port }) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    s.setTimeout(1500);
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.on('timeout', () => { s.destroy(); resolve(false); });
  });
}

async function waitPort(target, tries = 20) {
  for (let i = 0; i < tries; i++) {
    if (await portOpen(target)) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function waitHealth(url, tag, tries = 60) {
  return new Promise((resolve) => {
    let n = 0;
    const tick = () => {
      n++;
      const req = http.get(url, (r) => { r.resume(); if (r.statusCode === 200) { log(tag, 'healthy'); resolve(true); } else retry(); });
      req.on('error', retry);
      req.setTimeout(1500, () => { req.destroy(); });
    };
    const retry = () => { if (n >= tries) { log(tag, 'health timeout (continuing)'); resolve(false); } else setTimeout(tick, 1000); };
    tick();
  });
}

function shutdown() {
  log('dev', 'shutting down…');
  for (const c of children) {
    try {
      if (isWin && c.pid) spawn('taskkill', ['/PID', String(c.pid), '/T', '/F']);
      else c.kill('SIGTERM');
    } catch { /* ignore */ }
  }
  setTimeout(() => process.exit(0), 500);
}

async function main() {
  // Re-entrancy guard. dev.mjs must never be spawned by dev.mjs: `npm run dev` in a
  // folder without its own package.json climbs to the ROOT package.json whose `dev` = `node tools/dev.mjs`,
  // an infinite fork-bomb. Any recursive invocation refuses and exits.
  if (process.env.NELEUS_DEV_ACTIVE === '1') {
    process.stderr.write('[dev] REFUSING: dev.mjs is already active (recursive invocation).\n');
    process.stderr.write('[dev] Cause: `npm run dev` ran in a dir without its own package.json, which climbs\n');
    process.stderr.write('[dev] to the root `dev` script and re-runs this orchestrator. Aborting to prevent a fork-bomb.\n');
    process.exit(1);
  }
  process.env.NELEUS_DEV_ACTIVE = '1'; // inherited by children via run()'s env: process.env
  // Zero outbound calls: the npm this spawns for the api must not phone the registry for an update check.
  process.env.npm_config_update_notifier = 'false';
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const apiEnv = readEnv(path.join(ROOT, 'apps', 'api', '.env'));
  const rootEnv = readEnv(path.join(ROOT, '.env'));
  const setting = (k) => process.env[k] || rootEnv[k] || '';
  const port = apiPort(apiEnv);

  // Duplicate-boot guard. The re-entrancy flag above only stops dev.mjs-spawned-by-dev.mjs; a SECOND
  // independent boot (another terminal) carries no flag and would stack a whole second api/desktop on top
  // of the first. If the api port is already owned, the stack is up: refuse the entire boot.
  if (await portOpen({ host: '127.0.0.1', port })) {
    log('dev', `REFUSING: :${port} is already owned — a Neleus stack is already running.`);
    log('dev', 'Use the running stack, or stop it first if you want a fresh boot.');
    process.exit(1);
  }
  const compose = await detectCompose((cmd, args) => execCode(cmd, args), setting('NELEUS_CONTAINER_ENGINE'));
  const db = await ensureDb({
    target: dbTarget(apiEnv),
    compose,
    engineUp: () => ensureEngine({ compose, exec: execCode, execOut, say: (line) => log('db', line) }),
    composeFile: path.join(ROOT, 'ops', 'db', 'compose.yaml'),
    project: setting('NELEUS_COMPOSE_PROJECT') || 'neleus',
    container: setting('NELEUS_DB_CONTAINER'),
    external: setting('NELEUS_DB_EXTERNAL') === '1',
    exec: execCode,
    inspect: inspectContainer,
    reachable: portOpen,
    waitReachable: (t) => waitPort(t),
    say: (line) => log('db', line),
  });
  if (db === 'refused') process.exit(1);
  // NELEUS_API_MODE=serve: run the api from dist/ — no ts-node-dev
  // compiler+watcher in memory (~5x lighter, no --respawn). Falls back to dev if dist is stale/absent.
  let apiScript = 'dev';
  if (process.env.NELEUS_API_MODE === 'serve') {
    if (existsSync(`${ROOT}/apps/api/dist/server.js`)) apiScript = 'serve';
    else log('api', 'NELEUS_API_MODE=serve but api/dist/server.js missing — falling back to ts-node-dev (run `cd apps/api && npm run build` first).');
  }
  run('api', npm, ['run', apiScript], `${ROOT}/apps/api`);
  await waitHealth(`http://localhost:${port}/api/health`, 'api');
  if (NO_DESKTOP) {
    log('dev', 'NELEUS_DEV_NO_DESKTOP=1 — database and api up; skipping desktop shell.');
  } else {
    run('desktop', npm, ['run', 'app']); // electron .
  }
}

// Run only as the entry point; a test imports the helpers above without booting anything.
const same = (a, b) => (isWin ? a.toLowerCase() === b.toLowerCase() : a === b);
if (process.argv[1] && same(pathToFileURL(path.resolve(process.argv[1])).href, import.meta.url)) main();

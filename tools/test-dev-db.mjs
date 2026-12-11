/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Hermetic test for how `npm run dev` brings up the database (tools/dev.mjs). Nothing is spawned and no
// port is touched: compose, the container engine and the port probe are all fakes.
// The properties: the compose command is found the way setup finds it (podman, then docker); the port
// comes from the api's DATABASE_URL; a reachable database is left alone; only the compose project setup
// created is started, with `start` (never `up`); and an install without one (--no-compose) starts nothing.
// A loopback port that accepts TCP counts as the database only when this install's container is running and
// publishes it; anything else holding the port is refused and the api is never started against it.
// Run: node tools/test-dev-db.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { detectCompose, ensureDb, ensureEngine, dbTarget, apiPort, parseEnvText, spawnPlan, parseInspect } from './dev.mjs';

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) pass++; else { fail++; console.log('  FAIL:', msg); } };

// A fake exec: answers by a predicate over "cmd args", records every call.
function fakeExec(answer) {
  const calls = [];
  const exec = async (cmd, args, env = {}) => { calls.push({ line: [cmd, ...args].join(' '), env }); return answer([cmd, ...args].join(' ')); };
  return { exec, calls };
}
const base = (over) => ({
  target: { host: '127.0.0.1', port: 6543 },
  compose: null,
  composeFile: '/x/ops/db/compose.yaml',
  project: 'neleus',
  container: '',
  reachable: async () => false,
  waitReachable: async () => true,
  inspect: async () => ({ running: true, hostPorts: [6543] }),
  say: () => {},
  ...over,
});

// 1. Compose detection mirrors setup: podman compose first, docker compose second, none when neither works.
{
  const a = fakeExec((l) => (l === 'podman compose version' ? 0 : 1));
  ok(JSON.stringify(await detectCompose(a.exec)) === JSON.stringify({ cmd: 'podman', pre: ['compose'] }), 'podman compose is found first');
  const b = fakeExec((l) => (l === 'docker compose version' ? 0 : 1));
  ok((await detectCompose(b.exec))?.cmd === 'docker', 'docker compose when podman compose does not answer');
  ok(b.calls[0].line === 'podman compose version', 'podman is probed before docker');
  const c = fakeExec(() => 1);
  ok((await detectCompose(c.exec)) === null, 'no compose command at all → null');
  // The engine setup recorded for this install is asked first: with both installed, the container is in that one.
  const both = fakeExec(() => 0);
  ok((await detectCompose(both.exec, 'docker'))?.cmd === 'docker' && both.calls[0].line === 'docker compose version', 'the recorded engine (docker) wins over podman');
  ok((await detectCompose(fakeExec(() => 0).exec, 'podman'))?.cmd === 'podman' && (await detectCompose(fakeExec(() => 0).exec, ''))?.cmd === 'podman', 'recorded podman, or no record → podman first');
  ok((await detectCompose(fakeExec((l) => (l === 'podman compose version' ? 0 : 1)).exec, 'docker'))?.cmd === 'podman', 'the recorded engine gone → the other one is still found');
}

// 2. The ports come from the env file setup writes, with setup's defaults.
{
  const env = parseEnvText('# comment\nPORT=3999\nDATABASE_URL=postgresql://neleus_app:abc@127.0.0.1:6543/neleus_grc?schema=public\r\n');
  ok(JSON.stringify(dbTarget(env)) === JSON.stringify({ host: '127.0.0.1', port: 6543 }), 'database host:port read from DATABASE_URL');
  ok(apiPort(env) === 3999, 'api port read from PORT');
  ok(dbTarget({}).port === 5433 && apiPort({}) === 3001, "no env file → setup's defaults");
}

// 3. A database that already answers is left alone: nothing is spawned.
{
  const f = fakeExec(() => 0);
  const r = await ensureDb(base({ compose: { cmd: 'podman', pre: ['compose'] }, exec: f.exec, reachable: async () => true }));
  ok(r === 'reachable' && f.calls.length === 0, 'reachable database → nothing started');
}

// 4. The compose project setup created is started with `start db`, the file and project named, the port passed.
{
  const f = fakeExec(() => 0);
  const r = await ensureDb(base({ compose: { cmd: 'docker', pre: ['compose'] }, exec: f.exec }));
  ok(r === 'compose', 'compose-owned database → started');
  ok(f.calls.length === 1 && f.calls[0].line === 'docker compose -f /x/ops/db/compose.yaml -p neleus start db', `runs compose start (got ${f.calls[0]?.line})`);
  ok(f.calls[0].env.NELEUS_DB_PORT === '6543', 'the configured port reaches compose');
  ok(!f.calls.some((c) => / up\b/.test(c.line)), 'never `compose up` (that could create or recreate a database)');
}

// 5. --no-compose install: compose exists but owns no database → nothing else is tried, nothing started.
{
  const f = fakeExec((l) => (l.includes(' start db') ? 1 : 0));
  let said = '';
  const r = await ensureDb(base({ compose: { cmd: 'podman', pre: ['compose'] }, exec: f.exec, say: (s) => { said = s; } }));
  ok(r === 'not-owned', 'no compose project → not-owned');
  ok(f.calls.length === 1, 'no container started by a guessed name');
  ok(/--no-compose/.test(said) && /6543/.test(said), 'says the database is the user\'s own, and where it is expected');
}

// 6. No compose at all → nothing spawned, not-owned.
{
  const f = fakeExec(() => 0);
  const r = await ensureDb(base({ exec: f.exec }));
  ok(r === 'not-owned' && f.calls.length === 0, 'no compose → nothing spawned');
}

// 7. compose `start` that exits 0 but leaves nothing listening is not taken as success.
{
  const f = fakeExec(() => 0);
  const r = await ensureDb(base({ compose: { cmd: 'podman', pre: ['compose'] }, exec: f.exec, waitReachable: async () => false }));
  ok(r === 'not-owned', 'start exit 0 with no listener → not-owned');
}

// 8. A container configured by name is started only when no compose project owns the database.
{
  const f = fakeExec((l) => (l.includes(' start db') ? 1 : 0));
  const r = await ensureDb(base({ compose: { cmd: 'podman', pre: ['compose'] }, container: 'my-db', exec: f.exec }));
  ok(r === 'container' && f.calls[1]?.line === 'podman start my-db', 'configured container started by name as the fallback');
}

// 7. An install path with a space. On Windows a bare command goes through the shell, which joins argv unquoted:
// `-f C:\Users\Ada Lovelace\...\compose.yaml` split at the space and the database never started.
{
  const file = 'C:\\Users\\Ada Lovelace\\neleus\\ops\\db\\compose.yaml';
  const win = spawnPlan('podman', ['compose', '-f', file, '-p', 'neleus', 'start', 'db'], true);
  ok(win.shell === true && win.args[2] === `"${file}"`, 'a bare command on Windows quotes an argument with a space');
  ok(win.args[0] === 'compose' && win.args[4] === 'neleus', 'arguments without a space are passed as they are');
  const abs = spawnPlan(process.execPath, [file], true);
  ok(abs.shell === false && abs.args[0] === file, 'an absolute command runs without the shell, arguments untouched');
  const posix = spawnPlan('podman', ['-f', file], false);
  ok(posix.shell === false && posix.args[1] === file, 'elsewhere there is no shell and nothing is quoted');
  if (process.platform === 'win32') {
    // The real thing: a bare `node` through cmd.exe, handed a script whose folder name has a space.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev db '));
    const script = path.join(dir, 'with space.mjs');
    fs.writeFileSync(script, 'process.exit(7);\n');
    const plan = spawnPlan('node', [script]);
    const r = spawnSync('node', plan.args, { shell: plan.shell, stdio: 'ignore' });
    ok(r.status === 7, `cmd.exe runs the spaced path as one argument (exit ${r.status}, expected 7)`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// 9. The port answers but this install's container is not the one answering: refused, nothing started, and
// the message says why. Not running, engine unreachable, another port, and no engine at all are all refusals.
{
  const podman = { cmd: 'podman', pre: ['compose'] };
  const cases = [
    ['the container exists but is stopped', { inspect: async () => ({ running: false, hostPorts: [6543] }) }],
    ['the engine cannot say (machine down, no such container)', { inspect: async () => null }],
    ['the container runs but publishes another port', { inspect: async () => ({ running: true, hostPorts: [5433] }) }],
  ];
  for (const [what, over] of cases) {
    const f = fakeExec(() => 0);
    const lines = [];
    const r = await ensureDb(base({ compose: podman, exec: f.exec, reachable: async () => true, say: (s) => lines.push(s), ...over }));
    ok(r === 'refused', `port held, ${what} → refused (got ${r})`);
    ok(f.calls.length === 0, `port held, ${what} → nothing started`);
    ok(/REFUSING/.test(lines.join(' ')) && /6543/.test(lines.join(' ')) && /NELEUS_DB_EXTERNAL=1/.test(lines.join(' ')), `port held, ${what} → a loud refusal naming the port`);
  }
  const asked = [];
  const named = await ensureDb(base({ compose: podman, container: 'my-db', exec: fakeExec(() => 0).exec, reachable: async () => true, inspect: async (cmd, name) => { asked.push(`${cmd} ${name}`); return { running: true, hostPorts: [6543] }; } }));
  ok(named === 'reachable' && asked[0] === 'podman my-db', 'the configured container is the one inspected');
  await ensureDb(base({ compose: podman, exec: fakeExec(() => 0).exec, reachable: async () => true, inspect: async (cmd, name) => { asked.push(name); return null; } }));
  ok(asked[1] === 'neleus-db', 'no configured container → the compose default, neleus-db');
  const none = await ensureDb(base({ exec: fakeExec(() => 0).exec, reachable: async () => true }));
  ok(none === 'refused', 'port held and no container engine to vouch for it → refused');
  // No container engine installed at all: the database is one you run yourself. A loopback port is still refused
  // until .env declares it (NELEUS_DB_EXTERNAL=1), and the refusal names that setting; declared, it is used.
  const lines = [];
  const noEngine = await ensureDb(base({ exec: fakeExec(() => 0).exec, reachable: async () => true, say: (l) => lines.push(l) }));
  ok(noEngine === 'refused' && lines.some((l) => /no container engine \(podman or docker\) is installed/.test(l)) && lines.some((l) => /set NELEUS_DB_EXTERNAL=1 in \.env/.test(l)), `no engine, port held, not declared → refused naming the setting (${lines.join(' | ')})`);
  const declared = await ensureDb(base({ exec: fakeExec(() => 0).exec, reachable: async () => true, external: true }));
  ok(declared === 'reachable', 'no engine, NELEUS_DB_EXTERNAL=1 → the database you run is used');
}

// 10. compose start "succeeds" and the port answers, but the container is not running on it: refused.
{
  const r = await ensureDb(base({ compose: { cmd: 'podman', pre: ['compose'] }, exec: fakeExec(() => 0).exec, inspect: async () => ({ running: false, hostPorts: [] }) }));
  ok(r === 'refused', 'started, but the listener is not our container → refused');
}

// 11. A database the install does not run: --no-compose (NELEUS_DB_EXTERNAL=1) or a remote host. Never inspected.
{
  let inspected = 0;
  const inspect = async () => { inspected++; return null; };
  const ext = await ensureDb(base({ external: true, compose: { cmd: 'podman', pre: ['compose'] }, exec: fakeExec(() => 0).exec, reachable: async () => true, inspect }));
  const remote = await ensureDb(base({ target: { host: 'db.example.net', port: 5432 }, compose: { cmd: 'podman', pre: ['compose'] }, exec: fakeExec(() => 0).exec, reachable: async () => true, inspect }));
  ok(ext === 'reachable' && remote === 'reachable' && inspected === 0, 'external or remote database → reachable, no container check');
}

// 12. parseInspect reads the engine's real output shape; anything else is "cannot say".
{
  const st = parseInspect('true {"5432/tcp":[{"HostIp":"127.0.0.1","HostPort":"5433"}]}\n');
  ok(st?.running === true && st.hostPorts.join() === '5433', 'running + published host port parsed');
  ok(parseInspect('false {}')?.running === false, 'stopped container parsed');
  ok(parseInspect('') === null && parseInspect('Error: no such container') === null, 'no answer → null');
}

// 13. dev exits on a refusal before it starts the api.
{
  const src = fs.readFileSync(new URL('./dev.mjs', import.meta.url), 'utf8');
  const exitAt = src.indexOf("if (db === 'refused') process.exit(1);");
  ok(exitAt > 0 && exitAt < src.indexOf("run('api'"), 'main() exits on refused before run(\'api\')');
  ok(/inspect: inspectContainer/.test(src) && /external: setting\('NELEUS_DB_EXTERNAL'\) === '1'/.test(src), 'main() wires the container check and the external switch');
  // The install record setup writes in .env is what main() reads: the project, the container and the engine.
  ok(/detectCompose\(\(cmd, args\) => execCode\(cmd, args\), setting\('NELEUS_CONTAINER_ENGINE'\)\)/.test(src) && /project: setting\('NELEUS_COMPOSE_PROJECT'\) \|\| 'neleus'/.test(src) && /container: setting\('NELEUS_DB_CONTAINER'\)/.test(src), 'main() reads the engine, project and container from the install record');
}

// 14. The container engine. Podman on Windows and macOS runs in a machine that is stopped after a restart: dev
// starts it. Running: nothing. No machine at all, or a start that fails: a clear message, false. Docker: a message.
{
  const podman = { cmd: 'podman', pre: ['compose'] };
  const out = (state, code = 0) => async () => ({ code, out: `${state}\n` });
  let f = fakeExec(() => 0);
  let lines = [];
  ok((await ensureEngine({ compose: podman, platform: 'win32', exec: f.exec, execOut: out('stopped'), say: (s) => lines.push(s) })) === true, 'a stopped Podman machine is started');
  ok(f.calls.map((c) => c.line).join() === 'podman machine start', `runs podman machine start (got ${f.calls.map((c) => c.line)})`);
  f = fakeExec(() => 0);
  ok((await ensureEngine({ compose: podman, platform: 'win32', exec: f.exec, execOut: out('running'), say: () => {} })) === true && f.calls.length === 0, 'a running machine is left alone');
  f = fakeExec(() => 0);
  ok((await ensureEngine({ compose: podman, platform: 'linux', exec: f.exec, execOut: out('', 125), say: () => {} })) === true && f.calls.length === 0, 'Linux Podman has no machine');
  lines = [];
  f = fakeExec(() => 1);
  ok((await ensureEngine({ compose: podman, platform: 'win32', exec: f.exec, execOut: out('stopped'), say: (s) => lines.push(s) })) === false && /podman machine start yourself/.test(lines.join(' ')), 'a failed start says what to run');
  lines = [];
  ok((await ensureEngine({ compose: podman, platform: 'darwin', exec: fakeExec(() => 0).exec, execOut: out('', 125), say: (s) => lines.push(s) })) === false && /podman machine init/.test(lines.join(' ')), 'no machine: says to create one');
  lines = [];
  f = fakeExec(() => 1);
  ok((await ensureEngine({ compose: { cmd: 'docker', pre: ['compose'] }, exec: f.exec, execOut: out(''), say: (s) => lines.push(s) })) === false && /start Docker Desktop/.test(lines.join(' ')), 'Docker not running: says to start Docker Desktop');
  ok(f.calls.map((c) => c.line).join() === 'docker info', 'docker is only asked, never started');
}

// 15. The engine comes up BEFORE the port is judged or the container inspected, and the refusal still holds after.
{
  const order = [];
  const r = await ensureDb(base({
    compose: { cmd: 'podman', pre: ['compose'] }, exec: fakeExec(() => 0).exec,
    engineUp: async () => { order.push('engine'); return true; },
    reachable: async () => { order.push('reachable'); return true; },
    inspect: async () => { order.push('inspect'); return { running: false, hostPorts: [6543] }; },
  }));
  ok(order[0] === 'engine', `the engine is started first (order ${order.join(',')})`);
  ok(r === 'refused', 'after the engine starts, a listener that is not our container is still refused');
  const ext = [];
  await ensureDb(base({ external: true, compose: { cmd: 'podman', pre: ['compose'] }, exec: fakeExec(() => 0).exec, engineUp: async () => { ext.push('engine'); return true; }, reachable: async () => true }));
  ok(ext.length === 0, 'a database you run yourself never starts the engine');
  const src = fs.readFileSync(new URL('./dev.mjs', import.meta.url), 'utf8');
  ok(/engineUp: \(\) => ensureEngine\(\{ compose, exec: execCode, execOut,/.test(src), 'main() wires the engine start into ensureDb');
}

console.log(`test-dev-db: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

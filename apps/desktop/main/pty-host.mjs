/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus PTY host — a tiny sidecar that owns the node-pty native module.
//
// Why a separate process: node-pty is a native addon built for system Node's ABI, but Electron ships a
// different ABI and there's no Electron prebuilt for it (and no local compiler). Rather than force a
// build-tools install, the shell spawns THIS file with system `node` (correct ABI) and bridges over
// newline-delimited JSON on stdin/stdout.
//
//   in  (stdin) : {type:'start',id,shell,cwd,cols,rows} | {type:'input',id,data} | {type:'resize',id,cols,rows} | {type:'kill',id}
//                | {type:'exec',id,shell,args,cwd,cols,rows}  (one-shot agent command → runs and exits)
//   out (stdout): {type:'ready'} | {type:'data',id,data} | {type:'exit',id,code} | {type:'fatal',message}
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { createContainmentJob, assignProcess, closeJob } from '../../../packages/shared/job-object.mjs';
import shellEnv from './shell-env.cjs';
import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../../../packages/repo-root/index.mjs';

const require = createRequire(import.meta.url);
let pty = null;
// The prebuilt build only: it installs without a compiler (no from-source node-pty fallback is a dependency).
try { pty = require('@homebridge/node-pty-prebuilt-multiarch'); }
catch (e) { send({ type: 'fatal', message: e.message }); process.exit(1); }

const ptys = new Map(); // id → pty process
// What every shell starts with: the host's environment minus its own containment settings and anything secret
// (main already gives the host a filtered environment; this is the second filter, at the spawn itself).
const SHELL_ENV = shellEnv.terminalEnv(process.env);
function send(o) { try { process.stdout.write(JSON.stringify(o) + '\n'); } catch {} }

// ── OS-level containment ───────────────────────────────────────────────────────────────
// The broker approves a run_command; the shell it spawns then acts with the desktop user's FULL OS
// authority. A Windows Job Object is the floor beneath the broker: every pty child is assigned to it BY PID
// (the path that holds ConPTY children), so the job's KILL_ON_JOB_CLOSE reaps the
// whole tree when this host dies OR the handle closes — an approved command can never outlive its host.
// The caps are sized GENEROUSLY so real builds are never broken, and are env-overridable:
//   NELEUS_PTY_JOB_MEMORY_MB  per-process memory cap in MB (default 8192; 0 disables the memory cap)
//   NELEUS_PTY_JOB_MAX_PROCS  active-process cap for the whole tree (default 1024; 0 disables it)
// KILL_ON_JOB_CLOSE is ALWAYS on regardless of the caps — it is the containment guarantee, and it never
// breaks a build. Console logs go to stderr (console.warn), never stdout, so the newline-JSON protocol is
// never corrupted. On non-win32 the module no-ops loudly and the ptys run uncontained (fail-open, visible).
const JOB_MEM_MB = Number(process.env.NELEUS_PTY_JOB_MEMORY_MB ?? 8192);
const JOB_MAX_PROCS = Number(process.env.NELEUS_PTY_JOB_MAX_PROCS ?? 1024);
const containmentJob = createContainmentJob({
  memoryBytes: JOB_MEM_MB > 0 ? JOB_MEM_MB * 1024 * 1024 : 0,
  activeProcessLimit: JOB_MAX_PROCS > 0 ? JOB_MAX_PROCS : 0,
});
console.warn(`[pty-host] containment: ${containmentJob.contained ? `job active (mem=${JOB_MEM_MB}MB/proc, maxProcs=${JOB_MAX_PROCS}, kill-on-close)` : `NONE — ${containmentJob.reason}`}`);

// Assign a freshly-spawned pty child to the containment job, right after pty.spawn. Only in a development tree
// (its root carries the .neleus-dev-tree marker) does NELEUS_PTY_JOB_DISABLE_ASSIGN=1 skip the assignment, so a
// test can show that without it a runaway is not contained. Anywhere else the switch is ignored.
const inDevTree = () => { try { return fs.existsSync(path.join(repoRoot(), '.neleus-dev-tree')); } catch { return false; } };
const DISABLE_ASSIGN = process.env.NELEUS_PTY_JOB_DISABLE_ASSIGN === '1' && inDevTree();
function containPty(id, p) {
  if (DISABLE_ASSIGN) { console.warn(`[pty-host] containment assign DISABLED (mutation arm) for ${id} pid=${p?.pid}`); return; }
  const asg = assignProcess(containmentJob, p?.pid);
  if (!asg.ok && containmentJob.contained) console.warn(`[pty-host] containment assign FAILED for ${id} pid=${p?.pid}: ${asg.reason}`);
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => { let m; try { m = JSON.parse(line); } catch { return; } handle(m); });
rl.on('close', () => { for (const p of ptys.values()) { try { p.kill(); } catch {} } try { closeJob(containmentJob); } catch {} process.exit(0); });

function handle(m) {
  switch (m.type) {
    case 'start': {
      if (!m.id || ptys.has(m.id)) return;
      const p = pty.spawn(m.shell, [], { name: 'xterm-color', cols: m.cols || 80, rows: m.rows || 24, cwd: m.cwd, env: SHELL_ENV });
      containPty(m.id, p);   // assign the interactive shell to the containment job before it runs
      ptys.set(m.id, p);
      p.onData((d) => send({ type: 'data', id: m.id, data: d }));
      p.onExit(({ exitCode }) => { send({ type: 'exit', id: m.id, code: exitCode }); ptys.delete(m.id); });
      break;
    }
    case 'exec': {
      // Spawn the shell to run ONE command non-interactively, then exit. Same data/exit messages
      // as an interactive pty — so it streams live to a watchable tab AND yields a real exit code on close.
      if (!m.id || ptys.has(m.id)) return;
      const p = pty.spawn(m.shell, m.args || [], { name: 'xterm-color', cols: m.cols || 120, rows: m.rows || 30, cwd: m.cwd, env: SHELL_ENV });
      containPty(m.id, p);   // assign the one-shot exec command to the containment job before it runs
      ptys.set(m.id, p);
      p.onData((d) => send({ type: 'data', id: m.id, data: d }));
      p.onExit(({ exitCode }) => { send({ type: 'exit', id: m.id, code: exitCode }); ptys.delete(m.id); });
      break;
    }
    case 'input': ptys.get(m.id)?.write(m.data); break;
    case 'resize': try { ptys.get(m.id)?.resize(m.cols || 80, m.rows || 24); } catch {} break;
    case 'kill': { const p = ptys.get(m.id); if (p) { try { p.kill(); } catch {} ptys.delete(m.id); } break; }
  }
}

send({ type: 'ready' });

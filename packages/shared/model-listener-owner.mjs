/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// A model server on this machine (Ollama, llama.cpp, vLLM, LM Studio, a LiteLLM proxy) receives the system prompt,
// the conversation and every tool result, and its answers drive the agent. These servers have no identity
// protocol, so the PROCESS is what is checked: before anything is sent to a loopback model URL, every process
// listening on that port must run as the current OS user, or as an account the administrator named as trusted in
// NELEUS_MODEL_SERVER_USERS (comma separated user names; on Windows account names, DOMAIN\\user, or SIDs). There is
// no default trusted account. A listener of any other account (one that bound the port first, or another user's own
// model server) gets nothing, and the turn says so, naming the account and the setting.
//
// How the owner is found: Windows, `netstat -ano` for the listening pids (locale-independent: a listening row is
// the one whose foreign address is the wildcard) and the process token's SID and account for each new pid; Linux,
// the uid column of /proc/net/tcp and tcp6, which is the socket owner, named through `getent passwd` or /etc/passwd;
// macOS, `lsof -FpuL`. A pid's verdict is cached and re-checked when the pid on the port changes. Any other platform,
// or a lookup that fails, refuses.
//
// The same lookups answer a second question for the brain's runtime gateway (portHeldByProcessTree): is every
// listener on a port the process this app spawned, or one of its descendants?
// Connector import: unbundled, ESM, node builtins only (packages/shared/README.md).
import fs from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** The port of a loopback http(s) URL, or null for anything else (a remote endpoint is not a local process). */
export function loopbackPort(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  if (!LOOPBACK.has(host) && !/^127\./.test(host)) return null;
  return Number(u.port || (u.protocol === 'https:' ? 443 : 80));
}

// `label` names the service for a caller that is not a model server (an audit copy endpoint, a feed service); those
// callers trust no other account, so their refusal names the account but not the setting.
export const refusalText = (port, why, account = null, label = 'model server') => (why === 'other'
  ? (account
    ? (label === 'model server'
      ? `The model server on port ${port} runs under the account '${account}'. If you trust that account, add it to NELEUS_MODEL_SERVER_USERS in .env; nothing was sent.`
      : `The ${label} on port ${port} runs under the account '${account}'; nothing was sent.`)
    : `The ${label} on port ${port} runs under another account; nothing was sent.`)
  : why === 'none'
    ? `No ${label} of this account is listening on port ${port}; nothing was sent.`
    : `Could not tell which account runs the ${label} on port ${port} (${why}); nothing was sent.`);

const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 16 * 1024 * 1024 });

/** Windows: pids listening on `port`, from `netstat -ano`. */
export function parseNetstat(text, port) {
  const pids = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const c = line.trim().split(/\s+/);
    if (c[0] !== 'TCP' || c.length < 5) continue;
    const local = c[1], foreign = c[2], pid = Number(c[c.length - 1]);
    if (!/^(0\.0\.0\.0|\[::\]):0$/.test(foreign)) continue; // listening rows only
    if (Number(local.slice(local.lastIndexOf(':') + 1)) === port && pid > 0) pids.add(pid);
  }
  return [...pids];
}

/** Linux: listening sockets on `port` from /proc/net/tcp(6) text, with the owning uid. */
export function parseProcNetTcp(text, port) {
  const out = [];
  for (const line of String(text || '').split('\n').slice(1)) {
    const c = line.trim().split(/\s+/);
    if (c.length < 10 || c[3] !== '0A') continue; // 0A = LISTEN
    if (parseInt(c[1].split(':')[1], 16) !== port) continue;
    out.push({ id: `inode:${c[9]}`, uid: Number(c[7]) });
  }
  return out;
}

// Windows: per pid, { mine, accounts: [DOMAIN\\user, SID] } (an account name can hold a space, so the fields are
// tab separated).
const windowsOwners = (pids) => {
  const script = '$me=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; "me`t$me"; ' +
    `foreach($p in @(${pids.join(',')})){ $s=''; $n=''; try { $w=Get-CimInstance Win32_Process -Filter "ProcessId=$p"; ` +
    'if($w){ $r=Invoke-CimMethod -InputObject $w -MethodName GetOwnerSid; if($r.ReturnValue -eq 0){ $s=$r.Sid }; ' +
    '$o=Invoke-CimMethod -InputObject $w -MethodName GetOwner; if($o.ReturnValue -eq 0){ $n="$($o.Domain)\\$($o.User)" } } } catch {}; "$p`t$s`t$n" }';
  const r = run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script]);
  if (r.status !== 0) return null;
  const lines = String(r.stdout || '').split(/\r?\n/).filter((l) => l.trim());
  const me = ((lines.find((l) => l.startsWith('me\t')) || '').split('\t')[1] || '').trim();
  if (!me) return null;
  const owners = new Map();
  for (const l of lines) {
    const [p, sid = '', name = ''] = l.split('\t').map((x) => x.trim());
    if (/^\d+$/.test(p)) owners.set(Number(p), { mine: !!sid && sid === me, accounts: [name, sid].filter(Boolean) });
  }
  return owners;
};

/** Linux: the user name of `uid`, through `getent passwd` (which also asks a directory service) or /etc/passwd. */
export function linuxUserName(uid, { read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }, getent = (u) => run('getent', ['passwd', String(u)]) } = {}) {
  const fromLine = (line) => { const c = String(line || '').split(':'); return c.length >= 3 && Number(c[2]) === uid ? c[0] : null; };
  const g = getent(uid);
  if (g && !g.error && g.status === 0) { const n = fromLine(String(g.stdout || '').split('\n')[0]); if (n) return n; }
  for (const line of read('/etc/passwd').split('\n')) { const n = fromLine(line); if (n) return n; }
  return null;
}

/** The administrator's trusted model-server accounts, from NELEUS_MODEL_SERVER_USERS. No default. */
export function trustedModelServerUsers(env = process.env) {
  return String(env.NELEUS_MODEL_SERVER_USERS || '').split(',').map((s) => s.trim()).filter(Boolean);
}
const accountTrusted = (accounts, trusted) => {
  const want = new Set(trusted.map((t) => t.toLowerCase()));
  for (const a of accounts || []) {
    const v = String(a).toLowerCase();
    if (want.has(v) || (v.includes('\\') && want.has(v.slice(v.lastIndexOf('\\') + 1)))) return true;
  }
  return false;
};

/**
 * The listeners on `port`: { ok: true, listeners: [{ id, mine }] } or { ok: false, reason }. `cache` maps a
 * listener id to its verdict (Windows pids); `deps` replaces the platform probes in tests.
 */
export function listenersOnPort(port, { platform = process.platform, cache = new Map(), deps = {} } = {}) {
  if (platform === 'win32') {
    const ns = (deps.netstat || (() => run('netstat', ['-ano'])))();
    if (!ns || ns.status !== 0) return { ok: false, reason: 'netstat failed' };
    const pids = parseNetstat(ns.stdout, port);
    const unknown = pids.filter((p) => !cache.has(`pid:${p}`));
    if (unknown.length) {
      const owners = (deps.windowsOwners || windowsOwners)(unknown);
      if (!owners) return { ok: false, reason: 'the process owner lookup failed' };
      for (const p of unknown) {
        const o = owners.get(p);
        cache.set(`pid:${p}`, typeof o === 'object' && o ? { mine: o.mine === true, accounts: o.accounts || [] } : { mine: o === true, accounts: [] });
      }
    }
    return { ok: true, listeners: pids.map((p) => ({ id: `pid:${p}`, pid: p, ...cache.get(`pid:${p}`) })) };
  }
  const uid = (deps.getuid || (() => process.getuid?.()))();
  if (platform === 'linux') {
    const read = deps.readFile || ((f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } });
    const socks = [...parseProcNetTcp(read('/proc/net/tcp'), port), ...parseProcNetTcp(read('/proc/net/tcp6'), port)];
    const nameOf = (u) => (deps.userName ? deps.userName(u) : linuxUserName(u, { read }));
    return { ok: true, listeners: socks.map((s) => {
      const mine = s.uid === uid;
      const name = mine ? null : nameOf(s.uid);
      return { id: s.id, inode: Number(s.id.slice(6)), mine, accounts: name ? [name] : [] };
    }) };
  }
  if (platform === 'darwin') {
    const r = (deps.lsof || (() => run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-FpuL'])))();
    if (!r || r.error) return { ok: false, reason: 'lsof is not available' };
    const listeners = [];
    let cur = null;
    for (const l of String(r.stdout || '').split('\n')) {
      if (l.startsWith('p')) { cur = { id: `pid:${l.slice(1)}`, pid: Number(l.slice(1)), mine: false, accounts: [] }; listeners.push(cur); }
      else if (l.startsWith('u') && cur) cur.mine = Number(l.slice(1)) === uid;
      else if (l.startsWith('L') && cur && l.length > 1) cur.accounts = [l.slice(1)];
    }
    return { ok: true, listeners };
  }
  return { ok: false, reason: `checking a local model server is not supported on ${platform}` };
}

/**
 * A guard for the loopback model URLs of one process: `check(urls)` resolves to null when every loopback URL's
 * port is held only by this OS user's processes or by an account named in NELEUS_MODEL_SERVER_USERS (read at each
 * check, so the .env the process loads is what counts), else to the refusal text for the first one that is not.
 * Remote URLs pass through untouched. The pid verdicts are cached for the guard's life. `trusted` replaces the
 * setting (tests, or a caller that must trust no other account: pass []).
 */
export function modelListenerGuard({ platform = process.platform, deps = {}, trusted = null, label = 'model server' } = {}) {
  const cache = new Map();
  return async function check(urls) {
    const allow = trusted ?? trustedModelServerUsers();
    for (const url of [].concat(urls || [])) {
      const port = loopbackPort(url);
      if (port === null) continue;
      const r = listenersOnPort(port, { platform, cache, deps });
      if (!r.ok) return refusalText(port, r.reason, null, label);
      if (!r.listeners.length) return refusalText(port, 'none', null, label);
      const foreign = r.listeners.find((l) => l.mine !== true && !accountTrusted(l.accounts, allow));
      if (foreign) return refusalText(port, 'other', (foreign.accounts || [])[0] || null, label);
    }
    return null;
  };
}

/**
 * The same owner check for one URL of another kind of loopback service (an audit copy endpoint, a feed service):
 * resolves to null for a remote URL or a port held only by this OS user's processes, else to the refusal. No other
 * account is trusted here, whatever NELEUS_MODEL_SERVER_USERS says.
 */
export function loopbackOwnerGuard(label, { platform = process.platform, deps = {} } = {}) {
  const check = modelListenerGuard({ platform, deps, trusted: [], label });
  return (url) => check(url);
}

// ── is a port held only by a process this app started? ──────────────────────────────────────────────────────────
// The brain spawns the runtime gateway and then hands whoever answers on its port the gateway's operator token and
// every prompt. An account check is not enough there: any process of the same user could bind the port first while
// the gateway is still booting. So the listener's PROCESS must be the spawned one or one of its descendants.
//
// Windows: the netstat pids, and one Win32_Process snapshot (pid, parent pid, creation time; a parent must be older
// than its child, so a recycled parent pid cannot make a foreign process look like ours). Linux: the socket inode from
// /proc/net/tcp(6), matched to a pid through /proc/<pid>/fd (readable for this user's own processes, so a socket no
// readable process holds is foreign), and the parent from /proc/<pid>/status. macOS: `lsof -Fp` and `ps -o pid,ppid`.
// Every platform this module supports makes the descendant check itself, so the weaker "runs as this OS user"
// fallback is never used for this question; any other platform, or a lookup that fails, refuses.

const runAsync = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => resolve({ error, status: error ? 1 : 0, stdout: stdout || '' }));
});

/** Linux: socket inode -> pid, for the inodes asked about, from the /proc/<pid>/fd links this user can read. */
function linuxSocketPids(inodes, { readdir = (d) => fs.readdirSync(d), readlink = (f) => fs.readlinkSync(f) } = {}) {
  const want = new Map(inodes.map((i) => [`socket:[${i}]`, i]));
  const found = new Map();
  let procs = [];
  try { procs = readdir('/proc').filter((n) => /^\d+$/.test(n)); } catch { return found; }
  for (const pid of procs) {
    let fds;
    try { fds = readdir(`/proc/${pid}/fd`); } catch { continue; } // another user's process: not ours
    for (const fd of fds) {
      let target;
      try { target = readlink(`/proc/${pid}/fd/${fd}`); } catch { continue; }
      if (want.has(target) && !found.has(want.get(target))) found.set(want.get(target), Number(pid));
    }
    if (found.size === want.size) break;
  }
  return found;
}

/**
 * The pids listening on `port`: { ok: true, pids, unknown } (unknown = listeners whose process this user cannot
 * see, which are never ours) or { ok: false, reason }. `deps` replaces the platform probes in tests.
 */
export async function listenerPidsOnPort(port, { platform = process.platform, deps = {} } = {}) {
  if (platform === 'win32') {
    const ns = await (deps.netstat || (() => runAsync('netstat', ['-ano'])))();
    if (!ns || ns.status !== 0) return { ok: false, reason: 'netstat failed' };
    return { ok: true, pids: parseNetstat(ns.stdout, port), unknown: 0 };
  }
  if (platform === 'linux') {
    const read = deps.readFile || ((f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } });
    const socks = [...parseProcNetTcp(read('/proc/net/tcp'), port), ...parseProcNetTcp(read('/proc/net/tcp6'), port)];
    const inodes = socks.map((s) => Number(s.id.slice(6)));
    const byInode = await (deps.socketPids || linuxSocketPids)(inodes);
    const pids = [...new Set(inodes.filter((i) => byInode.has(i)).map((i) => byInode.get(i)))];
    return { ok: true, pids, unknown: inodes.filter((i) => !byInode.has(i)).length };
  }
  if (platform === 'darwin') {
    const r = await (deps.lsof || (() => runAsync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp'])))();
    if (!r || (r.error && r.error.code === 'ENOENT')) return { ok: false, reason: 'lsof is not available' };
    const pids = String(r.stdout || '').split('\n').filter((l) => /^p\d+$/.test(l)).map((l) => Number(l.slice(1)));
    return { ok: true, pids: [...new Set(pids)], unknown: 0 };
  }
  return { ok: false, reason: `checking the process on a port is not supported on ${platform}` };
}

/**
 * A snapshot of the process tree: { ok: true, parentOf(pid) -> { ppid, created? } | null } or { ok: false, reason }.
 */
export async function processParents({ platform = process.platform, deps = {} } = {}) {
  if (deps.processParents) return deps.processParents();
  if (platform === 'win32') {
    const r = await runAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().Ticks } else { 0 })" }']);
    if (r.status !== 0) return { ok: false, reason: 'the process list could not be read' };
    const map = new Map();
    for (const l of String(r.stdout).split(/\r?\n/)) {
      const [p, pp, t] = l.trim().split(/\s+/).map(Number);
      if (p > 0 && Number.isFinite(pp)) map.set(p, { ppid: pp, created: Number.isFinite(t) && t > 0 ? t : null });
    }
    return { ok: true, parentOf: (pid) => map.get(pid) || null };
  }
  if (platform === 'linux') {
    return { ok: true, parentOf: (pid) => {
      try { const m = /^PPid:\s*(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8')); return m ? { ppid: Number(m[1]) } : null; } catch { return null; }
    } };
  }
  if (platform === 'darwin') {
    const r = await runAsync('ps', ['-A', '-o', 'pid=,ppid=']);
    if (r.status !== 0) return { ok: false, reason: 'the process list could not be read' };
    const map = new Map();
    for (const l of String(r.stdout).split('\n')) { const [p, pp] = l.trim().split(/\s+/).map(Number); if (p > 0) map.set(p, { ppid: pp }); }
    return { ok: true, parentOf: (pid) => map.get(pid) || null };
  }
  return { ok: false, reason: `reading the process tree is not supported on ${platform}` };
}

/** True when `pid` is `rootPid` or descends from it, walking parents (with creation order where known). */
export function descendsFrom(pid, rootPid, parentOf) {
  let cur = pid;
  let child = null;
  for (let i = 0; i < 64; i++) {
    const info = parentOf(cur);
    if (child && info?.created && child.created && info.created > child.created) return false; // a recycled pid
    if (cur === rootPid) return true;
    if (!info || !info.ppid || info.ppid === cur) return false;
    child = info;
    cur = info.ppid;
  }
  return false;
}

/**
 * Is every listener on `port` the process `rootPid` or one of its descendants? { ok: true } or
 * { ok: false, why: 'none' | 'foreign' | 'lookup', reason }.
 */
export async function portHeldByProcessTree(port, rootPid, { platform = process.platform, deps = {} } = {}) {
  if (!Number.isFinite(rootPid) || rootPid <= 0) return { ok: false, why: 'foreign', reason: 'no process of this app is running' };
  const l = await listenerPidsOnPort(port, { platform, deps });
  if (!l.ok) return { ok: false, why: 'lookup', reason: l.reason };
  if (l.unknown > 0) return { ok: false, why: 'foreign', reason: 'a listener belongs to a process this user cannot see' };
  if (!l.pids.length) return { ok: false, why: 'none', reason: 'nothing is listening' };
  const tree = await processParents({ platform, deps });
  if (!tree.ok) return { ok: false, why: 'lookup', reason: tree.reason };
  const foreign = l.pids.find((p) => !descendsFrom(p, rootPid, tree.parentOf));
  return foreign === undefined ? { ok: true } : { ok: false, why: 'foreign', reason: `pid ${foreign} is not the process this app started`, pid: foreign };
}

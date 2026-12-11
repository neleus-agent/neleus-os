/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The verifier of the agent action log, var/audit/build-audit.jsonl, and its one writer path.
//
// The broker (broker.mjs) writes one JSON entry per line. Each entry carries `prevHash` (the entryHash of
// the entry before it, or 'GENESIS' for the first) and `entryHash`, an HMAC (SHA-256) under NELEUS_AUDIT_KEY of
// `prevHash + '|' + JSON.stringify(entry without entryHash)`. The file verifies when every line parses, every
// HMAC recomputes and every prevHash names the entry before it.
//
// Every append goes through appendAuditEntry: an exclusive lock file beside the log (build-audit.jsonl.lock,
// holding the writer's pid), the tip re-read from the file's last entry under that lock, the append, then the
// anchor, then the lock released. So a second brain, or a second broker in one process, on the same checkout
// continues the chain instead of forking it from a stale tip.
//
// The anchor (secrets/build-audit-anchor, outside var/) holds an HMAC under the same key of the last entry's
// seq and entryHash, rewritten after every append under the lock. While an anchor exists, a log that is absent,
// empty or no longer holds the anchored entry does not verify: deleting or emptying var/ does not start a quiet
// new chain. When the log on disk does not continue the anchored entry, the anchor is left as it is, so the
// next start reports it.
//
// Two users. The broker runs it at boot: a file that exists but does not verify is reported loudly, build
// mode is refused and the condition is written to the log, instead of a new chain being started over it.
// One defect is repaired instead: a last line that does not parse and has no final newline (a crash
// mid-append) is a torn tail; the broker moves its bytes to a side file beside the log, cuts the log back to
// its last whole entry and records that, and build mode stays available. And a person runs it by hand:
//
//   node apps/brain/build-audit-verify.mjs              verify the log (exit 0 verified or absent, 1 not)
//   node apps/brain/build-audit-verify.mjs --json       the same, as JSON
//   node apps/brain/build-audit-verify.mjs --file <p>   verify another copy, such as the off-machine one
//   node apps/brain/build-audit-verify.mjs --set-aside  rename the log to build-audit.set-aside-<time>.jsonl
//                                                        and its anchor beside it, so the next brain start
//                                                        begins a new chain. Refused while a brain runs on
//                                                        this checkout. Nothing is deleted or rewritten.
//
// What it cannot see: with no anchor (an install from before it, or one just set aside), lines removed from the
// END of the file leave a shorter chain that still verifies; and someone who can write secrets/ can also read
// the key. The optional off-machine copy (NELEUS_AUDIT_SINK_URL) is what shows those; verify it with --file.
import { createHash, createHmac } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, truncateSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GENESIS = 'GENESIS';

/** The entryHash the broker computes for an entry (its stored entryHash, if any, is left out). */
export function entryHashOf(entry, prevHash, key) {
  return createHmac('sha256', key).update(prevHash + '|' + JSON.stringify({ ...entry, entryHash: undefined })).digest('hex');
}

/** The log and its anchor for a checkout. */
export function auditPaths(root) {
  return { file: path.join(root, 'var', 'audit', 'build-audit.jsonl'), anchor: path.join(root, 'secrets', 'build-audit-anchor') };
}
/** The checkout a log path belongs to, when it sits at <root>/var/audit/build-audit.jsonl; else null (a copy). */
export function auditRootOf(file) {
  const f = path.resolve(file);
  const root = path.dirname(path.dirname(path.dirname(f)));
  return path.resolve(auditPaths(root).file) === f ? root : null;
}
export const lockPathOf = (file) => `${file}.lock`;

const anchorMac = (key, seq, tip) => createHmac('sha256', key).update(`build-audit-anchor|${seq}|${tip}`).digest('hex');

/** The anchor on disk: null when there is none, { ok: false, reason } when it cannot be trusted. */
export function readAnchor(anchorFile, key) {
  let raw;
  try { raw = readFileSync(anchorFile, 'utf8'); } catch (e) {
    if (e?.code === 'ENOENT') return null;
    return { ok: false, reason: `the anchor ${anchorFile} cannot be read (${e?.code || e?.message})` };
  }
  let a;
  try { a = JSON.parse(raw); } catch { return { ok: false, reason: `the anchor ${anchorFile} is damaged` }; }
  if (!a || !Number.isFinite(a.seq) || typeof a.tip !== 'string' || typeof a.mac !== 'string' || anchorMac(key, a.seq, a.tip) !== a.mac) {
    return { ok: false, reason: `the anchor ${anchorFile} does not verify under this key` };
  }
  return { ok: true, seq: a.seq, tip: a.tip };
}

// Rewritten in place after each append (a rewrite keeps the file's protection); hardened once, when created.
function writeAnchor(anchorFile, key, seq, tip, harden) {
  const created = !existsSync(anchorFile);
  if (created) mkdirSync(path.dirname(anchorFile), { recursive: true });
  writeFileSync(anchorFile, JSON.stringify({ seq, tip, mac: anchorMac(key, seq, tip) }), { mode: 0o600 });
  if (created && harden) harden(anchorFile);
}

/**
 * Verify the text of a log. Pure. Returns every defect (line numbers count from 1), the tip and seq a writer
 * continues from (the last entry that parsed), the last 50 parsed entries, whether the text ends mid-line, and
 * whether the entry `anchorTip` names (if given) is in it.
 */
export function verifyBuildAuditText(text, key, { anchorTip = null } = {}) {
  const defects = [];
  const entries = [];
  let expected = GENESIS;
  let anchorFound = false;
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, '');
    if (!raw.trim()) continue;
    const line = i + 1;
    let rec;
    try { rec = JSON.parse(raw); } catch { defects.push({ line, kind: 'unparseable', detail: 'the line is not a JSON entry (damaged or cut short)' }); continue; }
    if (!rec || typeof rec !== 'object' || Array.isArray(rec) || typeof rec.entryHash !== 'string' || typeof rec.prevHash !== 'string') {
      defects.push({ line, kind: 'malformed', detail: 'the entry has no prevHash or entryHash' });
      continue;
    }
    if (rec.prevHash !== expected) defects.push({ line, kind: 'link', detail: 'prevHash does not name the entry before it (an entry was removed, inserted or reordered)' });
    if (entryHashOf(rec, rec.prevHash, key) !== rec.entryHash) defects.push({ line, kind: 'hash', detail: 'entryHash does not match the entry (the entry was changed, or it was signed with another key)' });
    if (anchorTip && rec.entryHash === anchorTip) anchorFound = true;
    expected = rec.entryHash;
    entries.push(rec);
  }
  const last = entries[entries.length - 1];
  return {
    ok: defects.length === 0,
    count: entries.length,
    defects,
    tip: last ? last.entryHash : GENESIS,
    seq: last ? (Number.isFinite(last.seq) ? last.seq : entries.length) : 0,
    recent: entries.slice(-50),
    endsMidLine: String(text).length > 0 && !String(text).endsWith('\n'),
    anchorFound,
  };
}

/**
 * Read and verify the log at `file`. state: 'absent' (no file and no anchor: a first run), 'verified',
 * 'torn-tail' (the only defect is a last line that does not parse and has no final newline: a crash mid-append,
 * which the broker repairs with recoverTornTail), or 'unverified' (unreadable, a defect, or shorter than its
 * anchor), with `reason` saying which in one sentence that names the file. Synchronous: the broker calls it at
 * construction, before any entry can be written. `anchorFile` = the anchor to hold the log to (none for a copy).
 */
export function readBuildAuditChain(file, key, { anchorFile = null } = {}) {
  const anchor = anchorFile ? readAnchor(anchorFile, key) : null;
  const empty = { tip: GENESIS, seq: 0, recent: [], endsMidLine: false, defects: [] };
  if (anchor && !anchor.ok) return { state: 'unverified', file, reason: `${file} cannot be held to its anchor: ${anchor.reason}.`, ...empty };
  let buf;
  try { buf = readFileSync(file); }
  catch (e) {
    if (e?.code === 'ENOENT') {
      if (anchor) return { state: 'unverified', file, reason: `${file} is missing: the log is shorter than its anchor.`, ...empty };
      return { state: 'absent', file, ...empty };
    }
    return { state: 'unverified', file, reason: `${file} cannot be read (${e?.code || e?.message}), so its chain cannot be verified.`, ...empty };
  }
  const text = buf.toString('utf8');
  const v = verifyBuildAuditText(text, key, { anchorTip: anchor ? anchor.tip : null });
  const short = !!anchor && !v.anchorFound;
  if (v.ok && !short) return { state: 'verified', file, ...v };
  if (v.ok) return { state: 'unverified', file, reason: `${file} does not verify: the log is shorter than its anchor.`, ...v };
  const lastLine = text.split('\n').length;
  if (!short && v.endsMidLine && v.defects.length === 1 && v.defects[0].kind === 'unparseable' && v.defects[0].line === lastLine) {
    return { state: 'torn-tail', file, reason: `${file} ends in a cut-short line (a write that did not finish).`, ...v };
  }
  const d = v.defects[0];
  const more = v.defects.length > 1 ? ` (${v.defects.length} defects in all)` : '';
  const shorter = short ? ' The log is also shorter than its anchor.' : '';
  return { state: 'unverified', file, reason: `${file} does not verify: line ${d.line}: ${d.detail}${more}.${shorter}`, ...v };
}

const stampOf = (now) => now.toISOString().replace(/[:.]/g, '-');

/** The set-aside name for the log: same folder, the time in the name, never an existing file. */
export function setAsideName(file, now = new Date()) {
  return path.join(path.dirname(file), `build-audit.set-aside-${stampOf(now)}.jsonl`);
}

// ---- the append lock ----
// ponytail: a lock FILE (O_EXCL) and a short synchronous wait, not an OS advisory lock: Node has none that works
// the same on Windows and POSIX. An append holds it for a few milliseconds; a lock whose holder is gone, or that is
// older than LOCK_STALE_MS, is taken over.
const LOCK_STALE_MS = 10000;
const LOCK_WAIT_MS = 10000;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}
const LOCK_BUSY = new Set(['EEXIST', 'EPERM', 'EACCES', 'EBUSY']);
function releaseLock(lock) {
  for (let i = 0; i < 200; i++) {
    try { unlinkSync(lock); return; } catch (e) { if (e?.code === 'ENOENT') return; pause(5); } // a reader holds it open for a moment
  }
}
const lockStale = (h) => !pidAlive(h.pid) || !(Date.now() - Number(h.at) < LOCK_STALE_MS);
/** The lock's holder { pid, at } while a live process holds it, else null. */
export function lockHolder(file) {
  let h = null;
  try { h = JSON.parse(readFileSync(lockPathOf(file), 'utf8')); } catch { return null; }
  return h && !lockStale(h) ? h : null;
}
/** Run fn while holding the exclusive append lock beside `file`. Synchronous; throws if the lock cannot be had. */
export function withAuditLock(file, fn) {
  const lock = lockPathOf(file);
  mkdirSync(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    let fd = null;
    // EPERM/EACCES/EBUSY: on Windows a lock file being deleted, or open in a reader, refuses a create for a moment.
    try { fd = openSync(lock, 'wx'); } catch (e) { if (!LOCK_BUSY.has(e?.code)) throw e; }
    if (fd !== null) {
      try { writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() })); } finally { closeSync(fd); }
      try { return fn(); } finally { releaseLock(lock); }
    }
    let raw = null;
    try { raw = readFileSync(lock, 'utf8'); } catch { if (Date.now() > deadline) throw new Error(`${lock} could not be taken; the entry was not written.`); pause(1); continue; } // released meanwhile: try again
    let h = null;
    try { h = JSON.parse(raw); } catch { /* the holder is still writing it */ }
    if (h && lockStale(h)) {
      // Take over only the lock that was judged stale, not one a third writer made meanwhile.
      try { if (readFileSync(lock, 'utf8') === raw) unlinkSync(lock); } catch { /* gone */ }
      continue;
    }
    if (Date.now() > deadline) throw new Error(`${lock} is held by process ${h ? h.pid : 'unknown'}; the entry was not written.`);
    pause(2);
  }
}

// The last whole entry, read from the end of the file in growing chunks (never the whole file unless it must).
function readTail(file) {
  const none = { tip: GENESIS, prevHash: null, seq: 0, endsMidLine: false };
  let fd;
  try { fd = openSync(file, 'r'); } catch (e) { if (e?.code === 'ENOENT') return none; throw e; }
  try {
    const size = fstatSync(fd).size;
    if (size === 0) return none;
    let len = Math.min(size, 65536);
    for (;;) {
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      const endsMidLine = buf[len - 1] !== 0x0a;
      const parts = buf.toString('utf8').split('\n');
      const whole = len === size ? parts : parts.slice(1); // the first part may be cut by the chunk edge
      for (let i = whole.length - 1; i >= 0; i--) {
        const raw = whole[i].replace(/\r$/, '');
        if (!raw.trim()) continue;
        let rec = null;
        try { rec = JSON.parse(raw); } catch { continue; } // a torn last line: the entry before it is the tip
        if (rec && typeof rec.entryHash === 'string') return { tip: rec.entryHash, prevHash: rec.prevHash, seq: Number.isFinite(rec.seq) ? rec.seq : 0, endsMidLine };
      }
      if (len === size) return { ...none, endsMidLine };
      len = Math.min(size, len * 2);
    }
  } finally { closeSync(fd); }
}

/**
 * Append one entry under the lock. `make(prevSeq)` returns the entry without prevHash and entryHash; this chains
 * it to the tip on disk, signs it, appends it, and moves the anchor to it when the log still continues the
 * anchored entry. Returns { entry, anchorMismatch }. Synchronous; throws when the entry could not be written.
 */
export function appendAuditEntry({ file, anchorFile = null, key, make, harden = null }) {
  return withAuditLock(file, () => {
    const t = readTail(file);
    const e = { ...make(t.seq), prevHash: t.tip };
    e.entryHash = entryHashOf(e, t.tip, key);
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, (t.endsMidLine ? '\n' : '') + JSON.stringify(e) + '\n');
    let anchorMismatch = false;
    if (anchorFile) {
      try {
        // The anchor names the last entry written under this lock, so the tip just read is that entry (or the one
        // after it, when a crash fell between an append and its anchor update).
        const a = readAnchor(anchorFile, key);
        anchorMismatch = !!a && (!a.ok || (a.tip !== t.tip && a.tip !== t.prevHash));
        if (!anchorMismatch) writeAnchor(anchorFile, key, e.seq, e.entryHash, harden);
      } catch { /* the entry is written; a missed anchor update only leaves the anchor one entry behind */ }
    }
    return { entry: e, anchorMismatch };
  });
}

/**
 * Repair a torn tail under the lock: the bytes after the last newline go to a side file beside the log
 * (build-audit.torn-<time>.bin, never deleted), and the log is cut back to that newline. Returns
 * { side, length, sha256 }, or null when the log no longer ends torn (another writer repaired it first).
 */
export function recoverTornTail(file, key, { anchorFile = null, now = new Date() } = {}) {
  return withAuditLock(file, () => {
    if (readBuildAuditChain(file, key, { anchorFile }).state !== 'torn-tail') return null;
    const buf = readFileSync(file);
    const good = buf.lastIndexOf(0x0a) + 1;
    const torn = buf.subarray(good);
    const side = path.join(path.dirname(file), `build-audit.torn-${stampOf(now)}.bin`);
    writeFileSync(side, torn, { flag: 'wx' });
    truncateSync(file, good);
    return { side, length: torn.length, sha256: createHash('sha256').update(torn).digest('hex') };
  });
}

// A brain runs on this checkout when its loopback token file names a port whose listener proves it holds that
// token (packages/shared/brain-loopback.cjs). Returns the port, or null.
async function runningBrainPort(root) {
  const { createRequire } = await import('node:module');
  const L = createRequire(import.meta.url)('../../packages/shared/brain-loopback.cjs');
  let names = [];
  try { names = readdirSync(path.join(root, 'var')); } catch { return null; }
  for (const n of names) {
    const m = /^brain-loopback-token-(\d+)$/.exec(n);
    if (!m) continue;
    let token = '';
    try { token = readFileSync(path.join(root, 'var', n), 'utf8').trim(); } catch { continue; }
    if (token && (await L.proveBrain({ port: Number(m[1]), secret: token })).ok) return Number(m[1]);
  }
  return null;
}

async function main(argv) {
  const { repoRoot } = await import('../../packages/repo-root/index.mjs');
  const ROOT = repoRoot();
  try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* the key may come from the shell */ }
  const at = argv.indexOf('--file');
  const file = path.resolve(at >= 0 && argv[at + 1] ? argv[at + 1] : auditPaths(ROOT).file);
  const owner = auditRootOf(file); // the checkout this log belongs to; null for a copy kept elsewhere
  if (argv.includes('--set-aside')) {
    if (owner) {
      const holder = lockHolder(file);
      const port = holder ? null : await runningBrainPort(owner);
      if (holder || port) {
        console.error(`A brain is running on this checkout (${holder ? `process ${holder.pid} is writing the log` : `a brain answers on port ${port}`}). Stop the app (and any brain) first.`);
        return 3;
      }
    }
    const now = new Date();
    const to = setAsideName(file, now);
    try { renameSync(file, to); }
    catch (e) { console.error(`Could not set ${file} aside (${e?.code || e?.message}).`); return 2; }
    let anchorNote = '';
    const anchor = owner ? auditPaths(owner).anchor : null;
    if (anchor && existsSync(anchor)) {
      const anchorTo = `${anchor}.set-aside-${stampOf(now)}`;
      try { renameSync(anchor, anchorTo); anchorNote = ` Its anchor is now ${anchorTo}; the first entry of the new chain anchors it afresh.`; }
      catch (e) { console.error(`The log was set aside, but its anchor ${anchor} could not be (${e?.code || e?.message}); the next start will report the log as shorter than its anchor.`); return 2; }
    }
    console.log(`Set aside: ${file} is now ${to}. It is unchanged and still verifies under the key that signed it.${anchorNote} The next brain start begins a new chain.`);
    return 0;
  }
  const key = process.env.NELEUS_AUDIT_KEY;
  if (!key) { console.error('NELEUS_AUDIT_KEY is not set (it lives in the root .env file), so the log cannot be verified.'); return 2; }
  const r = readBuildAuditChain(file, key, { anchorFile: owner ? auditPaths(owner).anchor : null });
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ state: r.state, file, entries: r.count || 0, defects: r.defects, reason: r.reason || null }, null, 2));
  } else if (r.state === 'absent') {
    console.log(`No log at ${file}: nothing has been recorded yet.`);
  } else if (r.state === 'verified') {
    console.log(`Verified: ${file}, ${r.count} entries, every link and every entry hash checks.`);
  } else if (r.state === 'torn-tail') {
    console.log(`${r.reason} Every whole entry verifies. The next brain start moves the cut-short bytes to a side file beside the log and continues the chain.`);
  } else {
    console.log(r.reason);
    for (const d of r.defects.slice(0, argv.includes('--all') ? Infinity : 20)) console.log(`  line ${d.line}: ${d.kind}: ${d.detail}`);
    if (r.defects.length > 20 && !argv.includes('--all')) console.log(`  ${r.defects.length - 20} more (use --all)`);
    console.log('Build mode stays off while the log does not verify. To keep the file as evidence and start a new chain: stop the brain, then run node apps/brain/build-audit-verify.mjs --set-aside');
  }
  return r.state === 'unverified' ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Persisted, resumable chat sessions (sessions/<key>.json) — the durable half of the chat lane.
//
// Kept apart from brain/server.mjs for ONE reason: `server.mjs` binds :4180 and boots the
// brain lanes on import, so nothing could exercise these primitives without standing up a whole brain. A test that
// re-implements the lock proves the COPY is correct, not the shipped path — the inert-control trap.
// With the store in its own side-effect-free module, a test can import
// the same functions the brain calls and exercise the guarantee where it lives.
import { readFile, writeFile, appendFile, readdir, unlink, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import { HARNESS_LANE } from './extensions.mjs';

const ROOT = repoRoot();
// NELEUS_SESSIONS_DIR lets a test drive the real store against a COPY of the corpus instead of the live
// sessions/ directory. Unset (the normal case) uses the live directory.
export const SESS_DIR = process.env.NELEUS_SESSIONS_DIR ? path.resolve(process.env.NELEUS_SESSIONS_DIR) : path.join(ROOT, 'var', 'sessions');
// DELIBERATE: reads prefer `.jsonl` only while the flag is on.
// Preferring `.jsonl` independently of the flag would silently make the MIGRATOR the real
// cutover: the moment it runs, every session reads through the new path whether or not NELEUS_EVENTLOG
// was ever flipped — so "ships dark" would hold only until someone ran a migration. Gating the read
// preference on the same flag keeps migration and cutover as two separate, independently reversible steps
// (migrate → verify the files → flip the flag → roll back by unflipping). Safe because persist() writes
// BOTH formats, so the .json stays complete while the flag is on. Revert by deleting this const and the
// `EVENTLOG &&` in readSessionAny/listSessions.
const EVENTLOG = process.env.NELEUS_EVENTLOG === '1';
export const sessFile = (key) => path.join(SESS_DIR, String(key).replace(/[^\w.-]/g, '').slice(0, 80) + '.json');
// ABSENT vs UNREADABLE — the distinction the whole chat lane rests on.
//   null   ⇒ ENOENT only. The one answer that lets a caller forget the conversation (route → 404 → the
//            renderer drops the slot key for good).
//   throw  ⇒ anything else: EBUSY/EPERM in the rename window, EACCES, EMFILE, EIO, or a file that still
//            won't parse after the retries (we caught a writer mid-flight — see the in-place fallback in
//            writeSession — or it is genuinely corrupt). The route turns these into 503, and the caller
//            KEEPS its key and retries. Retried a few times first, since most are momentary.
// Never widen the null branch. Surfacing a live chat as "not found" is unrecoverable; a 503 costs a retry.
export async function readSession(key) {
  const f = sessFile(key);
  for (let attempt = 0; ; attempt++) {
    let raw;
    try { raw = await readFile(f, 'utf8'); } catch (e) {
      // ENOENT is the ONLY proof of absence. A bare `catch { return null }` would swallow EBUSY/EPERM (the
      // Windows rename window), EACCES, EMFILE and EIO alongside it — and null makes the route answer
      // 404 'not found', which restore treats as proof the chat is gone and drops the slot key FOR GOOD.
      // One blip would permanently forget a conversation whose file is sitting right there. Retry, then report
      // the failure AS a failure (503) so the caller keeps its key.
      if (e?.code === 'ENOENT') return null;
      if (attempt >= 5) { console.error('[brain] readSession: unreadable after', attempt + 1, 'attempts for', key, e?.code || ''); throw e; }
      await new Promise((r) => setTimeout(r, 3 + attempt * 4));
      continue;
    }
    try { return JSON.parse(raw); } catch (e) {
      // Corruption is not absence either. Returning null here would hand appendTurn a blank session object,
      // which then atomically overwrites the damaged file with a one-turn thread — destroying whatever was
      // still recoverable. Throwing keeps the bytes on disk and fails the write loudly.
      if (attempt >= 5) { console.error('[brain] readSession: unparseable after', attempt + 1, 'attempts for', key); throw Object.assign(new Error('session unparseable: ' + key), { code: 'ESESSIONCORRUPT' }); }
      await new Promise((r) => setTimeout(r, 3 + attempt * 4));
    }
  }
}
// Write atomically (temp file + rename) so a crash mid-write can't truncate the session —
// a half-written JSON would otherwise fail readSession and lose the whole thread + its resumeId.
let writeSessionSeq = 0;
export async function writeSession(s) {
  const dest = sessFile(s.key);
  const tmp = dest + '.' + (++writeSessionSeq) + '.tmp'; // unique per write — safe even if a future caller writes off-lock
  try {
    await mkdir(SESS_DIR, { recursive: true });
    await writeFile(tmp, JSON.stringify(s));
    // Windows rename() throws EPERM/EACCES/EBUSY while ANY other handle has `dest` open, even for
    // reading. The renderer polls GET /api/sessions/<key>; a history read landing inside a turn's write makes
    // the rename fail, and swallowing that would make the atomic write meant to *protect* history
    // silently DROP turns (10 of 30 turns were lost without retries). The lock is
    // not at fault (it serialises writers); the collision is writer-vs-READER, which no lock covers.
    // Retry with backoff: the reader's handle is open for microseconds, so a few attempts clear it.
    // Delays are decorrelated on purpose: a fixed 5/10/15ms ramp ALIASES with a steady polling reader and
    // keeps landing in its open window (measured: retries alone only got 10/30 lost down to 4/30).
    let renamed = false;
    for (let attempt = 0; attempt < 20 && !renamed; attempt++) {
      try { await rename(tmp, dest); renamed = true; }
      catch (e) {
        const transient = e?.code === 'EPERM' || e?.code === 'EACCES' || e?.code === 'EBUSY';
        if (!transient) throw e;
        await new Promise((r) => setTimeout(r, 2 + ((attempt * 7 + writeSessionSeq * 3) % 13)));
      }
    }
    // Last resort: a reader that never lets go must not cost us the turn. An in-place write reopens the
    // crash-truncation window the atomic write closes — but that window is a rare crash DURING a rare stall,
    // whereas dropping the write loses history every single time. Losing a turn is the worse failure.
    if (!renamed) {
      console.error('[brain] writeSession: rename contended out for', s.key, '— falling back to in-place write');
      await writeFile(dest, JSON.stringify(s));
      try { await unlink(tmp); } catch {}
    }
  } catch (e) {
    console.error('[brain] writeSession failed for', s.key, e?.code || '', e?.message); // log, don't swallow
    try { await unlink(tmp); } catch {} // don't leave .tmp litter behind a failed write
  }
}
// Serialize read-modify-write per session key. Two concurrent turns on one key (two panes,
// or a re-ask racing the previous turn's appendTurn) would otherwise both read-then-write, last writer wins,
// and the other turn's messages vanish from history (and resumeId could regress). A per-key promise
// chain makes each mutation see the previous one's result.
// ─────────────────────────────────────────────────────────────────────────────
// The resume handle is PER DRIVING LANE.
//
// THE DEFECT IT PREVENTS. A single `resumeId` slot is written by both lanes. Flip a chat to the sovereign lane and
// back and the harness is handed the RUNTIME's session id: it resumes the wrong transcript, or fails. One
// conversation, two providers, one pointer — the pointer can only ever describe the lane that ran last.
//
// THE SHAPE:
//   • ADDITIVE. `resumeIds` is the per-lane map; `resumeId` keeps being written as a mirror of the active
//     lane. Existing files are NEVER rewritten — a tolerant reader does the work. You do
//     not rewrite a durable record to change its shape when a reader will do.
//   • The keys are the LIVE driver tokens (the harness lane | 'neleus'), taken from the same value the lane branch
//     tests — never a parallel literal such as `{sdk, sovereign}`.
//
// THE AMBIGUITY, and why the reader refuses rather than guesses. A legacy file carries a bare `resumeId`
// with NO record of which lane produced it. Handing it to whichever lane asks IS the bug. So a legacy id
// is attributed to one lane only, and every other lane is refused — refusing costs a chat its
// provider-side context for one turn (the transcript is ours and survives in full); guessing wrong
// resumes somebody else's conversation.
//
// The attribution is EVIDENCE-BASED, and its residual is stated rather than hidden. The sovereign lane
// could not write a resumeId in early versions, so most legacy files are definitively harness-lane and the
// legacy lane below is the harness lane. A legacy file written after the sovereign lane gained resume is genuinely
// ambiguous — if one was in fact sovereign-driven, the harness lane will still resume the wrong
// transcript. That residual is bounded, and it drains as those chats take their next turn under the
// per-lane format. `resumeDriver` closes it properly for anything written in that format.
// The harness lane's own id (null without one: a core-only install has no legacy file to attribute).
const LEGACY_LANE = HARNESS_LANE;

/**
 * Which resume handle, if any, this driver may use for this session.
 * @param {object|null} session  the parsed session record
 * @param {string} driver        the ACTIVE driving lane (the harness lane | 'neleus')
 * @returns {string|null}        a handle to resume with, or null = start a fresh provider session
 */
export function resolveResume(session, driver) {
  if (!session || !driver) return null;
  const ids = session.resumeIds;
  if (ids && typeof ids === 'object') {
    // Written under the new format ⇒ absence is INFORMATIVE, not a reason to fall back to the legacy
    // slot. This lane simply has no handle for this chat yet, and must start fresh.
    const id = ids[driver];
    return typeof id === 'string' && id ? id : null;
  }
  // Legacy: a bare resumeId of recorded — or, for pre-existing files, assumed — provenance.
  const lane = typeof session.resumeDriver === 'string' && session.resumeDriver ? session.resumeDriver : LEGACY_LANE;
  if (driver !== lane) return null; // a legacy handle is refused to every lane but the one it is attributed to
  return typeof session.resumeId === 'string' && session.resumeId ? session.resumeId : null;
}

/**
 * Record a lane's handle on a session record, additively. Mutates and returns `s`.
 * `asOf` is the TURN'S START TIME: the turn lock releases at `result` —
 * deliberately early, the for-await tail is the CLI exit and unbounded — while this
 * write runs later in the finally. An eager reset landing in that window is ACCEPTED (200, lock
 * free), deletes the handle, and this write would silently restore it: the chat then resumes the
 * old provider session while the next turn ANNOUNCES the reset (proven live, 736ms window on a
 * trivial turn). A handle whose lane was reset AFTER the turn started is therefore refused —
 * loudly, messages/transcript untouched. Stateless: the durable marker is the whole memory.
 */
function setResume(s, resumeId, driver, asOf) {
  if (!resumeId) return s;
  if (driver && Number.isFinite(asOf) && Number.isFinite(s.lastResetAt?.[driver]) && s.lastResetAt[driver] > asOf) {
    console.error(`[brain] setResume: refusing to restore the ${driver} handle for ${s.key} — an eager reset (${s.lastResetAt[driver]}) postdates this turn's start (${asOf})`);
    return s;
  }
  if (driver) {
    if (!s.resumeIds || typeof s.resumeIds !== 'object') s.resumeIds = {};
    s.resumeIds[driver] = resumeId;
    s.resumeDriver = driver; // which lane the `resumeId` mirror below describes — kills the legacy ambiguity
  }
  s.resumeId = resumeId; // one-release mirror of the ACTIVE lane, for readers that predate resumeIds
  return s;
}

// ─────────────────────────────────────────────────────────────────────────────
// the sovereign lane's PROVIDER-SESSION GENERATION.
//
// THE DEFECT. The sovereign gateway key is DERIVED from the chat key (`neleus-<key>`), so every turn
// on a chat reattaches the same gateway-side history — which the vendored runtime persists across
// brain restarts. When a turn flakes (the known tool-call-as-text failure of weaker models), the malformed
// exchange lands in that history and every later turn replays it: one transient flake becomes a
// permanently degraded chat. Fresh keys per attempt clear it.
//
// THE CONTROL. A per-chat generation counter, persisted HERE (our own durable record, so it survives
// brain restarts exactly as long as the poison it outruns). The runtime lane folds it into the
// gateway key (`neleus-<key>--g<N>`), so bumping it detaches the poisoned provider history while OUR
// transcript keeps the full conversation. Bumped on (a) an UNREQUESTED sovereign turn failure —
// the failed exchange is in the gateway history and must not be reattached — and (b) an operator
// `reset`, the recovery for the in-band flake that completes as garbage text. Additive: files
// without the field read as generation 0, and gen-0 gateway keys are byte-identical to before.
/** The session's sovereign provider-session generation (0 for legacy/absent). */
export function sovereignGenOf(session) {
  const g = session?.sovereignGen;
  return Number.isInteger(g) && g > 0 ? g : 0;
}
/**
 * Advance the generation under the per-key lock; returns the new generation.
 * An UNREADABLE (non-ENOENT) record rethrows rather than rotating: minting a fresh minimal record
 * over a damaged-but-recoverable file is the destroy-what-was-recoverable trap readSession's own
 * comments name. ENOENT is fine — a brand-new chat starts its record at the bumped generation.
 */
export async function bumpSovereignGen(key, ownerId = null) {
  if (!key) return 0;
  return withSessionLock(key, async () => {
    const s = (await readSession(key)) || newRecord(key, ownerId);
    s.sovereignGen = sovereignGenOf(s) + 1;
    await writeSession(s);
    return s.sovereignGen;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// the EAGER, LANE-AWARE context reset (/clear acting NOW, not at the next send).
//
// THE DEFECT IT PREVENTS. A reset that is only a per-ask rider (`body.reset`) is consumed at the NEXT
// send, lands on whichever lane runs then, and on the harness lane is implicit and unrecorded — the renderer
// nulls its handle in memory, nothing durable happens until setResume overwrites the record on the next
// turn, so an app crash in between silently un-resets the chat.
//
// THE CONTROL. One locked, atomic write that (a) deletes THIS lane's resume handle (plus the legacy
// `resumeId` mirror when its attribution names this lane — the same evidence rule resolveResume
// uses, so reset can never clear the OTHER lane's only pointer), (b) stamps a durable marker
// `lastResetAt[lane]` (the audit record, and what lets the next turn announce the reset on its SSE
// stream whichever lane it is), and (c) for the sovereign lane advances `sovereignGen` INLINE —
// calling bumpSovereignGen here would re-enter withSessionLock on the same key and deadlock the
// promise chain, and folding it into this write keeps reset a single atomic mutation.
// An UNKNOWN key returns null — NO record is minted: a chat with no record has no
// handle and no persisted context to clear, while minting would make any typo'd key a durable
// '(untitled)' row in sessions.list and make a brand-new chat's FIRST turn announce a reset it
// never had. (Residual, accepted: a sovereign chat whose very first turn crashed pre-persist could
// hold gateway history with no record; that recovery stays with the in-turn body.reset path, whose
// bumpSovereignGen mints on ENOENT by design.) An UNREADABLE record rethrows — overwriting a
// damaged-but-recoverable file is the destroy-what-was-recoverable trap readSession's comments name.
/** Reset one lane's provider-side context for one chat. Returns { gen, at }, or null = no record. */
export async function resetLane(key, lane) {
  if (!key || !lane) throw new Error('resetLane: key and lane are required');
  return withSessionLock(key, async () => {
    const s = await readSession(key);
    if (!s) return null;
    if (s.resumeIds && typeof s.resumeIds === 'object') delete s.resumeIds[lane];
    // The mirror names a lane by resumeDriver, or by LEGACY attribution when it predates resumeIds —
    // exactly resolveResume's rule. Clear it only when it names THIS lane.
    const mirrorLane = typeof s.resumeDriver === 'string' && s.resumeDriver ? s.resumeDriver : LEGACY_LANE;
    if (mirrorLane === lane && s.resumeId) s.resumeId = null;
    if (!s.lastResetAt || typeof s.lastResetAt !== 'object') s.lastResetAt = {};
    s.lastResetAt[lane] = Date.now();
    if (lane === 'neleus') s.sovereignGen = sovereignGenOf(s) + 1; // detach the gateway-side history too
    await writeSession(s);
    return { gen: sovereignGenOf(s), at: s.lastResetAt[lane] };
  });
}

// A CHAT BELONGS TO THE MEMBER WHO STARTED IT. The record carries that member's user id (`ownerId`), stamped
// once, when the record is created, and never reassigned. A caller is { userId, admin }: the signed-in member a
// request is made for. A record with an owner answers to that member only. A record without one (a chat from
// before records carried an owner, or one a machine-lane turn started) answers to administrators, and to a
// caller with no member at all (the machine lane, which holds no member's chat).
const newRecord = (key, ownerId) => ({ key, title: '', resumeId: null, updatedAt: 0, messages: [], ...(ownerId ? { ownerId: String(ownerId) } : {}) });
export function sessionAllowed(session, caller) {
  const owner = typeof session?.ownerId === 'string' && session.ownerId ? session.ownerId : null;
  const userId = typeof caller?.userId === 'string' && caller.userId ? caller.userId : null;
  if (owner) return owner === userId;
  return userId === null || caller?.admin === true;
}
/** The record for `key` when it exists and answers to `caller`; null otherwise (absent and not-yours read alike). Throws when unreadable. */
export async function sessionFor(key, caller) {
  const s = await readSession(key);
  return s && sessionAllowed(s, caller) ? s : null;
}
/** Whether `caller` may act on the chat key: a key with no record yet belongs to nobody, so it may. Throws when unreadable. */
export async function chatKeyAllowed(key, caller) {
  if (!key) return true;
  const s = await readSession(key);
  return !s || sessionAllowed(s, caller);
}

const sessionQueues = new Map(); // key → tail promise
export function withSessionLock(key, fn) {
  const prev = sessionQueues.get(key) || Promise.resolve();
  const run = prev.then(() => fn());
  const tail = run.catch(() => {}); // the chain must survive fn throwing
  sessionQueues.set(key, tail);
  tail.then(() => { if (sessionQueues.get(key) === tail) sessionQueues.delete(key); });
  return run;
}
// the brain lock: a chat's lane is bound into the record on its FIRST persisted turn
// and never reassigned here. Additive (tolerant-reader precedent); the enforcement precedence
// (floor > lock > request) lives in lane-lock.mjs and is applied in server.mjs before the turn runs —
// this stamp is only the durable half. `model` rides the neleus message for per-message attribution
// (citation/verbatim controls need to know which model said what).
function bindLane(s, driver) {
  if (driver && typeof s.lane !== 'string') { s.lane = driver; s.laneLockedAt = Date.now(); }
}
export async function appendTurn(key, userText, neleusText, resumeId, origin, status, steps, todos, driver, model, startedAt, ownerId = null) {
  if (!key) return;
  return withSessionLock(key, async () => {
    const s = (await readSession(key)) || newRecord(key, ownerId);
    if (!s.origin) s.origin = origin || 'chat'; // record who opened this session (chat|harness|direct)
    if (!s.title && userText) s.title = userText.slice(0, 60);
    s.messages.push({ role: 'user', text: userText, t: Date.now() });
    // An empty reply is a tool-only/interrupted turn; persist a status marker, not a blank bubble.
    // steps/todos additive: attached only when present; absent ⇒ reopen falls back to the text-only view.
    s.messages.push({ role: 'neleus', text: neleusText || '', status: neleusText ? 'complete' : (status || 'done'), t: Date.now(), ...(Array.isArray(steps) && steps.length ? { steps } : {}), ...(Array.isArray(todos) ? { todos } : {}), ...(model ? { model } : {}) });
    setResume(s, resumeId, driver, startedAt); bindLane(s, driver); s.updatedAt = Date.now();
    await writeSession(s);
  });
}
// Incremental persistence. appendTurnStart writes the user turn + an in-progress neleus
// placeholder the instant the turn starts (the init event, once the key is known), so a hard-kill mid-stream
// can't silently drop the turn. finalizeTurn updates THAT placeholder (matched by turnId) on done. Both go
// through the same per-key withSessionLock + atomic write, so the concurrency guarantee is the same.
export async function appendTurnStart(key, userText, resumeId, origin, turnId, driver, model, startedAt, ownerId = null) {
  if (!key) return;
  return withSessionLock(key, async () => {
    const s = (await readSession(key)) || newRecord(key, ownerId);
    if (!s.origin) s.origin = origin || 'chat';
    if (!s.title && userText) s.title = userText.slice(0, 60);
    s.messages.push({ role: 'user', text: userText, t: Date.now(), turnId });
    s.messages.push({ role: 'neleus', text: '', status: 'in-progress', t: Date.now(), turnId, ...(model ? { model } : {}) });
    setResume(s, resumeId, driver, startedAt); bindLane(s, driver); s.updatedAt = Date.now();
    await writeSession(s);
  });
}
export async function finalizeTurn(key, turnId, neleusText, status, resumeId, steps, todos, driver, model, startedAt) {
  if (!key) return;
  return withSessionLock(key, async () => {
    const s = await readSession(key); if (!s || !Array.isArray(s.messages)) return;
    let msg = null;
    for (let i = s.messages.length - 1; i >= 0; i--) { const m = s.messages[i]; if (m.role === 'neleus' && m.turnId === turnId) { msg = m; break; } }
    // Attach the render trail to the EXISTING neleus record, INSIDE this same locked
    // atomic write. Additive: steps/todos set only when present.
    if (msg) { msg.text = neleusText || ''; msg.status = status; if (Array.isArray(steps) && steps.length) msg.steps = steps; if (Array.isArray(todos)) msg.todos = todos; if (model && !msg.model) msg.model = model; }
    else s.messages.push({ role: 'neleus', text: neleusText || '', status, t: Date.now(), turnId, ...(Array.isArray(steps) && steps.length ? { steps } : {}), ...(Array.isArray(todos) ? { todos } : {}), ...(model ? { model } : {}) }); // placeholder gone → append finalized
    setResume(s, resumeId, driver, startedAt); bindLane(s, driver); s.updatedAt = Date.now();
    await writeSession(s);
  });
}
// Chat history: list/rename/delete over the session files (resume reuses opts.resume). Only the chats that answer
// to `caller` (sessionAllowed) are listed.
export async function listSessions(caller) {
  let names = [];
  try { names = await readdir(SESS_DIR); } catch { return []; }
  // Union both formats, deduped by key, preferring the .jsonl. The non-chat skip is applied
  // identically to both so a migrated session cannot reappear in the list after its .json was filtered out.
  const byKey = new Map();
  const add = (row, preferred) => {
    if ((row.origin || 'chat') !== 'chat') return; // hide harness/direct turns; legacy files (no origin) count as chat
    if (!sessionAllowed(row, caller)) return;
    if (byKey.has(row.key) && !preferred) return;
    byKey.set(row.key, { key: row.key, title: row.title || '(untitled)', updatedAt: row.updatedAt || 0, count: row.count });
  };
  for (const f of (EVENTLOG ? names.filter((n) => n.endsWith('.jsonl')) : [])) {
    try {
      const key = f.slice(0, -'.jsonl'.length);
      const s = await readSessionAny(key);
      if (!s?.events) continue;
      add({ key: s.key, title: s.title, origin: s.origin, ownerId: s.ownerId, updatedAt: s.updatedAt, count: s.events.filter((e) => e.k === 'user' || e.k === 'done').length }, true);
    } catch {}
  }
  for (const f of names.filter((n) => n.endsWith('.json'))) {
    try {
      const s = JSON.parse(await readFile(path.join(SESS_DIR, f), 'utf8'));
      add({ key: s.key, title: s.title, origin: s.origin, ownerId: s.ownerId, updatedAt: s.updatedAt, count: Array.isArray(s.messages) ? s.messages.length : 0 }, false);
    } catch {}
  }
  return [...byKey.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}
// Full-text search over the session corpus. OPERATOR-FACING ONLY:
// `sessions/` is on the broker's path denylist because raw turns can quote approvals, tokens and pasted
// content — so this is served to the renderer over the brain's HTTP surface (the human's own recall over
// their own machine) and must never be exposed as an agent tool. Scan-and-rank, no index: ~600 .json files
// is a tens-of-ms sweep, and the files stay the single source of truth (an index would be a second home).
// Scans .json ONLY — persist() writes both formats while NELEUS_EVENTLOG is on, so .json is always complete.
// Skip rules mirror listSessions exactly (non-chat, not the caller's): search must not resurface what the list hides.
export async function searchSessions(query, { limit = 20, caller } = {}) {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!terms.length) return [];
  let names = [];
  try { names = await readdir(SESS_DIR); } catch { return []; }
  const hits = [];
  for (const f of names.filter((n) => n.endsWith('.json'))) {
    let s;
    try { s = JSON.parse(await readFile(path.join(SESS_DIR, f), 'utf8')); } catch { continue; }
    const k = String(s?.key ?? '');
    if (!k) continue;
    if ((s.origin || 'chat') !== 'chat') continue;
    if (!sessionAllowed(s, caller)) continue;
    const title = String(s.title || '(untitled)');
    const titleLow = title.toLowerCase();
    // Best-scoring message wins; every term must appear in the SAME message (title counts toward all).
    let best = null;
    for (let i = 0; i < (Array.isArray(s.messages) ? s.messages.length : 0); i++) {
      const m = s.messages[i];
      const text = String(m?.text ?? '');
      if (!text) continue;
      const low = text.toLowerCase();
      let score = 0, firstAt = -1;
      for (const t of terms) {
        const at = low.indexOf(t);
        if (at < 0 && !titleLow.includes(t)) { score = 0; break; }
        if (at >= 0) { score += 1; if (firstAt < 0) firstAt = at; } else score += 0.5; // title-only match
      }
      if (score <= 0) continue;
      if (!best || score > best.score) {
        const from = Math.max(0, (firstAt < 0 ? 0 : firstAt) - 60);
        best = { score, turnIdx: i, role: m.role, t: m.t || 0, snippet: (from > 0 ? '…' : '') + text.slice(from, from + 200) + (text.length > from + 200 ? '…' : '') };
      }
    }
    if (best) hits.push({ key: k, title, updatedAt: s.updatedAt || 0, ...best });
  }
  // Score first, recency as the tiebreak — a fresher session should not outrank a better match.
  return hits.sort((a, b) => b.score - a.score || (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, limit);
}
export async function renameSession(key, title) {
  return withSessionLock(key, async () => { // same per-key lock — don't race an in-flight appendTurn
    const s = await readSession(key); if (!s) return false;
    s.title = String(title || '').slice(0, 80); s.updatedAt = s.updatedAt || Date.now();
    await writeSession(s); return true;
  });
}
// a chat may also have a .jsonl event log (it wins on read when NELEUS_EVENTLOG is on), so
// deleting only the .json would leave the full conversation behind. Both go; "deleted" means either existed.
export async function deleteSession(key) {
  let any = false;
  for (const f of [sessFile(key), jsonlFile(key)]) {
    try { await unlink(f); any = true; } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  }
  seqOf.delete(key); needsSeparator.delete(key);
  return any;
}

// ---- the append-only event log (sessions/<key>.jsonl) ----
// One event per line, `{seq, t, turnId, k, …payload}`. A single appendFile has no truncation mode, so a
// hard-kill leaves complete lines plus at most one torn final line — a strict upgrade on the .json path,
// which loses the whole in-flight turn. That also removes the read-modify-write-the-whole-file surface
// the .json path has to lock around: appends never rewrite what is already on disk.
//
// NOTE this is the WRITE half only, and nothing calls it yet — brain/server.mjs stays on the .json path
// until NELEUS_EVENTLOG is wired. It is exported so a test can prove
// the concurrency properties BEFORE the live brain depends on them.
export const jsonlFile = (key) => path.join(SESS_DIR, String(key).replace(/[^\w.-]/g, '').slice(0, 80) + '.jsonl');

// key → last seq written. Lazily seeded from the file tail so a brain restart continues the sequence
// instead of restarting at 1 (which would break the monotonic-seq contract across restarts).
const seqOf = new Map();
// A hard-kill mid-append can leave a final line with no trailing newline. Appending straight onto that would
// CONCATENATE the next event into the torn fragment and lose it too — one crash silently eating the first
// event of the recovery. Seeding records whether the file needs a separator first.
const needsSeparator = new Set();
async function lastSeqFromDisk(key) {
  let raw;
  try { raw = await readFile(jsonlFile(key), 'utf8'); } catch { return 0; }
  if (raw.length && !raw.endsWith('\n')) needsSeparator.add(key);
  const lines = raw.split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { const e = JSON.parse(lines[i]); if (Number.isFinite(e?.seq)) return e.seq; } catch { /* torn final line — keep walking back */ }
  }
  return 0;
}

export async function appendEvent(key, ev) {
  if (!key) return null;
  // Same per-key lock as the .json path: the seed-then-increment below is a read-modify-write on `seqOf`,
  // and two concurrent turns on one key would otherwise hand out the same seq.
  return withSessionLock(key, async () => {
    try {
      await mkdir(SESS_DIR, { recursive: true });
      if (!seqOf.has(key)) seqOf.set(key, await lastSeqFromDisk(key));
      const seq = seqOf.get(key) + 1;
      const sep = needsSeparator.delete(key) ? '\n' : ''; // heal a torn tail instead of appending onto it
      const line = sep + JSON.stringify({ seq, t: Date.now(), ...ev }) + '\n';
      await appendFile(jsonlFile(key), line);
      seqOf.set(key, seq); // only after the write lands — a failed append must not burn a seq
      return seq;
    } catch (e) { console.error('[brain] appendEvent failed for', key, e?.code || '', e?.message); return null; }
  });
}

// Serve BOTH formats. A `.jsonl` wins over a `.json` for the same key (it is the newer, richer record);
// the shape returned mirrors the legacy one except that `events` replaces `messages`, which is the branch
// apps/desktop/renderer/app.js openSession takes. Session metadata is DERIVED from the log, not stored alongside it
// (derive, never store twice): key from the filename we were asked for, title from the first `user` event,
// updatedAt from the last event's `t`, origin from the first `turn_start`, resumeId from the last `done`.
export async function readSessionAny(key) {
  if (!EVENTLOG) return readSession(key); // flag OFF ⇒ a migrated .jsonl sits inert next to its .json
  const events = await readEvents(key);
  if (!events || !events.length) return readSession(key);
  const firstUser = events.find((e) => e.k === 'user');
  const lastDone = [...events].reverse().find((e) => e.k === 'done');
  const firstStart = events.find((e) => e.k === 'turn_start');
  // The owner lives on the .json record only (it is written beside the log); unreadable reads as no owner.
  const ownerId = (await readSession(key).catch(() => null))?.ownerId;
  return {
    key,
    ...(ownerId ? { ownerId } : {}),
    title: (firstUser?.text || '').slice(0, 60),
    origin: firstStart?.origin || 'chat',
    resumeId: lastDone?.resumeId || null,
    updatedAt: events[events.length - 1]?.t || 0,
    events,
  };
}

// Read the log back, discarding a torn final line (a hard-kill mid-append). Returns events in file order.
export async function readEvents(key) {
  let raw;
  try { raw = await readFile(jsonlFile(key), 'utf8'); } catch { return null; }
  const out = [];
  const lines = raw.split('\n').filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    try { out.push(JSON.parse(lines[i])); }
    catch { if (i !== lines.length - 1) console.error('[brain] readEvents: unparseable line', i + 1, 'in', key); } // mid-file tear is a real problem; a torn tail is expected
  }
  return out;
}

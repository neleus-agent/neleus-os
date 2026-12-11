/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The slot-store safety decisions, extracted so they can be tested outside the renderer.
//
// Why a shared module for three tiny functions: both decisions below live in apps/desktop/renderer/app.js, which is a
// browser module loaded by index.html. Nothing hermetic can import it, so left there these two branches
// could be verified only by reading them. They are the branches that decide whether a
// conversation is kept or destroyed, and a clobber bug in them can ship and survive precisely
// because no test can reach them. Extracting the DECISION (not the DOM work) makes the refusal testable:
// a guard with no observed refusal is presumed inert.
//
// app.js imports these.

/**
 * May persistSlots() write the slot store?
 *
 * The slot store is the ONLY durable pointer to the open threads. Boot mints an empty pane
 * (initNeleus → focusPane → persistSlots) ~30s BEFORE restoreSlots reads the store back, so the
 * unguarded write persisted `{slots:[null]}` straight over the pointer: the recovery path was the
 * deletion path. This gate REFUSES every write until the store has been consumed, so a boot that cannot
 * restore (brain still starting, brain dead on a held :4180, a live-reload inside the window) leaves the
 * store exactly as it found it.
 *
 * Both conditions are REQUIRED. This must never become a union — a union can only widen, and nothing
 * downstream can revoke what it grants (the lesson from the build-mode gate).
 *
 * @param {{inited?: boolean, restored?: boolean}} state
 * @returns {boolean} true only when there is a pane model AND the store has been read back
 */
export function mayPersistSlots({ inited, restored } = {}) {
  return inited === true && restored === true;
}

/**
 * Classify a `GET /api/sessions/:key` result into the only three answers restore may act on.
 *
 * The distinction that matters is ABSENT vs UNREADABLE. 'gone' is the one verdict that destroys a
 * conversation pointer for good, so it is granted ONLY on a positive, explicit statement of absence
 * (the brain's 404 `{error:'not found'}`, which session-store now issues only for a real ENOENT).
 * Everything else — a throw, an unreachable brain, a timeout, a 503, an empty/garbled body, a response
 * that doesn't look like a session — is 'transient': keep the key and retry next launch.
 *
 * Note the shape check on the way to 'ok'. `brainJson` in apps/desktop/main/main.cjs discards the HTTP status and
 * resolves `{}` when the body won't parse (partial read, reset socket, a proxy's HTML error page). `{}`
 * is truthy and carries no `.error`, so the previous `if (s?.error) … if (!s) …` pair let it through as a
 * SUCCESS: the pane rendered empty, took `sessionKey = s.key` (undefined), and persisted the slot as
 * null. An unreadable answer must never be mistaken for an empty conversation.
 *
 * @param {any} res    resolved value from brain.sessions.get (may be anything)
 * @param {{threw?: boolean}} [opts]  set threw when the call itself rejected
 * @returns {'ok'|'gone'|'transient'}
 */
export function classifySessionRead(res, { threw = false } = {}) {
  if (threw) return 'transient';                              // the call itself failed — says nothing about the file
  if (!res || typeof res !== 'object') return 'transient';    // null/undefined/string — not an answer we understand
  if (res.error) return res.error === 'not found' ? 'gone' : 'transient';
  if (typeof res.key !== 'string' || !res.key) return 'transient'; // no positive session shape ⇒ not a success
  return 'ok';
}

/**
 * What restoreSlots does with a slot after a classification.
 *   'own'   — a real session now owns this pane's slot
 *   'fresh' — no session on disk YET, and none was expected: an unborn key restores as a clean empty
 *             pane that keeps its key. Not an error, so no warning is shown.
 *   'keep'  — hold the key through the failure (pendingSlotKey) so the next launch retries it
 *   'drop'  — release the key; the ONLY path that forgets a conversation
 *
 * `born`. Since the renderer mints chatKey at construction, a slot can legitimately point at a
 * key the brain has never heard of: a pane you opened and never typed into. Before client-minted keys a
 * 404 could only mean "this conversation was deleted", so restore said so and dropped the key. Now the
 * SAME 404 means one of two opposite things, and only the slot knows which — hence `born`, set true at
 * the chat's first completed turn. Getting this backwards is a data-loss bug in one direction and a
 * false "no longer exists" scare in the other.
 *
 * `born` DEFAULTS TO TRUE, deliberately: a slot written before client-minted keys carries no flag, and every such key
 * came from the brain, so it was born by construction. Defaulting false would make every legacy slot
 * silently swallow a real deletion.
 *
 * @param {'ok'|'gone'|'transient'} classification
 * @param {{born?: boolean}} [slot]
 * @returns {'own'|'fresh'|'keep'|'drop'}
 */
export function slotDisposition(classification, { born = true } = {}) {
  if (classification === 'ok') return 'own';
  if (classification === 'gone') return born ? 'drop' : 'fresh';
  return 'keep'; // default-keep: an unrecognised verdict must never cost a conversation
}

/**
 * Mint a chat key in the renderer.
 *
 * One constraint makes this narrower than "any unique string", and it is load-bearing:
 *   • the alphabet must survive `sessFile()`, which strips everything outside [\w.-] and truncates to
 *     80 chars. If minting could produce a character that sanitiser removes, two distinct chats could
 *     collapse onto ONE file — silent cross-talk between conversations.
 * A UUID satisfies it by construction ([0-9a-f-], 36 chars); the assertions below are kept anyway so a
 * future change of generator cannot quietly violate it.
 *
 * @param {() => string} uuid  injectable for tests; defaults to crypto.randomUUID
 * @returns {string}
 */
export function mintChatKey(uuid = () => crypto.randomUUID()) {
  const key = String(uuid());
  if (!/^[\w.-]+$/.test(key)) throw new Error('mintChatKey: key outside [\\w.-] — sessFile() would rewrite it and two chats could share one file');
  if (key.length > 80) throw new Error('mintChatKey: key longer than 80 chars — sessFile() would truncate it');
  return key;
}

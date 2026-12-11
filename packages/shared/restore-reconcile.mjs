/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The boot-overlay reconciliation decisions, extracted so they can be tested outside the renderer.
//
// Same reason as packages/shared/slot-gate.mjs: these branches live in apps/desktop/renderer/app.js, a browser module nothing
// hermetic can import, and they decide whether a turn is drawn once, twice, or not at all. "Read it again
// and it looks right" is not verification.
//
// ── The problem these solve ──────────────────────────────────────────────────────────────────────────
// Boot is ONE pipeline: health → restore slots (panes get their keys and their history) →
// attach (overlay the in-flight turn) → booting=false. (Replaying the in-flight journal before the slots
// are restored would route live events into panes that have no conversation identity yet.)
// That ordering creates an obligation, which is
// what this module is for: session-store writes an in-progress PLACEHOLDER at turn start
// (appendTurnStart), so a mid-turn reload ALWAYS renders the running turn from disk — as "(interrupted)"
// — and then the journal replays that same turn on top of it. Reconciling the overlay is not optional.
//
// The reconciliation key is `turnId`, which both sides already carry: session-store stamps it on every
// persisted message, and the brain announces it as the stream's opening `turn` event.

/**
 * How should a journal replay be overlaid onto history already rendered from the session file?
 *
 * FAIL-SAFE DIRECTION: when in doubt, REPLAY. Drawing a turn twice is ugly and visible; dropping the
 * live turn is silent data loss. So 'skip' — the only
 * verdict that suppresses live content — is granted solely on a positive, explicit match: the journal's
 * turn is present in history AND history says it is already finished.
 *
 * @param {{journalTurnId?: string|null, historyTurnId?: string|null, historyStatus?: string|null}} state
 *   journalTurnId  — the turn main has in flight, from the brain's opening `turn` event. May be null
 *                    against an older brain that doesn't announce it.
 *   historyTurnId  — the turn of the LAST message rendered from the session file, if it carried one.
 *   historyStatus  — that message's status ('in-progress' means the placeholder, i.e. unfinished).
 * @returns {'skip'|'trim'|'replay'}
 *   'skip'   — history already shows this turn, finished. Replaying would draw it twice.
 *   'trim'   — history shows this same turn UNFINISHED. Remove that rendering, then replay it live.
 *   'replay' — no overlap (or not provably an overlap). Replay on top of history untouched.
 */
export function replayDisposition({ journalTurnId, historyTurnId, historyStatus } = {}) {
  const unfinished = historyStatus === 'in-progress';
  // Nothing rendered for a live turn ⇒ nothing to reconcile against.
  if (!historyTurnId && !unfinished) return 'replay';
  // The brain didn't name its turn (older brain, or the `turn` event was spliced out of a marathon
  // journal). We can still reason: the turn LOCK admits exactly one in-flight turn per chat, so an
  // unfinished placeholder in this chat's history and an in-flight journal for this chat are necessarily
  // the same turn. That inference holds only for the UNFINISHED case — a finished turn proves nothing.
  if (!journalTurnId) return unfinished ? 'trim' : 'replay';
  if (historyTurnId && historyTurnId !== journalTurnId) return 'replay'; // a different turn — e.g. a stale placeholder a hard kill left behind
  // Same turn (or an unfinished placeholder we couldn't identify): finished on disk ⇒ history is already
  // the complete record and the replay is redundant; still running ⇒ drop the placeholder and re-draw it.
  return unfinished ? 'trim' : 'skip';
}

/**
 * Should a pane be shown as BUSY on the strength of the brain's live-turn report?
 *
 * `GET /api/turns` is the only authority once main's heap-only journal is gone (a main restart, or
 * failStream dropping it when the SSE socket broke while the brain kept working). But brainJson discards
 * the HTTP status and resolves `{}` on an unparseable body — the same defect that made `{}` read as an
 * empty conversation — so an UNANSWERABLE question must never be converted into a verdict in either
 * direction. `null` means "don't know": leave the pane exactly as it is.
 *
 * @param {{report?: any, chatKey?: string|null, hasJournal?: boolean}} state
 *   report      — the raw `GET /api/turns` result. Only `{turns: [...]}` is an answer.
 *   chatKey     — the pane's conversation key.
 *   hasJournal  — main already replayed this chat's in-flight turn, so the live stream owns the pane.
 * @returns {true|false|null} true = show busy, false = the brain says idle, null = unknown, change nothing
 */
export function brainBusyVerdict({ report, chatKey, hasJournal } = {}) {
  if (!chatKey) return null;
  if (hasJournal === true) return null; // the journal replay is the live truth; never second-guess it from a poll
  if (!report || !Array.isArray(report.turns)) return null; // unanswerable ⇒ unknown, NOT idle
  return report.turns.some((t) => t && t.key === chatKey);
}

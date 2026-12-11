/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The per-lane status machine — pure transitions, extracted so the states the
// register renders from can be tested in isolation (same doctrine as slot-gate.mjs).
//
// Main OWNS the instances (one per chatKey, heap-only, rebuilt from /api/turns on brain health);
// the renderer only renders. States, with their register colors:
//   'working'     — turn lock held (blue)
//   'needs_input' — a permission/ask card is open (amber)
//   'idle'        — no turn running; `unread` rides alongside (green fading on read)
//   'error'       — the turn failed / the brain stream severed (red)
//   'unknown'     — the brain is unreachable and this lane had no live stream: we CANNOT say idle.
//                   An empty read must never render as a confident zero.
//
// `unread` is orthogonal: set when a turn COMPLETES while the lane is not being viewed, cleared
// only by an explicit view. It survives state changes (an unread lane can start working again).

/** A fresh lane record. */
export function laneInit() {
  return { state: 'idle', unread: false, pending: 0, turnId: null, since: 0 };
}

/**
 * Apply one observation to a lane record. Returns a NEW record (never mutates), so callers can
 * cheaply detect "did anything change" by identity.
 *
 * Observations (evt.type):
 *   'turn'                — the brain announced a turn (authoritative working; carries turnId)
 *   'ask'                 — main sent the ask (optimistic working, until 'turn' confirms)
 *   'permission_request'  — a card opened (pending+1 → needs_input)
 *   'ask_question'        — a card opened (pending+1 → needs_input)
 *   'permission_resolved' — a card settled (pending-1; back to working while the turn runs)
 *   'answer'              — the operator answered an ask_question (pending-1)
 *   'error'               — terminal or in-stream failure → error (latched until the next turn)
 *   'done'                — the turn completed; viewed=false ⇒ unread
 *   'end'                 — the stream closed without its own verdict; working collapses to idle,
 *                           error stays error (an _end after an error must not launder it)
 *   'viewed'              — the operator looked at the lane (unread cleared; nothing else changes)
 *   'brain_down'          — the brain became unreachable: a working/needs_input lane was mid-turn
 *                           on a severed stream → error; an idle lane becomes UNKNOWN, never a
 *                           confident idle
 *   'brain_up'            — reachability returned with NO live turn for this lane: unknown→idle;
 *                           error is kept (it names a real casualty until the next turn clears it)
 *
 * @param {{state:string, unread:boolean, pending:number, turnId:string|null, since:number}} lane
 * @param {{type:string, turnId?:string|null, at?:number, viewed?:boolean}} evt
 */
export function laneNext(lane, evt) {
  const l = lane || laneInit();
  const at = Number.isFinite(evt?.at) ? evt.at : 0;
  switch (evt?.type) {
    case 'ask':
    case 'turn':
      // a new turn clears a latched error AND any stale cards — but never clears unread
      return { ...l, state: 'working', pending: 0, turnId: evt.turnId ?? l.turnId ?? null, since: at };
    case 'permission_request':
    case 'ask_question':
      return { ...l, state: 'needs_input', pending: l.pending + 1, since: at };
    case 'permission_resolved':
    case 'answer': {
      const pending = Math.max(0, l.pending - 1);
      // cards can only demote to working while a turn is actually running
      const state = l.state === 'needs_input' && pending === 0 ? 'working' : l.state;
      return { ...l, pending, state };
    }
    case 'error':
      return { ...l, state: 'error', pending: 0, since: at };
    case 'done':
      return { ...l, state: 'error' === l.state ? 'error' : 'idle', pending: 0, turnId: null, unread: evt.viewed === true ? l.unread : true, since: at };
    case 'end':
      // a bare stream-end is not a verdict: error stays latched; anything else settles to idle
      return l.state === 'error' ? l : { ...l, state: 'idle', pending: 0, turnId: null, since: at };
    case 'viewed':
      return { ...l, unread: false };
    case 'brain_down':
      // mid-turn lanes died with the stream; quiet lanes are UNKNOWN — never a confident idle
      if (l.state === 'working' || l.state === 'needs_input') return { ...l, state: 'error', pending: 0, since: at };
      return { ...l, state: 'unknown', since: at };
    case 'brain_up':
      // reachability alone proves nothing about a lane that was in error — only unknown resolves
      return l.state === 'unknown' ? { ...l, state: 'idle', since: at } : l;
    default:
      return l; // an unrecognised observation must never invent a state
  }
}

/** The event types laneNext consumes from the brain-event stream verbatim (main filters on this). */
export const LANE_EVENT_TYPES = new Set(['turn', 'permission_request', 'ask_question', 'permission_resolved', 'error', 'done']);

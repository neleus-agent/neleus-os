/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Delegation visibility — the SHARED correlation spine.
//
// The problem: the delegate connector runs in the runtime gateway's process tree and CANNOT know
// which brain turn spawned it — /internal/delegate arrives with only { agent, task }. The parent is
// therefore threaded by GATE-TIME CORRELATION: the one place the
// parent's identity and the delegate call's arguments meet is the broker gate, where the PARENT turn
// asks permission for `mcp__neleus__delegate` with those same arguments. An ALLOW there announces
// {agent, task, parent channel}; the /internal/delegate handler claims it by exact argument match.
//
// FAIL-CLOSED, by construction:
// - zero matches → null: the sub-turn runs INVISIBLE. Never "the only active turn" — a guessed
//   parent would pin another chat's thread card onto an unrelated turn.
// - two or more matches (two parents delegating the identical agent+task concurrently) → null for
//   ALL of them: ambiguity is treated as no match, never first-wins.
// - a claim is single-use and announcements expire; a stale announce can never adopt a later run.
//
// CHANGED WHAT THIS MODULE IS. It used to be advisory UI only ("nothing here gates,
// approves, or denies anything"). It is now ALSO the inheritance spine: the announce carries the parent
// turn's server-pinned governing context (`parent`), and the sub-turn's tenant and tool surface are
// derived from it (runtime-tool-map.subTurnContext). That is deliberate and is why the finding pointed
// here — this correlation is the ONE place the parent's identity and the delegate arguments meet
// server-side, so it is the only carrier that cannot be supplied by the model-reachable connector.
//
// The consequence, stated plainly: a claim that returns null no longer only means "invisible". It also
// means the sub-turn has NO declarable tenant, and estate-bound vault tools refuse on it. Every refusal
// path above therefore fails closed in the security sense too — an unknown or ambiguous parent yields
// less reach, never more. `parent` is READ-ONLY here: this module never inspects or mutates it.
//
// SHARED SPINE: this module is lane-agnostic — it correlates "a brain-owned delegation
// endpoint" to "the turn whose gate approved it". When the harness lane moves onto brain-owned
// delegation (Phase C), it announces and claims through these same two functions; nothing here knows
// about the runtime, the harness, or SSE shapes.

const TTL_MS = 3 * 60 * 1000; // announce → claim is normally <1s (gate allow → connector POST); 3 min absorbs a slow gateway
const PENDING = [];

const norm = (s) => String(s || '').trim();

function sweep(now) {
  for (let i = PENDING.length - 1; i >= 0; i--) {
    if (PENDING[i].claimed || now - PENDING[i].at > TTL_MS) PENDING.splice(i, 1);
  }
}

/**
 * Called by the gate endpoint the moment the broker ALLOWS a parent turn's delegate tool call.
 * `emit` is the parent turn's live event channel (SSE + persist, bound by the lane); no channel →
 * nothing to announce (a turn that cannot render visibility gets none — never a substitute parent).
 * Arguments are trimmed to match the delegate connector, which trims before POSTing.
 */
export function announceDelegation({ agent, task, runId, emit, parent = null }) {
  if (typeof emit !== 'function') return;
  const now = Date.now();
  sweep(now);
  PENDING.push({ agent: norm(agent), task: norm(task), runId: norm(runId) || null, emit, parent, at: now, claimed: false });
}

/**
 * Called by /internal/delegate. Returns `{ runId, emit, parent }` for EXACTLY ONE fresh, unclaimed
 * announce whose agent+task match byte-for-byte after trimming — else null (unknown or ambiguous:
 * invisible AND tenant-less, see the header).
 */
export function claimDelegation({ agent, task }) {
  const a = norm(agent), t = norm(task);
  if (!a || !t) return null;
  const now = Date.now();
  sweep(now);
  const hits = PENDING.filter((p) => !p.claimed && p.agent === a && p.task === t);
  if (hits.length !== 1) return null;
  hits[0].claimed = true;
  return { runId: hits[0].runId, emit: hits[0].emit, parent: hits[0].parent || null };
}

// Test seam only — lets the unit suite reset module state between cases.
export function _resetDelegationVisibility() { PENDING.length = 0; }

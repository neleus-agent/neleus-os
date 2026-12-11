/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The brain lock's pure decisions — extracted so the precedence that decides which
// brain runs a conversation can be tested on its own (the slot-gate doctrine: these are the branches
// that would otherwise be verified only by reading them).
//
// PRECEDENCE: floor > lock > request.
//   floor   — the deployment's sovereignty floor (driver-select.mjs; requests may only move UP).
//   lock    — the lane bound into the session record on the chat's first persisted turn, forever.
//   request — the per-turn body.driver, already floor-gated by gateRequestedDriver.
//
// The lock exists because a lane flip is silent cross-lane amnesia: per-lane resumeIds{} means the
// new lane opens a FRESH provider session with no transcript. Two surfaces can ask to
// flip a chat (pane select, any loopback POST); both
// die at the server: the turn RUNS ON THE LOCKED LANE with a notice, never silently rebound.

import { SOVEREIGNTY_RANK } from './driver-select.mjs';
import { HARNESS_LANE } from './extensions.mjs';

/**
 * The lane a session record is locked to, or null when unbound.
 * `record.lane` (written by appendTurnStart) is authoritative. Legacy records carry
 * only resume EVIDENCE — per-lane resumeIds{} keys, or resumeDriver, or the bare pre-resumeIds
 * resumeId whose lane is the harness lane by construction (session-store.mjs LEGACY_LANE: the sovereign lane
 * could not write a resumeId in early versions). Evidence binds on the NEXT turn; nothing is ever
 * guessed retroactively into the file, and a record with no evidence at all stays unbound.
 */
export function sessionLane(record) {
  if (!record || typeof record !== 'object') return null;
  if (typeof record.lane === 'string' && record.lane in SOVEREIGNTY_RANK) return record.lane;
  const ids = record.resumeIds;
  if (ids && typeof ids === 'object') {
    const lanes = Object.keys(ids).filter((k) => k in SOVEREIGNTY_RANK && typeof ids[k] === 'string' && ids[k]);
    if (lanes.length === 1) return lanes[0];
    if (lanes.length > 1) {
      // both lanes hold handles (rare): the ACTIVE lane is what resumeDriver mirrors
      return typeof record.resumeDriver === 'string' && record.resumeDriver in SOVEREIGNTY_RANK ? record.resumeDriver : null;
    }
  }
  if (typeof record.resumeDriver === 'string' && record.resumeDriver in SOVEREIGNTY_RANK) return record.resumeDriver;
  if (typeof record.resumeId === 'string' && record.resumeId) return HARNESS_LANE; // pre-resumeIds ⇒ the harness lane by construction
  return null;
}

/**
 * Decide the turn's lane. `driver` is the ALREADY floor-gated request (gateRequestedDriver output);
 * `locked` is sessionLane(record); `floor` is the deployment floor; `requested` the raw body value.
 *
 * @returns {{lane: string, verdict: 'unbound'|'held'|'coerced'|'refused', notice?: string, reason?: string}}
 *   'unbound' — no lock; the turn runs on `driver` and the first persisted turn binds it.
 *   'held'    — lock agrees with the (gated) request; run.
 *   'coerced' — lock overrides a DIFFERENT explicit request; run on the lock + say so.
 *   'refused' — the floor forbids the locked lane (wrong edition): the turn must NOT run — running
 *               any other lane under this chat's label is the one-lane-under-another-lane's-label
 *               defect. The caller surfaces `reason` and the renderer opens the chat read-only.
 */
export function resolveLaneBinding({ locked, driver, floor, requested } = {}) {
  if (!locked) return { lane: driver, verdict: 'unbound' };
  // floor > lock: a locked lane the floor cannot run is REFUSED, never substituted.
  const rankFloor = floor in SOVEREIGNTY_RANK ? SOVEREIGNTY_RANK[floor] : Infinity;
  const rankLock = locked in SOVEREIGNTY_RANK ? SOVEREIGNTY_RANK[locked] : -Infinity;
  if (rankLock < rankFloor) {
    return {
      lane: locked, verdict: 'refused',
      reason: `This chat is locked to the "${locked}" brain, which this deployment's lane floor ("${floor}") cannot run. The conversation opens read-only here.`,
    };
  }
  const req = String(requested ?? '').trim().toLowerCase();
  if (req && req !== locked) {
    return {
      lane: locked, verdict: 'coerced',
      notice: `This chat is locked to the "${locked}" brain (bound on its first turn); the requested "${req}" was not used. Start a new chat to use a different brain.`,
    };
  }
  return { lane: locked, verdict: 'held' };
}

/**
 * THE CALLER'S OWN LANE FLOOR. A client may declare the lane it is willing to run on;
 * if the turn resolved to anything else, the turn is REFUSED before a token reaches a provider.
 *
 * It is opt-in and an exact match: string equality against the lane the turn ACTUALLY resolved to,
 * checked AFTER the deployment floor and the chat's lock, so it catches all three ways a lane can differ
 * from what the caller accepted: the deployment floor, the chat's lock, and the default lane a turn gets
 * when it sends no `driver` at all. No ranking and no "close enough": a caller that declares a lane gets
 * that lane or gets nothing. Being told the turn moved to another lane is not the same as never running there.
 *
 * @returns {{verdict: 'unset'|'ok'|'refused', reason?: string}}
 */
export function resolveRequiredLane({ requireLane, driver, floor, locked } = {}) {
  const want = String(requireLane ?? '').trim().toLowerCase();
  if (!want) return { verdict: 'unset' }; // absent ⇒ every other branch is unchanged (the desktop app)
  const got = String(driver ?? '').trim().toLowerCase();
  if (want === got) return { verdict: 'ok' };
  return {
    verdict: 'refused',
    reason: `This caller requires the "${want}" brain lane, but the turn resolved to "${got}" `
      + `(deployment floor "${floor}"${locked ? `, chat locked to "${locked}"` : ''}). `
      + 'Refusing the turn rather than running it on a lane the caller did not accept.',
  };
}

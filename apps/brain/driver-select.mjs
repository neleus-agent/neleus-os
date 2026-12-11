/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Per-turn brain-lane selection — the fail-closed predicate behind the app's harness↔sovereign toggle.
//
// Kept as its own tiny module (like brain/runtime-tool-map.mjs) because it is a SECURITY-relevant lane
// gate, not a convenience: a single request may ask to run one turn on a DIFFERENT lane than the process
// default (this is how the app switches a chat to the sovereign lane from an installed harness lane, without
// restarting the brain). The request field `body.driver` is renderer/attacker-controllable, so two
// invariants hold, in order:
//
//   1. RECOGNISED-ONLY. An unrecognised, blank, junk, or non-string `requested` value is IGNORED and the
//      `fallback` stands. `recognised` is passed in from the SAME registry the lanes use
//      (Object.keys(DEFAULT_DRIVING_MODEL)), so this module keeps no second copy of "which drivers exist".
//
//   2. NON-REDUCTION — `fallback` is a real FLOOR. A per-turn request may move to an EQUAL-or-MORE
//      sovereign lane, never a LESS sovereign one than the deployment's configured default. This closes a
//      one-field downgrade escape: without it, a sovereign-floored Client
//      deployment (NELEUS_BRAIN_DRIVER=neleus) could be flipped onto an installed harness lane by a request
//      naming the harness lane — a harness lane's branch of gateDrivingModel checks only its model pattern,
//      not the provider scope, so the constraint has to be enforced HERE, at the point the request controls the lane.
//      • A deployment whose floor is the harness lane (the least sovereign lane) can therefore switch freely both ways.
//      • A sovereign-floored deployment can only be moved UPWARD (to 'neleus'), never down to the harness lane.
//
// It does NOT decide model sovereignty. Whichever lane it returns, the caller still runs gateDrivingModel()
// on the resulting model, which holds the sovereign lane to the installation's provider scope. This module
// governs only which LANE a request may select relative to the floor; the model gate governs what runs on it.

import { HARNESS_LANE } from './extensions.mjs';

// Sovereignty ordering of the driving lanes — HIGHER is more sovereign. The 'neleus' lane drives the provider
// rows the installation configured, under its provider scope and the data-class gate, so it ranks above
// the lane an installed harness registers (HARNESS_LANE; none in a core-only install). Keep in sync with the lanes the gate in
// catalogue/connectors/llm knows (DRIVING_DRIVERS): every recognised lane needs a rank here, or the table
// drifts silently when a lane is added.
export const SOVEREIGNTY_RANK = { neleus: 2, ...(HARNESS_LANE ? { [HARNESS_LANE]: 1 } : {}) };
// The most sovereign lane this brain knows, DERIVED from the table above rather than spelled a second
// time — callers that must name "the sovereign lane" (the health endpoint; any client declaring a
// requireLane floor) then cannot drift from the ranking that actually decides. Adding a lane that
// outranks 'neleus' moves this automatically.
export const SOVEREIGN_LANE = Object.keys(SOVEREIGNTY_RANK)
  .reduce((a, b) => (SOVEREIGNTY_RANK[b] > SOVEREIGNTY_RANK[a] ? b : a));
// The ranks are ASYMMETRIC by design, both directions fail-safe:
//  • a REQUESTED lane that is unranked ranks LEAST sovereign (-Infinity) → it can never be selected over a
//    ranked floor;
//  • a FLOOR that is unranked ranks MOST sovereign (+Infinity) → a misconfigured/typo'd or drifted floor can
//    never be OVERRIDDEN downward. Such a box then fails VISIBLY at gateDrivingModel (DRIVER_UNKNOWN) rather
//    than silently accepting a request's downgrade — broken-loud beats escapable-quiet.
const rankRequested = (d) => (Object.prototype.hasOwnProperty.call(SOVEREIGNTY_RANK, d) ? SOVEREIGNTY_RANK[d] : -Infinity);
const rankFloor = (d) => (Object.prototype.hasOwnProperty.call(SOVEREIGNTY_RANK, d) ? SOVEREIGNTY_RANK[d] : Infinity);

export function gateRequestedDriver(requested, fallback, recognised) {
  const r = String(requested ?? '').trim().toLowerCase();
  // (1) recognised-only — anything else keeps the floor.
  if (!(recognised && typeof recognised.has === 'function' && recognised.has(r))) return fallback;
  // (2) non-reduction — a request may not select a lane below the floor's sovereignty.
  if (rankRequested(r) < rankFloor(fallback)) return fallback;
  return r;
}

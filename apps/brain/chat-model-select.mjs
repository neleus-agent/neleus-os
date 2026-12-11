/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The chat's driving-model decisions — pure, beside driver-select.mjs; driving-config.test.mjs drives the refusals.
//
// The picker is a REQUEST; the session event is the truth. A requested model is honored only when it
// is (a) explicitly in its lane's catalogue and (b) drivable by that lane's sovereignty gate — the
// caller composes with gateDrivingModel. Anything else falls back LOUDLY to the lane default (the
// quiet fallback is the label≠destination defect).
//
// SOVEREIGN LANE: the picker offers the model the lane drives ONLY (driving-config.mjs: the one the
// installation names, else the first it configured). Switching models within the lane per turn stays OFF: a
// per-session model other than the gateway's boot model has its tool bundle disposed mid-call by the
// runtime. The installation picks the lane's model where it configures the provider (Settings > Brain), and
// the brain restarts onto it.

import { extensionHarnessInfo } from './extensions.mjs';
import { sovereignLaneModel } from './driving-config.mjs';

/**
 * Per-lane driving catalogues — EXPLICIT, no wildcards. Order = display order for the picker. A lane an
 * installed harness brings comes with the models that harness declares; the sovereign lane offers the model
 * it drives, or nothing when the installation configured none. Read per call, because the brain reads its
 * .env after this module has loaded and Settings can change the configuration between brain starts.
 */
export function chatModelCatalogue() {
  const lane = sovereignLaneModel();
  return {
    ...Object.fromEntries(extensionHarnessInfo().filter((h) => h.lane).map((h) => [h.lane, [...h.models]])),
    neleus: lane ? [lane] : [],
  };
}

/**
 * Per-model context-window limits of the harness lanes (declared by the harness that brings the lane). Unknown
 * models fall back to `fallback` (the env constant), which keeps the meter honest for the models
 * we ship and unchanged for anything exotic. The sovereign lane never consults this — its gateway
 * reports the real limit per turn (usage_update u.size).
 */
export const MODEL_CTX_LIMITS = Object.assign({}, ...extensionHarnessInfo().map((h) => h.ctxLimits));
export function ctxLimitFor(model, fallback) {
  return MODEL_CTX_LIMITS[model] || fallback;
}

/**
 * Gate a per-turn model request for the chat's driving seat.
 * @param {{lane: string, requested?: string|null, laneDefault: string}} args
 * @returns {{ok: boolean, model: string, notice?: string}}
 *   ok:true  — `model` is the catalogued request (or the default when nothing was requested).
 *   ok:false — the request was refused; `model` is the lane default and `notice` says why, for the
 *              SSE lane. Refuse-or-floor is LOUD by contract: the caller must emit the notice.
 */
export function gateChatModel({ lane, requested, laneDefault } = {}) {
  const req = typeof requested === 'string' ? requested.trim() : '';
  if (!req) return { ok: true, model: laneDefault };
  const catalogue = chatModelCatalogue()[lane];
  if (!catalogue || !catalogue.includes(req)) {
    return {
      ok: false, model: laneDefault,
      notice: `Model "${req}" is not in the ${lane} lane's driving catalogue; this turn runs on ${laneDefault}.`,
    };
  }
  return { ok: true, model: req };
}

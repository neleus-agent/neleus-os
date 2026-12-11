/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Per-agent SOVEREIGN model tiers.
//
// A delegated ADVISORY sub-turn need not always run on the lane's main model. This maps each specialist to a
// tier, and each tier to a model the INSTALLATION configures; the caller (runSubagentTurn) then gates the
// resolved model through the SAME sovereignty gate (gateDrivingModel) and falls back LOUDLY to the lane
// model if it is ever refused — a mis-mapped or non-sovereign model must never silently drive a turn (the
// label≡destination invariant).
//
// No tier names a model of its own. A tier's model is NELEUS_SUBTURN_MODEL_<TIER> (`<provider>/<model>`,
// e.g. NELEUS_SUBTURN_MODEL_SMALL) when the installation sets one, and otherwise the model the lane drives,
// so an installation that configures one model gets every sub-turn on that model.
//
// Reliability note: a weaker model is a weaker tool-caller (malformed tool calls leaking as text get worse
// as the tier drops). So the correctness-critical roster — security, legal, compliance, independent review,
// architecture, strategy, reliability, QA, research — stays on `large`; only low-stakes generation may drop
// to `small`.
import fs from 'node:fs';
import { fromRepoRoot } from '../../packages/repo-root/index.mjs';

export const TIERS = Object.freeze(['large', 'small']);
// Default is LARGE = the lane model unless configured otherwise, so enabling tiers is a no-regression change.
export const DEFAULT_TIER = 'large';

/** The model a tier runs on: the installation's NELEUS_SUBTURN_MODEL_<TIER>, else the lane model, else ''. */
export function tierModel(tier, laneModel = '', env = process.env) {
  const t = TIERS.includes(tier) ? tier : DEFAULT_TIER;
  return env[`NELEUS_SUBTURN_MODEL_${t.toUpperCase()}`]?.trim() || laneModel || '';
}

// Agent (lowercase roster name — the synced frontmatter `name`) → tier. Unlisted ⇒ DEFAULT_TIER (large).
export const AGENT_TIER = {
  // small — low-stakes generation / formatting where the lighter (proven) model is plenty. Conservative on
  // purpose: only agents whose advisory work is summarise/format, not hard analysis. Expand deliberately.
  // (empty: every seat on the roster runs large)
};

// The tier map is a LIVE reader. model-tier-map.json
// carries `needsModel` per agent — whether the agent needs a model AT ALL (an agent that needs
// none costs nothing; the cheapest cost control is a taxonomy discipline).
// Loaded lazily, cached; an unreadable map fails LOUD at first use, never silently: a governance
// file that quietly stops governing is an inert control.
let tierMapCache = null;
function tierMap() {
  if (!tierMapCache) {
    tierMapCache = JSON.parse(fs.readFileSync(fromRepoRoot('catalogue', 'agents', 'model-tier-map.json'), 'utf8'));
  }
  return tierMapCache;
}

/**
 * Does this agent need a model at all? Reads the governance map. Unmapped agents default to TRUE —
 * an unclassified agent must never be silently model-free (the guard makes unclassified agents red
 * anyway; this default just keeps the failure loud rather than compounding).
 */
export function agentNeedsModel(agentName, map = tierMap()) {
  const entry = map?.agents?.[String(agentName || '').toLowerCase()];
  return entry?.needsModel !== false;
}

/**
 * Resolve the model for an advisory sub-turn by agent name. The one impurity is deliberate and a REFUSAL, not
 * a gate: an agent whose map entry declares `needsModel: false` gets NO model — this throws BEFORE
 * gateDrivingModel ever sees it, and the sub-turn fails loudly. A `false` that merely downgraded the tier
 * would be a cost optimisation dressed as a control — it would still spend. Otherwise pure: an unknown/blank
 * agent takes the default tier, and the caller gates the result (falling back loudly).
 * @param {string} agentName
 * @param {object} [map] override for tests — the guard drives the refusal with a fixture map.
 * @param {string} [laneModel] the model the lane drives (a tier the installation did not configure runs on it).
 */
export function sovereignModelForAgent(agentName, map = tierMap(), laneModel = '') {
  if (!agentNeedsModel(agentName, map)) {
    throw new Error(
      `NEEDS_MODEL_REFUSED: agent "${agentName}" declares needsModel:false in model-tier-map.json — ` +
        `it must never be driven as a model sub-turn. Re-classify it (a reviewable governance act) if that is wrong.`,
    );
  }
  const tier = AGENT_TIER[String(agentName || '').toLowerCase()] || DEFAULT_TIER;
  return tierModel(tier, laneModel);
}

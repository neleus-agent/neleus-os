/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Vault-citation extraction + verification (pure, side-effect-free, testable
// without a brain, like session-store.mjs).
//
// THE DEFECT: the sovereign lane justified a refusal by citing a policy that says nothing of the
// kind. A model's citation is a CLAIM about the vault, and the vault is queryable — so the claim is
// mechanically checkable. This module finds governance-record citations in a reply and reports which
// do not resolve; the caller appends a visible ⚠ marker to the turn. ANNOTATE, never rewrite or
// block: the model's words stay its own, the marker makes the unverified claim evident (the
// tamper-evident-never-tamper-proof doctrine, and the same honesty-marker class as the
// grantFiltered flag).
//
// PRECISION OVER RECALL, deliberately. Only the governance-record layers a justification would cite
// (PLCY/FIND/PROJ/PRGM/AUDT/RPTG/PRTF) are checked — a looser pattern would flag external standards
// ("ISO-27001", "BS-7", "EN-301") as fake vault records, and a checker that smears true citations
// teaches everyone to ignore it. A citation the checker cannot verify (sidecar unreachable) is
// REPORTED as unknown and never flagged, for the same reason; the CI probe keeps the checker itself
// from going inert.

/** Governance-record layer codes a refusal/justification would cite. Deliberately NOT every domain. */
export const CITED_LAYERS = new Set(['PLCY', 'FIND', 'PROJ', 'PRGM', 'AUDT', 'RPTG', 'PRTF']);

// Tenant-prefixed, or a bare layer code with 1 to 7 digits (models abbreviate; the vault pads to 7).
const CITATION_RE = /\b(?:([A-Z0-9]{5})-)?(PLCY|FIND|PROJ|PRGM|AUDT|RPTG|PRTF)-(\d{1,7})\b/g;

/**
 * Extract normalized vault citations from a reply.
 * @param {string} text
 * @param {string} tenant  the tenant code bare citations resolve under (e.g. 'AB12C')
 * @returns {Array<{token: string, omnitrexId: string}>}  deduped by omnitrexId, first token wins
 */
export function extractCitations(text, tenant) {
  const out = new Map();
  for (const m of String(text || '').matchAll(CITATION_RE)) {
    const [token, tcode, layer, digits] = m;
    if (!CITED_LAYERS.has(layer)) continue;
    const omnitrexId = `${tcode || tenant}-${layer}-${digits.padStart(7, '0')}`;
    if (!out.has(omnitrexId)) out.set(omnitrexId, { token, omnitrexId });
  }
  return [...out.values()];
}

/**
 * Verify citations against the vault.
 * @param {string} text
 * @param {(omnitrexId: string) => Promise<'resolved'|'missing'|'unknown'>} lookup
 * @param {{tenant: string}} opts
 * @returns {Promise<{missing: string[], resolved: string[], unknown: string[]}>}  original tokens
 */
export async function checkCitations(text, lookup, { tenant }) {
  const cites = extractCitations(text, tenant);
  const missing = [];
  const resolved = [];
  const unknown = [];
  await Promise.all(cites.map(async (c) => {
    let state = 'unknown';
    try { state = await lookup(c.omnitrexId); } catch { state = 'unknown'; }
    (state === 'missing' ? missing : state === 'resolved' ? resolved : unknown).push(c.token);
  }));
  return { missing, resolved, unknown };
}

/** The marker line a turn carries when citations failed to resolve. One renderer, no drift. */
export function citationMarker(missing) {
  return `⚠ Citation check: ${missing.join(', ')} ${missing.length === 1 ? 'does' : 'do'} not resolve in the vault — treat the cited justification as unverified.`;
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Which statuses the bulk "Set status" menu may offer, kept pure so a guard can drive it without a DOM.
//
// A status belongs to a layer. The API refuses a bulk status write when the status is not in the
// vocabulary of every record's layer, so the menu offers exactly the statuses every selected record's
// layer has: the vocabulary of the one layer when the selection sits in one, the overlap when it spans
// several, and nothing when a selected record's layer or its vocabulary is not known here.

/**
 * @param {Array<string|null|undefined>} scopeKeys  the layer scope of each selected record
 * @param {Map<string, Array<{ value: string }>>} vocabByScope  the status vocabulary per layer scope
 * @returns {string[]} statuses valid for every selected record, in the first layer's order
 */
export function commonStatuses(scopeKeys, vocabByScope) {
  const scopes = [...new Set(scopeKeys.map((s) => s ?? null))];
  if (!scopes.length || scopes.includes(null)) return [];
  let common = null;
  for (const scope of scopes) {
    const vocab = vocabByScope.get(scope);
    if (!Array.isArray(vocab)) return [];
    const values = vocab.map((s) => s && s.value).filter((v) => typeof v === 'string' && v);
    common = common === null ? [...new Set(values)] : common.filter((v) => values.includes(v));
  }
  return common || [];
}

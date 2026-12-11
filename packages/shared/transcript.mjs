/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The transcript hygiene the composer applies to any text it is handed to insert. Core keeps this one
// helper; the voice add-on owns the rest of the dictation rules and re-exports this from here.

// ── transcript hygiene ──────────────────────────────────────────────────────────────────────────
// Flattened for every path (a superset is safer, and there is no case where an inserted line
// WANTS an embedded newline). Control characters are stripped:
// they cannot submit — nothing in a string can — but a transcript is untrusted text arriving from a
// model, and the composer should hold what a person could have typed.
// The class is built from escapes so no literal control byte ever sits in this source file.
const CONTROL_CHARS = new RegExp('[\\u0000-\\u001f\\u007f]+', 'g');
export function flattenTranscript(text) {
  if (typeof text !== 'string') return '';
  return text.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').trim();
}

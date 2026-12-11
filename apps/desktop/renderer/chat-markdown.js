/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// ── Markdown rendering for chat bubbles ──────────────────────────────────────────────────────────
// Kept out of app.js so the REAL functions are importable by a test.
// A transcribed copy in a test proves the logic but never its reachability — the inert-control trap.
//
// The RAW markdown is CANONICAL and lives on `bubble._raw`; the DOM is a DERIVED view of it.
// This matters because three call sites in app.js read a bubble's text as LOGIC, not for display:
//   sealBubble()    — "does this bubble hold real text?" (empty ⇒ drop the placeholder)
//   reconcileDone() — the streamed-vs-final reconcile, and the same emptiness test
//   decorateBubble() — hands the text to an installed extension, which may rewrite the shown text
// Once a bubble holds rendered HTML, `textContent` is the STRIPPED prose (no `**`, no fences), so
// those tests would silently change meaning. They all go through bubbleText() ⇒ _raw instead, which
// also preserves the invariant that a live turn and a reopened one produce identical text:
// the invariant holds on _raw (the concatenated deltas).
import { mdToHtml } from './vendor/odysseus-markdown/markdown.js'; // vendored MIT — see its SOURCES.md
import { SANITIZE_OPTS, policyPurify } from './sanitize-policy.js';

// The sanitizer is resolved at CALL time (not import time) because index.html loads DOMPurify as a
// classic script; `purify` is injectable so a test can drive the fail-closed and throwing paths.
const defaultPurify = () => (typeof window !== 'undefined' ? window.DOMPurify : null);

/**
 * Render `raw` markdown into `bubble`, keeping `raw` canonical on `bubble._raw`.
 * FAILS CLOSED: with no sanitizer available we render PLAIN TEXT, never unsanitized HTML.
 */
export function renderBubble(bubble, raw, purify = defaultPurify()) {
  if (!bubble) return bubble;
  bubble._raw = raw || '';
  if (!bubble._raw || !purify) { bubble.classList.remove('md'); bubble.textContent = bubble._raw; return bubble; }
  // BOTH the render and the sanitize sit inside the try: this runs per streamed delta, so a throw
  // escaping here would abort the turn's event handler mid-stream, not merely mis-paint one bubble.
  try {
    bubble.innerHTML = policyPurify(purify).sanitize(mdToHtml(bubble._raw), SANITIZE_OPTS);
    bubble.classList.add('md'); // .md drops the plain-text `white-space: pre-wrap` — blocks own their spacing
  } catch {
    bubble.classList.remove('md'); bubble.textContent = bubble._raw; // degrade to text; never eat the reply
  }
  return bubble;
}

/** Append a streamed delta, re-rendering the accumulated raw so partial markdown resolves as it streams. */
export const appendBubble = (bubble, chunk, purify = defaultPurify()) =>
  renderBubble(bubble, (bubble && bubble._raw || '') + (chunk || ''), purify);

/**
 * The canonical text of a bubble: `_raw` when markdown-rendered, `textContent` for plain bubbles
 * (e.g. the media-result label) that never went through renderBubble.
 */
export const bubbleText = (bubble) => (bubble && bubble._raw != null) ? bubble._raw : (bubble && bubble.textContent) || '';

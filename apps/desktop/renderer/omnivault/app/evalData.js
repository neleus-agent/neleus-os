/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Whether there is evaluation data to show, kept pure so a guard can drive it without a DOM.
//
// Evaluation runs are recorded by an evaluation harness. An installation that has none records no run,
// and a column or section that can only ever say "not evaluated" reads as a verdict nobody can change.
// So the Agents screen shows its evaluation column, and an agent's page its runs section, only when the
// data holds at least one run. The data decides; nothing here asks what kind of installation this is.

/** One agent's derived status says a run exists ('unevaluated' is exactly "no run"). */
export const hasEvalRun = (s) => !!s?.status && s.status !== 'unevaluated';

/** At least one agent of the roster has an evaluation run. */
export const anyEvalData = (agents) => Array.isArray(agents) && agents.some((a) => hasEvalRun(a?.evalStatus));

const SECTION_MARKS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨'];
/** The mark of section `n` (1 to 9) of an agent's page. Without the runs section (the fifth) the later
 *  sections move up one, so the page never shows a gap in its numbering. */
export const sectionMark = (n, showRuns) => SECTION_MARKS[(showRuns || n < 5 ? n : n - 1) - 1];

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * One search bar, several modes.
 *
 * A single search bar with a small dropdown beside it selecting *full hits · family lineage · cross-domain
 * horizontal*, plus any mode an installed extension brings (registerSearchMode in extensions.js). Each mode
 * renders its own explainer.
 *
 * WHY IT IS ITS OWN MODULE. DomainsView.jsx is already very large, so everything mode-specific lives here
 * and DomainsView gains a handful of lines rather than a section.
 *
 * ── THE THREE RULES THIS FILE EXISTS TO HOLD ────────────────────────────────────────────────────
 *
 * 1. A MODE NEVER SILENTLY DEGRADES. The server refuses an unbuilt mode with 501
 *    MODE_NOT_IMPLEMENTED rather than serving flat hits, because flat hits READ as that mode's hits.
 *    The UI must honour that refusal, not swallow it: a refusal is rendered verbatim. A mode an extension
 *    brings is offered only where that extension is installed.
 *
 * 2. IN AN ANCHORED MODE THE TYPED TEXT RESOLVES AN ANCHOR, IT DOES NOT FILTER. `engineering` names
 *    the node to traverse FROM. When several nodes match, the operator PICKS — the UI must never
 *    choose for them, because the choice changes every result. That is why AnchorPicker refuses to
 *    auto-select even when the match looks unambiguous.
 *
 * 3. A HIT IS SHOWN FOR WHAT IT IS. An extension's mode renders its own explainer, so a similarity hit
 *    is never dressed as a direct match or an established relationship.
 */
import React, { useState, useEffect } from 'react';
import { extraSearchModes } from './extensions.js';

/**
 * The dropdown's vocabulary. `anchored` MIRRORS services/search/contract.ts MODE_SURFACE and is the
 * only thing this file assumes about the server — never `implemented`, which is deliberately absent:
 * asking and being refused is how the UI learns what is built, and a client-side copy of that flag
 * would be a second source of truth that goes stale the day the server builds another mode.
 */
export const SEARCH_MODES = [
  { id: 'direct', label: 'Full hits', anchored: false, hint: 'Search every field of every record you may read' },
  { id: 'lineage', label: 'Family lineage', anchored: true, hint: 'Ancestors and descendants of one record' },
  { id: 'cross-domain', label: 'Cross-domain', anchored: true, hint: 'What one record is linked to, across domains' },
];

/** The core's modes, then the ones installed extensions bring. */
export const allSearchModes = () => [...SEARCH_MODES, ...extraSearchModes()];
export const modeSpec = (id) => allSearchModes().find((m) => m.id === id) || SEARCH_MODES[0];

// ─────────────────────────────────────────────────────────────────────────────
// The mode picker
// ─────────────────────────────────────────────────────────────────────────────

export function ModePicker({ mode, onChange }) {
  return (
    <select className="ov-modepick" value={mode} onChange={(e) => onChange(e.target.value)}
            title={modeSpec(mode).hint} aria-label="Search mode">
      {allSearchModes().map((m) => <option key={m.id} value={m.id} title={m.hint}>{m.label}</option>)}
    </select>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// The anchor picker (rule 2)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Resolves the typed text to CANDIDATE anchors and makes the operator choose one.
 *
 * It deliberately does NOT auto-select a sole match. "Only one result" is a property of the current
 * index, not of the operator's intent, and a UI that silently anchors on it teaches them to trust an
 * anchor they never read — then changes its mind the day a second record matches. One extra click,
 * and the traversal's starting point is always something a human affirmed.
 */
export function AnchorPicker({ client, text, anchor, onPick, onClear, domainScope }) {
  const [cands, setCands] = useState(null);   // null = not searched yet
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [unranked, setUnranked] = useState(null); // the server's relevanceUnavailable reason, when it applies

  const term = (text || '').trim();
  useEffect(() => {
    if (anchor || term.length < 2) { setCands(null); setErr(null); setUnranked(null); return; }
    let live = true;
    setBusy(true); setErr(null);
    // RELEVANCE-ORDERED, and that is the whole difference between a usable picker and a lottery.
    // Name order is right for a table the operator is scanning; it is wrong for "which record did you
    // mean?". Measured on the live vault: `Technology` name-ordered returns eight ASSTs whose names
    // contain nothing of the sort (they match on description/notes), and the Technology DEPARTMENT is
    // not in the first eight at all — so the anchor the operator wanted was unreachable through the
    // picker. Relevance-ordered it is first. This is the server's relevance ranking doing the job it was
    // built for.
    client.nodes({ search: term, limit: 8, sortBy: 'relevance', domainCodes: domainScope || undefined })
      .then((r) => {
        if (!live) return;
        setCands(r.nodes || []);
        // The server REFUSES to fake a ranking it could not compute (term too short, candidate set over the
        // ceiling) and says why. Passing that through matters here more than anywhere: an operator
        // choosing an anchor from a list they believe is best-match-first, when it is really
        // alphabetical, picks the wrong starting node and every result downstream is wrong with it.
        setUnranked(r.relevanceUnavailable || null);
      })
      .catch((e) => { if (live) setErr(e?.message || String(e)); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [term, anchor, client, domainScope ? domainScope.join(',') : '']);

  if (anchor) {
    return (
      <span className="ov-anchorchip" title={`Traversing from ${anchor.name || anchor.omnitrexId}`}>
        <span className="ov-anchorchip-ico">⚓</span>
        <span className="ov-anchorchip-name">{anchor.name || anchor.omnitrexId}</span>
        <button className="ov-anchorchip-x" onClick={onClear} title="Pick a different anchor">×</button>
      </span>
    );
  }
  if (term.length < 2) {
    return <span className="ov-anchorhint">Type to find the record to traverse from…</span>;
  }
  if (err) return <span className="ov-anchorhint ov-anchorhint-err">Couldn’t resolve an anchor: {err}</span>;
  // `busy` is set INSIDE the effect, so it is still false on the first render after the term changes
  // while `cands` is already null — checking only `busy` here would read `cands.length` off null and blank
  // the whole island. Gate on the DATA, not on the flag that is supposed to accompany it.
  if (busy || !cands) return <span className="ov-anchorhint">Finding anchors…</span>;
  if (!cands.length) {
    return <span className="ov-anchorhint">No record matches “{term}”. Nothing to traverse from.</span>;
  }
  return (
    <div className="ov-anchorlist" role="listbox" aria-label="Choose an anchor record">
      <div className="ov-anchorlist-head">
        {cands.length} match{cands.length === 1 ? '' : 'es'}: pick the one to traverse from
        {unranked && (
          <span className="ov-anchorlist-unranked" title={`Relevance ordering unavailable: ${unranked}`}>
            {' '}· not ranked by relevance
          </span>
        )}
      </div>
      {cands.map((n) => (
        <button key={n.id} className="ov-anchorcand" role="option" onClick={() => onPick(n)}
                title={n.description || n.name}>
          <span className="ov-anchorcand-name">{n.name || <em>(unnamed)</em>}</span>
          <span className="ov-anchorcand-meta">{n.domainCode} · {n.omnitrexId || n.id.slice(0, 8)}</span>
        </button>
      ))}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// The per-mode explainer (the "why did this match?" column)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * "Why did this match?" is a compliance question in this product, and for the graph modes the answer
 * IS the audit justification — so it is rendered as data, never summarised into a single number.
 *
 * Lineage shows DIRECTION AND DEPTH SEPARATELY (`↑3`, `↓2`). Collapsing them to "3" would make an
 * ancestor and a descendant three hops away indistinguishable, and they are opposite claims about the
 * estate. Cross-domain shows the traversed CHAIN, typed link by typed link, because "two hops away"
 * is not a justification anyone can check and `GOVERNS → RAISED_BY` is.
 */
export function MatchExplainer({ match }) {
  if (!match) return <span className="ov-muted">—</span>;

  if (match.mode === 'lineage') {
    const up = match.direction === 'up';
    return (
      <span className={'ov-why ov-why-lineage ' + (up ? 'up' : 'down')}
            title={up ? `${match.depth} level(s) ABOVE the anchor (an ancestor)`
                      : `${match.depth} level(s) BELOW the anchor (a descendant)`}>
        {up ? '↑' : '↓'}{match.depth}
      </span>
    );
  }

  if (match.mode === 'cross-domain') {
    const path = match.path || [];
    return (
      <span className="ov-why ov-why-link"
            title={`${match.hops} hop(s): ${path.map((s) => s.linkType).join(' → ') || 'direct'}`}>
        <span className="ov-why-hops">{match.hops}⇢</span>
        <span className="ov-why-chain">
          {path.map((s, i) => (
            <React.Fragment key={s.linkId || i}>
              {i > 0 && <span className="ov-why-arrow">→</span>}
              <span className="ov-why-linktype">{s.linkType}</span>
            </React.Fragment>
          ))}
        </span>
      </span>
    );
  }

  // A mode an installed extension brings renders its own explainer.
  const ext = extraSearchModes().find((m) => m.id === match.mode);
  if (ext?.Explainer) return <ext.Explainer match={match} />;

  // direct — the flat route's explainer names the field that actually contained the term.
  if (match.field) {
    return <span className="ov-why ov-why-direct" title={`Matched on ${match.field}`}>{match.field}</span>;
  }
  return <span className="ov-muted">—</span>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Refusal rendering (rule 1)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A refused mode is a RESULT, not an error banner to be dismissed. The server's own code and sentence
 * are shown, because they say something true and specific ("not available here") that a generic
 * failure message would flatten into "something went wrong" — and the difference is whether the
 * operator waits for a feature or files a bug.
 */
export function ModeRefusal({ mode, error }) {
  const spec = modeSpec(mode);
  const code = error?.code;
  const detail = error?.detail || error?.message || String(error || 'refused');
  const notBuilt = code === 'MODE_NOT_IMPLEMENTED';
  return (
    <div className={'ov-moderefusal' + (notBuilt ? ' notbuilt' : '')} role="status">
      <div className="ov-moderefusal-head">
        <span className="ov-moderefusal-ico">{notBuilt ? '◷' : '◆'}</span>
        {notBuilt ? `“${spec.label}” is not available here` : `“${spec.label}” was refused`}
        {code && <code className="ov-moderefusal-code">{code}</code>}
      </div>
      <div className="ov-moderefusal-body">{detail}</div>
      {notBuilt && (
        <div className="ov-moderefusal-foot">
          It refuses rather than falling back to a full-hits search, because flat results would read as
          {' '}{spec.label.toLowerCase()} results.
        </div>
      )}
    </div>
  );
}


/**
 * The prompt shown when an anchored mode has no anchor yet. Not an error: the mode is built and
 * working, it simply has not been told where to start.
 */
export function AnchorNeeded({ mode }) {
  const spec = modeSpec(mode);
  return (
    <div className="ov-empty">
      “{spec.label}” traverses from one record.
      <div className="ov-empty-hint">
        Type in the search bar to find that record, then pick it. The text chooses the starting point,
        it does not filter the results.
      </div>
    </div>
  );
}

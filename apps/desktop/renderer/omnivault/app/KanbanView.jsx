/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Kanban — a status board over ANY domain/layer pair. Columns come from the
 * layer's StatusConfig (data-driven, not hardcoded); cards are that layer's nodes grouped by
 * statusValue. Drag a card to another column → PATCH /api/nodes/:id { statusValue }, routed through
 * the two-lock write gate + validated against the layer's status vocabulary.
 *
 * GENERAL OVER DOMAIN AND LAYER. The board names no domain in its logic: the fetch, the card filter
 * and the parent-label lookup all run off two props. A second board is a second caller, not a second
 * copy; a second copy would be a second drag
 * handler, a second refusal path and a second bug. The
 * parent-label map is "every node in this domain that is not on the card layer". The default props
 * (PRTF/PROJ) give the portfolio board.
 *
 * TWO THINGS THAT FOLLOW FROM SERVING ANY LAYER:
 *
 * 1. THE COLUMNS DO NOT NEED A CARD TO EXIST. Were scopeKey read off the first node alone,
 *    a layer with zero nodes would render "no statuses
 *    configured" — a statement about the VOCABULARY that is actually a statement about the DATA:
 *    a layer with a real status vocabulary and no records yet would be
 *    told its status model does not exist. The scopeKey is the layer's
 *    own GroupLayerConfig id, with the first-node read kept as the fallback.
 *
 * 2. A REFUSED DROP IS READ OUT LOUD. A drop onto a gated status is refused server-side unless
 *    the act is human-direct and, where a status gate is installed, its derived checks pass.
 *    Snapping the card back and putting the bare message in an alert() would, for a gate refusal,
 *    throw away the only part that matters — WHICH derived checks failed. The card still snaps back
 *    (the write did not happen, so the board must not pretend otherwise) and the refusal surfaces
 *    as a dismissible toast carrying the server's `code`, its explanation and the failing check
 *    names verbatim. Nothing is re-derived here: a client-side guess at the checks would be a
 *    second source of truth.
 */
import React, { useMemo, useState } from 'react';
import { useAsync } from './hooks.js';
import { emit, extraStatusHue } from './extensions.js';

// Column accent by canonical status value (the seeded vocabularies carry no colorKey). An installed
// extension may add hues for its own statuses (registerStatusHue); a core value keeps its hue.
const HUE = {
  BACKLOG: 'var(--dorm)', PROPOSED: 'var(--dorm)', TODO: 'var(--work)', PLANNED: 'var(--work)',
  IN_PROGRESS: 'var(--warn)', ACTIVE: 'var(--warn)', IN_REVIEW: 'var(--info)',
  ON_HOLD: 'var(--danger)', BLOCKED: 'var(--danger)', DONE: 'var(--ok)', COMPLETED: 'var(--ok)', CANCELLED: 'var(--dorm)',
  DRAFT: 'var(--dorm)', PUBLISHED: 'var(--info)', ARCHIVED: 'var(--dorm)', INACTIVE: 'var(--dorm)',
};
const hueOf = (v) => HUE[v] || extraStatusHue(v) || 'var(--dorm)';

// The list endpoint answers at most 100 records a page, so the board reads page after page. The
// cap bounds the requests one board may make; a domain past it says so instead of looking complete.
const BOARD_CAP = 1000;

async function boardNodes(client, domainCode) {
  const nodes = [];
  for (let page = 1; ; page++) {
    const r = await client.nodes({ domainCode, page, pageSize: 100, includeExtension: true });
    nodes.push(...r.nodes);
    if (!r.pagination?.hasNextPage || !r.nodes.length) return { nodes, capped: false };
    if (nodes.length >= BOARD_CAP) return { nodes, capped: true };
  }
}

/**
 * @param {object}   p.client         the OmniVault data client
 * @param {string}   [p.domainCode]   the domain to board (default PRTF)
 * @param {string}   [p.layerCode]    the layer whose nodes are the cards (default PROJ)
 * @param {Function} [p.cardRenderer] (node, defaultBody) => ReactNode — decorate or replace a card's
 *                                    BODY. The drag wrapper, the column and the drop are not the
 *                                    renderer's business, so it never sees them.
 */
export function KanbanView({ client, domainCode = 'PRTF', layerCode = 'PROJ', cardRenderer }) {
  const { data, error, loading } = useAsync(async () => {
    const [{ nodes, capped }, layers] = await Promise.all([
      boardNodes(client, domainCode),
      client.groupLayers(domainCode).catch(() => []),
    ]);
    const cards = nodes.filter((n) => n.layerCode === layerCode);
    // The layer's own config id IS the status scopeKey; the first
    // card's id is the fallback for a domain whose ladder endpoint answers nothing.
    const scopeKey = (layers || []).find((l) => l.code === layerCode)?.id || cards[0]?.groupLayerConfigId;
    const configs = scopeKey ? await client.statusConfigs(scopeKey) : [];
    // Parent labels: every node in the domain that is NOT a card. For PRTF that is the PRGM rows;
    // any other domain's parent layer works the same way. Same lookup, no extra query.
    const parents = Object.fromEntries(nodes.filter((n) => n.layerCode !== layerCode).map((n) => [n.id, n.name]));
    return { cards, configs, parents, shown: capped ? nodes.length : null };
  }, [domainCode, layerCode]);

  const [over, setOver] = useState({});   // optimistic statusValue by node id
  const [dragId, setDragId] = useState(null);
  const [dropCol, setDropCol] = useState(null);
  const [refusal, setRefusal] = useState(null); // the last server refusal, held until dismissed

  const cards = useMemo(
    () => (data?.cards || []).map((n) => (n.id in over ? { ...n, statusValue: over[n.id] } : n)),
    [data, over]
  );

  if (loading) return <div className="ov-loading">Loading the board…</div>;
  if (error) return <div className="ov-error">Couldn’t load the board: {error}</div>;

  // Columns: the layer's configured statuses (ordered), plus any live status not in the config.
  const configured = (data.configs || []).slice().sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
  const known = new Set(configured.map((c) => c.value));
  const extra = [...new Set(cards.map((p) => p.statusValue).filter((v) => v && !known.has(v)))];
  const columns = [
    ...configured.map((c) => ({ value: c.value, label: c.label || c.value, gated: !!c.requiresClosureAct })),
    ...extra.map((v) => ({ value: v, label: v, gated: false })),
  ];
  if (!columns.length) return <div className="ov-empty">No {layerCode} statuses configured for {domainCode}.</div>;

  const move = async (node, statusValue) => {
    if (!node || node.statusValue === statusValue) return;
    const prev = node.statusValue;
    setOver((o) => ({ ...o, [node.id]: statusValue }));
    setRefusal(null);
    try {
      await client.setNodeStatus(node.id, statusValue);
      emit('node-status-changed', node.id); // anything derived from the old status is now stale
    } catch (err) {
      // The write did not happen, so the card goes back. What the operator gets INSTEAD of a silent
      // snap-back is the server's own refusal: code, explanation and, for a status gate, the failing checks.
      setOver((o) => ({ ...o, [node.id]: prev }));
      setRefusal({
        name: node.name || node.omnitrexId || 'record',
        target: statusValue,
        code: err?.code || null,
        message: err?.detail || err?.message || String(err),
        failing: Array.isArray(err?.failing) ? err.failing : [],
      });
    }
  };

  return (
    <div className="ov-kanban-wrap">
      {refusal && <RefusalToast refusal={refusal} onClose={() => setRefusal(null)} />}
      {data.shown && <div className="muted" style={{ fontSize: 12 }}>Showing the first {data.shown} records of {domainCode}. Records past that are not on this board.</div>}
      <div className="ov-kanban">
        {columns.map((col) => {
          const inCol = cards.filter((p) => p.statusValue === col.value);
          return (
            <div
              key={col.value}
              className={'ov-kcol' + (dropCol === col.value ? ' dragover' : '') + (col.gated ? ' gated' : '')}
              onDragOver={(e) => { e.preventDefault(); if (dropCol !== col.value) setDropCol(col.value); }}
              onDragLeave={() => setDropCol((c) => (c === col.value ? null : c))}
              onDrop={(e) => { e.preventDefault(); setDropCol(null); const n = cards.find((p) => p.id === dragId); move(n, col.value); setDragId(null); }}
            >
              <div className="ov-kcol-head" style={{ borderTopColor: hueOf(col.value) }}>
                <span className="ov-kdot" style={{ background: hueOf(col.value) }} />
                <span className="ov-kcol-name">{col.label}</span>
                {/* A two-lock column says so BEFORE you drag into it. The refusal is still the
                    server's; this only stops it being a surprise. */}
                {col.gated && <span className="ov-klock" title="Human decision: this status requires a closure act, and any status gate on it must pass">◆</span>}
                <span className="ov-count">{inCol.length}</span>
              </div>
              <div className="ov-kcol-body">
                {inCol.map((n) => {
                  const body = (
                    <>
                      <div className="ov-kcard-name">{n.name}</div>
                      {data.parents[n.parentId] && <div className="ov-kcard-prog">{data.parents[n.parentId]}</div>}
                      <Progress node={n} />
                      <div className="ov-kcard-foot">
                        <span className="ov-mono">{n.omnitrexId || ''}</span>
                        {n.nodeProjectInfo?.isBlocked && <span className="ov-kblocked" title={n.nodeProjectInfo?.blockedReason || 'Blocked'}>⚠ blocked</span>}
                      </div>
                    </>
                  );
                  return (
                    <div
                      key={n.id}
                      data-node-id={n.id}
                      className={'ov-kcard' + (dragId === n.id ? ' dragging' : '')}
                      draggable
                      onDragStart={() => setDragId(n.id)}
                      onDragEnd={() => { setDragId(null); setDropCol(null); }}
                      title={n.description || n.name}
                    >
                      {cardRenderer ? cardRenderer(n, body) : body}
                    </div>
                  );
                })}
                {!inCol.length && <div className="ov-kempty">—</div>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The refusal, in the operator's language and the server's words.
 *
 * A status-gate refusal carries `failing` — the derived checks that are not met — and that list IS
 * the value of the refusal, so any refusal that carries one renders as a gate with its checks as pips.
 * STATUS_REQUIRES_CLOSURE_ACT carries none, because the graph is fine and the problem is who asked.
 * Both come from the server; this component chooses no wording of its own beyond the heading.
 */
function RefusalToast({ refusal, onClose }) {
  const gate = refusal.failing.length > 0;
  return (
    <div className={'ov-ktoast' + (gate ? ' gate' : '')} role="alert">
      <div className="ov-ktoast-head">
        <span className="ov-ktoast-mark">◆</span>
        <span>
          Refused: <strong>{refusal.name}</strong> → {refusal.target}
          {refusal.code && <span className="ov-mono ov-ktoast-code">{refusal.code}</span>}
        </span>
        <button className="ov-ktoast-x" onClick={onClose} aria-label="Dismiss">×</button>
      </div>
      <div className="ov-ktoast-msg">{refusal.message}</div>
      {refusal.failing.length > 0 && (
        <div className="ov-ktoast-pips">
          {refusal.failing.map((f) => <span className="ov-pip" key={f}>{f}</span>)}
        </div>
      )}
    </div>
  );
}

function Progress({ node }) {
  const pct = Math.max(0, Math.min(100, node.nodeProjectInfo?.completionPercentage ?? 0));
  if (!pct) return null;
  return (
    <div className="ov-kprog" title={pct + '% complete'}>
      <div className="ov-kprog-fill" style={{ width: pct + '%' }} />
    </div>
  );
}

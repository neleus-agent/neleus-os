/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The per-domain layer-settings gear drawer.
 * Lists the domain's FULL layer ladder (enabled + disabled) with an isEnabled toggle per layer,
 * PATCH /api/group-domains/:code/layers/:id/toggle.
 *
 * Guards (client-side — the server route enforces neither):
 *   • base/leaf-layer lock — the terminal layer (max level in the ladder, the
 *     mandatory layer) can never be disabled;
 *   • node-count guard — a populated layer (stats.nodeCount > 0) cannot be disabled; while the
 *     count is unknown (stats loading/failed) disabling stays BLOCKED (fail-closed, never guess).
 * Re-enabling a disabled layer is always allowed.
 */
import React, { useEffect, useState } from 'react';
import { useAsync } from './hooks.js';

export function LayerSettingsDrawer({ client, domain, layers, loading, error, onClose, onChanged }) {
  const [shown, setShown] = useState(false);          // slide-in transition (NodePanel idiom)
  const [busyId, setBusyId] = useState(null);         // layer id with a toggle in flight
  const [err, setErr] = useState(null);
  useEffect(() => { const t = requestAnimationFrame(() => setShown(true)); return () => cancelAnimationFrame(t); }, []);
  // The parent refetch landing — fresh ladder OR a refetch error — releases the in-flight row
  // (an error-only outcome would otherwise wedge the drawer busy forever; the error renders below).
  useEffect(() => { setBusyId(null); }, [layers, error]);

  const ladder = (layers || []).slice().sort((a, b) => (a.level || 0) - (b.level || 0));
  const maxLevel = ladder.length ? Math.max(...ladder.map((l) => l.level || 0)) : null;
  const enabledCount = ladder.filter((l) => l.isEnabled).length;

  // Node counts per layer for the guard — one stats call per ladder row (ladders are ≤6 rows).
  // A failed stats read yields null = "unknown" → that layer's disable stays blocked.
  const idsKey = ladder.map((l) => l.id).join(',');
  const counts = useAsync(async () => {
    const entries = await Promise.all(ladder.map(async (l) => {
      try {
        const s = await client.layerStats(domain.code, l.id);
        const n = s?.stats?.nodeCount;
        return [l.id, typeof n === 'number' ? n : null];
      } catch { return [l.id, null]; }
    }));
    return Object.fromEntries(entries);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [domain.code, idsKey]);

  const toggle = async (l, next) => {
    if (busyId) return;
    setErr(null);
    setBusyId(l.id);
    try {
      if (!next) {
        // Re-verify the guards AT WRITE TIME — the render-time verdict rests on stats fetched
        // once per mount, so a stale zero-count could reach this path. The server enforces
        // nothing here: this client guard IS the guard, so it re-pulls before the write and
        // stays fail-closed when the count can't be read.
        if (maxLevel != null && (l.level || 0) === maxLevel) {
          throw new Error('The base (terminal) layer cannot be disabled.');
        }
        const s = await client.layerStats(domain.code, l.id).catch(() => null);
        const n = s?.stats?.nodeCount;
        if (typeof n !== 'number') throw new Error('Record count unavailable: disable refused (fail-closed).');
        if (n > 0) throw new Error(`${n} record${n === 1 ? '' : 's'} now in this layer: disable refused.`);
      }
      await client.toggleLayer(domain.code, l.id, next);
      onChanged && onChanged(); // parent refetches the ladder → the IA row + this drawer update
    } catch (e) {
      setBusyId(null);
      setErr(e?.message || String(e));
    }
  };

  return (
    <div className="ov-panel-overlay" role="dialog" aria-label={`${domain.name} layer settings`}>
      <div className={'ov-panel-backdrop' + (shown ? ' in' : '')} onClick={onClose} />
      <div className={'ov-panel ov-panel-narrow' + (shown ? ' in' : '')}>
        <div className="ov-panel-head">
          <span className="ov-panel-bar" />
          <div className="ov-panel-titles">
            <div className="ov-panel-title">⚙ {domain.name} layer settings</div>
            <div className="ov-panel-sub"><span className="muted" style={{ fontSize: 12 }}>
              {enabledCount} of {ladder.length} layer{ladder.length === 1 ? '' : 's'} active
            </span></div>
          </div>
          <div className="ov-panel-actions">
            <button className="ov-panel-x" onClick={onClose} title="Close" aria-label="Close layer settings">×</button>
          </div>
        </div>
        <div className="ov-gov-note">
          Group-wide configuration write: PATCH /api/group-domains/{domain.code}/layers/…/toggle.
          The base (terminal) layer is locked and a populated layer cannot be disabled.
        </div>
        {err && <div className="ov-panel-err">Couldn’t toggle the layer: {err}</div>}
        {error && <div className="ov-panel-err">Couldn’t refresh the ladder: {error}</div>}
        <div className="ov-panel-body">
          {loading && !ladder.length ? (
            <div className="ov-panel-loading">Loading layers…</div>
          ) : !ladder.length ? (
            <div className="ov-empty">No layer configuration for {domain.code} yet.</div>
          ) : (
            <ul className="ov-lay-list">
              {ladder.map((l) => {
                const count = counts.data ? counts.data[l.id] : undefined; // undefined = still loading
                const isLeaf = maxLevel != null && (l.level || 0) === maxLevel;
                const countKnown = typeof count === 'number';
                // Guard verdicts — only DISABLING is guarded; enabling is always allowed.
                const lockLeaf = l.isEnabled && isLeaf;
                const lockCount = l.isEnabled && !isLeaf && (!countKnown || count > 0);
                const locked = lockLeaf || lockCount;
                const hint = lockLeaf ? 'Base layer: always enabled (terminal layer of the ladder)'
                  : lockCount ? (countKnown
                      ? `${count} record${count === 1 ? '' : 's'} in this layer: disable blocked (move or archive them first)`
                      : (counts.loading ? 'Checking record count…' : 'Record count unavailable: disable blocked'))
                  : !l.isEnabled ? 'Disabled: hidden from the layer row and landing'
                  : (countKnown ? `${count} record${count === 1 ? '' : 's'}` : '');
                return (
                  <li key={l.id} className={'ov-lay-row' + (l.isEnabled ? '' : ' off')} data-layer={l.code}>
                    <span className="ov-lay-lvl">L{l.level}</span>
                    <span className="ov-lay-name">
                      <span className="ov-lay-title">{l.singularLabel || l.code}
                        {' '}<span className="ov-mono" style={{ fontSize: 10.5 }}>{l.code}</span></span>
                      {hint && <span className="ov-lay-sub">{lockLeaf ? '🔒 ' : ''}{hint}</span>}
                    </span>
                    <label className={'ov-switch' + (l.isEnabled ? ' on' : '')}
                           title={locked ? hint : (l.isEnabled ? 'Active: click to disable' : 'Disabled: click to enable')}>
                      <input type="checkbox" checked={!!l.isEnabled}
                             disabled={locked || busyId === l.id || (l.isEnabled && counts.loading)}
                             onChange={(e) => toggle(l, e.target.checked)} />
                      <span className="ov-knob" />
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

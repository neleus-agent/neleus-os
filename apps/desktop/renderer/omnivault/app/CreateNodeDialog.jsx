/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * CreateNodeDialog — governed node creation from the List view
 * (domain → layer → fields), in the `ov-dialog` idiom.
 *
 * The wire contract (POST /api/nodes, verified against nodes/crud.ts + node/crud.ts) demands more
 * than the obvious name/domain/layer:
 *   • parentId    — REQUIRED for any non-root layer (root = the lowest ENABLED level in the domain).
 *   • sourceId    — REQUIRED when the domain's goldenSource is EXTERNAL (the default); OMNITREX
 *                   domains auto-generate it, so the field hides.
 *   • orgUnitNodeId — REQUIRED for every non-ORG node (the org unit that owns the record).
 *   • statusValue — validated against the layer's StatusConfig; empty = the server default.
 * The dialog therefore shapes itself off the same vocabularies the server validates against
 * (group layers, group-domain config, status configs) instead of hard-coding any of them.
 */
import React, { useState, useEffect, useMemo } from 'react';
import { useAsync } from './hooks.js';

const personName = (p) => {
  if (!p) return null;
  const full = [p.firstName, p.lastName].filter(Boolean).join(' ').trim();
  return p.name || full || p.email || null;
};

export function CreateNodeDialog({ client, initialDomain, initialLayer, onClose, onCreated }) {
  const [domainCode, setDomainCode] = useState(initialDomain || '');
  const [layerCode, setLayerCode] = useState('');
  const [form, setForm] = useState({ name: '', sourceId: '', statusValue: '', description: '', parentId: '', headId: '', assigneeId: '', orgUnitNodeId: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);    // raw failure text
  const [refused, setRefused] = useState(null); // 403 refusal, worded in the governed voice (not raw)
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  // ── vocabularies (each keyed off the chosen domain, mirroring what the server validates) ──
  const domains = useAsync(() => client.domains(), []);
  const layerCfg = useAsync(
    async () => (domainCode ? { domain: domainCode, layers: await client.groupLayers(domainCode) } : { domain: '', layers: [] }),
    [domainCode]
  );
  const cfg = useAsync(() => (domainCode ? client.domainConfig(domainCode) : Promise.resolve(null)), [domainCode]);
  const principals = useAsync(() => client.principals(), []);
  // Picker lists cap at the first 100 (offset page 1) — a truncation hint renders when more exist.
  const orgUnits = useAsync(
    () => (domainCode && domainCode !== 'ORG' ? client.nodes({ domainCode: 'ORG', page: 1, pageSize: 100, sortBy: 'name' }) : Promise.resolve({ nodes: [] })),
    [domainCode]
  );

  const layersValid = !layerCfg.loading && layerCfg.data?.domain === domainCode;
  const enabledLayers = useMemo(
    () => (layersValid ? (layerCfg.data.layers || []) : []).filter((l) => l.isEnabled).sort((a, b) => (a.level || 0) - (b.level || 0)),
    [layersValid, layerCfg.data]
  );
  const selectedLayer = enabledLayers.find((l) => l.code === layerCode) || null;
  // Root = the lowest enabled level (mirrors layerService.isRootLayer) — the only layer where parent is optional.
  const isRoot = !!selectedLayer && selectedLayer.level === enabledLayers[0]?.level;
  const goldenSource = cfg.data?.goldenSource || 'EXTERNAL';
  const needsSourceId = goldenSource !== 'OMNITREX';
  const needsOrgUnit = !!domainCode && domainCode !== 'ORG';
  const humans = principals.data?.users || [];

  // Land on a valid layer whenever the ladder (re)loads: the IA row's active layer when it belongs
  // to this domain, else the root layer. A manual pick within the same ladder is never clobbered.
  useEffect(() => {
    if (!layersValid || enabledLayers.some((l) => l.code === layerCode)) return;
    const prefer = initialLayer && enabledLayers.some((l) => l.code === initialLayer) ? initialLayer : (enabledLayers[0]?.code || '');
    setLayerCode(prefer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layersValid, enabledLayers]);
  // A domain OR layer switch invalidates the layer-scoped choices (status vocabulary + parent are
  // both per-layer — a stale statusValue from another layer would fail server-side validation).
  useEffect(() => { setForm((f) => ({ ...f, parentId: '', statusValue: '' })); }, [domainCode]);
  useEffect(() => { setForm((f) => ({ ...f, parentId: '', statusValue: '' })); }, [layerCode]);

  // Per-layer status vocabulary (StatusConfig, scopeKey = the GroupLayerConfig id). Empty = server default.
  const statusCfg = useAsync(() => (selectedLayer ? client.statusConfigs(selectedLayer.id) : Promise.resolve([])), [selectedLayer?.id]);
  const statusOptions = (statusCfg.data || []).map((s) => ({ value: s.value, label: s.label || s.value }));

  // Parent candidates for a non-root layer: this domain's nodes in the layers ABOVE the chosen one
  // (any higher enabled layer — layer skipping is allowed, the server validates the hierarchy).
  const higherCodes = selectedLayer ? enabledLayers.filter((l) => l.level < selectedLayer.level).map((l) => l.code) : [];
  const higherKey = higherCodes.join(',');
  const parents = useAsync(
    () => (higherCodes.length ? client.nodes({ domainCode, layerCodes: higherCodes, page: 1, pageSize: 100, sortBy: 'name' }) : Promise.resolve({ nodes: [] })),
    [domainCode, higherKey]
  );
  const nodeOpt = (n) => `${n.name || '(unnamed)'}, ${n.groupLayerConfig?.singularLabel || n.layerCode || ''}`;
  // True when a picker's 100-row page is not the whole population (pagination from the offset path).
  const truncated = (r) => !!(r.data?.pagination && r.data.pagination.totalCount > (r.data.nodes || []).length);

  const canSubmit = !busy && form.name.trim() && domainCode && layerCode
    && (isRoot || form.parentId)
    && (!needsSourceId || form.sourceId.trim())
    && (!needsOrgUnit || form.orgUnitNodeId);

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true); setError(null); setRefused(null);
    try {
      const node = await client.createNode({
        domainCode,
        layerCode,
        name: form.name.trim(),
        sourceId: needsSourceId ? form.sourceId.trim() : undefined,
        statusValue: form.statusValue || undefined,
        description: form.description.trim() || undefined,
        parentId: form.parentId || undefined,
        headId: form.headId || undefined,
        assigneeId: form.assigneeId || undefined,
        orgUnitNodeId: needsOrgUnit ? form.orgUnitNodeId : undefined,
      });
      onCreated && onCreated(node);
    } catch (e) {
      const m = e?.message || String(e);
      // 403s mostly arrive as the bare "Access denied" (app.js throws r.json.error) — word the
      // refusal in the island's governed-write voice. Only claim the seat/domain variant when the
      // message actually names it: an org-unit-scope denial is the same 403 but a different cause.
      if (/access denied|do not have permission/i.test(m)) {
        setRefused(/do not have permission/i.test(m)
          ? `your seat can’t write the ${domainCode || 'selected'} domain`
          : 'access was denied for this write (seat permissions or org-unit scope)');
      } else setError(m);
      setBusy(false);
    }
  };

  // Esc closes (unless a create is in flight).
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  return (
    <div className="ov-dialog-overlay" onClick={() => !busy && onClose()}>
      <div className="ov-dialog wide" role="dialog" aria-modal="true" aria-label="Create node" onClick={(e) => e.stopPropagation()}>
        <div className="ov-dialog-title">New node</div>
        <p className="ov-dialog-msg">Creates a governed record through the two-lock write gate.</p>
        <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="ov-fields">
            <div className="ov-field wide">
              <div className="ov-field-label">Name *</div>
              <input className="ov-input" autoFocus value={form.name} onChange={(e) => set('name', e.target.value)} />
            </div>
            <div className="ov-field">
              <div className="ov-field-label">Domain *</div>
              <select className="ov-select" value={domainCode} onChange={(e) => setDomainCode(e.target.value)}>
                <option value="">Select domain…</option>
                {(domains.data || []).map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
              </select>
            </div>
            <div className="ov-field">
              <div className="ov-field-label">Layer *</div>
              <select className="ov-select" value={layerCode} onChange={(e) => setLayerCode(e.target.value)} disabled={!enabledLayers.length}>
                {!enabledLayers.length && <option value="">{domainCode ? 'No active layers' : 'Pick a domain first'}</option>}
                {enabledLayers.map((l) => <option key={l.code} value={l.code}>{l.singularLabel || l.code}</option>)}
              </select>
            </div>
            {selectedLayer && !isRoot && (
              <div className="ov-field wide">
                <div className="ov-field-label">Parent *</div>
                <select className="ov-select" value={form.parentId} onChange={(e) => set('parentId', e.target.value)}>
                  <option value="">{parents.loading ? 'Loading…' : 'Select parent…'}</option>
                  {(parents.data?.nodes || []).map((n) => <option key={n.id} value={n.id}>{nodeOpt(n)}</option>)}
                </select>
                {truncated(parents) && (
                  <div className="ov-pick-hint">Showing the first {(parents.data.nodes || []).length} of {parents.data.pagination.totalCount} (sorted by name).</div>
                )}
              </div>
            )}
            <div className="ov-field">
              <div className="ov-field-label">Status</div>
              <select className="ov-select" value={form.statusValue} onChange={(e) => set('statusValue', e.target.value)}>
                <option value="">(default)</option>
                {statusOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            {needsSourceId && (
              <div className="ov-field">
                <div className="ov-field-label">External reference *</div>
                <input className="ov-input" value={form.sourceId} onChange={(e) => set('sourceId', e.target.value)}
                       placeholder="Source ID (golden source is external)" />
              </div>
            )}
            {needsOrgUnit && (
              <div className="ov-field wide">
                <div className="ov-field-label">Org unit *</div>
                <select className="ov-select" value={form.orgUnitNodeId} onChange={(e) => set('orgUnitNodeId', e.target.value)}>
                  <option value="">{orgUnits.loading ? 'Loading…' : 'Select org unit…'}</option>
                  {(orgUnits.data?.nodes || []).map((n) => <option key={n.id} value={n.id}>{nodeOpt(n)}</option>)}
                </select>
                {truncated(orgUnits) && (
                  <div className="ov-pick-hint">Showing the first {(orgUnits.data.nodes || []).length} of {orgUnits.data.pagination.totalCount} (sorted by name).</div>
                )}
              </div>
            )}
            <div className="ov-field">
              <div className="ov-field-label">Owner</div>
              <select className="ov-select" value={form.headId} onChange={(e) => set('headId', e.target.value)}>
                <option value="">(none)</option>
                {humans.map((u) => <option key={u.id} value={u.id}>{personName(u) || u.id}</option>)}
              </select>
            </div>
            <div className="ov-field">
              <div className="ov-field-label">Assignee</div>
              <select className="ov-select" value={form.assigneeId} onChange={(e) => set('assigneeId', e.target.value)}>
                <option value="">(none)</option>
                {humans.map((u) => <option key={u.id} value={u.id}>{personName(u) || u.id}</option>)}
              </select>
            </div>
            <div className="ov-field wide">
              <div className="ov-field-label">Description</div>
              <textarea className="ov-textarea" rows={3} value={form.description} onChange={(e) => set('description', e.target.value)} />
            </div>
          </div>

          <div className="ov-gov-note" style={{ margin: '12px 0 0' }}>
            ◆ Governed write: POST /api/nodes through the two-lock gate; writes a CREATED audit row.
          </div>
          {refused && (
            <div className="ov-bulk-note refused" style={{ margin: '10px 0 0' }}>
              ◆ Refused by the write gate: {refused}. Nothing was created.
            </div>
          )}
          {error && <div className="ov-panel-err" style={{ margin: '10px 0 0' }}>Couldn’t create: {error}</div>}

          <div className="ov-dialog-actions">
            <button type="button" className="ov-btn" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="ov-btn primary" disabled={!canSubmit}>{busy ? 'Creating…' : '+ Create node'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}

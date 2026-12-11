/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * NodePanel — the detail/edit slide-in panel. A right-anchored ~60vw slide-in that
 * serves the list-view actions (the read-only NodeDrawer stays for tiles). Accordion sections,
 * view↔edit flip, unsaved-changes
 * guard, single batched Save, in the `ov-*` idiom (no drawer lib, no new colours).
 *
 * View mode  = every shared enum in collapsible accordions (General · Governance · Classification ·
 *              Hierarchy). Edit mode = a header flip; name/description/sourceId/statusValue/notes and the
 *              five governance seats become inputs. ALL edits batch behind ONE Save (never per-field on
 *              change). Archive = a reason+confirm dialog.
 *
 * Writes go straight to the API: Save → PATCH /api/nodes/:id (client.updateNode), Archive → DELETE
 * /api/nodes/:id (client.archiveNode). Both traverse the governed two-lock write gate + write an audit
 * row; a "governed write" affordance makes that visible.
 */
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useAsync } from './hooks.js';
import { uploadEach, batchFor, setBatch, subscribeBatches, isRunning, batchSummary } from './bulkUpload.js'; // bulk upload

// A file dropped anywhere outside a drop zone must not reach the
// browser default, which navigates the window to the file. main.cjs denies the navigation as well.
if (typeof document !== 'undefined' && !window.__neleusDropGuard) {
  window.__neleusDropGuard = true;
  for (const type of ['dragover', 'drop']) {
    document.addEventListener(type, (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
  }
}
import { WorkingDocPanel } from './WorkingDoc.jsx'; // the shared controlled-document surface
import { NodeAuditTrail } from './AuditTrail.jsx'; // the record's tamper-evident history
import { Slot, hasSlot } from './extensions.js'; // what installed extensions add to the record panel

const SEAT_KEYS = ['headId', 'assigneeId', 'delegateId', 'agentAssigneeId', 'agentSecondaryId'];
const EDIT_KEYS = ['name', 'description', 'sourceId', 'statusValue', 'notes', ...SEAT_KEYS];

const personName = (p) => {
  if (!p) return null;
  const full = [p.firstName, p.lastName].filter(Boolean).join(' ').trim();
  return p.name || full || p.email || null;
};

// Baseline edit buffer built from the canonical node (scalar FKs + text fields). '' = empty/unset.
const baseEdit = (n) => ({
  name: n.name ?? '',
  description: n.description ?? '',
  sourceId: n.sourceId ?? '',
  statusValue: n.statusValue ?? '',
  notes: n.notes ?? '',
  headId: n.headId ?? '',
  assigneeId: n.assigneeId ?? '',
  delegateId: n.delegateId ?? '',
  agentAssigneeId: n.agentAssigneeId ?? '',
  agentSecondaryId: n.agentSecondaryId ?? '',
});

export function NodePanel({ nodeId, seed, client, initialMode = 'view', initialArchive = false, onClose, onChanged }) {
  const [animIn, setAnimIn] = useState(false);
  const [node, setNode] = useState(seed || null);       // canonical detail (starts from the list-row seed)
  const [loadErr, setLoadErr] = useState(null);
  const [loading, setLoading] = useState(true);

  const [isEditing, setIsEditing] = useState(initialMode === 'edit');
  const [editData, setEditData] = useState(() => (seed ? baseEdit(seed) : {}));
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveErr, setSaveErr] = useState(null);
  const [section, setSection] = useState('general');    // exclusive accordion

  const [guard, setGuard] = useState(null);             // pending action while dirty: {type:'close'} | {type:'section', target}
  const [docEditing, setDocEditing] = useState(false);  // the Controlled-document section holds a checkout with a live edit buffer
  const [archiveOpen, setArchiveOpen] = useState(!!initialArchive);
  const [archiveReason, setArchiveReason] = useState('');
  const [archiving, setArchiving] = useState(false);
  const [archiveErr, setArchiveErr] = useState(null);

  const savedTimer = useRef(null);

  // Principals for seat resolution (view) + the select vocabularies (edit).
  const principals = useAsync(() => client.principals(), []);
  const humans = principals.data?.users || [];
  const agents = principals.data?.agents || [];
  const humanName = useCallback((id) => (id ? (personName(humans.find((u) => u.id === id)) || id) : null), [humans]);
  const agentName = useCallback((id) => (id ? ((agents.find((a) => a.id === id)?.name) || id) : null), [agents]);

  // Per-layer status vocabulary (StatusConfig, scopeKey = the node's groupLayerConfigId).
  const scopeKey = node?.groupLayerConfig?.id || node?.groupLayerConfigId || null;
  const statusCfg = useAsync(() => (scopeKey ? client.statusConfigs(scopeKey) : Promise.resolve([])), [scopeKey]);
  const statusOptions = useMemo(() => {
    const opts = (statusCfg.data || []).map((s) => ({ value: s.value, label: s.label || s.value }));
    const cur = node?.statusValue;
    if (cur && !opts.some((o) => o.value === cur)) opts.unshift({ value: cur, label: cur });
    return opts;
  }, [statusCfg.data, node?.statusValue]);

  // Animate in on mount.
  useEffect(() => { const r = requestAnimationFrame(() => setAnimIn(true)); return () => cancelAnimationFrame(r); }, []);

  // Fetch canonical detail; seed the edit buffer once we know it if we opened straight into edit mode.
  useEffect(() => {
    let live = true;
    setLoading(true); setLoadErr(null);
    client.node(nodeId)
      .then((n) => { if (!live) return; setNode(n); if (isEditing) setEditData(baseEdit(n)); setLoading(false); })
      .catch((e) => { if (live) { setLoadErr(e?.message || String(e)); setLoading(false); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeId]);

  const scalarDirty = useMemo(
    () => isEditing && node && JSON.stringify(editData) !== JSON.stringify(baseEdit(node)),
    [isEditing, editData, node]
  );
  // The doc section's un-checked-in buffer counts as dirty too, so Esc / backdrop /
  // section-collapse route through the same guard instead of silently dropping it.
  const isDirty = scalarDirty || docEditing;

  const startEdit = useCallback(() => {
    if (!node) return;
    setEditData(baseEdit(node));
    setSection('general');
    setSaveErr(null);
    setSaveSuccess(false);
    setIsEditing(true);
  }, [node]);

  const cancelEdit = useCallback(() => { setIsEditing(false); setEditData(node ? baseEdit(node) : {}); setSaveErr(null); }, [node]);
  const setField = useCallback((k, v) => setEditData((p) => ({ ...p, [k]: v })), []);

  const doSave = useCallback(async () => {
    if (!node) return false;
    const base = baseEdit(node);
    const patch = {};
    for (const k of EDIT_KEYS) {
      if (editData[k] === base[k]) continue;                 // only send what changed
      patch[k] = SEAT_KEYS.includes(k) ? (editData[k] === '' ? null : editData[k]) : editData[k];
    }
    if (Object.keys(patch).length === 0) { setIsEditing(false); return true; }  // nothing changed
    setIsSaving(true); setSaveErr(null);
    try {
      await client.updateNode(node.id, patch);               // direct governed PATCH (+ audit row)
      const fresh = await client.node(node.id);              // re-read canonical values
      setNode(fresh); setEditData(baseEdit(fresh));
      setIsEditing(false);
      setSaveSuccess(true);
      clearTimeout(savedTimer.current);
      savedTimer.current = setTimeout(() => setSaveSuccess(false), 2200);
      onChanged && onChanged(fresh);
      return true;
    } catch (e) { setSaveErr(e?.message || String(e)); return false; }
    finally { setIsSaving(false); }
  }, [node, editData, client, onChanged]);

  useEffect(() => () => clearTimeout(savedTimer.current), []);

  // Single close-intent path; guards unsaved edits.
  const requestClose = useCallback(() => {
    if (isDirty) { setGuard({ type: 'close' }); return; }
    onClose && onClose();
  }, [isDirty, onClose]);

  const requestSection = useCallback((target) => {
    if (isDirty) { setGuard({ type: 'section', target }); return; }
    setSection((s) => (s === target ? '' : target));
  }, [isDirty]);

  const resolveGuard = useCallback((how) => {
    const g = guard; setGuard(null);
    if (!g) return;
    if (how === 'discard') {
      cancelEdit();
      if (g.type === 'close') onClose && onClose();
      else setSection((s) => (s === g.target ? '' : g.target));
    }
    // 'keep' just closes the dialog (handled by setGuard(null))
  }, [guard, cancelEdit, onClose]);

  const guardSave = useCallback(async () => { const ok = await doSave(); if (ok) resolveGuard('discard'); }, [doSave, resolveGuard]);

  const doArchive = useCallback(async () => {
    if (!node) return;
    setArchiving(true); setArchiveErr(null);
    try {
      await client.archiveNode(node.id, archiveReason.trim());  // governed soft-delete (+ ARCHIVED audit row)
      setArchiveOpen(false);
      onChanged && onChanged({ ...node, isActive: false, _archived: true });
      onClose && onClose();
    } catch (e) { setArchiveErr(e?.message || String(e)); }
    finally { setArchiving(false); }
  }, [node, archiveReason, client, onChanged, onClose]);

  // Esc / Ctrl+S keyboard + body-scroll-lock while open.
  useEffect(() => {
    const onKey = (e) => {
      if (guard || archiveOpen) return;                        // dialogs own the keyboard
      if (e.key === 'Escape') { e.stopPropagation(); requestClose(); }
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        if (e.target?.closest?.('.cm-content')) return; // the doc editor owns its own check-in flow
        e.preventDefault(); if (isEditing) doSave();
      }
    };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [requestClose, isEditing, doSave, guard, archiveOpen]);

  const n = node || seed || {};
  const layerLabel = n.groupLayerConfig?.singularLabel || n.layerCode || null;
  const childCount = (n._count && n._count.children) ?? (Array.isArray(n.children) ? n.children.length : undefined);

  return (
    <div className="ov-panel-overlay ov-twolock" role="dialog" aria-modal="true">
      <div className={'ov-panel-backdrop' + (animIn ? ' in' : '')} onClick={requestClose} />
      <div className={'ov-panel' + (animIn ? ' in' : '')} onClick={(e) => e.stopPropagation()}>
        {/* Sticky header — accent bar + title + status/id badges + view/edit chrome */}
        <div className="ov-panel-head">
          <span className="ov-panel-bar" />
          <div className="ov-panel-titles">
            <div className="ov-panel-title">{n.name || '(unnamed)'}</div>
            <div className="ov-panel-sub">
              <span className="ov-pill">{n.domainCode || '—'}{layerLabel ? ` · ${layerLabel}` : ''}</span>
              {n.omnitrexId && <span className="ov-pill ov-mono">{n.omnitrexId}</span>}
              <StatusPill value={n.statusValue} active={n.isActive} />
            </div>
          </div>
          <div className="ov-panel-actions">
            {saveSuccess && <span className="ov-saved">✓ Saved</span>}
            {isEditing ? (
              <>
                <button className="ov-btn" onClick={cancelEdit} disabled={isSaving}>Cancel</button>
                <button className="ov-btn primary" onClick={doSave} disabled={isSaving || !isDirty}
                        title="Batched governed write: PATCH /api/nodes/:id (+ audit)">
                  {isSaving ? 'Saving…' : '✓ Save'}
                </button>
              </>
            ) : (
              <>
                <button className="ov-btn" onClick={startEdit} title="Edit details">✎ Edit</button>
                <button className="ov-btn danger" onClick={() => { setArchiveErr(null); setArchiveReason(''); setArchiveOpen(true); }}
                        title="Archive (soft-delete) this node">⧉ Archive</button>
              </>
            )}
            <button className="ov-panel-x" onClick={requestClose} aria-label="Close">×</button>
          </div>
        </div>

        {isEditing && (
          <div className="ov-gov-note" title="This write is routed through the governed two-lock API and written to the audit log.">
            ◆ Governed write: batched, routed through the two-lock API and audited.
          </div>
        )}
        {saveErr && <div className="ov-panel-err">Couldn’t save: {saveErr}</div>}

        {/* Body */}
        {loadErr ? (
          <div className="ov-error">Couldn’t load node: {loadErr}</div>
        ) : (
          <div className="ov-panel-body">
            {loading && <div className="ov-panel-loading">Loading details…</div>}

            <Accordion title="General" open={section === 'general'} onToggle={() => requestSection('general')}>
              <div className="ov-fields">
                <Field label="Display name" wide edit={isEditing} value={n.name}>
                  <input className="ov-input" value={editData.name ?? ''} onChange={(e) => setField('name', e.target.value)} />
                </Field>
                <View label="Platform ID" value={n.omnitrexId} mono />
                <View label="Domain" value={n.domainCode} />
                <View label="Layer" value={layerLabel} />
                <Field label="Record status" edit={isEditing} value={n.statusValue}>
                  <select className="ov-select" value={editData.statusValue ?? ''} onChange={(e) => setField('statusValue', e.target.value)}>
                    {!editData.statusValue && <option value="">(none)</option>}
                    {statusOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </select>
                </Field>
                <Field label="External reference" edit={isEditing} value={n.sourceId}>
                  <input className="ov-input" value={editData.sourceId ?? ''} onChange={(e) => setField('sourceId', e.target.value)} />
                </Field>
                <View label="Source system" value={n.sourceSystem} />
                <Field label="Description" wide edit={isEditing} value={n.description}>
                  <textarea className="ov-textarea" rows={3} value={editData.description ?? ''} onChange={(e) => setField('description', e.target.value)} />
                </Field>
                <Field label="Internal notes" wide edit={isEditing} value={n.notes}>
                  <textarea className="ov-textarea" rows={3} value={editData.notes ?? ''} onChange={(e) => setField('notes', e.target.value)} />
                </Field>
              </div>
            </Accordion>

            {/* The working document, first-class in the detail panel. The section embeds the
                shared WorkingDocPanel (view = read-only markdown editor with version/lock/frozen state;
                edit = the governed checkout→checkin flow; freeze + frozen-evidence history adjacent).
                Mounted lazily on expand, so the doc fetch only happens when the section opens.
                recordClass does not gate working-doc capability (enforced server-side) —
                a node carries a working doc AND attached evidence BOTH; recordClass routes evidence
                treatment/retention only. This surface matches the server. */}
            <Accordion title="Working document" open={section === 'document'} onToggle={() => requestSection('document')}>
              {/* `toolbar` is a render prop called with the live buffer; installed extensions fill it. */}
              <WorkingDocPanel client={client} nodeId={nodeId} onEditingChange={setDocEditing}
                               toolbar={hasSlot('workingdoc:toolbar') ? ({ body }) => <Slot name="workingdoc:toolbar" client={client} node={n} body={body} /> : null} />
            </Accordion>

            <Accordion title="Governance" open={section === 'governance'} onToggle={() => requestSection('governance')}>
              <div className="ov-seat-note">The node-level 2×2: <span style={{ color: 'var(--human)' }}>human</span> seats (owner · assignee · delegate) and <span style={{ color: 'var(--agent)' }}>agent</span> seats (assignee · secondary).</div>
              <div className="ov-seats-grid">
                <Seat kind="human" label="Human owner" seatId={n.headId} nameOf={humanName}
                      edit={isEditing} value={editData.headId} onChange={(v) => setField('headId', v)} options={humans} optName={personName} />
                <Seat kind="human" label="Human assignee" seatId={n.assigneeId} nameOf={humanName}
                      edit={isEditing} value={editData.assigneeId} onChange={(v) => setField('assigneeId', v)} options={humans} optName={personName} />
                <Seat kind="human" label="Human delegate" seatId={n.delegateId} nameOf={humanName}
                      edit={isEditing} value={editData.delegateId} onChange={(v) => setField('delegateId', v)} options={humans} optName={personName} />
                <div className="ov-seat-spacer" />
                <Seat kind="agent" label="Agent assignee" seatId={n.agentAssigneeId} nameOf={agentName}
                      edit={isEditing} value={editData.agentAssigneeId} onChange={(v) => setField('agentAssigneeId', v)} options={agents} optName={(a) => a.name} />
                <Seat kind="agent" label="Agent secondary" seatId={n.agentSecondaryId} nameOf={agentName}
                      edit={isEditing} value={editData.agentSecondaryId} onChange={(v) => setField('agentSecondaryId', v)} options={agents} optName={(a) => a.name} />
              </div>
            </Accordion>

            <Accordion title="Classification" open={section === 'classification'} onToggle={() => requestSection('classification')}>
              <div className="ov-fields">
                <View label="Record class" value={n.recordClass} />
                <View label="Information classification" value={n.informationClassification} />
                <View label="Criticality" value={n.criticality} />
                <View label="Lawful basis" value={n.lawfulBasis} />
              </div>
            </Accordion>

            <Accordion title="Hierarchy" badge={childCount} open={section === 'hierarchy'} onToggle={() => requestSection('hierarchy')}>
              <div className="ov-fields">
                <View label="Parent" value={n.parent ? (n.parent.name || n.parent.omnitrexId) : (n.parentId ? '—' : 'None (root)')} />
                <View label="Direct children" value={childCount != null ? String(childCount) : null} />
              </div>
              {Array.isArray(n.children) && n.children.length > 0 && (
                <ul className="ov-child-list">
                  {n.children.slice(0, 12).map((c) => (
                    <li key={c.id}><span className="ov-child-name">{c.name || '(unnamed)'}</span> <span className="ov-mono">{c.omnitrexId || ''}</span></li>
                  ))}
                  {n.children.length > 12 && <li className="muted">…and {n.children.length - 12} more</li>}
                </ul>
              )}
            </Accordion>

            {/* Links — the node's NodeLink rows, cross-domain
                included. Hierarchy above is same-domain by construction, so without this section a
                PROC node's links into RISK/ORG would be invisible here while the graph renders them.
                Mounted lazily on expand, same as the Working-document and Audit-trail sections. */}
            <Accordion title="Links" open={section === 'links'} onToggle={() => requestSection('links')}>
              <NodeLinksSection client={client} nodeId={nodeId} />
            </Accordion>

            {/* Sections an installed extension adds to the record panel. */}
            <Slot name="node-panel:sections" client={client} node={n} nodeId={nodeId} section={section}
                  requestSection={requestSection} Accordion={Accordion} onChanged={() => onChanged && onChanged(node)} />

            {/* Attachments — every attachment that is NOT the working document's lane.
                listNodeAttachments returns the whole list and the working-document section filters it
                down to working-doc snapshots, so without this section any other upload would be in the
                vault and nowhere on screen. */}
            <Accordion title="Attachments" open={section === 'attachments'} onToggle={() => requestSection('attachments')}>
              <NodeAttachmentsSection client={client} nodeId={nodeId} />
            </Accordion>

            {/* Audit trail — the node's hash-chained change history.
                Mounted lazily on expand (Accordion renders children only while open), same as
                the Working-document section, so the fetch happens only when the owner opens it. */}
            <Accordion title="Audit trail" open={section === 'audit'} onToggle={() => requestSection('audit')}>
              <NodeAuditTrail client={client} nodeId={nodeId} />
            </Accordion>
          </div>
        )}
      </div>

      {/* Unsaved-changes guard */}
      {guard && (
        <div className="ov-dialog-overlay" onClick={() => resolveGuard('keep')}>
          <div className="ov-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="ov-dialog-title">Unsaved changes</div>
            {/* Doc-only dirt gets its own wording: Save here commits SCALAR edits, it cannot
                check the working doc in, so it isn't offered when only the doc buffer is dirty. */}
            <p className="ov-dialog-msg">
              {scalarDirty
                ? 'You have unsaved edits. Save them before continuing?'
                : 'The controlled document is checked out with unsaved edits. Check it in from the document section. Discarding leaves the checkout lock held until you check in.'}
            </p>
            <div className="ov-dialog-actions">
              <button className="ov-btn" onClick={() => resolveGuard('keep')} disabled={isSaving}>Keep editing</button>
              <button className="ov-btn danger" onClick={() => resolveGuard('discard')} disabled={isSaving}>Discard</button>
              {scalarDirty && <button className="ov-btn primary" onClick={guardSave} disabled={isSaving}>{isSaving ? 'Saving…' : '✓ Save'}</button>}
            </div>
          </div>
        </div>
      )}

      {/* Archive confirm (reason + confirm — not an instant toggle) */}
      {archiveOpen && (
        <div className="ov-dialog-overlay" onClick={() => !archiving && setArchiveOpen(false)}>
          <div className="ov-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="ov-dialog-title">Archive “{n.name || 'node'}”?</div>
            <p className="ov-dialog-msg">
              This soft-deletes the node (isActive → false); it can be restored later. Give a reason for the record.
            </p>
            <textarea className="ov-textarea" rows={3} placeholder="Reason for archiving…" autoFocus
                      value={archiveReason} onChange={(e) => setArchiveReason(e.target.value)} disabled={archiving} />
            <div className="ov-gov-note" style={{ margin: '10px 0 0' }}>
              ◆ Governed write: DELETE /api/nodes/:id through the two-lock gate; writes an ARCHIVED audit row.
            </div>
            {archiveErr && <div className="ov-panel-err" style={{ margin: '10px 0 0' }}>Couldn’t archive: {archiveErr}</div>}
            <div className="ov-dialog-actions">
              <button className="ov-btn" onClick={() => setArchiveOpen(false)} disabled={archiving}>Cancel</button>
              <button className="ov-btn danger" onClick={doArchive} disabled={archiving || !archiveReason.trim()}>
                {archiving ? 'Archiving…' : '⧉ Archive'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Links section — read-only list of the node's NodeLink rows from
// GET /api/nodes/:id/links (client.links). The route merges both directions and returns each row's
// `connectedNode` whatever its domain; the domain pill makes a cross-domain neighbour visible at a
// glance. Read-gating stays server-side (the route refuses when the anchor's domain is unreadable) —
// this surface renders what the server returned and never re-filters it.
function NodeLinksSection({ client, nodeId }) {
  const { data, error, loading } = useAsync(() => client.links(nodeId), [nodeId]);
  if (loading) return <div className="ov-panel-loading">Loading links…</div>;
  if (error) return <div className="ov-error">Couldn’t load links: {error}</div>;
  const links = data || [];
  if (links.length === 0) return <div className="ov-panel-loading">No links.</div>;
  return (
    <ul className="ov-child-list">
      {links.map((l) => {
        const c = l.connectedNode || {};
        const outgoing = l.sourceNodeId === nodeId;
        const type = String(l.linkType || 'RELATES_TO').replace(/_/g, ' ').toLowerCase();
        return (
          <li key={l.id} title={l.notes || undefined}>
            <span className="muted">{outgoing ? '→' : '←'} {type}</span>
            <span className="ov-pill">{c.domainCode || '—'}</span>
            <span className="ov-child-name">{c.name || '(unnamed)'}</span>
            <span className="ov-mono">{c.omnitrexId || ''}</span>
          </li>
        );
      })}
    </ul>
  );
}

export function fmtBytes(n) {
  const b = Number(n);
  if (!Number.isFinite(b)) return null;
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(1)} MB`;
  return `${(b / 1073741824).toFixed(2)} GB`;
}

/**
 * The Attachments accordion — every attachment on this node that is NOT the working document's own
 * lane.
 *
 * THE GAP THIS CLOSES. `listNodeAttachments` returns the whole list, and the working-document
 * section filters it down to working-doc snapshots and their PDF renders — so without this section any
 * other attachment would exist in the vault and appear NOWHERE on screen. The
 * two filters here are the exact complement of WorkingDoc.jsx's, so every row lands in exactly one of
 * the two sections and none is dropped between them.
 *
 * Download goes through the existing evidence:download IPC, which funnels into the verify-on-read
 * choke point — the hash is recomputed against the tamper-evident chain, a mismatch quarantines and 409s,
 * a shredded record 410s. Those refusals are surfaced verbatim: "download failed" would teach the
 * reviewer nothing, while "integrity check failed — record quarantined" IS the finding.
 */
function NodeAttachmentsSection({ client, nodeId }) {
  const [reload, setReload] = React.useState(0);
  const { data, error, loading } = useAsync(() => client.listNodeAttachments(nodeId), [nodeId, reload]);
  const [busyId, setBusyId] = React.useState(null);
  const [notice, setNotice] = React.useState(null);
  // Per-file progress for a bulk upload, and whether a drag is over the section. The rows
  // live in the per-node batch store (bulkUpload.js), not here: this body unmounts when the accordion
  // collapses, and a batch must not lose its progress, or look idle, because of that.
  const [uploads, setUploadsView] = React.useState(() => batchFor(nodeId));
  const [dragOver, setDragOver] = React.useState(false);
  const ev = typeof window !== 'undefined' ? window.neleus?.evidence : null;
  const canUpload = !!(ev && ev.pickMany && ev.uploadBytes);
  const uploading = isRunning(uploads);
  React.useEffect(() => {
    setUploadsView(batchFor(nodeId));
    let wasRunning = isRunning(batchFor(nodeId));
    return subscribeBatches((changed) => {
      if (changed !== nodeId) return;
      const rows = batchFor(nodeId);
      setUploadsView(rows);
      // A batch finishing while this body is mounted (possibly a later mount than the one that
      // started it) refreshes the list.
      if (wasRunning && !isRunning(rows)) setReload((n) => n + 1);
      wasRunning = isRunning(rows);
    });
  }, [nodeId]);

  // Every file goes through the same governed route, one call each, so each is checked, hashed and
  // chained exactly as a single upload is, and a refusal is reported for that file alone.
  const runUploads = async (items) => {
    if (!items.length || isRunning(batchFor(nodeId))) return;
    await uploadEach(items, (rows) => setBatch(nodeId, rows));
  };
  const pickFiles = async () => {
    let r;
    try { r = await ev.pickMany(); } catch (e) { r = { ok: false, error: e?.message }; }
    if (!r?.ok) { if (!r?.canceled) setNotice(r?.error || 'Could not open the file picker.'); return; }
    await runUploads(r.files.map((f) => ({
      name: f.fileName, size: f.size,
      send: () => (f.error ? Promise.resolve({ ok: false, error: f.error }) : ev.uploadPicked(nodeId, f.handle)),
    })));
  };
  const dropFiles = async (e) => {
    e.preventDefault(); setDragOver(false);
    if (uploading) { setNotice('Wait for the current upload to finish, then drop again.'); return; }
    const files = Array.from(e.dataTransfer?.files || []);
    await runUploads(files.map((f) => ({
      name: f.name, size: f.size,
      send: async () => ev.uploadBytes(nodeId, f.name, new Uint8Array(await f.arrayBuffer())),
    })));
  };
  const dropProps = canUpload ? {
    onDragOver: (e) => { e.preventDefault(); if (!dragOver) setDragOver(true); },
    // Crossing into a child row fires dragleave on the section; only a real exit clears the highlight.
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragOver(false); },
    onDrop: dropFiles,
  } : {};
  // After a batch, landed files are in the list below; only refusals still need a row of their own.
  const shownUploads = uploads ? (uploading ? uploads : uploads.filter((u) => u.status === 'refused')) : null;

  if (loading && !data) return <div className="ov-panel-loading">Loading attachments…</div>;
  if (error) return <div className="ov-error">Couldn’t load attachments: {error}</div>;

  const isWorkingDocLane = (a) => /-workingdoc-v\d+\.md$/i.test(a?.fileName || '') || !!a?.isDerivedRender;
  const rows = (data || []).filter((a) => !isWorkingDocLane(a));

  const download = async (a) => {
    const ev = typeof window !== 'undefined' ? window.neleus?.evidence : null;
    if (!ev) { setNotice('Downloading needs the desktop app.'); return; }
    setBusyId(a.id); setNotice(null);
    try {
      const r = await ev.download(nodeId, a.id, a.fileName);
      if (r?.canceled) return;
      if (!r?.ok) { setNotice(r?.error || 'download failed'); return; }
      setNotice(`Saved to ${r.path}`);
    } catch (e) { setNotice(e?.message || String(e)); }
    finally { setBusyId(null); }
  };

  return (
    <div className={'ov-att-drop' + (dragOver ? (uploading ? ' over busy' : ' over') : '') + (canUpload ? ' can' : '')} {...dropProps}>
      {canUpload && (
        <div className="ov-att-bar">
          <button className="ov-btn tiny" onClick={pickFiles} disabled={uploading}>Attach files…</button>
          {/* The live region holds one summary line, never the per-file rows (twenty announcements). */}
          <span className="ov-field-hint" role="status">
            {uploads ? batchSummary(uploads) : (dragOver ? '' : 'or drop files here (up to 25 MB each)')}
            {dragOver && uploading ? ' Wait for the current upload to finish.' : ''}
          </span>
          {uploads && !uploading && (
            <button className="ov-btn tiny" onClick={() => setBatch(nodeId, null)}>Clear</button>
          )}
        </div>
      )}
      {shownUploads && shownUploads.length > 0 && (
        <div className="ov-att-uploads">
          {shownUploads.map((u, i) => (
            <div className={'ov-att-row ' + u.status} key={i}>
              <span className="ov-pill">{u.status}</span>
              <span className="ov-att-name" title={u.name}>{u.name}</span>
              <span className={u.status === 'refused' ? 'ov-att-reason ov-field-hint err' : 'ov-mono'}>{u.detail}</span>
            </div>
          ))}
        </div>
      )}
      {!rows.length && <div className="ov-panel-loading">No attachments (working-document snapshots are listed in that section).</div>}
      {rows.map((a) => (
        <div className="ov-att-row" key={a.id}>
          <span className="ov-pill">{a.category || 'OTHER'}</span>
          <span className="ov-att-name" title={a.fileName}>{a.fileName}</span>
          <span className="ov-att-size">{fmtBytes(a.fileSize) || '—'}</span>
          <span className="ov-mono" title={a.sha256 || a.contentSha256 || ''}>
            {(a.sha256 || a.contentSha256 || '').slice(0, 12) || '—'}
          </span>
          <button className="ov-btn tiny" onClick={() => download(a)} disabled={busyId === a.id}
                  title="Verified download: the hash is recomputed against the tamper-evident chain before a byte is served">
            {busyId === a.id ? '…' : '↓ Download'}
          </button>
        </div>
      ))}
      {notice && <div className="ov-field-hint" style={{ marginTop: 10 }}>{notice}</div>}
    </div>
  );
}

// ── small building blocks ────────────────────────────────────────────────────

export function Accordion({ title, badge, open, onToggle, children }) {
  return (
    <div className="ov-acc">
      <button type="button" className="ov-acc-head" onClick={onToggle}>
        <span className="ov-acc-title">{title}</span>
        {badge !== undefined && badge !== null && <span className="ov-acc-badge">{badge}</span>}
        <span className={'ov-acc-chev' + (open ? '' : ' closed')}>▾</span>
      </button>
      {open && <div className="ov-acc-body">{children}</div>}
    </div>
  );
}

// Read-only key/value cell.
export function View({ label, value, mono }) {
  return (
    <div className="ov-field">
      <div className="ov-field-label">{label}</div>
      <div className={'ov-field-val' + (mono ? ' ov-mono' : '')}>{value == null || value === '' ? <span className="muted">—</span> : String(value)}</div>
    </div>
  );
}

// View↔edit field: shows `value` read-only, or `children` (the input) when editing.
function Field({ label, value, edit, wide, children }) {
  return (
    <div className={'ov-field' + (wide ? ' wide' : '')}>
      <div className="ov-field-label">{label}</div>
      {edit ? children : <div className="ov-field-val">{value == null || value === '' ? <span className="muted">—</span> : String(value)}</div>}
    </div>
  );
}

// A governance seat: read-only name card (human/agent tinted), or a principal select when editing.
function Seat({ kind, label, seatId, nameOf, edit, value, onChange, options, optName }) {
  if (edit) {
    return (
      <div className={'ov-seat ' + kind}>
        <div className="ov-seat-label">{label}</div>
        <select className="ov-select" value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
          <option value="">(none)</option>
          {options.map((o) => <option key={o.id} value={o.id}>{optName(o) || o.id}</option>)}
        </select>
      </div>
    );
  }
  const nm = nameOf(seatId);
  return (
    <div className={'ov-seat ' + kind + (nm ? '' : ' empty')}>
      <div className="ov-seat-label">{label}</div>
      <div className="ov-seat-name">{nm || <span className="muted">(none)</span>}</div>
    </div>
  );
}

function StatusPill({ value, active }) {
  const ok = active !== false && value && !/(INACTIVE|ARCHIVED|RETIRED|DISABLED)/i.test(value);
  return <span className={'ov-pill ov-dot' + (ok ? ' ok' : '')}>{value || (active === false ? 'INACTIVE' : 'ACTIVE')}</span>;
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * WorkingDocPanel — the single living working document for a
 * node. Read-only until Checkout (takes the lock → editable); Save (check in)
 * bumps version, recomputes the hash and clears the lock; Freeze snapshots the checked-in body into
 * a tamper-evident evidence attachment; each frozen snapshot exports to a stamped PDF.
 *
 * It is its own module so BOTH working-doc surfaces embed
 * one component: the Tile view's NodeDrawer tab and the List view's NodePanel "Controlled document"
 * section. It also shows a passive "checked out" pill when someone holds the
 * lock outside an edit, and an explicit empty-document note (doc exists, body blank) so "no working
 * doc yet" and "empty doc" read differently.
 */
import React, { useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import DOMPurify from 'dompurify';
import { SANITIZE_OPTS, policyPurify } from '../../sanitize-policy.js';
// Live markdown preview. Vendored MIT renderer + DOMPurify sanitize.
// VIEW only: never writes, recomputes or touches slot provenance / the
// checkout-checkin-freeze-SHA-version flow. See vendor/odysseus-markdown/.
import { mdToHtml, renderMermaid } from './vendor/odysseus-markdown/markdown.js';

/**
 * @param {Function} [p.toolbar] ({ body, doc, editing }) => ReactNode, rendered at the END of
 *   the action row. The doc panel is shared by every domain and must not learn what any one record
 *   type is; the HOST knows which record it is showing, so a record-shaped action (an export format
 *   only that kind of record has) is passed IN rather than branched on here. It is handed the LIVE buffer, so an
 *   export reflects what is on screen rather than the last checked-in body.
 */
export function WorkingDocPanel({ client, nodeId, onEditingChange, toolbar }) {
  const [doc, setDoc] = useState(null);       // workingDoc | null (null = none yet)
  const [text, setText] = useState('');       // editor buffer
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);    // checkout/checkin in flight
  const [freezing, setFreezing] = useState(false); // freeze-as-evidence in flight
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null); // friendly, non-fatal (e.g. checked out by someone else)
  const [snapshots, setSnapshots] = useState([]); // frozen working-doc snapshots (newest first)
  const [renders, setRenders] = useState([]);     // derived-render attachments (PDF) grouped under their source
  const [exportingId, setExportingId] = useState(null); // source-snapshot id whose PDF export is in flight
  const [view, setView] = useState('edit'); // 'edit' | 'preview' | 'split' (display only)

  const apply = (wd) => { setDoc(wd || null); setText(wd?.body || ''); };

  // Sanitized live preview of the CURRENT editor buffer. Read-only render:
  // it derives HTML from `text` and never writes back. DOMPurify neutralizes any
  // hostile markup (e.g. `<img onerror>`, `<script>`) before injection.
  const previewHtml = React.useMemo(() => {
    if (view === 'edit') return '';
    return policyPurify(DOMPurify).sanitize(mdToHtml(text), SANITIZE_OPTS);
  }, [text, view]);
  const previewRef = React.useRef(null);
  // Optionally draw Mermaid diagrams AFTER the sanitized HTML is in the DOM
  // (no-op unless the host already loaded window.mermaid).
  React.useEffect(() => {
    if (view !== 'edit' && previewRef.current) renderMermaid(previewRef.current);
  }, [previewHtml, view]);

  // Surface the checkout/edit state to an embedding panel (NodePanel ORs it into its
  // unsaved-changes guard so Esc/backdrop/collapse can't silently drop an un-checked-in buffer).
  // Reset on unmount so a discarded/collapsed section doesn't leave the host guard stuck dirty.
  React.useEffect(() => { onEditingChange && onEditingChange(editing); }, [editing, onEditingChange]);
  React.useEffect(() => () => { onEditingChange && onEditingChange(false); }, [onEditingChange]);

  // The frozen snapshots are evidence NodeAttachments named `<omnitrexId>-workingdoc-v<n>.md`.
  const isWorkingDocSnapshot = (a) => /-workingdoc-v\d+\.md$/i.test(a?.fileName || '');
  const loadSnapshots = React.useCallback(async () => {
    try {
      const all = await client.listNodeAttachments(nodeId);
      const list = all || []; // GET already orders createdAt desc
      setSnapshots(list.filter(isWorkingDocSnapshot)); // source .md snapshots
      setRenders(list.filter((a) => a?.isDerivedRender)); // PDF (etc.) renders — shown nested under their source
    } catch { /* non-fatal — the freeze/edit flow stays usable without the history list */ }
  }, [client, nodeId]);

  React.useEffect(() => {
    let live = true;
    setLoading(true); setError(null); setNotice(null); setEditing(false); setSnapshots([]); setRenders([]);
    Promise.resolve()
      .then(() => Promise.all([client.getWorkingDoc(nodeId), loadSnapshots()]))
      .then(([wd]) => { if (live) { apply(wd); setLoading(false); } })
      .catch((e) => { if (live) { setError(e?.message || String(e)); setLoading(false); } });
    return () => { live = false; };
  }, [client, nodeId, loadSnapshots]);

  // A checkout conflict surfaces via the thrown Error text (app.js discards the `reason` code and
  // throws `r.json.error`); match it heuristically and fall back to the raw message otherwise.
  const isConflict = (m) => /checked out|check(ed)?[- ]?out conflict|CHECKOUT_CONFLICT|conflict|locked by|another/i.test(m || '');

  const onCheckout = async () => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const wd = await client.checkoutWorkingDoc(nodeId);
      apply(wd); setEditing(true);
    } catch (e) {
      const m = e?.message || String(e);
      if (isConflict(m)) setNotice('This working doc is checked out by someone else. Try again once they check it back in.');
      else setError(m);
    } finally { setBusy(false); }
  };

  const onCheckin = async () => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const wd = await client.checkinWorkingDoc(nodeId, text);
      apply(wd); setEditing(false);
    } catch (e) { setError(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  // Freeze the last checked-in state into a tamper-evident evidence snapshot, then refresh the history
  // + repointed doc (the envelope carries both). Freeze the checked-in body, not the live edit buffer.
  const onFreeze = async () => {
    setFreezing(true); setError(null); setNotice(null);
    try {
      const { attachment, workingDoc } = await client.freezeWorkingDoc(nodeId);
      if (workingDoc) setDoc((d) => ({ ...(d || {}), ...workingDoc }));
      await loadSnapshots();
      setNotice(`Frozen as evidence record ${attachment?.fileName || ''} (v${attachment?.version ?? doc?.version ?? '?'}).`);
    } catch (e) { setError(e?.message || String(e)); }
    finally { setFreezing(false); }
  };

  // Export a frozen snapshot to a stamped PDF (main downloads via verify-on-read, prints, and re-uploads
  // it as a derived-render evidence attachment). On success, reload so the new PDF appears under its source.
  const onExportPdf = async (snap) => {
    setExportingId(snap.id); setError(null); setNotice(null);
    try {
      const att = await client.exportSnapshotPdf(nodeId, snap.id);
      await loadSnapshots();
      setNotice(`PDF render created${att?.fileName ? ` (${att.fileName})` : ''}.`);
    } catch (e) { setError(e?.message || String(e)); }
    finally { setExportingId(null); }
  };

  // Parse the version off a snapshot's filename (authoritative field is `version`, filename is fallback).
  const snapVersion = (a) => (a?.version ?? (String(a?.fileName || '').match(/-workingdoc-v(\d+)\.md$/i)?.[1]) ?? '?');
  // Derived-render PDFs for a given source snapshot (grouped under it in the history list).
  const rendersFor = (srcId) => renders.filter((r) => r.renderOfAttachmentId === srcId);

  if (loading) return <div className="ov-loading">Loading working doc…</div>;
  if (error) return (
    <div className="ov-wd">
      <div className="ov-error">Couldn’t load working doc: {error}</div>
    </div>
  );

  return (
    <div className="ov-wd">
      {notice && <div className="ov-wd-notice">{notice}</div>}
      {!doc ? (
        <div className="ov-empty" style={{ padding: '10px 0' }}>
          No working document yet.
          <div className="ov-empty-hint">Start one to begin the living record (creates version 1).</div>
          <div className="ov-wd-actions">
            <button className="ov-btn primary" onClick={onCheckout} disabled={busy}>{busy ? 'Starting…' : 'Start / Checkout'}</button>
          </div>
        </div>
      ) : (
        <>
          <div className="ov-wd-meta">
            <span className="ov-pill">v{doc.version}</span>
            {doc.contentSha256 && <span className="ov-mono" title={doc.contentSha256}>#{String(doc.contentSha256).slice(0, 10)}</span>}
            {editing && <span className="ov-pill ok">checked out, editing</span>}
            {/* Passive lock state: the doc is checked out but this pane isn't the editor.
                NB the wire field is `checkedOutById` (raw service row via workingDoc.ts) — not
                checkedOutByUserId, which never exists on this payload. */}
            {!editing && doc.checkedOutById && <span className="ov-pill">checked out</span>}
          </div>
          {/* An existing-but-blank doc reads differently from "no working doc yet". */}
          {!editing && !(doc.body || '').trim() && (
            <div className="muted" style={{ fontSize: 12 }}>Document exists but is empty (v{doc.version}). Check out to write the first content.</div>
          )}
          {/* Edit | Preview | Split toggle. Preview is a read-only render of
              the live buffer; it touches no storage/provenance path. */}
          <div className="ov-wd-viewbar">
            <div className="ov-seg" role="group" aria-label="Editor view">
              {['edit', 'preview', 'split'].map((m) => (
                <button key={m} type="button" className={view === m ? 'active' : ''}
                        aria-pressed={view === m} onClick={() => setView(m)}>
                  {m === 'edit' ? 'Edit' : m === 'preview' ? 'Preview' : 'Split'}
                </button>
              ))}
            </div>
          </div>
          <div className={`ov-wd-panes${view === 'split' ? ' split' : ''}`}>
            {view !== 'preview' && (
              <div className="ov-wd-editor">
                <CodeMirror
                  value={text}
                  height="260px"
                  editable={editing}
                  readOnly={!editing}
                  theme="dark"
                  extensions={[markdown()]}
                  basicSetup={{ lineNumbers: true, highlightActiveLine: editing, foldGutter: false }}
                  onChange={(v) => setText(v)}
                />
              </div>
            )}
            {view !== 'edit' && (
              <div className="ov-wd-preview ov-md" ref={previewRef}
                   dangerouslySetInnerHTML={{ __html: previewHtml }} />
            )}
          </div>
          <div className="ov-wd-actions">
            {editing ? (
              <button className="ov-btn primary" onClick={onCheckin} disabled={busy}>{busy ? 'Saving…' : 'Save (check in)'}</button>
            ) : (
              <button className="ov-btn" onClick={onCheckout} disabled={busy}>{busy ? 'Checking out…' : 'Checkout'}</button>
            )}
            {/* Freeze the last checked-in state — not offered mid-edit (check in first). */}
            {!editing && (doc.body || '').trim() && (
              <button className="ov-btn" onClick={onFreeze} disabled={busy || freezing}
                      title="Snapshot the current body into a tamper-evident evidence record">
                {freezing ? 'Freezing…' : 'Freeze as evidence record'}
              </button>
            )}
            {toolbar && toolbar({ body: text, doc, editing })}
          </div>
          <div className="ov-wd-snaps">
            <div className="ov-wd-snaps-head">Frozen snapshots</div>
            {snapshots.length === 0 ? (
              <div className="ov-empty" style={{ padding: '8px 0' }}>No frozen snapshots yet.</div>
            ) : (
              <ul className="ov-wd-snaplist">
                {snapshots.map((a) => (
                  <li className="ov-wd-snap-group" key={a.id}>
                    <div className="ov-wd-snap">
                      <span className="ov-pill">v{snapVersion(a)}</span>
                      {a.id === doc.frozenAttachmentId && <span className="ov-pill ok">current</span>}
                      {a.contentSha256 && <span className="ov-mono" title={a.contentSha256}>#{String(a.contentSha256).slice(0, 10)}</span>}
                      <span className="ov-wd-snap-when">{a.createdAt ? new Date(a.createdAt).toLocaleString() : ''}</span>
                      <button className="ov-btn tiny" onClick={() => onExportPdf(a)} disabled={exportingId === a.id}
                              title="Render this tamper-evident snapshot to a stamped PDF evidence record">
                        {exportingId === a.id ? 'Exporting…' : 'Export PDF'}
                      </button>
                    </div>
                    {rendersFor(a.id).map((r) => (
                      <div className="ov-wd-snap ov-wd-render" key={r.id}>
                        <span className="ov-pill">PDF</span>
                        {r.contentSha256 && <span className="ov-mono" title={r.contentSha256}>#{String(r.contentSha256).slice(0, 10)}</span>}
                        <span className="ov-wd-snap-when">{r.createdAt ? new Date(r.createdAt).toLocaleString() : ''}</span>
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}

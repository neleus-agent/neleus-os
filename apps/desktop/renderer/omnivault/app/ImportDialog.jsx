/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * ImportDialog — the CSV import wizard
 * (mode → upload → mapping → preview → result) in the `ov-dialog`
 * idiom. Parsing is fully client-side (FileReader + a quoted-field parser, 1000-row
 * cap mirroring the server limit); the wire is POST /api/nodes/import into the pinned
 * domain+layer, and the result step reports the server's per-row outcome honestly
 * ("Row N: [field] message") — partial success is shown as partial.
 *
 * Template download is generated CLIENT-SIDE from the same header set the server's
 * generateCsvTemplate uses: the sidecar channel (app.js api.request) is JSON-only, so the
 * text/csv body of GET /api/nodes/import/template cannot reach the island.
 */
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { useAsync } from './hooks.js';

const MODES = [
  { value: 'CREATE', title: 'Create new', desc: 'Create new records. Fails if the Source ID already exists.' },
  { value: 'UPDATE', title: 'Update existing', desc: 'Update existing records by Source ID. Fails if not found.' },
  { value: 'UPSERT', title: 'Create or update', desc: 'Creates when the Source ID is empty/unknown, updates when found.' },
];

// Base import fields (ImportRow in nodeImportService) + the parent field for non-root layers.
const BASE_FIELDS = [
  { key: 'sourceId', label: 'Source ID' },
  { key: 'name', label: 'Name', required: true },
  { key: 'description', label: 'Description' },
  { key: 'status', label: 'Status' },
  { key: 'region', label: 'Region' },
  { key: 'notes', label: 'Notes' },
  { key: 'headEmail', label: 'Head email' },
];
const PARENT_FIELD = { key: 'parentSourceId', label: 'Parent Source ID' };

// Header alias auto-detect.
const normalize = (s) => s.toLowerCase().replace(/[_\s-]/g, '');
const ALIASES = {
  // NB deliberately NO bare 'id' alias: the island's own export writes the
  // omnitrexId under the header "ID" — auto-mapping that onto sourceId would key UPDATEs wrongly.
  sourceId: ['sourceid', 'source_id', 'source id', 'clientid', 'client_id', 'externalid'],
  name: ['name', 'title', 'displayname', 'display_name', 'label'],
  description: ['description', 'desc', 'summary', 'details'],
  parentSourceId: ['parentsourceid', 'parent_source_id', 'parent source id', 'parent', 'parentid', 'parent_id'],
  headEmail: ['heademail', 'head_email', 'head email', 'owner', 'owneremail', 'owner_email', 'responsible'],
  status: ['status', 'state', 'clientstatus', 'client_status'],
  region: ['region', 'location', 'area', 'geography'],
  notes: ['notes', 'note', 'comments', 'comment', 'remarks'],
};
const autoDetect = (headers, fields) => {
  const mapping = {};
  for (const f of fields) {
    const aliases = ALIASES[f.key] || [normalize(f.key)];
    const match = headers.find((h) => aliases.some((a) => normalize(h) === normalize(a)));
    if (match) mapping[f.key] = match;
  }
  return mapping;
};

// Quoted-field CSV parsing. Unlike a per-line split (which SHEARS quoted fields
// containing newlines \u2014 and the island's own export legitimately emits those), this is a single
// quote-aware walk over the whole text: in-quote state survives line breaks, "" unescapes, and only
// UNQUOTED cells are trimmed (whitespace inside quotes is the author's, keep it).
const parseCSV = (text) => {
  const s = String(text || '').replace(/^\ufeff/, '');
  const records = [];
  let row = [], cur = '', inQuotes = false, quoted = false, any = false;
  const pushCell = () => { row.push(quoted ? cur : cur.trim()); cur = ''; quoted = false; };
  const pushRow = () => { pushCell(); records.push(row); row = []; any = false; };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else cur += ch; // includes newlines \u2014 a quoted field may span lines
    } else if (ch === '"') { inQuotes = true; quoted = true; any = true; }
    else if (ch === ',') { pushCell(); any = true; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      if (any || cur.trim()) pushRow(); // skip blank lines between records
    } else { cur += ch; any = true; }
  }
  if (any || cur.trim()) pushRow(); // flush a final unterminated record
  if (!records.length) return { headers: [], rows: [] };
  const headers = records[0];
  const rows = records.slice(1).map((values) => {
    const r = {};
    headers.forEach((h, i) => { r[h] = values[i] || ''; });
    return r;
  });
  return { headers, rows };
};

export function ImportDialog({ client, domainCode, layerCode, layerLabel, isRootLayer, onClose, onImported }) {
  const [step, setStep] = useState('mode'); // mode → upload → mapping → preview → result
  const [mode, setMode] = useState('CREATE');
  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState([]);
  const [rawRows, setRawRows] = useState([]);
  const [mapping, setMapping] = useState({});
  const [parseErrors, setParseErrors] = useState([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // server ImportResult
  const [sendErr, setSendErr] = useState(null);
  const [orgUnitNodeId, setOrgUnitNodeId] = useState('');
  const fileRef = useRef(null);

  // Org unit is a batch-level owner for CREATED rows: the server REQUIRES a top-level orgUnitNodeId
  // for any CREATE/UPSERT into a non-ORG domain (nodeService.createNode enforces it per node), and
  // ignores it for UPDATE and for the ORG domain. Mirrors CreateNodeDialog's org-unit picker: the
  // ORG domain's nodes, first 100 by name, with a truncation hint when the page isn't the whole set.
  const needsOrgUnit = domainCode !== 'ORG' && (mode === 'CREATE' || mode === 'UPSERT');
  const orgUnits = useAsync(
    () => (needsOrgUnit ? client.nodes({ domainCode: 'ORG', page: 1, pageSize: 100, sortBy: 'name' }) : Promise.resolve({ nodes: [] })),
    [needsOrgUnit]
  );
  const nodeOpt = (n) => `${n.name || '(unnamed)'}, ${n.groupLayerConfig?.singularLabel || n.layerCode || ''}`;
  const orgTruncated = !!(orgUnits.data?.pagination && orgUnits.data.pagination.totalCount > (orgUnits.data.nodes || []).length);
  const orgUnitMissing = needsOrgUnit && !orgUnitNodeId;

  const fields = useMemo(() => {
    const list = [...BASE_FIELDS];
    if (!isRootLayer) list.splice(1, 0, PARENT_FIELD);
    return list.map((f) => (f.key === 'sourceId' && mode === 'UPDATE' ? { ...f, required: true } : f));
  }, [isRootLayer, mode]);

  const onFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name); setParseErrors([]);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const { headers: h, rows } = parseCSV(ev.target?.result);
      const errs = [];
      if (!h.length) errs.push('No headers found in file');
      if (!rows.length) errs.push('No data rows found in file');
      if (rows.length > 1000) errs.push('Maximum 1000 rows per import');
      setParseErrors(errs);
      if (errs.length) { setHeaders([]); setRawRows([]); setMapping({}); return; }
      setHeaders(h); setRawRows(rows);
      setMapping(autoDetect(h, fields));
    };
    reader.onerror = () => setParseErrors(['Failed to read file']);
    reader.readAsText(file);
  };

  // Map raw rows onto ImportRow via the chosen column mapping ('' / unmapped → field omitted).
  const mapped = useMemo(
    () => rawRows.map((raw) => {
      const row = {};
      for (const f of fields) {
        const src = mapping[f.key];
        const v = src ? (raw[src] || '').trim() : '';
        if (v) row[f.key] = v;
      }
      row.name = row.name || '';
      return row;
    }),
    [rawRows, mapping, fields]
  );
  const mappingErrors = useMemo(() => {
    const errs = [];
    if (!mapping.name) errs.push('Map the Name column (required).');
    if (mode === 'UPDATE' && !mapping.sourceId) errs.push('Map the Source ID column (required for UPDATE mode).');
    return errs;
  }, [mapping, mode]);

  // Client-side template, mirroring nodeImportService.generateCsvTemplate's header set + example row.
  const downloadTemplate = () => {
    const h = ['sourceId', 'name', 'description'];
    if (!isRootLayer) h.push('parentSourceId');
    h.push('headEmail', 'status', 'region', 'notes');
    const ex = ['EXT-001', `Example ${layerLabel}`, `Description of the ${String(layerLabel).toLowerCase()}`];
    if (!isRootLayer) ex.push('PARENT-001');
    ex.push('user@example.com', 'LIVE', 'EU', 'Internal notes');
    const blob = new Blob(['\ufeff' + [h.join(','), ex.join(',')].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${domainCode.toLowerCase()}-${layerCode.toLowerCase()}-template.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const runImport = async () => {
    setBusy(true); setSendErr(null);
    try {
      const r = await client.importNodes({ domainCode, layerCode, mode, data: mapped, rawRows, orgUnitNodeId: needsOrgUnit ? orgUnitNodeId : undefined });
      setResult(r);
      setStep('result');
      if ((r?.success || 0) > 0) onImported && onImported();
    } catch (e) { setSendErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  // Esc closes (not mid-import).
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) { e.stopPropagation(); onClose(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const stepIdx = ['mode', 'upload', 'mapping', 'preview', 'result'].indexOf(step);
  const preview = mapped.slice(0, 5);
  const previewCols = fields.filter((f) => mapping[f.key]);

  return (
    <div className="ov-dialog-overlay" onClick={() => !busy && onClose()}>
      <div className="ov-dialog wide" role="dialog" aria-modal="true" aria-label="Import CSV" onClick={(e) => e.stopPropagation()}>
        <div className="ov-dialog-title">Import {layerLabel} records: {domainCode} · CSV</div>
        <div className="ov-imp-steps">
          {['Mode', 'Upload', 'Mapping', 'Preview', 'Result'].map((s, i) => (
            <span key={s} className={'ov-imp-step' + (i === stepIdx ? ' active' : i < stepIdx ? ' done' : '')}>{s}</span>
          ))}
        </div>

        {step === 'mode' && (
          <>
            <div className="ov-imp-modes">
              {MODES.map((m) => (
                <button key={m.value} className={'ov-imp-mode' + (mode === m.value ? ' sel' : '')} onClick={() => setMode(m.value)}>
                  <span className="ov-imp-mode-title">{m.title}</span>
                  <span className="ov-imp-mode-desc">{m.desc}</span>
                </button>
              ))}
            </div>
            <div className="ov-dialog-actions">
              <button className="ov-btn" onClick={onClose}>Cancel</button>
              <button className="ov-btn primary" onClick={() => setStep('upload')}>Next ›</button>
            </div>
          </>
        )}

        {step === 'upload' && (
          <>
            <p className="ov-dialog-msg">
              Pick a CSV file (first row = headers, max 1000 rows). Quoted fields and "" escapes are supported.
            </p>
            <div className="ov-imp-upload">
              <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={onFile} className="ov-imp-file" />
              {fileName && !parseErrors.length && rawRows.length > 0 && (
                <div className="ov-imp-fileinfo">✓ {fileName}: {rawRows.length} row{rawRows.length === 1 ? '' : 's'}, {headers.length} columns</div>
              )}
              {parseErrors.map((e) => <div className="ov-panel-err" key={e} style={{ margin: '8px 0 0' }}>{e}</div>)}
              <button className="ov-linkbtn" onClick={downloadTemplate} style={{ marginTop: 10 }}>
                ⇩ Download a starter template for this layer
              </button>
            </div>
            <div className="ov-dialog-actions">
              <button className="ov-btn" onClick={() => setStep('mode')}>‹ Back</button>
              <button className="ov-btn primary" disabled={!rawRows.length || parseErrors.length > 0} onClick={() => setStep('mapping')}>Next ›</button>
            </div>
          </>
        )}

        {step === 'mapping' && (
          <>
            <p className="ov-dialog-msg">Match each field to a CSV column (auto-detected from the headers where possible).</p>
            <div className="ov-fields">
              {fields.map((f) => (
                <div className="ov-field" key={f.key}>
                  <div className="ov-field-label">{f.label}{f.required ? ' *' : ''}</div>
                  <select className="ov-select" value={mapping[f.key] || ''}
                          onChange={(e) => setMapping((m) => { const n = { ...m }; if (e.target.value) n[f.key] = e.target.value; else delete n[f.key]; return n; })}>
                    <option value="">(not mapped)</option>
                    {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                  </select>
                </div>
              ))}
            </div>
            {mappingErrors.map((e) => <div className="ov-panel-err" key={e} style={{ margin: '10px 0 0' }}>{e}</div>)}
            <div className="ov-dialog-actions">
              <button className="ov-btn" onClick={() => setStep('upload')}>‹ Back</button>
              <button className="ov-btn primary" disabled={mappingErrors.length > 0} onClick={() => setStep('preview')}>Next ›</button>
            </div>
          </>
        )}

        {step === 'preview' && (
          <>
            <p className="ov-dialog-msg">
              {mode} import of <strong>{mapped.length}</strong> row{mapped.length === 1 ? '' : 's'} into {domainCode} ▸ {layerLabel}.
              First {preview.length} shown.
            </p>
            <div className="ov-imp-previewwrap">
              <table className="ov-table ov-imp-preview">
                <thead><tr><th>#</th>{previewCols.map((f) => <th key={f.key}>{f.label}</th>)}</tr></thead>
                <tbody>
                  {preview.map((row, i) => (
                    <tr key={i}><td className="ov-mono">{i + 1}</td>{previewCols.map((f) => <td key={f.key}>{row[f.key] || ''}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
            {needsOrgUnit && (
              <div className="ov-field wide" style={{ margin: '12px 0 0' }}>
                <div className="ov-field-label">Org unit *</div>
                <select className="ov-select" value={orgUnitNodeId} onChange={(e) => setOrgUnitNodeId(e.target.value)}>
                  <option value="">{orgUnits.loading ? 'Loading…' : 'Select the org unit that owns the created records…'}</option>
                  {(orgUnits.data?.nodes || []).map((n) => <option key={n.id} value={n.id}>{nodeOpt(n)}</option>)}
                </select>
                {orgTruncated && (
                  <div className="ov-pick-hint">Showing the first {(orgUnits.data.nodes || []).length} of {orgUnits.data.pagination.totalCount} (sorted by name).</div>
                )}
                {orgUnitMissing && (
                  <div className="ov-panel-err" style={{ margin: '8px 0 0' }}>
                    Pick an org unit: {mode} into {domainCode} needs an owner for the rows it creates.
                  </div>
                )}
              </div>
            )}
            <div className="ov-gov-note" style={{ margin: '12px 0 0' }}>
              ◆ Governed write: POST /api/nodes/import through the two-lock gate; each row is created/updated with an audit trail.
            </div>
            {sendErr && <div className="ov-panel-err" style={{ margin: '10px 0 0' }}>Couldn’t import: {sendErr}</div>}
            <div className="ov-dialog-actions">
              <button className="ov-btn" onClick={() => setStep('mapping')} disabled={busy}>‹ Back</button>
              <button className="ov-btn primary" onClick={runImport} disabled={busy || orgUnitMissing}>{busy ? 'Importing…' : `⇪ Import ${mapped.length} rows`}</button>
            </div>
          </>
        )}

        {step === 'result' && result && (
          <>
            {/* Honest partial reporting. All-failed = validation errors, styled as
                plain errors — 'refused' stays reserved for the governed write gate's 403s. */}
            <div className={'ov-bulk-note ' + (result.failed > 0 ? (result.success > 0 ? 'warn' : 'err') : 'ok')}>
              {result.created?.length || 0} created, {result.updated?.length || 0} updated
              {result.failed > 0 ? `, ${result.failed} failed.` : '.'}
            </div>
            {(result.errors || []).length > 0 && (
              <ul className="ov-imp-errors">
                {result.errors.slice(0, 50).map((er, i) => (
                  <li key={i}>{er.row === 0 ? 'Batch' : `Row ${er.row}`}: {er.field ? `[${er.field}] ` : ''}{er.message}</li>
                ))}
                {result.errors.length > 50 && <li className="muted">…and {result.errors.length - 50} more</li>}
              </ul>
            )}
            <div className="ov-dialog-actions">
              <button className="ov-btn" onClick={() => { setStep('preview'); setResult(null); }}>‹ Back</button>
              <button className="ov-btn primary" onClick={onClose}>Done</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

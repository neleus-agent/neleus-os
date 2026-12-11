/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * AuditTrail — the tamper-evident audit chain, made visible.
 *
 * Two surfaces over the same NodeAuditLog chain:
 *   AuditView       — the global Audit page (estate-wide): a flat governance-ledger table with
 *                     absolute timestamps, filters (domain · action · human/AI) and offset paging.
 *                     GET /api/nodes/audit/estate (read-gated per domain server-side).
 *   NodeAuditTrail  — the per-node history feed for the NodePanel accordion: a quiet timeline
 *                     (action · field · relative time), PREVIOUS/UPDATED cards on value changes,
 *                     actor footer, working cursor "Load more". GET /api/nodes/:id/audit-log.
 *
 * Information design: a 7-col grid with inline old→new for the estate table, and a timeline with
 * stacked change cards for the node feed — both in the ov-* idiom. Both carry
 * the chain hash (entryHash, 12-char mono prefix, full hash + seq on hover)
 * and dual-principal AI provenance (acting agent + accountable human + AI chip).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useAsync } from './hooks.js';

// The provenance segment. It is NOT on the shell's second bar
// (it is a filter beside action/domain, not navigation), so this
// view publishes no nav model at all and the segment below always renders.
const PROVENANCE = [['all', 'All'], ['human', 'Human'], ['ai', 'AI']];

// NodeAuditAction enum (schema/grc.prisma) — a stable vocabulary, offered in the action filter.
const ACTIONS = [
  'CREATED', 'UPDATED', 'ARCHIVED', 'RESTORED', 'LINKED', 'UNLINKED', 'DELETED', 'MOVED',
  'ATTACHED', 'DETACHED', 'CHECKIN', 'SUPERSEDE', 'PRUNE', 'LEGAL_HOLD_SET', 'LEGAL_HOLD_LIFT',
  'QUARANTINE', 'SHRED', 'APPROVED', 'SIGNED', 'RATIFIED',
];

// Humanized field names; raw key is the fallback.
const FIELD_LABELS = {
  name: 'Name', description: 'Description', notes: 'Notes', sourceId: 'Source ID',
  statusValue: 'Status', clientStatus: 'Status', headId: 'Owner', assigneeId: 'Assignee',
  delegateId: 'Delegate', agentAssigneeId: 'Agent assignee', agentSecondaryId: 'Agent secondary',
  orgUnitNodeId: 'Org unit', parentId: 'Parent', criticality: 'Criticality',
  bulk_update: 'Bulk update', workingDoc: 'Working document',
};
const fieldLabel = (f) => (f ? (FIELD_LABELS[f] || f) : null);

// Values are stored as JSON strings — parse for display; null/empty → (empty), booleans → Yes/No.
function parseValue(v) {
  if (v == null || v === '') return '(empty)';
  try {
    const p = JSON.parse(v);
    if (p == null || p === '') return '(empty)';
    if (typeof p === 'boolean') return p ? 'Yes' : 'No';
    if (typeof p === 'object') return JSON.stringify(p);
    return String(p);
  } catch {
    return String(v);
  }
}

const pad = (n) => String(n).padStart(2, '0');
function fmtAbs(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
// Relative ladder: Just now / m / h / d, then a short date.
function fmtRel(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  const m = Math.floor(ms / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  const dt = new Date(iso);
  const md = dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return dt.getFullYear() === new Date().getFullYear() ? md : `${md} ${dt.getFullYear()}`;
}

const personName = (p) => (p ? [p.firstName, p.lastName].filter(Boolean).join(' ').trim() || p.email || p.id : null);
const HASH_LEN = 12;

/** The chain cell — 12-char entryHash prefix in mono; full hash + seq on hover. Null on legacy rows. */
function ChainHash({ entry }) {
  if (!entry.entryHash) return <span className="ov-audit-hash muted">—</span>;
  const title = `entryHash ${entry.entryHash}` + (entry.seq != null ? ` · seq ${entry.seq}` : '')
    + (entry.contentSha256 ? `\ncontentSha256 ${entry.contentSha256}` : '');
  return <span className="ov-audit-hash" title={title}>{entry.entryHash.slice(0, HASH_LEN)}</span>;
}

/** Dual-principal actor: acting agent (+ AI chip) with the accountable human beneath, or the human. */
function Actor({ entry, inline }) {
  const agent = entry.agent?.name || null;
  const human = personName(entry.onBehalfOfUser) || personName(entry.user);
  const ai = !!entry.aiGenerated;
  if (inline) {
    return (
      <span className="ov-audit-actor-inline">
        <span className="name">{agent || human || '—'}</span>
        {ai && <span className="ov-audit-ai" title={entry.aiModel ? `AI-generated · ${entry.aiModel}` : 'AI-generated'}>AI</span>}
        {agent && human && <span className="muted"> for {human}</span>}
      </span>
    );
  }
  return (
    <div className="ov-audit-actor">
      <span>
        <span className="name">{agent || human || '—'}</span>
        {ai && <span className="ov-audit-ai" title={entry.aiModel ? `AI-generated · ${entry.aiModel}` : 'AI-generated'}>AI</span>}
      </span>
      {agent && human && <span className="muted for">for {human}</span>}
    </div>
  );
}

/** Inline old → new (the "Changes" column) — truncated, full value on hover. */
function ChangeInline({ entry }) {
  if (entry.oldValue == null && entry.newValue == null) return <span className="muted">—</span>;
  const oldV = parseValue(entry.oldValue);
  const newV = parseValue(entry.newValue);
  return (
    <span className="ov-audit-change">
      <span className="ov-audit-old" title={oldV}>{oldV}</span>
      <span className="ov-audit-arrow">→</span>
      <span className="ov-audit-new" title={newV}>{newV}</span>
    </span>
  );
}

// ── The global Audit page ────────────────────────────────────────────────────

const PAGE_SIZE = 50;

// Local-day → ISO instant: the table renders LOCAL timestamps (fmtAbs), so the date filter must
// mean local days too — a raw 'YYYY-MM-DD' would parse as UTC midnight and shift the boundary.
const dayStartIso = (d) => (d ? new Date(`${d}T00:00:00`).toISOString() : undefined);
const dayEndIso = (d) => (d ? new Date(`${d}T23:59:59.999`).toISOString() : undefined);

export function AuditView({ client }) {
  const [domain, setDomain] = useState('');
  const [action, setAction] = useState('');
  const [prov, setProv] = useState('all'); // all | human | ai
  const [fromDay, setFromDay] = useState(''); // YYYY-MM-DD (local)
  const [toDay, setToDay] = useState('');
  const [offset, setOffset] = useState(0);

  const domains = useAsync(() => client.domains(), []);

  const { data, error, loading } = useAsync(
    () => client.estateAuditLog({
      limit: PAGE_SIZE,
      offset,
      domain: domain || undefined,
      action: action || undefined,
      aiGenerated: prov === 'ai' ? 'true' : prov === 'human' ? 'false' : undefined,
      from: dayStartIso(fromDay),
      to: dayEndIso(toDay),
    }),
    [domain, action, prov, fromDay, toDay, offset],
  );

  const setFilter = (fn) => { fn(); setOffset(0); };

  const entries = data?.entries || [];
  const total = data?.total || 0;
  const from = total === 0 ? 0 : offset + 1;
  const to = offset + entries.length;

  return (
    <div className="ov-audit-root">
      <div className="ov-toolbar">
        <span className="ov-title">Estate audit trail</span>
        <span className="ov-audit-sub">every governed change, hash-chained · newest first</span>
        <span className="ov-spacer" />
        <span className="ov-facet-count">{loading ? '…' : `${from} to ${to} of ${total.toLocaleString()} entries`}</span>
      </div>

      <div className="ov-audit-filters">
        <select className="ov-select" value={domain} onChange={(e) => setFilter(() => setDomain(e.target.value))} aria-label="Filter by domain">
          <option value="">All domains</option>
          {(domains.data || []).map((d) => <option key={d.code} value={d.code}>{d.code}{d.name ? `: ${d.name}` : ''}</option>)}
        </select>
        <select className="ov-select" value={action} onChange={(e) => setFilter(() => setAction(e.target.value))} aria-label="Filter by action">
          <option value="">All actions</option>
          {ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        {/* The provenance segment lives HERE, always: it is a filter beside the
            action/domain selects, not navigation, so it never rides the shell's second bar. */}
        <div className="ov-seg" role="group" aria-label="Filter by provenance">
          {PROVENANCE.map(([k, lbl]) => (
            <button key={k} type="button" className={prov === k ? 'active' : ''} onClick={() => setFilter(() => setProv(k))}>{lbl}</button>
          ))}
        </div>
        {/* Server-side date range: local days, sent as ISO instants; a garbage date
            is a 400 from the route, never a silently ignored filter. */}
        <input type="date" className="ov-select" value={fromDay} max={toDay || undefined}
               onChange={(e) => setFilter(() => setFromDay(e.target.value))} aria-label="From date" title="Entries on or after this day" />
        <input type="date" className="ov-select" value={toDay} min={fromDay || undefined}
               onChange={(e) => setFilter(() => setToDay(e.target.value))} aria-label="To date" title="Entries on or before this day" />
        {(domain || action || prov !== 'all' || fromDay || toDay) && (
          <button type="button" className="ov-linkbtn" onClick={() => { setDomain(''); setAction(''); setProv('all'); setFromDay(''); setToDay(''); setOffset(0); }}>Reset</button>
        )}
      </div>

      {error ? (
        <div className="ov-error">Couldn’t load the audit trail: {error}</div>
      ) : (
        <>
          <table className={'ov-table ov-audit-table' + (loading ? ' ov-table-loading' : '')}>
            <thead>
              <tr>
                <th>Time</th><th>Action</th><th>Record</th><th>Domain</th><th>Field</th>
                <th>Change</th><th>Actor</th><th>Chain</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td><span className="ov-audit-when" title={new Date(e.createdAt).toISOString()}>{fmtAbs(e.createdAt)}</span></td>
                  <td><span className="ov-audit-action">{e.action}</span></td>
                  <td>
                    {e.node ? (
                      <>
                        <div className="ov-audit-rec-name">{e.node.name || '(unnamed)'}</div>
                        <div className="ov-audit-rec-id">{e.node.omnitrexId || ''}</div>
                      </>
                    ) : (
                      <span className="ov-audit-deleted" title="The record was deleted; its audit history is retained.">record deleted</span>
                    )}
                  </td>
                  <td>{e.node?.domainCode ? <span className="ov-pill">{e.node.domainCode}</span> : <span className="muted">—</span>}</td>
                  <td>{fieldLabel(e.fieldName) || <span className="muted">—</span>}</td>
                  <td><ChangeInline entry={e} /></td>
                  <td><Actor entry={e} /></td>
                  <td><ChainHash entry={e} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!loading && entries.length === 0 && (
            <div className="ov-empty">No audit entries match these filters.<div className="ov-empty-hint">Every governed write lands here. Try widening the filters.</div></div>
          )}
          {total > PAGE_SIZE && (
            <div className="ov-pager">
              <button className="ov-btn" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>← Newer</button>
              <span className="ov-pager-info">{from} to {to} of {total.toLocaleString()}</span>
              <button className="ov-btn" disabled={!data?.hasNextPage || loading} onClick={() => setOffset(offset + PAGE_SIZE)}>Older →</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ── The per-node history feed (NodePanel accordion) ──────────────────────────

export function NodeAuditTrail({ client, nodeId }) {
  const [entries, setEntries] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async (cur) => {
    setLoading(true); setError(null);
    try {
      const r = await client.nodeAuditLog(nodeId, { limit: 25, cursor: cur || undefined });
      setEntries((prev) => (cur ? [...prev, ...r.logs] : r.logs));
      setCursor(r.nextCursor);
      setHasNext(r.hasNextPage);
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }, [client, nodeId]);

  useEffect(() => { setEntries([]); load(null); }, [load]);

  if (error) return <div className="ov-error">Couldn’t load the audit trail: {error}</div>;
  if (loading && entries.length === 0) return <div className="ov-panel-loading">Loading the audit trail…</div>;
  if (entries.length === 0) return <div className="ov-empty">No changes recorded yet.</div>;

  return (
    <div>
      <ul className="ov-audit-feed">
        {entries.map((e) => (
          <li key={e.id} className="ov-audit-item">
            <div className="ov-audit-item-head">
              <span className="ov-audit-action">{e.action}</span>
              {e.fieldName && <span className="muted">· {fieldLabel(e.fieldName)}</span>}
              <span className="rule" />
              <span className="ov-audit-when" title={fmtAbs(e.createdAt)}>{fmtRel(e.createdAt)}</span>
            </div>
            {(e.action === 'UPDATED' || e.action === 'MOVED') && e.fieldName && (
              <div className="ov-audit-cards">
                <div className="ov-audit-card prev"><span className="cap">Previous</span><div className="val">{parseValue(e.oldValue)}</div></div>
                <div className="ov-audit-card"><span className="cap">Updated</span><div className="val">{parseValue(e.newValue)}</div></div>
              </div>
            )}
            <div className="ov-audit-item-foot">
              <Actor entry={e} inline />
              <ChainHash entry={e} />
            </div>
          </li>
        ))}
      </ul>
      {hasNext && (
        <div className="ov-audit-more">
          <button className="ov-btn" disabled={loading} onClick={() => load(cursor)}>{loading ? 'Loading…' : 'Load more history'}</button>
        </div>
      )}
    </div>
  );
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * AgentDetail — one agent's complete "book of work" as 7 ordered sections:
 * Identity · Mandate · Capability holdings · Structure gate · Capability runs (every run, incl. fails) ·
 * Lifecycle timeline · Provenance. Reads GET /api/omnivault/agents/:id/book-of-work.
 *
 * Two ORTHOGONAL badges, never fused: LIFECYCLE (Agent.status, 7-state) and EVAL (derived capability
 * assurance). The full legal disclosure (from the legal review, verbatim) is shown in Identity with the accountable
 * human resolved in.
 */
import React, { useState, useEffect } from 'react';
import { hasEvalRun, sectionMark } from './evalData.js';
import { useAsync } from './hooks.js';
import { extraGrantTargets } from './extensions.js';
import { FacetMenu, Pager } from './DomainsView.jsx';
import { NodePanel } from './NodePanel.jsx';
// Circular with Principals.jsx (which renders AgentDetail) — safe: both bindings are only
// dereferenced inside render functions, never at module evaluation.
import { canEditAccess, ROLE_FLOOR_NOTE } from './Principals.jsx';

const ROLES = ['NONE', 'VIEWER', 'EDITOR']; // DomainRole is exactly this (there is no domain ADMIN)

// Fixed legal wording: change it only with a legal review, punctuation included.
const LEGAL_PREFIX =
  'Non-human principal (system actor) — not a legal person; holds no legal capacity and cannot hold rights or obligations, give consent, or bind anyone. Accountable human: ';

function personName(p) {
  if (!p) return null;
  return [p.firstName, p.lastName].filter(Boolean).join(' ') || p.email || null;
}

/** Legal review: substitute the resolved humanOwner; a null owner BLOCKS (never omit the disclosure). */
function disclosure(humanOwner) {
  const name = personName(humanOwner);
  return name ? { text: LEGAL_PREFIX + name + '.', blocked: false }
              : { text: LEGAL_PREFIX + '(unresolved, action blocked)', blocked: true };
}

// The eval badge shows only when an eval run exists: with none there is nothing to report, and a permanent
// "Not eval'd" would read as a verdict the installation can never change.
// ('unevaluated' is exactly "no run": agentEvalStatusService derives it from the absence of one.)
// The runs section follows the same rule: it shows when this agent, or any agent of the roster, has a run.

function EvalBadge({ evalStatus }) {
  return <span className={'ov-badge-eval ' + evalStatus.status}>{evalStatus.badge}{evalStatus.latestScore ? ' · ' + evalStatus.latestScore : ''}</span>;
}

function LifeBadge({ status }) {
  return <span className={'ov-badge-life ' + (status || '')}>{(status || '—').replace(/_/g, ' ')}</span>;
}

export function AgentDetail({ client, agentId, onBack, showEval = false }) {
  const { data, error, loading } = useAsync(() => client.bookOfWork(agentId), [agentId]);
  // Editor context: the signed-in role gates the editing affordances (the server enforces
  // regardless — this only keeps the page honest); the domain catalogue feeds ③'s full row set.
  const ctx = useAsync(async () => {
    const [me, domains] = await Promise.all([
      client.me().catch(() => null),
      client.domains().catch(() => []),
    ]);
    return { me, domains };
  }, []);

  if (loading) return <div className="ov-loading">Loading book of work…</div>;
  if (error) return (
    <div>
      <button className="ov-back" onClick={onBack}>← Back to roster</button>
      <div className="ov-error">Couldn’t load this agent: {error}</div>
    </div>
  );

  const { identity, mandate, capabilityHoldings, structureGate, evalStatus, evalRuns, lifecycleTimeline, provenance } = data;
  const disc = disclosure(identity.humanOwner);
  const showRuns = showEval || evalRuns.length > 0;
  const me = ctx.data?.me || null;
  const editable = canEditAccess(me);

  return (
    // ov-twolock brings the --human/--agent palette vars into scope — without it the agent
    // .ov-role.agent accents (③ Lock-B roles, ⑧ seat badges) silently fall back to the muted default.
    <div className="ov-twolock">
      <button className="ov-back" onClick={onBack}>← Back to roster</button>

      {/* 1 · IDENTITY */}
      <div className="ov-bow-head">
        <h2>{identity.name}</h2>
        <span className="ov-badge-kind agent">{identity.principalLabel}</span>
      </div>
      <div className="ov-bow-badges">
        <span className="ov-bow-axis"><span className="ov-bow-axis-lbl">Lifecycle</span><LifeBadge status={identity.status} /></span>
        {hasEvalRun(evalStatus) && <span className="ov-bow-axis"><span className="ov-bow-axis-lbl">Eval</span><EvalBadge evalStatus={evalStatus} /></span>}
      </div>
      <div className="ov-bow-sec">
        <div className="ov-section-h">① Identity</div>
        <dl className="ov-kv">
          <dt>Title</dt><dd>{identity.title || '—'}</dd>
          <dt>Nicknames</dt><dd>{identity.nicknames?.length ? identity.nicknames.join(', ') : '—'}</dd>
          <dt>Model</dt><dd className="ov-mono">{identity.model || '—'}</dd>
          {/* `Agent.floors` (GRC / PERSONAL, plus any an extension adds) is the agent ACCESS WALL enforced in can(): the
              agent is clamped to NONE on any domain whose floor is not in this set. */}
          <dt title="Agent.floors: the floors this agent is admitted to; the permission gate (can()) clamps it to NONE on every other floor. Not editable here.">Floors · access wall</dt>
          <dd>{identity.floors?.length ? identity.floors.join(', ') : <span style={{ color: 'var(--danger)' }}>none (admitted nowhere)</span>}</dd>
          <dt>Department</dt><dd>{identity.department?.name || <span className="muted">—</span>}{identity.department?.omnitrexId ? <span className="muted ov-mono"> · {identity.department.omnitrexId}</span> : ''}</dd>
          <dt>Visibility</dt><dd>{identity.visibility || '—'}</dd>
          <dt>Clearance ceiling</dt><dd>{identity.maxClearanceTier || '—'}</dd>
          <dt>Accountable human</dt><dd>{personName(identity.humanOwner) || <span style={{ color: 'var(--danger)' }}>(unresolved)</span>}</dd>
        </dl>
        <div className={'ov-bow-disclosure' + (disc.blocked ? ' blocked' : '')}>{disc.text}</div>
      </div>

      {/* 2 · MANDATE */}
      <div className="ov-bow-sec">
        <div className="ov-section-h">② Mandate</div>
        <dl className="ov-kv">
          <dt>Scope</dt><dd>{mandate.scope || '—'}</dd>
          <dt>Boundary</dt><dd>{mandate.boundary || '—'}</dd>
          <dt>Declared scope · read</dt><dd>{mandate.rbacRead || '—'}</dd>
          <dt>Declared scope · write</dt><dd>{mandate.rbacWrite || '—'}</dd>
          <dt>Declared scope · private</dt><dd>{mandate.rbacPrivate || '—'}</dd>
        </dl>
      </div>

      {/* 3 · CAPABILITY HOLDINGS */}
      <div className="ov-bow-sec">
        <div className="ov-section-h">③ Capability holdings</div>
        <div className="ov-kv" style={{ gridTemplateColumns: '160px 1fr' }}>
          <dt style={{ color: 'var(--muted)' }}>Connectors</dt>
          <dd>
            {capabilityHoldings.connectors?.length ? (
              <span className="ov-chips-inline">
                {capabilityHoldings.connectors.map((c) => (
                  <span key={c.name} className="ov-badge">{c.name}{c.gated ? <span className="ov-pill" style={{ marginLeft: 4 }}>gated</span> : ''}</span>
                ))}
              </span>
            ) : <span className="muted">none</span>}
          </dd>
        </div>
        <LockBEditor client={client} agentId={agentId}
                     seedRows={capabilityHoldings.domainPermissions || []}
                     domains={ctx.data?.domains || []} editable={editable} />
      </div>

      {/* 4 · STRUCTURE GATE */}
      <div className="ov-bow-sec">
        <div className="ov-section-h">④ Structure gate</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}>
          <span className={'ov-pill ov-dot' + (structureGate.recorded ? ' ok' : '')}>{structureGate.recorded ? 'recorded' : 'not yet recorded'}</span>
        </div>
        <div className="muted" style={{ fontSize: 12.5 }}>{structureGate.note}</div>
      </div>

      {/* 5 · CAPABILITY RUNS (only where evaluation data exists; the later sections then move up one) */}
      {showRuns && <div className="ov-bow-sec">
        <div className="ov-section-h">⑤ Capability runs · {evalRuns.length}</div>
        {evalRuns.length === 0
          ? <div className="ov-empty" style={{ padding: '20px 0' }}>No capability runs recorded yet.<div className="ov-empty-hint">This agent is unevaluated. The climb starts with its first run.</div></div>
          : <RunsTable runs={evalRuns} />}
      </div>}

      {/* 6 · LIFECYCLE TIMELINE */}
      <div className="ov-bow-sec">
        <div className="ov-section-h">{sectionMark(6, showRuns)} Lifecycle timeline · {lifecycleTimeline.length}</div>
        {lifecycleTimeline.length === 0
          ? <div className="muted" style={{ fontSize: 12.5 }}>No lifecycle transitions recorded yet.</div>
          : <ul className="ov-timeline">
              {lifecycleTimeline.map((e, i) => (
                <li key={i}>
                  <span className="ov-tl-when">{fmtDate(e.at)}</span>
                  <span>
                    <span className="ov-tl-trans">{(e.fromStatus || 'start').replace(/_/g, ' ')} → {(e.toStatus || '').replace(/_/g, ' ')}</span>
                    <div className="ov-tl-locks">
                      {e.recommendedBy ? <>recommended by <b>{e.recommendedBy}</b></> : <span className="muted">no recommender</span>}
                      {e.authorizedByUserId ? <> · authorized by <span className="ov-mono">{e.authorizedByUserId}</span></> : ''}
                      {e.reason ? <> · {e.reason}</> : ''}
                    </div>
                  </span>
                </li>
              ))}
            </ul>}
      </div>

      {/* 7 · PROVENANCE */}
      <div className="ov-bow-sec">
        <div className="ov-section-h">{sectionMark(7, showRuns)} Provenance</div>
        <dl className="ov-kv">
          <dt>Accountable human</dt><dd>{personName(provenance.humanOwner) || <span style={{ color: 'var(--danger)' }}>(unresolved)</span>}{provenance.humanOwner?.email ? <span className="muted ov-mono"> · {provenance.humanOwner.email}</span> : ''}</dd>
          <dt>Tenant (group)</dt><dd className="ov-mono">{provenance.groupId || '—'}</dd>
          <dt>Created</dt><dd>{fmtDate(provenance.createdAt)}</dd>
          <dt>Knowledge base</dt><dd>{provenance.knowledge.total} indexed · {provenance.knowledge.counts.persona} persona · {provenance.knowledge.counts.skill} skill · {provenance.knowledge.counts.document} document</dd>
        </dl>
        {provenance.knowledge.items?.length > 0 && (
          <table className="ov-table" style={{ marginTop: 10 }}>
            <thead><tr><th>Kind</th><th>Path</th><th>SHA-256</th></tr></thead>
            <tbody>{provenance.knowledge.items.slice(0, 12).map((k, i) => (
              <tr key={i}><td>{k.kind}</td><td className="ov-mono">{k.path}</td><td className="ov-mono">{(k.sha256 || '').slice(0, 10)}</td></tr>
            ))}</tbody>
          </table>
        )}
        {provenance.knowledge.items?.length > 12 && <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>+ {provenance.knowledge.items.length - 12} more on disk.</div>}
      </div>

      {/* 8 · SEAT HOLDINGS */}
      <SeatHoldings client={client} agentId={agentId} mark={sectionMark(8, showRuns)} />

      {/* 9 · WHO MAY USE THIS AGENT */}
      <WhoMayUse client={client} agentId={agentId} agentName={identity.name} editable={editable} mark={sectionMark(9, showRuns)} />
    </div>
  );
}

/* ── ③ — the editable Lock B: role select over ALL grantable domains ────
   A table of only the EXISTING rows could never grant a new domain from here.
   Row set = the GRC floor from the domain catalogue + any grant target an installed extension registers
   (one the catalogue cannot supply) + any code the server already holds a row for. Writes go to PUT
   /api/omnivault/agents/:id/domain-permissions/:code; subset-only (AMPLIFY) and
   every other refusal surfaces in the inline error line, and the select reverts — the row shows
   what the server holds, never what was merely asked. */
/* STORED vs ENFORCED are two columns, never one. The server returns
   { domainCode, role, grantedRole, source } — `role` is what the write gate enforces, `grantedRole` is
   the row this select edits, `source` says which answered. Fusing them is a bug:
   a page that renders the stored row and calls it the agent's authority hides a seat-conferred role,
   and an operator then edits against a number no request ever uses. The select is bound to the
   STORED value; the Enforced column is read-only because it is a derivation, not a setting. */
function LockBEditor({ client, agentId, seedRows, domains, editable }) {
  const [rows, setRows] = useState(null); // Map(code → { role, grantedRole, source }); null until seeded
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const seed = () => new Map(seedRows.map((r) => [r.domainCode, r]));
  useEffect(() => { setRows(seed()); setErr(null); }, [agentId, seedRows]);

  const grc = domains.filter((d) => d.floor === 'GRC').map((d) => d.code);
  const codes = [...new Set([...grc, ...extraGrantTargets(), ...seedRows.map((r) => r.domainCode)])];
  const current = rows || seed();

  const setRole = async (code, role) => {
    setBusy(true); setErr(null);
    try {
      const saved = await client.setAgentDomainPermission(agentId, code, role);
      const stored = saved?.role || role;
      // A written row WINS over the seat, so enforced == stored the moment this returns. Reflecting
      // that locally keeps the two columns consistent without a refetch; a refusal reverts both.
      setRows((m) => { const n = new Map(m); n.set(code, { domainCode: code, role: stored, grantedRole: stored, source: 'row' }); return n; });
    } catch (e) {
      setErr(`${code} → ${role} refused: ${e?.message || e}`); // AMPLIFY / FORBIDDEN / TENANT — verbatim
    } finally { setBusy(false); }
  };

  if (grc.length === 0 && seedRows.length === 0) {
    return <div className="muted" style={{ fontSize: 12.5, marginTop: 10 }}>Couldn’t load the domain catalogue, so there are no rows to show (nothing is invented in its place).</div>;
  }
  const seated = codes.some((c) => current.get(c)?.source === 'seat');
  return (
    <div style={{ marginTop: 10 }}>
      {err && <div className="ov-error" style={{ padding: '6px 0', textAlign: 'left' }}>{err}</div>}
      <table className="ov-table">
        <thead><tr><th>Domain</th><th>Stored role (Lock B)</th><th>Enforced by the gate</th></tr></thead>
        <tbody>{codes.map((code) => {
          const row = current.get(code);
          const stored = row?.grantedRole || 'NONE';
          const enforced = row?.role || 'NONE';
          const viaSeat = row?.source === 'seat';
          return (
            // `.zero` styling belongs to .ov-locktable (not used here) — mute the label inline instead.
            <tr key={code}>
              <td style={enforced === 'NONE' ? { color: 'var(--muted)' } : undefined}>{code}</td>
              <td>
                {editable
                  ? <select className="ov-roleselect" value={stored} disabled={busy}
                            onChange={(e) => setRole(code, e.target.value)}>
                      {ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                    </select>
                  : <span className="ov-role agent">{stored}</span>}
                {!row?.grantedRole && <span className="muted" style={{ marginLeft: 6, fontSize: 11.5 }}>not set</span>}
              </td>
              <td>
                <span className={'ov-role ' + (enforced === 'NONE' ? '' : 'agent')}>{enforced}</span>
                {viaSeat && <span className="ov-pill" style={{ marginLeft: 6 }} title="No Lock B row is written for this domain. The agent holds a governance seat on it, which confers VIEWER (read, never write) until a row is set.">via seat</span>}
              </td>
            </tr>
          );
        })}</tbody>
      </table>
      <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
        {editable
          ? 'Subset-only: you can only grant a role you yourself hold in that domain. The server refuses amplification.'
          : ROLE_FLOOR_NOTE}
      </div>
      {seated && (
        <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
          “via seat” means nothing is written for that domain and a governance seat is answering instead.
          Writing any role, including NONE, takes precedence over the seat.
        </div>
      )}
    </div>
  );
}

/* ── ⑨ — who may use this agent (Lock 1, from the agent's side) ─────────
   GET …/grants returns resolved names + maker/checker status; this section renders
   it. Grant (picker over the tenant's people) / Approve (a DIFFERENT admin — the server refuses
   the maker, SoD) / Revoke, with every refusal in the inline error line. The read itself sits
   behind the ADMIN/EDITOR floor, so a VIEWER sees the server's refusal verbatim — an honest
   403, never a blank list. */
function WhoMayUse({ client, agentId, agentName, editable, mark }) {
  const [rev, setRev] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const [pick, setPick] = useState('');
  const grants = useAsync(() => client.agentGrants(agentId), [agentId, rev]);
  const roster = useAsync(() => client.principals().catch(() => ({ agents: [], users: [] })), []);

  const run = async (fn) => {
    setBusy(true); setErr(null);
    try { await fn(); setRev((n) => n + 1); }
    catch (e) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  const rows = grants.data || [];
  const users = roster.data?.users || [];
  const heldIds = new Set(rows.filter((g) => g.status !== 'REVOKED').map((g) => g.userId));
  const grantable = users.filter((u) => !heldIds.has(u.id));
  const nameOf = (id) => { const u = users.find((x) => x.id === id); return u ? (personName(u) || id) : id; };

  return (
    <div className="ov-bow-sec">
      <div className="ov-section-h">{mark} Who may use this agent{grants.data ? ` · ${rows.filter((g) => g.status === 'ACTIVE').length} active` : ''}</div>
      {!editable && <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>{ROLE_FLOOR_NOTE}</div>}
      {err && <div className="ov-error" style={{ padding: '6px 0', textAlign: 'left' }}>{err}</div>}
      {grants.loading ? <div className="ov-loading">Loading grants…</div>
        : grants.error ? <div className="ov-error">Couldn’t load who may use {agentName}: {grants.error}</div>
        : (
        <>
          {rows.length === 0
            ? <div className="ov-empty" style={{ padding: '14px 0' }}>Nobody may use this agent yet: deny-by-default until granted.</div>
            : <table className="ov-table">
                <thead><tr><th>Person</th><th>Status</th><th>Granted by</th><th>Approved</th><th>Since</th>{editable && <th></th>}</tr></thead>
                <tbody>{rows.map((g) => (
                  <tr key={g.userId}>
                    <td>{personName(g.user || {}) || g.userId}</td>
                    <td><GrantStatus status={g.status} /></td>
                    <td>{nameOf(g.grantedById)}</td>
                    <td>{g.approvalRequired
                      ? (g.approvedAt ? `${fmtDate(g.approvedAt)} · ${nameOf(g.approvedById)}` : <span className="muted">awaiting a second admin</span>)
                      : <span className="muted">not required</span>}</td>
                    <td className="muted">{fmtDate(g.createdAt)}</td>
                    {editable && (
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {g.status === 'PENDING_APPROVAL' && (
                          <button className="ov-btn primary" disabled={busy} onClick={() => run(() => client.approveGrant(agentId, g.userId))}>Approve</button>
                        )}
                        {g.status !== 'REVOKED'
                          ? <button className="ov-btn danger" disabled={busy} style={{ marginLeft: 6 }} onClick={() => run(() => client.revokeGrant(agentId, g.userId))}>Revoke</button>
                          : <button className="ov-btn" disabled={busy} onClick={() => run(() => client.grantAgent(agentId, g.userId))}>Re-grant</button>}
                      </td>
                    )}
                  </tr>
                ))}</tbody>
              </table>}
          {editable && grantable.length > 0 && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}>
              <select className="ov-roleselect" value={pick} disabled={busy} onChange={(e) => setPick(e.target.value)}>
                <option value="">Grant to…</option>
                {grantable.map((u) => <option key={u.id} value={u.id}>{personName(u)}</option>)}
              </select>
              <button className="ov-btn primary" disabled={busy || !pick}
                      onClick={() => run(async () => { await client.grantAgent(agentId, pick); setPick(''); })}>Grant</button>
              <span className="muted" style={{ fontSize: 11.5 }}>High-clearance agents enter PENDING until a different admin approves (SoD).</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function GrantStatus({ status }) {
  const ok = status === 'ACTIVE';
  const pend = status === 'PENDING_APPROVAL';
  return (
    <span className={'ov-pill ov-dot' + (ok ? ' ok' : '')} style={ok ? {} : pend ? { color: 'var(--warn)' } : { color: 'var(--muted)' }}>
      {status === 'PENDING_APPROVAL' ? 'pending approval' : status.toLowerCase()}
    </span>
  );
}

// ⑧ Seat holdings: every node where this agent holds a governance seat, server-filtered via
// GET /api/nodes?agentId= (agentAssigneeId OR agentSecondaryId; composes with the usual list params).
// Primary vs secondary is derived per row from the FK fields riding in the list payload and rendered
// in the agent idiom (.ov-role.agent). Domain/status facets are DISCOVERED from loaded rows
// (the List view's status-facet idiom); the count is the server's totalCount — honest, never a
// client-side scan. Row click opens the island's governed NodePanel (the existing node idiom).
function SeatHoldings({ client, agentId, mark }) {
  const PAGE = 25;
  const [page, setPage] = useState(1);
  const [domainFilter, setDomainFilter] = useState([]);
  const [statusFilter, setStatusFilter] = useState([]);
  const [domainOpts, setDomainOpts] = useState([]);   // discovered from loaded rows
  const [statusOpts, setStatusOpts] = useState([]);
  const [panel, setPanel] = useState(null);           // node open in the governed slide-in
  const [refreshKey, setRefreshKey] = useState(0);    // bumped by a panel Save/Archive
  const domKey = domainFilter.join(','), stKey = statusFilter.join(',');
  // Page reset rides IN the facet handlers (one batched render) rather than a follow-up effect —
  // an effect would let the stale-page query fire first and burn a request against the 60/min budget.
  const pickDomains = (v) => { setDomainFilter(v); setPage(1); };
  const pickStatuses = (v) => { setStatusFilter(v); setPage(1); };
  useEffect(() => { setDomainFilter([]); setStatusFilter([]); setDomainOpts([]); setStatusOpts([]); setPage(1); setPanel(null); }, [agentId]);

  const { data, error, loading } = useAsync(
    () => client.nodes({
      agentId, page, pageSize: PAGE, sortBy: 'name',
      domainCodes: domainFilter.length ? domainFilter : undefined,
      statuses: statusFilter.length ? statusFilter : undefined,
    }),
    [agentId, page, domKey, stKey, refreshKey]
  );
  useEffect(() => {
    if (!data?.nodes) return;
    const grow = (set) => (prev) => {
      const s = new Set(prev); data.nodes.forEach((n) => { const v = set(n); if (v) s.add(v); });
      const next = [...s].sort();
      return next.length === prev.length && next.every((v, i) => v === prev[i]) ? prev : next;
    };
    setDomainOpts(grow((n) => n.domainCode));
    setStatusOpts(grow((n) => n.statusValue));
  }, [data]);

  const rows = data?.nodes || [];
  const pagination = data?.pagination || null;
  const total = pagination?.totalCount;
  const filtered = domainFilter.length || statusFilter.length;

  return (
    <div className="ov-bow-sec">
      <div className="ov-section-h">{mark} Seat holdings{typeof total === 'number' ? ` · ${total}${filtered ? ' matching' : ''}` : ''}</div>
      <div className="ov-facets">
        <FacetMenu label="Domain" options={domainOpts.map((v) => ({ value: v, label: v }))}
                   selected={domainFilter} onChange={pickDomains} emptyHint="No domains in view yet" />
        <FacetMenu label="Status" options={statusOpts.map((v) => ({ value: v, label: v }))}
                   selected={statusFilter} onChange={pickStatuses} emptyHint="No statuses in view yet" />
      </div>
      {error ? (
        <div className="ov-error">Couldn’t load seat holdings: {error}</div>
      ) : loading && !data ? (
        <div className="ov-loading">Loading seat holdings…</div>
      ) : rows.length === 0 ? (
        <div className="ov-empty" style={{ padding: '20px 0' }}>
          {filtered ? 'No seat holdings match the selected filters.' : 'This agent holds no node seats yet.'}
          <div className="ov-empty-hint">Node-level agent seats are assigned in the node’s Governance panel (agent assignee / secondary).</div>
        </div>
      ) : (
        <table className="ov-table">
          <thead><tr><th>Node</th><th>Domain</th><th>Layer</th><th>Status</th><th>Seat</th></tr></thead>
          <tbody>
            {rows.map((n) => (
              <tr key={n.id} className="clickable" onClick={() => setPanel(n)} title="Open node details">
                <td>{n.name || <span className="muted">(unnamed)</span>} <span className="muted ov-mono">{n.omnitrexId || ''}</span></td>
                <td>{n.domainCode || '—'}</td>
                <td>{n.groupLayerConfig?.singularLabel || n.layerCode || '—'}</td>
                <td><span className={'ov-pill ov-dot' + (n.isActive !== false && n.statusValue && !/(INACTIVE|ARCHIVED|RETIRED|DISABLED)/i.test(n.statusValue) ? ' ok' : '')}>{n.statusValue || (n.isActive === false ? 'INACTIVE' : 'ACTIVE')}</span></td>
                <td>
                  {n.agentAssigneeId === agentId && <span className="ov-role agent">primary</span>}
                  {n.agentSecondaryId === agentId && <span className="ov-role agent" style={{ marginLeft: n.agentAssigneeId === agentId ? 4 : 0 }}>secondary</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!error && rows.length > 0 && (pagination?.totalPages || 1) > 1 && (
        <Pager pagination={pagination} page={page} onPage={setPage} loading={loading} />
      )}
      {/* the island's governed node slide-in — same navigation idiom as the List view */}
      {panel && (
        <NodePanel nodeId={panel.id} seed={panel} client={client}
                   onClose={() => setPanel(null)} onChanged={() => setRefreshKey((k) => k + 1)} />
      )}
    </div>
  );
}

function RunsTable({ runs }) {
  const [open, setOpen] = useState(null);
  return (
    <table className="ov-table">
      <thead><tr><th>Date</th><th>Score</th><th>Result</th><th>Grader</th><th>Cross-grade</th><th>Verdict</th><th></th></tr></thead>
      <tbody>
        {runs.map((r) => (
          <React.Fragment key={r.runId}>
            <tr className={'ov-runrow' + (r.isHead ? '' : ' superseded')}>
              <td>{fmtDate(r.ranAt)}{r.isHead && <span className="ov-run-head">current</span>}</td>
              <td className="ov-mono">{r.totalScore}/{r.maxScore}</td>
              <td><span className={'ov-pill ov-dot' + (r.passed ? ' ok' : '')} style={r.passed ? {} : { color: 'var(--danger)' }}>{r.passed ? 'pass' : 'fail'}</span></td>
              <td>{r.gradedBy || <span className="muted">—</span>}</td>
              <td>{r.crossGradeAgreement ? `${r.crossGradeAgreement}${r.crossGradeModel ? ' (' + r.crossGradeModel + ')' : ''}` : <span className="muted">—</span>}</td>
              <td>{r.verdict || <span className="muted">—</span>}</td>
              <td>{r.results?.length ? <button className="ov-linkbtn" onClick={() => setOpen(open === r.runId ? null : r.runId)}>{open === r.runId ? 'hide' : 'lenses'}</button> : null}</td>
            </tr>
            {open === r.runId && r.results?.length > 0 && (
              <tr><td colSpan={7}>
                <div className="ov-lens-grid">
                  {r.results.map((q, i) => (
                    <span key={i} className={'ov-lens' + (q.pass ? '' : ' fail')}>{q.lens || q.questionId}: {q.total}{q.pass ? '' : ' ✗'}</span>
                  ))}
                </div>
              </td></tr>
            )}
          </React.Fragment>
        ))}
      </tbody>
    </table>
  );
}

function fmtDate(d) {
  if (!d) return '—';
  try { return new Date(d).toISOString().slice(0, 10); } catch { return String(d); }
}

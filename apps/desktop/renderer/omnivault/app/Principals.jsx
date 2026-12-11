/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Principals — the principals roster, split across two pages.
 *
 * There is no separate grant-admin tab — grant giving lives on the entities themselves
 * (People detail → the per-human agent-access editor here; Agents detail → editable ③ + ⑨ in
 * AgentDetail.jsx); the read-only cross-cutting proof is the Grants page under Principals.
 *
 *   kind="human" — People. The account view: the stats strip
 *     (GET /api/users/stats/overview), the paged full account roster (GET /api/users,
 *     excludeTerminated=false — the server default's `not TERMINATED` predicate drops the
 *     NULL-status rows this estate is made of), role / status / active columns, and a full
 *     account detail (GET /api/users/:id) with the per-human agent-access editor.
 *     The private floor holds server-side on BOTH sources: /api/users runs filterPrivateFloorMembers
 *     (routes/users/listings.ts) exactly as /api/omnivault/principals does — Personal-department
 *     members stay excluded without any client-side filtering.
 *   kind="agent" — Agents. The roster half + each agent's book of work (AgentDetail).
 *   no kind — the original mixed roster (unused by the shell, kept as the default).
 */
import React, { useState, useMemo, useEffect } from 'react';
import { useAsync } from './hooks.js';
import { usePublishNav } from './nav.js'; // external nav bridge — publish this view's sub-nav
import { AgentDetail } from './AgentDetail.jsx';
import { hasEvalRun, anyEvalData } from './evalData.js';
import { Pager } from './DomainsView.jsx';

const ROLE_FLOOR_NOTE = 'Changing access needs an administrator. You are viewing read-only.';

/** ADMIN or staff, the roles the server lets change access. An EDITOR may read it, not change it. */
export function canEditAccess(me) {
  return !!(me && (me.isPlatformStaff || me.role === 'ADMIN'));
}

export function Principals({ client, kind }) {
  // The drill selection lives HERE, not in the roster components: this component is the view root,
  // and the external nav bridge needs exactly one publisher per view — the one that can also
  // perform the back action.
  const [selectedAgent, setSelectedAgent] = useState(null);
  const [selectedHuman, setSelectedHuman] = useState(null);
  const drilled = !!(selectedAgent || selectedHuman);

  usePublishNav({
    back: drilled ? { label: '‹ Back', title: 'Back to roster' } : null,
    title: null,
    groups: [], // this view publishes no sub-nav groups
  }, {
    __back: () => { setSelectedAgent(null); setSelectedHuman(null); },
  });

  if (kind === 'human') {
    return <PeopleRoster client={client} selectedHuman={selectedHuman} onSelectHuman={setSelectedHuman} />;
  }
  return (
    <Roster client={client} kind={kind}
            selectedAgent={selectedAgent} onSelectAgent={setSelectedAgent}
            selectedHuman={selectedHuman} onSelectHuman={setSelectedHuman} />
  );
}

function personName(u) {
  return [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email || '—';
}

function KindBadge({ kind }) {
  return kind === 'agent'
    ? <span className="ov-badge-kind agent">Non-human principal (system actor)</span>
    : <span className="ov-badge-kind human">Human principal</span>;
}

function LifeBadge({ status }) {
  if (!status) return <span className="muted">—</span>;
  return <span className={'ov-badge-life ' + status}>{status.replace(/_/g, ' ')}</span>;
}

// The badge shows only when an eval run exists; with none the cell is blank like every other empty cell.
// The column itself shows only when some agent has a run (evalData.js).
function EvalBadge({ evalStatus }) {
  if (!hasEvalRun(evalStatus)) return <span className="muted">—</span>;
  return <span className={'ov-badge-eval ' + evalStatus.status}>{evalStatus.badge}{evalStatus.latestScore ? ' · ' + evalStatus.latestScore : ''}</span>;
}

function Card({ num, lbl }) {
  return (
    <div className="ov-card">
      <div className="ov-card-num">{num}</div>
      <div className="ov-card-lbl">{lbl}</div>
    </div>
  );
}

function ActivePill({ isActive }) {
  return <span className={'ov-pill ov-dot' + (isActive ? ' ok' : '')} style={isActive ? {} : { color: 'var(--danger)' }}>{isActive ? 'active' : 'inactive'}</span>;
}

/* ── People — the mini-HRM seed ─────────────────────────────────────────
   Stats strip + the PAGED full account roster. Data source is GET /api/users (page mode,
   excludeTerminated=false), not the principals projection: the roster needs role/status/active,
   which only the users read carries — and the private floor is enforced server-side
   on this route too. departmentName still comes from the principals projection (one extra read,
   joined by id) because the users list returns only the raw departmentNodeId. */
function PeopleRoster({ client, selectedHuman, onSelectHuman }) {
  const PAGE = 50;
  const [page, setPage] = useState(1);
  const [qInput, setQInput] = useState('');
  const [q, setQ] = useState(''); // debounced — each keystroke must not burn a request
  useEffect(() => {
    const t = setTimeout(() => { setQ(qInput.trim()); setPage(1); }, 400);
    return () => clearTimeout(t);
  }, [qInput]);

  const meta = useAsync(async () => {
    const [stats, principals, me] = await Promise.all([
      client.userStats().catch(() => null),   // strip missing ≠ page dead
      client.principals().catch(() => ({ agents: [], users: [] })),
      client.me().catch(() => null),
    ]);
    return { stats, principals, me };
  }, []);

  const usersQ = useAsync(
    () => client.usersPage({ page, pageSize: PAGE, ...(q ? { search: q } : {}) }),
    [page, q],
  );

  if (meta.loading || (usersQ.loading && !usersQ.data)) return <div className="ov-loading">Loading people…</div>;
  if (usersQ.error) return <div className="ov-error">Couldn’t load people: {usersQ.error}</div>;

  const { stats, principals, me } = meta.data || { stats: null, principals: { agents: [], users: [] }, me: null };
  const deptName = new Map((principals.users || []).map((u) => [u.id, u.departmentName]));

  if (selectedHuman) {
    return <HumanDetail client={client} user={selectedHuman} agents={principals.agents || []}
                        me={me} onBack={() => onSelectHuman(null)} />;
  }

  const { users, totalCount, totalPages } = usersQ.data;

  return (
    <>
      {stats && (
        <div className="ov-cards">
          <Card num={stats.total} lbl="People" />
          <Card num={stats.active} lbl="Active accounts" />
          <Card num={stats.inactive} lbl="Inactive" />
          <Card num={stats.byRole?.admins ?? 0} lbl="Admins" />
          <Card num={stats.byRole?.editors ?? 0} lbl="Editors" />
          <Card num={stats.byRole?.viewers ?? 0} lbl="Viewers" />
        </div>
      )}
      <div className="ov-toolbar">
        <span className="ov-title">People</span>
        <span className="muted" style={{ fontSize: 12.5 }}>{totalCount} people{q ? ' matching' : ''}</span>
        <span className="ov-spacer" />
        <input className="ov-search" type="search" placeholder="Search name / email / title…"
               value={qInput} onChange={(e) => setQInput(e.target.value)} />
      </div>
      <div className="ov-empty-hint" style={{ margin: '0 0 10px' }}>
        Full account roster, including people who have left. Employment status is shown exactly as recorded;
        a blank status reads “not recorded”, it is never guessed.
      </div>

      {users.length === 0
        ? <div className="ov-empty">No people match.<div className="ov-empty-hint">Try clearing the search.</div></div>
        : <table className="ov-table">
            <thead><tr><th>Principal</th><th>Email</th><th>Role</th><th>Status</th><th>Account</th><th>Department</th></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id} className="clickable" onClick={() => onSelectHuman(u)}>
                  <td>{personName(u)}{u.jobTitle ? <span className="muted"> · {u.jobTitle}</span> : ''}</td>
                  <td className="ov-mono">{u.email || '—'}</td>
                  <td>{u.role || '—'}</td>
                  <td>{u.statusValue || <span className="muted">not recorded</span>}</td>
                  <td><ActivePill isActive={u.isActive !== false} /></td>
                  <td>{deptName.get(u.id) || <span className="muted">—</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>}
      {(totalPages || 1) > 1 && (
        <Pager pagination={{ page, totalPages, totalCount, hasPrevPage: page > 1, hasNextPage: page < totalPages }}
               page={page} onPage={setPage} loading={usersQ.loading} />
      )}
    </>
  );
}

// The agents/mixed roster.
function Roster({ client, kind, selectedAgent, onSelectAgent, selectedHuman, onSelectHuman }) {
  const { data, error, loading } = useAsync(() => client.principals(), []);
  const [q, setQ] = useState('');
  // `kind` locks the roster to one half (the People / Agents page split); without it the toggle is free.
  const [kindFilter, setKindFilter] = useState(kind || 'all'); // all | agent | human

  const rows = useMemo(() => {
    if (!data) return [];
    const list = [...(data.agents || []), ...(data.users || [])];
    const needle = q.trim().toLowerCase();
    return list
      .filter((p) => kindFilter === 'all' || p.kind === kindFilter)
      .filter((p) => {
        if (!needle) return true;
        const name = p.kind === 'agent' ? p.name : personName(p);
        return `${name} ${p.title || ''} ${p.departmentName || ''} ${p.kind} ${p.model || ''}`.toLowerCase().includes(needle);
      })
      .sort((a, b) => {
        const an = a.kind === 'agent' ? a.name : personName(a);
        const bn = b.kind === 'agent' ? b.name : personName(b);
        return an.localeCompare(bn);
      });
  }, [data, q, kindFilter]);

  if (loading) return <div className="ov-loading">Loading principals…</div>;
  if (error) return <div className="ov-error">Couldn’t load principals: {error}</div>;
  const showEval = anyEvalData(data.agents);

  if (selectedAgent) {
    return <AgentDetail client={client} agentId={selectedAgent} showEval={showEval} onBack={() => onSelectAgent(null)} />;
  }
  if (selectedHuman) {
    return <HumanDetail client={client} user={selectedHuman} agents={data.agents || []}
                        me={null} onBack={() => onSelectHuman(null)} />;
  }

  const agentN = (data.agents || []).length;
  const humanN = (data.users || []).length;
  const title = kind === 'agent' ? 'Agents' : 'Principals';
  const countLbl = kind === 'agent' ? `${agentN} agents` : `${agentN} agents · ${humanN} people`;

  return (
    <>
      <div className="ov-toolbar">
        <span className="ov-title">{title}</span>
        <span className="muted" style={{ fontSize: 12.5 }}>{countLbl}</span>
        <span className="ov-spacer" />
        {!kind && (
        <div className="ov-viewtoggle" style={{ marginRight: 8 }}>
          <button className={kindFilter === 'all' ? 'active' : ''} onClick={() => setKindFilter('all')}>All</button>
          <button className={kindFilter === 'agent' ? 'active' : ''} onClick={() => setKindFilter('agent')}>Agents</button>
          <button className={kindFilter === 'human' ? 'active' : ''} onClick={() => setKindFilter('human')}>People</button>
        </div>
        )}
        <input className="ov-search" type="search" placeholder="Filter by name / department / kind…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {rows.length === 0
        ? <div className="ov-empty">No principals match.<div className="ov-empty-hint">Try clearing the filter or search.</div></div>
        : <table className="ov-table">
            <thead><tr><th>Principal</th><th>Title</th><th>Kind</th><th>Department</th>
              <th>Model</th><th>Lifecycle</th>{showEval && <th>Eval</th>}</tr></thead>
            <tbody>
              {rows.map((p) => p.kind === 'agent' ? (
                <tr key={'a:' + p.id} className="clickable" onClick={() => onSelectAgent(p.id)}>
                  <td>{p.councilSeat ? '♛ ' : ''}{p.name}</td>
                  <td>{p.title || <span className="muted">—</span>}</td>
                  <td><KindBadge kind="agent" /></td>
                  <td>{p.departmentName || <span className="muted">—</span>}</td>
                  <td className="ov-mono">{p.model || '—'}</td>
                  <td><LifeBadge status={p.status} /></td>
                  {showEval && <td><EvalBadge evalStatus={p.evalStatus} /></td>}
                </tr>
              ) : (
                <tr key={'u:' + p.id} className="clickable" onClick={() => onSelectHuman(p)}>
                  <td>{personName(p)}</td>
                  <td className="muted">—</td>
                  <td><KindBadge kind="human" /></td>
                  <td>{p.departmentName || <span className="muted">—</span>}</td>
                  <td className="muted">—</td>
                  <td className="muted">—</td>
                  <td className="muted">—</td>
                </tr>
              ))}
            </tbody>
          </table>}
    </>
  );
}

/* ── HumanDetail — the full account panel ───────────────────────────────
   The whole account: GET /api/users/:id returns account + employment + the resolved
   department + the inline UserDomainPermission rows. The per-domain roles render READ-ONLY and
   labelled "granted role": the EFFECTIVE role can differ (tenant-wide ADMIN is editor everywhere;
   seat and module overlays may apply) — a rights EDITOR is deliberately not offered here.
   The agent-access editor below is the grant half that is editable. */
function HumanDetail({ client, user: seed, agents, me: meSeed, onBack }) {
  const { data, error, loading } = useAsync(async () => {
    const [full, me] = await Promise.all([
      client.user(seed.id),
      meSeed ? Promise.resolve(meSeed) : client.me().catch(() => null),
    ]);
    return { full, me };
  }, [seed.id]);

  if (loading) return <div className="ov-loading">Loading account…</div>;
  if (error) return (
    <div>
      <button className="ov-back" onClick={onBack}>← Back to roster</button>
      <div className="ov-error">Couldn’t load this account: {error}</div>
    </div>
  );

  const { full: u, me } = data;
  const perms = u.domainPermissions || [];

  return (
    // ov-twolock scopes the --human/--agent palette vars (shared with AgentDetail/DomainsView/NodePanel).
    <div className="ov-twolock">
      <button className="ov-back" onClick={onBack}>← Back to roster</button>
      <div className="ov-bow-head">
        <h2>{personName(u)}</h2>
        <span className="ov-badge-kind human">Human principal</span>
      </div>

      <div className="ov-bow-sec">
        <div className="ov-section-h">Account</div>
        <dl className="ov-kv">
          <dt>Email</dt><dd className="ov-mono">{u.email || '—'}</dd>
          <dt>Tenant role</dt><dd>{u.role || '—'}{u.role === 'ADMIN' ? <span className="muted"> · editor everywhere by role</span> : ''}</dd>
          <dt>Clearance ceiling</dt><dd>{u.maxClearanceTier || '—'}</dd>
          <dt>Account</dt><dd><ActivePill isActive={u.isActive !== false} />{u.emailVerified ? <span className="muted"> · email verified</span> : <span className="muted"> · email not verified</span>}</dd>
          <dt>Job title</dt><dd>{u.jobTitle || '—'}</dd>
          <dt>Employee id</dt><dd className="ov-mono">{u.employeeId || '—'}</dd>
          <dt>Phone</dt><dd className="ov-mono">{u.phone || '—'}</dd>
        </dl>
      </div>

      <div className="ov-bow-sec">
        <div className="ov-section-h">Employment</div>
        <dl className="ov-kv">
          <dt>Status</dt><dd>{u.statusValue || <span className="muted">not recorded</span>}</dd>
          <dt>Type</dt><dd>{u.employmentType || '—'}</dd>
          <dt>Start date</dt><dd>{fmtDate(u.startDate)}</dd>
          <dt>Work location</dt><dd>{u.workLocation || '—'}</dd>
          <dt>Department</dt><dd>{u.department?.name || <span className="muted">—</span>}</dd>
          <dt>Manager</dt><dd>{u.manager ? personName(u.manager) : <span className="muted">—</span>}</dd>
          <dt>Created</dt><dd>{fmtDate(u.createdAt)}</dd>
          <dt>Last sign-in</dt><dd>{fmtDate(u.lastLoginAt)}</dd>
        </dl>
      </div>

      <div className="ov-bow-sec">
        <div className="ov-section-h">Per-domain rights: granted roles (read-only)</div>
        {perms.length === 0
          ? <div className="muted" style={{ fontSize: 12.5 }}>
              No per-domain rights rows{u.role === 'ADMIN' ? ': tenant-wide ADMIN holds editor everywhere by role, never painted as invented rows' : ' (deny-by-default)'}.
            </div>
          : <table className="ov-table">
              <thead><tr><th>Domain</th><th>Granted role</th><th>Since</th></tr></thead>
              <tbody>{perms.map((p) => (
                <tr key={p.domainCode}><td>{p.domainCode}</td>
                  <td><span className="ov-role human">{p.role}</span></td>
                  <td className="muted">{fmtDate(p.createdAt)}</td></tr>
              ))}</tbody>
            </table>}
        <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>
          Granted, not necessarily effective: seat and module overlays may apply. Rights are read-only here.
        </div>
      </div>

      <AgentAccess client={client} userId={u.id} userLabel={personName(u)} agents={agents} me={me} />
    </div>
  );
}

/* ── The per-human agent-access editor ──────────────────────────────────
   Which agents this person may use (Lock 1). Left: the tenant agent roster with an active-grant
   marker (ONE GET /api/omnivault/users/:id/agents — ACTIVE grants only, by contract). Right: the
   selected pair — grant status incl. PENDING (from the agent's grants read), Grant / Approve /
   Revoke (server-enforced maker/checker SoD), and the effective strip from ONE
   GET /api/omnivault/effective call. Every server refusal (AMPLIFY / SoD / TENANT / the ADMIN/EDITOR read
   floor) lands in the inline error line. */
function AgentAccess({ client, userId, userLabel, agents, me }) {
  const [agentId, setAgentId] = useState(null);
  const [rev, setRev] = useState(0);
  const editable = canEditAccess(me);

  const active = useAsync(() => client.userAgents(userId), [userId, rev]);
  const activeIds = new Set((active.data || []).map((a) => a.id));

  return (
    <div className="ov-bow-sec">
      <div className="ov-section-h">Agent access: which agents this person may use</div>
      {!editable && <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>{ROLE_FLOOR_NOTE}</div>}
      {active.error && <div className="ov-error">Couldn’t load this person’s active agents: {active.error}</div>}
      {agents.length === 0
        ? <div className="ov-empty" style={{ padding: '14px 0' }}>No agents in this tenant.</div>
        : (
          <div className="ov-tl-grid" style={{ gridTemplateColumns: '240px 1fr' }}>
            <div className="ov-tl-col agents">
              <h4>Agents · {activeIds.size} usable</h4>
              <div className="ov-tl-pick">
                {agents.map((a) => (
                  <button key={a.id} className={'ov-tl-item' + (agentId === a.id ? ' sel' : '')} onClick={() => setAgentId(a.id)}>
                    <span>{a.name}<div className="ov-tl-sub">{a.maxClearanceTier}{activeIds.has(a.id) ? ' · granted' : ''}</div></span>
                    <span className="ov-tl-dot" style={{ background: activeIds.has(a.id) ? 'var(--allow)' : 'var(--dorm)' }} />
                  </button>
                ))}
              </div>
            </div>
            <div className="ov-tl-panel">
              {agentId
                ? <PairPanel client={client} userId={userId} userLabel={userLabel}
                             agent={agents.find((a) => a.id === agentId)} agentId={agentId}
                             editable={editable} onChanged={() => setRev((n) => n + 1)} />
                : <div className="ov-tl-hint">Select an agent to see this pair’s grant and effective authority.</div>}
            </div>
          </div>
        )}
    </div>
  );
}

/* One (human, agent) pair: grant state + actions + the effective strip. Shared by the People
   detail; AgentDetail's ⑨ uses the same endpoints from the agent side. */
function PairPanel({ client, userId, userLabel, agent, agentId, editable, onChanged }) {
  const [rev, setRev] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const state = useAsync(async () => {
    // The grants read sits behind the ADMIN/EDITOR floor — a refusal here renders as the
    // honest error line below, never a silently empty pair.
    const [grants, eff] = await Promise.all([
      client.agentGrants(agentId),
      client.effective(userId, agentId), // the ONE effective call per selected pair
    ]);
    const grant = (grants || []).find((g) => g.userId === userId) || null;
    return { grant, eff };
  }, [userId, agentId, rev]);

  const run = async (fn) => {
    setBusy(true); setErr(null);
    try { await fn(); setRev((n) => n + 1); onChanged(); }
    catch (e) { setErr(e?.message || String(e)); }
    finally { setBusy(false); }
  };

  if (state.loading) return <div className="ov-loading">Computing the intersection…</div>;
  if (state.error) return <div className="ov-error">{state.error}</div>;

  const { grant, eff } = state.data;
  const status = grant ? grant.status : 'NO_GRANT';
  const held = (eff.domains || []).filter((d) => d.effectiveRole !== 'NONE');

  return (
    <div>
      <div className="ov-tl-status">
        <span className="ov-tl-pair"><span className="h">{userLabel}</span> <span className="muted">×</span> <span className="a">{agent?.name}</span></span>
        <div className="ov-tl-flags">
          <span className={'ov-tl-flag ' + (eff.hasActiveGrant ? 'on' : 'off')}>grant {statusLabel(status)}</span>
          <span className={'ov-tl-flag ' + (eff.sameTenant ? 'on' : 'off')}>{eff.sameTenant ? 'same tenant' : 'cross-tenant'}</span>
          <span className={'ov-tl-flag ' + (eff.agentEnabled ? 'on' : 'off')}>agent {eff.agentEnabled ? 'enabled' : 'disabled'}</span>
        </div>
        {editable && (
          <div className="ov-tl-actions">
            {status === 'PENDING_APPROVAL' && (
              <button className="ov-btn primary" disabled={busy} onClick={() => run(() => client.approveGrant(agentId, userId))}>Approve</button>
            )}
            {eff.hasActiveGrant || status === 'PENDING_APPROVAL'
              ? <button className="ov-btn danger" disabled={busy} onClick={() => run(() => client.revokeGrant(agentId, userId))}>Revoke</button>
              : <button className="ov-btn primary" disabled={busy} onClick={() => run(() => client.grantAgent(agentId, userId))}>Grant agent</button>}
          </div>
        )}
      </div>

      {err && <div className="ov-error" style={{ padding: '8px 0', textAlign: 'left' }}>{err}</div>}
      {status === 'PENDING_APPROVAL' && (
        <div className="muted" style={{ fontSize: 12, marginBottom: 8 }}>
          High-clearance grant, pending a second admin’s sign-off (maker/checker SoD: the server
          refuses the maker approving their own grant). Effective stays denied until approved.
        </div>
      )}

      <div className="muted" style={{ fontSize: 11.5, margin: '6px 0 4px' }}>Effective with this agent (MIN(human, agent), the number the write gate enforces):</div>
      {held.length === 0
        ? <div className="ov-tl-hint" style={{ padding: '8px 0' }}>Effective NONE in every domain. This pair holds no authority the write gate would honour.</div>
        : <div className="ov-chips-inline">
            {held.map((d) => (
              <span key={d.domainCode} className="ov-badge" title={`human ${d.humanRole} · agent ${d.agentRole}`}>
                {d.domainCode} <span className={'ov-role ' + (d.canRead ? 'eff-allow' : 'eff-deny')}>{d.effectiveRole}{d.canWrite ? ' ·rw' : d.canRead ? ' ·r' : ''}</span>
              </span>
            ))}
          </div>}
    </div>
  );
}

function statusLabel(s) {
  return s === 'ACTIVE' ? 'active' : s === 'PENDING_APPROVAL' ? 'pending' : s === 'REVOKED' ? 'revoked' : 'none';
}

function fmtDate(d) {
  if (!d) return '—';
  try { return new Date(d).toISOString().slice(0, 10); } catch { return String(d); }
}

export { PairPanel, ROLE_FLOOR_NOTE };

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Grants — who may act. The two-lock authority matrix for ONE human × ONE agent, READ-ONLY.
 *
 * SHAPE: pick a human on the left, an agent on the right; every domain is a
 * COLUMN; three rows underneath say, per domain, what the human holds, what the agent holds, and the
 * RESIDUAL the pair actually acts with.
 *
 * THE RIGHTS ARE A LADDER, NOT A SET. permissionService: `NONE < VIEWER < EDITOR`. There is no
 * separate "write" right to union in — EDITOR implies VIEWER — so the rung IS the broadest right the
 * pair holds, and the residual is MIN(human, agent). The cell prints the rung and what it permits,
 * because "EDITOR" alone tells a viewer nothing about read vs write.
 *
 * WHY THIS IS ONE SERVER CALL. Fanning out two requests per agent plus a paged user sweep, on
 * mount, against a 60/min limiter cannot finish inside any sane wait once the roster is long, and
 * the page would render nothing at all.
 * The intersection is computed in the DATABASE by GrantService.effectivePermissions —
 * MIN(human, agent) per domain, plus the gates that collapse it — so this page asks ONE endpoint for
 * the pair it is showing and renders the answer. Two calls total: the roster, then the pair.
 *
 * ALWAYS-CORRECT DOMAIN AXIS. The columns are whatever the server returns for the pair; the server
 * reads the domain roster from DomainDefinition rather than a hardcoded list. A domain
 * added to the catalogue appears here with no code change, which is the whole point.
 *
 * HONESTY RULES. A residual of NONE under two non-NONE locks is never printed bare: the header says
 * WHICH gate collapsed it (no active grant / different tenant / agent disabled), because a matrix that
 * shows "no access" without saying why reads as a broken page. A bare VIEWER gets an explicit refusal
 * before anything is fetched — this surface names people and maps the estate's authority.
 */
import React, { useState } from 'react';
import { useAsync } from './hooks.js';

// The three rungs, in order. `permits` is what the rung actually allows — the demo-legible half.
const RUNG = {
  EDITOR: { lbl: 'Edit', c: 'var(--ok)', permits: 'read + write' },
  VIEWER: { lbl: 'View', c: 'var(--warn)', permits: 'read only' },
  NONE: { lbl: '—', c: null, permits: 'no access' },
};
const rung = (r) => RUNG[r] || RUNG.NONE;
const personName = (u) => [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email || u.id;

/** One matrix cell. Colour carries the rung; the title carries the full sentence. */
function Cell({ role, domainCode, axis }) {
  const r = rung(role);
  return (
    <td
      className="ov-grant-cell"
      title={`${domainCode}, ${axis}: ${role} (${r.permits})`}
      style={{
        textAlign: 'center', padding: '5px 6px', fontSize: 11, whiteSpace: 'nowrap',
        color: r.c || 'var(--muted)', fontWeight: role === 'NONE' ? 400 : 600,
        background: r.c ? `color-mix(in srgb, ${r.c} 12%, transparent)` : 'transparent',
        borderBottom: '1px solid var(--line)',
      }}
    >
      {r.lbl}
    </td>
  );
}

/** Left/right principal picker. Filterable, because a long roster is not a scan. */
function Picker({ title, items, selectedId, onSelect, labelOf, subOf }) {
  const [q, setQ] = useState('');
  const needle = q.trim().toLowerCase();
  const shown = needle ? items.filter((i) => `${labelOf(i)} ${subOf(i) || ''}`.toLowerCase().includes(needle)) : items;
  return (
    <div className="ov-grant-picker" style={{ display: 'flex', flexDirection: 'column', minWidth: 200, maxWidth: 240, flex: '0 0 auto' }}>
      <div style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.06em', color: 'var(--muted)', marginBottom: 6 }}>
        {title} <span style={{ opacity: .7 }}>({items.length})</span>
      </div>
      <input
        className="ov-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter…"
        style={{ marginBottom: 6, padding: '5px 8px', fontSize: 12 }}
      />
      <div style={{ overflowY: 'auto', maxHeight: 420, border: '1px solid var(--line)', borderRadius: 8 }}>
        {shown.length === 0 && <div style={{ padding: 10, fontSize: 12, color: 'var(--muted)' }}>Nothing matches that.</div>}
        {shown.map((i) => {
          const on = i.id === selectedId;
          return (
            <button
              key={i.id} onClick={() => onSelect(i.id)} title={subOf(i) || labelOf(i)}
              style={{
                display: 'block', width: '100%', textAlign: 'left', border: 0, cursor: 'pointer',
                padding: '6px 9px', fontSize: 12, lineHeight: 1.35,
                background: on ? 'var(--accent-subtle)' : 'transparent',
                boxShadow: on ? 'inset 2px 0 0 var(--accent)' : 'none',
                color: on ? 'var(--text-brand)' : 'var(--fg)',
              }}
            >
              <div style={{ fontWeight: on ? 600 : 400 }}>{labelOf(i)}</div>
              {subOf(i) && <div style={{ fontSize: 10.5, opacity: on ? .85 : .6 }}>{subOf(i)}</div>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function GrantsOverview({ client }) {
  const [userId, setUserId] = useState(null);
  const [agentId, setAgentId] = useState(null);

  // Call 1 — the floor, then the roster. Both pickers come from ONE endpoint.
  const roster = useAsync(async () => {
    const me = await client.me();
    const allowed = !!(me && (me.isPlatformStaff || me.role === 'ADMIN' || me.role === 'EDITOR'));
    if (!allowed) return { allowed: false, me };
    const principals = await client.principals();
    return { allowed: true, me, agents: principals.agents || [], users: principals.users || [] };
  }, []);

  // Call 2 — the pair. Runs only once BOTH are chosen; the server does the intersection.
  const pair = useAsync(async () => {
    if (!userId || !agentId) return null;
    return client.effective(userId, agentId);
  }, [userId, agentId]);

  if (roster.loading) return <div className="ov-loading">Loading the authority matrix…</div>;
  if (roster.error) return <div className="ov-error">Couldn’t load the authority matrix: {roster.error}</div>;

  if (!roster.data?.allowed) {
    return (
      <div className="ov-audit-root">
        <div className="ov-toolbar">
          <span className="ov-title">Grants</span>
          <span className="ov-audit-sub">who may act: the two-lock authority matrix, read-only</span>
        </div>
        <div className="ov-empty">Viewing the authority matrix requires the EDITOR or ADMIN role.
          <div className="ov-empty-hint">
            You are signed in as {roster.data?.me?.email || 'an unknown account'} with the {roster.data?.me?.role || 'VIEWER'} role.
            This page maps the estate’s authority and names its people, so it sits above a bare read,
            the same floor the domain-seats surface enforces. Nothing was fetched.
          </div>
        </div>
      </div>
    );
  }

  const { agents, users } = roster.data;
  const human = users.find((u) => u.id === userId) || null;
  const agent = agents.find((a) => a.id === agentId) || null;
  const eff = pair.data;
  const domains = eff?.domains || [];

  // Which gate collapsed the residual — stated, never left for the reader to infer from a row of dashes.
  const gates = [];
  if (eff) {
    if (!eff.hasActiveGrant) gates.push('no active Lock-1 grant (this human may not use this agent)');
    if (!eff.sameTenant) gates.push('different tenant');
    if (eff.agentEnabled === false) gates.push('the agent is disabled');
  }

  return (
    <div className="ov-audit-root">
      <div className="ov-toolbar">
        <span className="ov-title">Grants</span>
        <span className="ov-audit-sub">
          who may act: pick a human and an agent; every domain is a column, and the residual is what the pair actually holds
        </span>
      </div>

      <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start', padding: '4px 2px 12px' }}>
        <Picker
          title="Humans" items={users} selectedId={userId} onSelect={setUserId}
          labelOf={personName} subOf={(u) => `${u.email || ''}${u.role ? ` · ${u.role}` : ''}`}
        />

        <div style={{ flex: 1, minWidth: 0 }}>
          {(!userId || !agentId) && (
            <div className="ov-empty" style={{ marginTop: 8 }}>
              Pick {(!userId && !agentId) ? 'a human and an agent' : !userId ? 'a human' : 'an agent'} to see the matrix.
              <div className="ov-empty-hint">
                The two locks are evaluated together: a pair holds <strong>MIN(human, agent)</strong> in every
                domain. Rights are a ladder (<em>no access → read only → read + write</em>), so the rung shown
                is the broadest right that pair holds there.
              </div>
            </div>
          )}

          {userId && agentId && pair.loading && <div className="ov-loading">Evaluating {personName(human || {})} × {agent?.name}…</div>}
          {userId && agentId && pair.error && <div className="ov-error">Couldn’t evaluate this pair: {pair.error}</div>}

          {eff && (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'baseline', marginBottom: 8 }}>
                <strong style={{ fontSize: 13 }}>{personName(human || {})}</strong>
                <span style={{ color: 'var(--muted)' }}>×</span>
                <strong style={{ fontSize: 13 }}>{agent?.name}</strong>
                <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>· {domains.length} domains</span>
              </div>

              {gates.length > 0 && (
                <div
                  className="ov-notice"
                  style={{ marginBottom: 8, padding: '7px 10px', fontSize: 12, borderRadius: 8,
                    border: '1px solid color-mix(in srgb, var(--warn) 40%, transparent)', background: 'var(--warn-subtle)', color: 'var(--fg)' }}
                >
                  <strong>Residual is NONE everywhere</strong>: {gates.join('; ')}. The two locks below are
                  shown as they are stored; the gate collapses the pair regardless of them, and the runtime
                  would deny, so the matrix says so rather than painting access this pair does not have.
                </div>
              )}

              <div style={{ overflowX: 'auto', border: '1px solid var(--line)', borderRadius: 10 }}>
                <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 640 }}>
                  <thead>
                    <tr>
                      <th style={{ position: 'sticky', left: 0, zIndex: 1, textAlign: 'left', padding: '7px 10px',
                        fontSize: 11, textTransform: 'uppercase', letterSpacing: '.05em',
                        background: 'var(--bg-2)', color: 'var(--muted)',
                        borderBottom: '1px solid var(--line)' }}>
                        Lock
                      </th>
                      {domains.map((d) => (
                        <th key={d.domainCode} title={d.domainCode}
                          style={{ padding: '7px 6px', fontSize: 10.5, fontWeight: 600, whiteSpace: 'nowrap',
                            color: 'var(--fg)', background: 'var(--bg-2)',
                            borderBottom: '1px solid var(--line)' }}>
                          {d.domainCode}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      { key: 'humanRole', label: 'Human', axis: 'human grant', hint: 'what this person holds (UserDomainPermission / tenant role)' },
                      { key: 'agentRole', label: 'Agent', axis: 'agent grant', hint: 'Lock B: this agent’s own per-domain scope' },
                      { key: 'effectiveRole', label: 'Residual', axis: 'residual', hint: 'MIN(human, agent), after the Lock-1 grant / tenant / enabled gates' },
                    ].map((row) => (
                      <tr key={row.key} style={row.key === 'effectiveRole' ? { background: 'var(--bg-3)' } : undefined}>
                        <th title={row.hint}
                          style={{ position: 'sticky', left: 0, zIndex: 1, textAlign: 'left', padding: '5px 10px',
                            fontSize: 11.5, whiteSpace: 'nowrap',
                            fontWeight: row.key === 'effectiveRole' ? 700 : 500,
                            background: row.key === 'effectiveRole' ? 'var(--bg-3)' : 'var(--bg-2)',
                            color: 'var(--fg)', borderBottom: '1px solid var(--line)' }}>
                          {row.label}
                        </th>
                        {domains.map((d) => (
                          <Cell key={d.domainCode} role={d[row.key]} domainCode={d.domainCode} axis={row.axis} />
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ marginTop: 8, display: 'flex', gap: 14, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--muted)' }}>
                {['EDITOR', 'VIEWER', 'NONE'].map((r) => (
                  <span key={r} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 11, height: 11, borderRadius: 3, display: 'inline-block',
                      background: rung(r).c || 'transparent', border: rung(r).c ? 0 : '1px solid var(--line)' }} />
                    {rung(r).lbl}: {r} ({rung(r).permits})
                  </span>
                ))}
              </div>
            </>
          )}
        </div>

        <Picker
          title="Agents" items={agents} selectedId={agentId} onSelect={setAgentId}
          labelOf={(a) => a.name}
          subOf={(a) => `${a.title || ''}${a.enabled === false ? ' · disabled' : ''}`}
        />
      </div>
    </div>
  );
}

export default GrantsOverview;

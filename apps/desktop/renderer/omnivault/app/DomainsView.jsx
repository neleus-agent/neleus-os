/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Domains view — the domain filter bar + the per-domain List / Tile
 * toggle. List = the CRUD table (records, status, owner/assignee); Tile = catalogue-style
 * cards. Both render existing GRC nodes from GET /api/nodes?domainCode=… The domain chips carry
 * live node counts from GET /api/graph.summary.nodesByDomain.
 */
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useAsync } from './hooks.js';
import { WorkingDocPanel } from './WorkingDoc.jsx'; // shared with NodePanel
import { KanbanView } from './KanbanView.jsx';
import { NodePanel } from './NodePanel.jsx';
import { CreateNodeDialog } from './CreateNodeDialog.jsx';
import { ImportDialog } from './ImportDialog.jsx';
import { commonStatuses } from './bulkStatus.js';
import { LayerSettingsDrawer } from './LayerSettings.jsx'; // per-domain gear drawer
import { Slot, domainViewFor, extraColumns } from './extensions.js'; // what installed extensions add to this surface
import { usePublishNav, useNavBridged } from './nav.js'; // external nav bridge — publish this view's sub-nav
// One search bar, four modes. Everything mode-specific lives in its own module so this
// file gains lines rather than a section; see SearchModes.jsx for the three rules it holds.
import { modeSpec, ModePicker, AnchorPicker, MatchExplainer, ModeRefusal, AnchorNeeded } from './SearchModes.jsx';
import { extraSearchModes } from './extensions.js';
// Domains that offer a bespoke third view. An installed extension may register more (extensions.js).
const DOMAIN_VIEW = {
  PRTF: { label: '◈ Board', node: (client) => <KanbanView client={client} domainCode="PRTF" layerCode="PROJ" /> },
};

// Domains where the Tile view exposes operating actions (ASST, VNDR, PROC-Loops).
const OPERATING = new Set(['ASST', 'VNDR', 'PROC']);

// While OMNIVAULT_RESOLVE_VIA_NODES is off, the LIVE connector switch is the ops-registry
// `enabled` flag, so a registry-backed tile keeps it in sync with the governed node's archive/restore.
async function syncRegistryEnabled(client, node, enabled) {
  if (node.sourceSystem !== 'omnivault-registry') return;
  const sid = node.sourceId || '';
  if (node.domainCode === 'VNDR' && sid.startsWith('supplier:')) return client.toggleSupplier(sid.slice('supplier:'.length), enabled);}

// `bundle` (additive, default null) narrows the domain bar + the "All" query to ONE floor from the
// domain catalogue's own `floor` field — an extension's page may reuse DomainsView verbatim
// with a fixed bundle. Never a hardcoded code list: the scoped set derives from the fetched rows.
// Null = the full Vault, unchanged — plus a nav-driven scope (Domains ▾ → GRC) via the 'bundle'
// nav group below.
export function DomainsView({ client, bundle: fixedBundle = null }) {
  const meta = useAsync(async () => {
    const [domains, graph] = await Promise.all([client.domains(), client.graph()]);
    return { domains, counts: graph.summary?.nodesByDomain || {} };
  }, []);

  const [domain, setDomain] = useState(null); // null = All
  // The nav-driven bundle scope (Domains ▾ → GRC drives it through the nav bridge). A
  // fixed-bundle mount (an extension's page) pins the scope instead and never publishes the bundle group.
  const [navBundle, setNavBundle] = useState(null);
  const bundle = fixedBundle || navBundle;
  const [view, setView] = useState('list');   // 'list' | 'tile' | 'board' | 'seats'
  const [q, setQ] = useState('');
  const [layer, setLayer] = useState(null);    // active (highlighted) layer code — the IA row's current layer
  // Family scope (search-bar chip) — bidirectional:
  //   down (drill-through): { id, name, parentId }            → the node's direct children
  //   up   (ancestors):     { id, name, up, ancestorIds[] }   → the node's ancestor chain (omnitrexIds)
  const [family, setFamily] = useState(null);
  const [gearOpen, setGearOpen] = useState(false); // the per-domain layer-settings drawer
  const [layersKey, setLayersKey] = useState(0);   // bumped by a gear toggle → refetch the ladder
  // All-holding rolled-up view. false = "my unit" (default: the user's own org
  // subtree); true = the whole holding (everything beneath their top ORG ancestor). A read-only
  // widening: writes stay bound to the user's unit server-side. No-op for unscoped users (they
  // already see everything). Passed to the list as `scope=holding`.
  const [holding, setHolding] = useState(false);
  // The search mode, and the anchor the two graph modes traverse from. The anchor is state here
  // rather than inside NodeList because it survives a view/domain change: having picked "which record
  // am I exploring", the operator should not have to pick it again to look at the same family as tiles.
  const [mode, setMode] = useState('direct');
  const [anchor, setAnchor] = useState(null);
  // Leaving an anchored mode drops the anchor: keeping it would leave a chip describing a traversal
  // that is no longer running, which reads as a filter that is silently doing nothing. Moving BETWEEN
  // the two anchored modes deliberately KEEPS it — "show me this record's family, now show me what it
  // links to" is one question asked twice, and making the operator re-pick would imply the second
  // traversal starts somewhere else.
  React.useEffect(() => { if (!modeSpec(mode).anchored) setAnchor(null); }, [mode]);

  /**
   * Picking an anchor CLEARS the search box, and that is a decision rather than a tidy-up.
   *
   * The same input does two different jobs either side of this moment: before, the text RESOLVES the
   * anchor; after, it FILTERS within the traversal. Leaving the text in place silently switched jobs —
   * the operator picked "Audit", got its family, and then saw only the relatives that also contain the
   * word "Audit", with nothing on screen saying so. In practice
   * the lineage result was empty and looked like a broken traversal. Clearing the box makes the change
   * of job visible, and the placeholder then states the new one.
   */
  const pickAnchor = (n) => { setAnchor(n); setQ(''); };
  const bespoke = domain ? (DOMAIN_VIEW[domain] || domainViewFor(domain)) : null;

  // The domain's active layer ladder. We TAG the fetched payload with the domain it was
  // fetched for: useAsync keeps stale `data` across a dep change, so tagging lets us treat the ladder as
  // valid only once it matches the current domain — this is what prevents landing on a stale layer code.
  const layerCfg = useAsync(
    async () => (domain ? { domain, layers: await client.groupLayers(domain) } : { domain: null, layers: [] }),
    [domain, layersKey]
  );
  const layersValid = !layerCfg.loading && layerCfg.data?.domain === domain;
  // The chips tolerate the STALE ladder during a gear-toggle refetch (the domain tag,
  // not the loading flag, is what guards against a cross-domain stale ladder). This avoids the
  // chip flicker + a transient activeLayers=[] that the landing effect would trip over.
  const activeLayers = useMemo(
    () => (layerCfg.data?.domain === domain ? (layerCfg.data.layers || []) : []).filter((l) => l.isEnabled).sort((a, b) => (a.level || 0) - (b.level || 0)),
    [layerCfg.data, domain]
  );

  // A domain switch resets the scope IMMEDIATELY (no transient query against the old family/layer)…
  React.useEffect(() => { setFamily(null); setLayer(null); }, [domain]);
  // …and the landing waits for a VALID ladder, re-landing on the highest active layer only when
  // there is no live pin (first land, or the pinned layer was just disabled via the gear).
  // Bailing during the refetch transient means an unrelated layer's toggle does not
  // clobber the pin or an active family scope, and costs no wasted unpinned fetch.
  React.useEffect(() => {
    if (!layersValid) return;
    if (layer && activeLayers.some((l) => l.code === layer)) return;
    setLayer(activeLayers.length ? activeLayers[0].code : null);
  }, [layersValid, activeLayers, layer]);

  // The gear drawer is per-domain: leaving the domain closes it. (Deliberately NOT keyed
  // on activeLayers: a gear toggle refetches the ladder and must not slam the drawer shut mid-edit.)
  React.useEffect(() => { setGearOpen(false); }, [domain]);

  // Falling off a board-domain (or to "All") drops back to List. (Hook before any early return.)
  React.useEffect(() => { if (view === 'board' && !bespoke) setView('list'); }, [bespoke, view]);
  // Governance (seats) is per-domain only — dropping to "All" returns to List.
  React.useEffect(() => { if (view === 'seats' && !domain) setView('list'); }, [domain, view]);

  // Derivations run BEFORE the loading/error returns: usePublishNav below is a hook, so nothing may
  // return above it. They all tolerate a null payload (empty domains / zero counts) while loading.
  const { domains: allDomains = [], counts = {} } = meta.data || {};
  // Bundles are a FIELD on the domain catalogue, never a hardcoded code list. The scoped
  // chip set and the code list the queries ride on both derive from the fetched rows' own `floor`
  // values; memoized so the code list keeps a stable identity across renders (effect-dep safe).
  const domains = useMemo(
    () => (bundle ? allDomains.filter((d) => d.floor === bundle) : allDomains),
    [allDomains, bundle]
  );
  const domainFilter = useMemo(() => (bundle ? domains.map((d) => d.code) : null), [bundle, domains]);
  // Every distinct bundle the catalogue declares — the nav group below is data-driven too.
  const bundles = useMemo(
    () => [...new Set(allDomains.map((d) => d.floor).filter(Boolean))].sort(),
    [allDomains]
  );
  const totalCount = domainFilter
    ? domains.reduce((a, d) => a + (counts[d.code] || 0), 0)
    : Object.values(counts).reduce((a, b) => a + b, 0);
  const domainObj = domain ? (domains.find((d) => d.code === domain) || { code: domain, name: domain }) : null;
  const activeLayerObj = activeLayers.find((l) => l.code === layer) || null;
  const searchable = view !== 'board' && view !== 'seats';
  // The domain's LANDING layer — the one the landing effect above lands on, and so the one "back to
  // this domain" has to mean. Named once because three places below need the same answer.
  const rootLayer = activeLayers.length ? activeLayers[0].code : null;
  const scopeLabel = bundle
    ? `${bundle} domains` // a scoped bar says so; unscoped stays 'All Domains'
    // Title case — it is the NAME of a page, and the top bar's Domains ▾ row
    // says it the same way. `${bundle} domains` above stays lower-case on purpose: "GRC domains" is
    // a description of a scope, not the name of anything.
    : 'All Domains';

  // ── the page breadcrumb ─────────────────────────────────────────
  // The domain trail is shown as a breadcrumb below the bar, e.g. `Organisation > Legal Entities`.
  //
  // A single title would name only the DEEPEST thing on screen
  // ("Legal Entities", "Ancestors of Acme BV") and never how you got there — and with the view
  // switcher living on the page rather than on the second bar, the page needs a heading that says where
  // you are, not just what you are looking at. Construction copied from settings.js's paintCrumb,
  // deliberately: ONE real <h1> with the trail as children, never a stack of styled divs, so the
  // page keeps exactly one heading and assistive tech reads the whole trail as its name.
  //
  // WHAT EACH SEGMENT MAPS TO. A segment is a PLACE this view's state can be in, and every non-leaf
  // one is clickable because it is somewhere you can actually go:
  //   1. scope  — `All Domains` / `GRC domains`: the chip bar with no domain chosen  → setDomain(null)
  //   2. domain — domainObj.name: that domain at its landing layer, no drill         → land again
  //   3. layer  — the active layer's plural label; the layer chips up top pick it    → drop the drill
  //   4. family — the node drill, `Under X` / `Ancestors of X`; always the leaf when present
  //
  // The LAYER segment is emitted only when the active layer is not the landing layer, and that is
  // what keeps the trail honest. Landing on a domain lands you on its first active layer, so at that
  // moment "Organisation" and "Holdings" name the same place — printing both would put a step in the
  // trail whose destination is the page you are already on. A crumb whose steps are not distinct
  // places is decoration; every step here moves you.
  //
  // Rejected: printing the whole LADDER (Organisation › Legal Entities
  // › Department). The ladder is a set of SIBLING layers, not a path — picking Department lists every
  // department in the domain, not the departments inside one legal entity — so stacking them would
  // assert a containment the query does not have. The real deepening is the family drill, segment 4.
  // (This describes what the state means today
  // and grows a segment when the state grows one.)
  const crumb = [
    { key: 'scope', label: scopeLabel, go: () => setDomain(null) },
    ...(domainObj ? [{ key: 'domain', label: domainObj.name,
      go: () => { setFamily(null); if (rootLayer) setLayer(rootLayer); } }] : []),
    ...(domainObj && activeLayerObj && layer !== rootLayer
      ? [{ key: 'layer', label: activeLayerObj.pluralLabel || activeLayerObj.singularLabel || activeLayerObj.code,
           go: () => setFamily(null) }]
      : []),
    ...(family ? [{ key: 'family', label: family.up ? `Ancestors of ${family.name}` : `Under ${family.name}` }] : []),
  ];
  // The gear drawer wants the FULL ladder (disabled layers included) and tolerates the
  // stale copy during a refetch (the drawer would otherwise blank while its own toggle lands).
  const fullLadder = layerCfg.data?.domain === domain ? (layerCfg.data.layers || []) : [];

  const jumpLayer = (code) => { setLayer(code); setFamily(null); }; // layer-jump resets the drill scope

  // ── external nav bridge (app/nav.js) ────────────────────────────────────────────────────────
  // Mirror the progressive-disclosure row (domain chips → layer chips) as plain JSON, so the vanilla
  // shell can render it as ONE global bar. Additive: every in-page control below stays as it was.
  //
  // The VIEW SWITCHER (⊞ List / ▦ Tile / ◈ Board / ◈ Governance) is deliberately NOT mirrored
  // here as a `views` group. The bar is one thing — where you ARE in the estate;
  // which shape you are looking at it in is a property of the page, and lives on the page: the
  // in-page .ov-viewtoggle renders whether or not a shell is driving the bar — see the toolbar below.
  // There is no `views` dispatch handler either: nothing publishes or drives one (no
  // data-nav="views:…" anywhere in index.html), so it would be a handler that no
  // control can reach.
  // The bundle group. Published so the shell's Domains ▾ entries can drive the scope through
  // the standard data-nav="bundle:…" idiom, but NEVER painted onto the second bar (SUBNAV_SKIP in
  // app.js — the menu already renders All and the floors one level up, and the chip bar must stay
  // exactly as it was when unscoped). Data-driven from the catalogue's own bundle values; included in
  // BOTH model shapes so a menu click lands even while drilled into a domain. A fixed-bundle mount
  // (an extension's page) publishes no bundle group — its scope is pinned.
  const bundleGroup = fixedBundle ? [] : [{
    id: 'bundle',
    items: [
      { id: '__all', label: 'All', title: 'All Domains, no bundle scope', active: !navBundle },
      ...bundles.map((b) => ({ id: b, label: b, title: `${b}: bundle-scoped domains`, active: navBundle === b })),
    ],
  }];
  const navModel = domain === null
    ? {
        back: null,
        title: null,
        groups: [{
          id: 'domains',
          items: [
            // `pin` — the row's ANCHOR, fixed on the left
            // side of the second bar. Without it, scrolling right carries this chip off the bar, which
            // means the way back to the unscoped view is the one entry you can lose by using the
            // row. A shell that renders this model as a global bar reads the flag and puts the item
            // in a FIXED left rail instead of in the scrolling run — it MOVES the published item, it
            // does not copy it, so there is still exactly one control that can carry `active`. A
            // shell that ignores the flag (a host that keeps the in-page row) is unaffected: the item is
            // still the first entry of the group, exactly where it always was.
            { id: '__all', label: 'All', title: 'All Domains', active: true, badge: totalCount, pin: true },
            ...domains.map((d) => ({ id: d.code, label: d.name, title: d.description || d.name, active: false, badge: counts[d.code] || 0 })),
          ],
        }, ...bundleGroup],
      }
    : {
        // `back` is the drilled bar's anchor and needs no flag — the shell pins it by construction,
        // for the same reason and into the same rail (see paintIslandSubnav in app.js).
        back: { label: '‹ Back', title: 'Back to All Domains' },
        title: domainObj.name,
        groups: [
          {
            id: 'layers',
            items: [
              ...activeLayers.map((l) => ({
                id: l.code,
                label: l.singularLabel || l.code,
                title: l.pluralLabel || l.singularLabel || l.code,
                active: layer === l.code && !family,
              })),
              { id: '__settings', label: '⚙', title: `Layer settings: enable or disable ${domainObj.name} layers`, active: false },
            ],
          },
          ...bundleGroup,
        ],
      };
  // True when the shell renders our sub-nav as its global second bar — then we stop drawing it here.
  const bridged = useNavBridged();
  usePublishNav(navModel, {
    // Unknown codes fall through to nothing — a no-op by construction, never a throw.
    domains: (id) => {
      if (domains.some((d) => d.code === id)) setDomain(id);
      else if (!id || id === '__all') setDomain(null);
    },
    layers: (id) => {
      if (id === '__settings') { if (domain) setGearOpen(true); return; }
      if (activeLayers.some((l) => l.code === id)) jumpLayer(id);
    },
    // The bundle scope (Domains ▾ → GRC / All Domains). Selecting a scope always lands on
    // the (scoped) chip bar, mirroring "the header lands on All". Unknown ids no-op by construction.
    bundle: (id) => {
      if (fixedBundle) return; // a pinned mount never re-scopes
      if (id === '__all') { setNavBundle(null); setDomain(null); }
      else if (bundles.includes(id)) { setNavBundle(id); setDomain(null); }
    },
    __back: () => { if (domain) setDomain(null); },
  });

  if (meta.loading) return <div className="ov-loading">Loading domains…</div>;
  if (meta.error) return <div className="ov-error">Couldn’t load domains: {meta.error}</div>;
  // Refusal shape — a bundle matching NO catalogue rows scopes to nothing and must say so.
  // Falling through would send an EMPTY domainCodes list, which the server treats as "no filter"
  // (where.ts guards on length) — i.e. the whole estate rendered under a bundle heading. Never that.
  if (bundle && !domains.length) {
    return <div className="ov-empty">No domains carry the “{bundle}” bundle. The catalogue’s bundle field is unseeded for it.</div>;
  }

  return (
    <div>
      {/* Single progressive-disclosure row (saves vertical space). State A = domain chips;
          selecting a domain DISSOLVES the row into that domain's active layers with a ‹ back. This row
          IS the domain+layer breadcrumb; the active layer is darkly coloured (the accent-fill .active).
          When a shell renders this row as its own global second bar, we drop it here rather
          than print the same controls twice; the page gets the height back. A host that passes no
          onNavChange still renders the row and keeps working. */}
      {!bridged && (
      <div className="ov-dombar ov-narrow-scroll">
        {domain === null ? (
          <>
            <button className="ov-chip active" onClick={() => setDomain(null)}>
              All <span className="ov-count">{totalCount}</span>
            </button>
            {domains.map((d) => (
              <button key={d.code} className="ov-chip" onClick={() => setDomain(d.code)} title={d.description || d.name}>
                {d.name} <span className="ov-count">{counts[d.code] || 0}</span>
              </button>
            ))}
          </>
        ) : (
          <>
            <button className="ov-chip ov-back" onClick={() => setDomain(null)} title="Back to all domains">‹ back</button>
            <span className="ov-layer-dom">{domainObj.name}</span>
            {layerCfg.loading && !activeLayers.length ? (
              <span className="ov-layer-hint">loading layers…</span>
            ) : !activeLayers.length ? (
              <span className="ov-layer-hint">no active layers</span>
            ) : activeLayers.map((l) => (
              <button key={l.code} data-code={l.code}
                className={'ov-chip ov-layer' + (layer === l.code && !family ? ' active' : '')}
                onClick={() => jumpLayer(l.code)} title={l.pluralLabel || l.singularLabel}>
                {l.singularLabel || l.code}
              </button>
            ))}
            {/* The per-domain layer-settings gear (layer enable/disable
                lives in a settings drawer, tucked right because it's rare; read-only elsewhere). */}
            <button className="ov-chip ov-gear" onClick={() => setGearOpen(true)}
                    title={`Layer settings: enable or disable ${domainObj.name} layers`}
                    aria-label={`${domainObj.name} layer settings`}>⚙</button>
          </>
        )}
      </div>
      )}

      {/* The breadcrumb heading — see the `crumb` build above for what each segment maps to.
          ONE <h1>: the island IS the whole of #page-domains and nothing else in it is a heading.
          Non-leaf steps are <button>s, never styled <a>s — they run local state and have no href,
          and an anchor without one is not keyboard-focusable and never appears in a screen reader's
          link list. The class vocabulary is the shell's (.crumb-root / .crumb-sep / .crumb-leaf, as
          Settings' heading uses); the RULES are in the island's own styles.js, because the island is
          served to hosts that do not ship renderer/styles.css — see the note there. The separator is
          aria-hidden: it is punctuation, not a word in the page's name. */}
      <h1 className="crumb ov-crumb">
        {crumb.map((c, i) => {
          const leaf = i === crumb.length - 1;
          return (
            <React.Fragment key={c.key}>
              {i > 0 && <span className="crumb-sep" aria-hidden="true">›</span>}
              {leaf
                ? <span className="crumb-leaf">{c.label}</span>
                : <button type="button" className="crumb-root" onClick={c.go} title={`Back to ${c.label}`}>{c.label}</button>}
            </React.Fragment>
          );
        })}
      </h1>

      {/* Everything else — search, unit/holding filter, view switcher — sits
          BELOW the breadcrumb. Structurally that is this row, plus the
          Status facet the NodeList renders one row lower. The row has no spacer:
          with nothing on the left of the row there is nothing to
          push, and a right-aligned run of controls under a left-aligned heading reads as two
          unrelated rows. */}
      <div className="ov-toolbar">
        {searchable && (
          <div className="ov-searchwrap">
            {/* Active family filter as a chip INSIDE the search bar (not a breadcrumb row). */}
            {family && (
              <span className="ov-familychip"
                    title={family.up ? `Family scope: ancestors of ${family.name}` : `Family scope: nodes under ${family.name}`}>
                <span className="ov-familychip-ico">{family.up ? '⤴' : '⧉'}</span>
                <span className="ov-familychip-name">{family.name}</span>
                <button className="ov-familychip-x" onClick={() => setFamily(null)} title="Clear family filter">×</button>
              </span>
            )}
            {/* The anchor, as a chip inside the bar, when a graph mode is running. */}
            {modeSpec(mode).anchored && anchor && (
              <AnchorPicker client={client} text={q} anchor={anchor}
                            onPick={pickAnchor} onClear={() => setAnchor(null)} domainScope={domainFilter} />
            )}
            <input className="ov-search" type="search"
                   placeholder={modeSpec(mode).anchored
                     ? (anchor ? 'Search within the traversal…' : 'Find the record to traverse from…')
                     : 'Filter records…'}
                   value={q} onChange={(e) => setQ(e.target.value)} />
            {/* The search-mode picker: the small dropdown beside the bar. */}
            <ModePicker mode={mode} onChange={setMode} />
            {/* The candidate list drops BELOW the bar, and only while an anchor is still being chosen. */}
            {modeSpec(mode).anchored && !anchor && (
              <AnchorPicker client={client} text={q} anchor={null}
                            onPick={pickAnchor} onClear={() => setAnchor(null)} domainScope={domainFilter} />
            )}
          </div>
        )}
        {/* Scope widener: "my unit" (default) ↔ the rolled-up all-holding view
            (everything beneath the parent company). Read-only widening; harmless for unscoped users. */}
        <div className="ov-scopetoggle" title="Record scope: your own org unit, or the whole holding rolled up">
          <button className={!holding ? 'active' : ''} onClick={() => setHolding(false)}
                  title="My unit: records owned by your org unit and everything below it">◱ My unit</button>
          <button className={holding ? 'wide-active' : ''} onClick={() => setHolding(true)}
                  title="All holding: everything beneath your parent company, rolled up across entities">⧉ All holding</button>
        </div>
        {/* The view switcher. It lives on the page, not on the shell's second bar, and renders
            whether or not a shell is driving the bar (see the nav model above).
            ◈ GOVERNANCE is the read view of the per-domain seat (DomainPrincipal: human owner,
            agentic primary and secondaries). It opens DomainSeats, which fetches and renders the
            seat data. */}
        <div className="ov-viewtoggle">
          <button className={view === 'list' ? 'active' : ''} onClick={() => setView('list')} title="List: the CRUD table">⊞ List</button>
          <button className={view === 'tile' ? 'active' : ''} onClick={() => setView('tile')} title="Tile: cards">▦ Tile</button>
          {bespoke && (
            <button className={view === 'board' ? 'active' : ''} onClick={() => setView('board')} title="Domain-specific view">{bespoke.label}</button>
          )}
          {domain && (
            <button className={view === 'seats' ? 'active' : ''} onClick={() => setView('seats')} title="Governance: the domain's four-seat 2×2 (owner/primary + secondaries)">◈ Governance</button>
          )}
        </div>
      </div>

      {view === 'seats' && domain
        ? <DomainSeats client={client} domain={domainObj} />
        : view === 'board' && bespoke ? bespoke.node(client)
        : (domain && layerCfg.loading)
          ? <div className="ov-loading">Loading layers…</div>
          : <NodeList client={client} domain={domain} view={view} q={q} layer={layer} family={family}
                      mode={mode} anchor={anchor}
                      scope={holding ? 'holding' : undefined} domainScope={domainFilter}
                      onJumpLayer={jumpLayer} rootLayer={rootLayer}
                      layerName={activeLayerObj?.singularLabel || layer}
                      onDrill={(n) => setFamily({ id: n.id, name: n.name || n.omnitrexId || 'node', parentId: n.id })}
                      onDrillUp={async (n) => {
                        // Reverse family-filter (descendant→ancestor): one ancestors fetch,
                        // then the chain scopes the list via a server-side omnitrexId-in filter.
                        try {
                          const anc = await client.ancestors(n.id);
                          setFamily({ id: n.id, name: n.name || n.omnitrexId || 'node', up: true,
                                      ancestorIds: (anc || []).map((a) => a.omnitrexId).filter(Boolean) });
                        } catch (err) { alert('✗ Couldn’t load ancestors: ' + (err?.message || err)); }
                      }} />}
      {/* The per-domain layer-settings gear drawer. */}
      {gearOpen && domainObj && (
        <LayerSettingsDrawer client={client} domain={domainObj} layers={fullLadder} loading={layerCfg.loading}
                             error={layerCfg.error}
                             onClose={() => setGearOpen(false)} onChanged={() => setLayersKey((k) => k + 1)} />
      )}
    </div>
  );
}

// ── server-driven browse (sort · pagination · column-picker · facets) ──────────
const PAGE_SIZE = 50;
const MUTED = <span className="muted">—</span>;

// Compose a person's display name from the list-shape principal ({ firstName, lastName, name?, email }).
const personName = (p) => {
  if (!p) return null;
  const full = [p.firstName, p.lastName].filter(Boolean).join(' ').trim();
  return p.name || full || p.email || null;
};
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : null);
const layerLabel = (n) => n.groupLayerConfig?.singularLabel || n.layerCode || null;

// The full shared-enum column model. `sort` = the server sortBy key (only these are click-sortable —
// the ListNodesInput sortBy union). `always` = un-hideable. `default` = shown before the picker is touched.
// `filter` = the server columnFilters column when this column is server-filterable
// ('text' | 'date' operator sets; where.ts whitelists more, but domainCode/layerCode are INERT there
// so they are deliberately not offered). `csv` = the plain-text export accessor (render is JSX).
const COLUMNS = [
  { key: 'name', label: 'Name', sort: 'name', always: true, default: true, filter: { column: 'name', kind: 'text' }, csv: (n) => n.name, render: (n) => n.name || <span className="muted">(unnamed)</span> },
  { key: 'omnitrexId', label: 'ID', sort: 'omnitrexId', mono: true, default: true, filter: { column: 'omnitrexId', kind: 'text' }, csv: (n) => n.omnitrexId || n.id, render: (n) => n.omnitrexId || n.id.slice(0, 8) },
  // Hidden by default; needed for a clean export→import round trip (UPDATE keys on sourceId, and the
  // "ID" export header is the omnitrexId — without this column sourceId couldn't be exported at all).
  { key: 'sourceId', label: 'Source ID', mono: true, filter: { column: 'sourceId', kind: 'text' }, csv: (n) => n.sourceId, render: (n) => n.sourceId || MUTED },
  { key: 'domainCode', label: 'Domain', sort: 'domainCode', default: true, csv: (n) => n.domainCode, render: (n) => n.domainCode || MUTED },
  { key: 'layer', label: 'Layer', sort: 'layerCode', default: true, csv: (n) => layerLabel(n), render: (n) => layerLabel(n) || MUTED },
  { key: 'statusValue', label: 'Status', sort: 'statusValue', default: true, filter: { column: 'statusValue', kind: 'text' }, csv: (n) => n.statusValue || (n.isActive === false ? 'INACTIVE' : 'ACTIVE'), render: (n) => <StatusPill value={n.statusValue} active={n.isActive} /> },
  { key: 'owner', label: 'Owner', default: true, csv: (n) => personName(n.head), render: (n) => personName(n.head) || MUTED },
  { key: 'updatedAt', label: 'Last modified', sort: 'updatedAt', default: true, filter: { column: 'updatedAt', kind: 'date' }, csv: (n) => (n.updatedAt ? String(n.updatedAt).slice(0, 10) : ''), render: (n) => fmtDate(n.updatedAt) || MUTED },
  // Who last touched the record — from the includeCreatedBy join (modifiedBy { firstName, lastName }).
  // Not sortable: the server sortBy whitelist doesn't cover it (no fake client-side sorting).
  { key: 'modifiedBy', label: 'Modified by', default: true, csv: (n) => personName(n.modifiedBy), render: (n) => personName(n.modifiedBy) || MUTED },
  { key: 'assignee', label: 'Assignee', csv: (n) => personName(n.assignee) || personName(n.agentAssignee), render: (n) => personName(n.assignee) || personName(n.agentAssignee) || MUTED },
  { key: 'description', label: 'Description', filter: { column: 'description', kind: 'text' }, csv: (n) => n.description, render: (n) => n.description || MUTED },
  { key: 'sourceSystem', label: 'Source', csv: (n) => n.sourceSystem, render: (n) => n.sourceSystem || MUTED },
  { key: 'notes', label: 'Notes', csv: (n) => n.notes, render: (n) => n.notes || MUTED },
  { key: 'recordClass', label: 'Record class', csv: (n) => n.recordClass, render: (n) => n.recordClass || MUTED },
  { key: 'informationClassification', label: 'Classification', csv: (n) => n.informationClassification, render: (n) => n.informationClassification || MUTED },
  { key: 'criticality', label: 'Criticality', csv: (n) => n.criticality, render: (n) => n.criticality || MUTED },
];
const DEFAULT_COLS = COLUMNS.filter((c) => c.default).map((c) => c.key);
/** The core columns plus whatever installed extensions add; a column naming `after` sits behind that key. */
function allColumns() {
  const out = [...COLUMNS];
  for (const c of extraColumns()) {
    const at = c.after ? out.findIndex((x) => x.key === c.after) : -1;
    out.splice(at >= 0 ? at + 1 : out.length, 0, c);
  }
  return out;
}

/**
 * The match explainer, flattened for CSV. An exported graph result that drops WHY each row is in it is
 * a list of records with no justification, which is the one thing a lineage or link search is for.
 * Plain text, not JSON: the column is read by a human in a spreadsheet.
 */
function explainCsv(match) {
  if (!match) return '';
  if (match.mode === 'lineage') return `${match.direction === 'up' ? 'ancestor' : 'descendant'} depth ${match.depth}`;
  if (match.mode === 'cross-domain') {
    const chain = (match.path || []).map((s) => s.linkType).join(' > ');
    return `${match.hops} hop(s)${chain ? `: ${chain}` : ''}`;
  }
  const ext = extraSearchModes().find((m) => m.id === match.mode);
  if (ext?.explainCsv) return ext.explainCsv(match);
  return match.field || '';
}

// ── column-filter operator vocabulary + CSV building ───────────
// Operator sets mirror where.ts buildColumnFilterCondition exactly (the server silently drops
// anything else). 'in' is omitted — the multi-value UI isn't worth it while the Status facet exists.
const FILTER_OPS = {
  text: [
    { value: 'contains', label: 'contains' },
    { value: 'eq', label: 'is exactly (case-sensitive)' },   // server eq/neq have no insensitive mode
    { value: 'neq', label: 'is not (case-sensitive)' },
    { value: 'startsWith', label: 'starts with' },
    { value: 'endsWith', label: 'ends with' },
  ],
  date: [
    { value: 'eq', label: 'on day' },
    { value: 'gte', label: 'on or after' },
    { value: 'lt', label: 'before' },
    { value: 'between', label: 'between' },
  ],
};
const opLabel = (kind, op) => (FILTER_OPS[kind] || []).find((o) => o.value === op)?.label || op;

// CSV building — escapeCSV + the BOM (import-compatible
// escaping); values come from each column's `csv` accessor (Yes/No booleans, ISO dates upstream).
// A cell a spreadsheet would read as a formula (=, +, -, @, tab, CR first) is quoted with a leading ' so it stays text.
const escapeCSV = (value) => {
  const v = value == null ? '' : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value);
  if (/^[=+\-@\t\r]/.test(v)) return `"'${v.replace(/"/g, '""')}"`;
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
const buildCsv = (cols, nodes) => [
  cols.map((c) => escapeCSV(c.label)).join(','),
  ...nodes.map((n) => cols.map((c) => escapeCSV(c.csv ? c.csv(n) : '')).join(',')),
].join('\n');
const downloadCsv = (content, filename) => {
  const blob = new Blob(['\ufeff' + content], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
};

function NodeList({ client, domain, view, q, layer, family, mode = 'direct', anchor = null, scope, domainScope, onDrill, onDrillUp, onJumpLayer, rootLayer, layerName }) {
  // Tile view is the operating console — include disabled (archived) nodes so a disabled item stays
  // visible and re-enableable. List view is the clean records table (active-only).
  const tile = view === 'tile';

  // ── server-query state ───────────────────────────────────────────────────
  const [sortBy, setSortBy] = useState('name');
  const [sortOrder, setSortOrder] = useState('asc');
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState([]);
  const [visible, setVisible] = useState(() => new Set(DEFAULT_COLS));
  const [statusOpts, setStatusOpts] = useState([]); // distinct statuses discovered from loaded rows

  const [over, setOver] = useState({}); // optimistic isActive overrides keyed by node id
  const [sel, setSel] = useState(null); // node open in the tile detail drawer (working-doc surface)
  const [panel, setPanel] = useState(null); // { node, mode:'view'|'edit', archive? } — detail/edit slide-in
  const [refreshKey, setRefreshKey] = useState(0); // bumped by a panel Save/Archive → refetch the table

  // ── manage (create · row selection · bulk actions) ─────────
  const [selected, setSelected] = useState(() => new Set()); // selected node ids (List view; survives paging)
  const [includeArchived, setIncludeArchived] = useState(false); // List opt-in to soft-deleted rows (enables Restore)
  const [createOpen, setCreateOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkNote, setBulkNote] = useState(null);   // { kind:'ok'|'warn'|'refused'|'err', text } — honest result report
  const [confirmBulk, setConfirmBulk] = useState(null); // { action:'archive'|'restore', status? } pending confirm dialog
  // Bulk "Set status" offers only what is valid for every selected record's layer (bulkStatus.js). The
  // selection survives paging, so each loaded row's layer scope is remembered by id.
  const scopeById = useRef(new Map());
  const vocabByScope = useRef(new Map());
  const [bulkStatusOpts, setBulkStatusOpts] = useState([]);

  // ── power-table (column filters · saved views · CSV) ───────
  const [colFilters, setColFilters] = useState([]); // [{ column, operator, value }] — server-side (where.ts)
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [viewsKey, setViewsKey] = useState(0);      // bump → re-list the saved views
  const [exporting, setExporting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const filterKey = JSON.stringify(colFilters);
  const setColFilter = (column, f) => setColFilters((prev) => {
    const rest = prev.filter((x) => x.column !== column);
    return f ? [...rest, { column, ...f }] : rest;
  });

  // Debounce the toolbar free-text into the server `search` (name/id/desc/owner — where.ts §search).
  const [dq, setDq] = useState(q);
  useEffect(() => { const t = setTimeout(() => setDq(q), 250); return () => clearTimeout(t); }, [q]);

  const statusKey = statusFilter.join(',');
  const search = dq.trim();

  // Composable navigation moves, all expressed through the already-wired server filters:
  //   • Layer-jump  → layerCodes=[layer] (the dissolved row's active layer).
  //   • Drill-through / family scope (down) → parentId=<node> (that node's direct children).
  //   • Reverse family scope (up) → the node's ancestor chain as a server-side
  //     columnFilter { omnitrexId in [...] } (whitelisted in where.ts) — exact, no client filtering.
  //     An empty chain (a root node) yields `in: []` = an honestly empty table.
  //   When a family scope is active (either direction) we DROP the layer filter — the family spans
  //   other layers, so pinning the current layer would hide it.
  const parentId = family?.parentId || undefined;
  const upFilter = family?.up ? [{ column: 'omnitrexId', operator: 'in', value: family.ancestorIds || [] }] : [];
  const layerCodes = family ? undefined : (layer ? [layer] : undefined);
  const layerKey = family ? (family.up ? `anc:${family.id}` : `parent:${parentId}`) : (layer || '');
  // domainFilter (a pinned mount) with no single domain picked → scope the "All" query to the filter's
  // codes via the multi-domain wire param, so that page's "All" shows ONLY its own domains, not the
  // whole estate. Ignored once a single domain is selected (domainCode takes over). Stable identity.
  const domainScopeKey = domainScope ? domainScope.join(',') : '';

  // Any query-shaping change returns to page 1 (stale offsets would over/underflow).
  useEffect(() => { setPage(1); }, [domain, tile, sortBy, sortOrder, statusKey, layerKey, search, includeArchived, filterKey, scope]);
  // A domain switch resets the domain-scoped facets + discovered options + transient UI.
  useEffect(() => { setStatusFilter([]); setStatusOpts([]); setOver({}); setSel(null); setPanel(null); setIncludeArchived(false); setCreateOpen(false); setBulkNote(null); setColFilters([]); setImportOpen(false); }, [domain]);
  useEffect(() => { setOver({}); setSel(null); setPanel(null); setBulkNote(null); }, [tile]);
  // Selection survives paging but not a reshaped query (rows may no longer match what was picked).
  useEffect(() => { setSelected(new Set()); }, [domain, tile, statusKey, layerKey, search, includeArchived, filterKey]);

  // The page-independent query shape — shared by the table fetch and the CSV export walk,
  // so an export is always exactly the current filtered/sorted result set.
  const baseQuery = {
    domainCode: domain || undefined,
    domainCodes: !domain && domainScope ? domainScope : undefined,
    sortBy,
    sortOrder,
    statuses: statusFilter.length ? statusFilter : undefined,
    layerCodes,
    parentId,
    search: search || undefined,
    includeDeleted: tile || includeArchived || undefined,
    includeCreatedBy: true, // brings the modifiedBy join for the "Modified by" column
    // The reverse family scope rides the same columnFilters wire as the header filters.
    columnFilters: upFilter.length || colFilters.length ? [...upFilter, ...colFilters] : undefined,
    // All-holding rolled-up view (undefined = default "my unit" server scope).
    scope,
  };

  // ── search-mode dispatch ──────────────────────────────────────────────────
  // ONE fetch, three destinations, chosen by the contract's own registry — not by a string
  // concatenated into a URL. The anchored modes are served by DIFFERENT routes by design
  // (MODE_SURFACE), and each returns the same envelope plus a per-hit `match` explainer.
  //
  // In an anchored mode the free text becomes the traversal's OWN `search` (filtering within the
  // family / the linked set) — NOT the anchor resolution, which already happened when the operator
  // picked. Two different jobs for one input, separated by the anchor being set.
  const spec = modeSpec(mode);
  const anchorId = spec.anchored ? anchor?.id : null;
  const modeReady = !spec.anchored || !!anchorId;
  const fetchMode = () => {
    if (mode === 'lineage') {
      return client.lineageSearch(anchorId, { search: search || undefined, page, pageSize: PAGE_SIZE, includeAncestorPath: false });
    }
    if (mode === 'cross-domain') {
      return client.linkSearch(anchorId, { search: search || undefined, page, pageSize: PAGE_SIZE });
    }
    // direct and every unanchored extension mode go to the flat route, so the server can REFUSE an unbuilt one
    // (501): the UI learns what is built by asking, never from a local copy of the flag.
    // `includeMatch` is what turns on the "why did this match?" column for the flat route.
    return client.nodes({ ...baseQuery, mode, includeMatch: true, page, pageSize: PAGE_SIZE });
  };
  // A REFUSAL IS A RESULT, NOT A THROW — so it rides `data`, not `error`. useAsync flattens a thrown
  // Error to its `.message`, which would discard the refusal's `code` and its explanation, and the mode
  // surfaces refuse with a vocabulary (MODE_NOT_IMPLEMENTED, MODE_WRONG_SURFACE) worth rendering
  // verbatim. Catching here also keeps it to ONE request: reading the error object off a second,
  // duplicate fetch was the obvious way to get it and would have doubled every search.
  // A refusal is a 4xx/5xx the server MEANT; a transport failure still throws and still lands in `error`.
  const { data, error, loading } = useAsync(
    () => (modeReady
      ? Promise.resolve().then(fetchMode).catch((e) => (e?.code ? { nodes: [], pagination: null, __refusal: e } : Promise.reject(e)))
      : Promise.resolve({ nodes: [], pagination: null, __idle: true })),
    [domain, tile, page, sortBy, sortOrder, statusKey, layerKey, search, includeArchived, filterKey, refreshKey, scope, domainScopeKey, mode, anchorId]
  );
  const modeRefusal = data?.__refusal || null;

  // Grow the status-facet options from whatever statuses appear in the loaded rows. There's no
  // domain-wide status-vocabulary endpoint (status configs are per-layer scope), so this discovers
  // them from the data and accumulates across pages. (A dedicated facets endpoint is the future fix.)
  useEffect(() => {
    if (!data?.nodes) return;
    setStatusOpts((prev) => {
      const s = new Set(prev);
      data.nodes.forEach((n) => { if (n.statusValue) s.add(n.statusValue); });
      const next = [...s].sort();
      return next.length === prev.length && next.every((v, i) => v === prev[i]) ? prev : next;
    });
  }, [data]);

  useEffect(() => {
    (data?.nodes || []).forEach((n) => scopeById.current.set(n.id, n.groupLayerConfig?.id || n.groupLayerConfigId || null));
  }, [data]);
  useEffect(() => {
    if (selected.size === 0) { vocabByScope.current.clear(); setBulkStatusOpts([]); return undefined; }
    let live = true;
    const scopes = [...selected].map((id) => scopeById.current.get(id) ?? null);
    (async () => {
      for (const s of new Set(scopes)) {
        if (!s || vocabByScope.current.has(s)) continue;
        try { vocabByScope.current.set(s, await client.statusConfigs(s)); } catch { /* not known: nothing is offered */ }
      }
      if (live) setBulkStatusOpts(commonStatuses(scopes, vocabByScope.current));
    })();
    return () => { live = false; };
  }, [selected]);

  const rows = (data?.nodes || []).map((n) => (n.id in over ? { ...n, isActive: over[n.id] } : n));
  const pagination = data?.pagination || null;

  const onSort = (col) => {
    if (!col.sort) return;
    if (sortBy === col.sort) setSortOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
    else { setSortBy(col.sort); setSortOrder(col.sort === 'updatedAt' ? 'desc' : 'asc'); }
  };
  // Column visibility persists per domain (implicit pref `ov-cols:<domain>`), and
  // auto-restores on mount/domain-switch. Two refs guard the race: `loaded` stops a toggle from
  // persisting before the restore resolves, and `dirty` stops a slow restore from clobbering a
  // toggle the user already made while it was loading (the user's fresh intent wins).
  const colsPrefKey = `ov-cols:${domain || 'ALL'}`;
  const colsPrefLoaded = useRef(false);
  const colsDirty = useRef(false);
  useEffect(() => {
    let live = true;
    colsPrefLoaded.current = false;
    colsDirty.current = false;
    client.getPreference(colsPrefKey)
      .then((p) => {
        if (!live) return;
        if (!colsDirty.current && Array.isArray(p?.data?.visible)) setVisible(new Set(p.data.visible));
        colsPrefLoaded.current = true;
      })
      .catch(() => { colsPrefLoaded.current = true; }); // pref store down → session-local behaviour
    return () => { live = false; };
  }, [client, colsPrefKey]);
  const toggleCol = (key) => setVisible((v) => {
    const n = new Set(v); n.has(key) ? n.delete(key) : n.add(key);
    colsDirty.current = true;
    if (colsPrefLoaded.current) client.setPreference(colsPrefKey, { visible: [...n] }).catch(() => {}); // fire-and-forget
    return n;
  });

  const onToggleActive = async (node, next) => {
    setOver((o) => ({ ...o, [node.id]: next }));
    try {
      await client.setNodeActive(node.id, next);        // governed node — gated + audited (two-lock)
      await syncRegistryEnabled(client, node, next);     // live registry switch, in sync during transition
    } catch (err) { setOver((o) => ({ ...o, [node.id]: !next })); alert('✗ ' + (err?.message || err)); }
  };

  // ── selection + bulk-write plumbing ────────────────────────
  const pageIds = rows.map((n) => n.id);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const someOnPage = pageIds.some((id) => selected.has(id));
  const toggleRow = (id) => setSelected((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const togglePage = () => setSelected((s) => { const n = new Set(s); pageIds.forEach((id) => (allOnPage ? n.delete(id) : n.add(id))); return n; });

  // Run one bulk write and report the outcome HONESTLY. The gate is all-or-nothing (a 403 means
  // nothing was written) but the applied count can still fall short of the selection (rows not in
  // the group / not restorable) — say "N applied, M skipped", never pretend success.
  const runBulk = async (verb, fn) => {
    const expected = selected.size;
    setBulkBusy(true); setBulkNote(null); setConfirmBulk(null);
    try {
      const r = await fn([...selected]);
      const n = r.updated ?? r.deleted ?? r.restored ?? 0;
      setBulkNote(n < expected
        ? { kind: 'warn', text: `${n} ${verb}, ${expected - n} skipped (not eligible for this action).` }
        : { kind: 'ok', text: `${n} record${n === 1 ? '' : 's'} ${verb}.` });
      setSelected(new Set());
      setRefreshKey((k) => k + 1);
    } catch (err) {
      const m = err?.message || String(err);
      // A gate denial mostly arrives as the bare "Access denied" (app.js throws r.json.error) —
      // governed voice, not raw. Only claim the seat/domain variant when the message names it: an
      // org-unit-scope or group denial is the same 403 with a different cause.
      setBulkNote(/access denied|do not have permission/i.test(m)
        ? { kind: 'refused',
            text: /do not have permission/i.test(m)
              ? `Refused by the write gate: your seat can’t write ${domain ? `the ${domain} domain` : 'one of the selected domains'}. Nothing was changed.`
              : 'Refused by the write gate: access was denied for this write (seat permissions or org-unit scope). Nothing was changed.' }
        : { kind: 'err', text: m });
    } finally { setBulkBusy(false); }
  };

  // Bulk restore resets statusValue server-side (bulk.ts default 'LIVE', UNVALIDATED against the
  // layer vocabulary). When every selected row visible in the current fetch shares ONE layer scope,
  // restore into that vocabulary's lead status (sortOrder 0) instead; otherwise fall back to the
  // server default and SAY SO in the confirm dialog — never hide the side effect.
  const openRestoreConfirm = async () => {
    let status;
    try {
      const byId = new Map((data?.nodes || []).map((n) => [n.id, n]));
      const scopes = new Set([...selected].map((id) => byId.get(id)?.groupLayerConfig?.id || null));
      if (scopes.size === 1 && !scopes.has(null)) {
        const cfgs = await client.statusConfigs([...scopes][0]);
        status = cfgs?.[0]?.value; // the vocabulary's lead status
      }
    } catch { /* vocabulary unknown → server default, stated in the dialog */ }
    setConfirmBulk({ action: 'restore', status });
  };

  // ── saved views + CSV export ───────────────────────────────
  // One preference per named view (`ov-view:<domain>:<name>`, upsert = overwrite-on-same-name).
  // A view captures the full browse shape — columns, sort, column filters, status facet, layer.
  const viewPrefix = `ov-view:${domain || 'ALL'}:`;
  const views = useAsync(async () => {
    const all = await client.listPreferences('TABLE_VIEW');
    return all.filter((p) => (p.preferenceKey || '').startsWith(viewPrefix));
  }, [viewPrefix, viewsKey]);
  const applyView = (v) => {
    const d = v?.data || {};
    if (Array.isArray(d.visible)) setVisible(new Set(d.visible));
    if (d.sortBy) setSortBy(d.sortBy);
    if (d.sortOrder) setSortOrder(d.sortOrder);
    setColFilters(Array.isArray(d.colFilters) ? d.colFilters : []);
    setStatusFilter(Array.isArray(d.statusFilter) ? d.statusFilter : []);
    // Layer lives in the IA row above. Compare through null so a view saved at "All layers"
    // UNPINS a pinned layer instead of silently keeping it.
    if ((d.layer || null) !== (layer || null) && onJumpLayer) onJumpLayer(d.layer || null);
  };
  const saveView = async (name) => {
    await client.setPreference(viewPrefix + name, {
      visible: [...visible], sortBy, sortOrder, colFilters, statusFilter, layer: layer || null,
    });
    setViewsKey((k) => k + 1);
  };
  const deleteView = async (key) => {
    try { await client.deletePreference(key); setViewsKey((k) => k + 1); }
    catch (err) { setBulkNote({ kind: 'err', text: `Couldn’t delete view: ${err?.message || err}` }); }
  };

  // Export the CURRENT filtered/sorted result set by walking the list endpoint (100/page server cap)
  // up to 5000 rows. More than the ceiling → export what we have and SAY SO (no silent truncation).
  // The sidecar rate-limits ~60 req/min per IP, so a long walk WILL 429 mid-export: back off and
  // retry the page, and if retries exhaust, download the rows already collected (partial > nothing).
  // `exportRun` invalidates an in-flight walk when the domain/tile context changes (or a new export
  // starts), so a stale download/note can never land in another view.
  const EXPORT_CAP = 5000;
  const exportRun = useRef(0);
  useEffect(() => { exportRun.current += 1; }, [domain, tile]);
  const exportCsv = async () => {
    const run = ++exportRun.current;
    const alive = () => exportRun.current === run;
    setExporting(true); setBulkNote(null);
    const all = [];
    let total = null, exhausted = false;
    try {
      let p = 1;
      for (;;) {
        let r = null;
        for (let attempt = 0; ; attempt++) {
          try { r = await client.nodes({ ...baseQuery, page: p, pageSize: 100 }); break; }
          catch (err) {
            const limited = /rate limit|too many requests/i.test(err?.message || '');
            if (!limited || attempt >= 4) { if (!limited) throw err; exhausted = true; break; }
            await new Promise((res) => setTimeout(res, 15000 * (attempt + 1))); // rate window is 60s
            if (!alive()) return; // finally still clears the busy flag
          }
        }
        if (!alive()) return; // finally still clears the busy flag
        if (exhausted || !r) break;
        all.push(...(r.nodes || []));
        total = r.pagination?.totalCount ?? all.length;
        if (!r.pagination?.hasNextPage || all.length >= EXPORT_CAP || !(r.nodes || []).length) break;
        p += 1;
      }
      const out = all.slice(0, EXPORT_CAP);
      if (!out.length && exhausted) throw new Error('Rate-limited before any rows were collected. Try again in a minute.');
      downloadCsv(buildCsv(cols, out), `omnivault-${(domain || 'all').toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`);
      const short = total != null && total > out.length;
      setBulkNote(short
        ? { kind: 'warn', text: `Exported the first ${out.length} of ${total} records${exhausted ? ' (rate-limited mid-export)' : ''}. ${exhausted ? 'Try again in a minute for the rest' : 'Narrow the filters for a complete export'}.` }
        : { kind: 'ok', text: `Exported ${out.length} record${out.length === 1 ? '' : 's'} to CSV.` });
    } catch (err) { if (alive()) setBulkNote({ kind: 'err', text: err?.message || String(err) }); }
    finally { setExporting(false); }
  };

  // Visible columns (Domain auto-drops when a single domain is selected; Layer auto-drops when the table
  // is pinned to one layer via the IA row — redundant then, but kept during a family drill to show the
  // children's layer).
  const cols = allColumns().filter((c) => visible.has(c.key)
    && !(c.key === 'domainCode' && domain)
    && !(c.key === 'layer' && layer && !family));
  // The "why did this match?" column. NOT in COLUMNS and NOT in the column picker: it is a
  // property of the QUERY rather than of the record, so it must appear and disappear with the mode
  // rather than persist in the per-domain visibility preference. Prepended, because on a graph result
  // the justification is what the operator is reading the row FOR.
  const showWhy = mode !== 'direct' || rows.some((n) => n.match);
  const whyCol = {
    key: '__why', label: 'Why', always: true,
    csv: (n) => explainCsv(n.match),
    render: (n) => <MatchExplainer match={n.match} />,
  };
  const colsWithWhy = showWhy ? [whyCol, ...cols] : cols;

  return (
    <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="ov-facets">
          {/* Layer selection lives in the nav row above (the dissolving domain⇄layer breadcrumb),
              so there is no Layer facet here — only the Status facet + column-picker. */}
          <FacetMenu label="Status" options={statusOpts.map((v) => ({ value: v, label: v }))}
                     selected={statusFilter} onChange={setStatusFilter} emptyHint="No statuses in view yet" />
          {!tile && <ColumnPicker visible={visible} onToggle={toggleCol} domain={domain} />}
          {/* Opt into soft-deleted rows (surfaces the Restore bulk action). */}
          {!tile && (
            <button className={'ov-facet-btn' + (includeArchived ? ' active' : '')} onClick={() => setIncludeArchived((v) => !v)}
                    title="Include archived (soft-deleted) records">
              Archived
            </button>
          )}
          {/* Saved views (preferences-backed, per-domain scope). */}
          {!tile && (
            <ViewsMenu views={views.data || []} prefix={viewPrefix} loading={views.loading}
                       onApply={applyView} onDelete={deleteView} onSave={() => setSaveViewOpen(true)} />
          )}
          <span className="ov-facet-spacer" />
          {/* CSV lanes: export the current result set; import into the pinned layer. */}
          {!tile && (
            <button className="ov-btn" onClick={exportCsv} disabled={exporting || loading || !rows.length}
                    title="Export the current filtered result set to CSV (visible columns)">
              {exporting ? 'Exporting…' : '⇩ Export CSV'}
            </button>
          )}
          <Slot name="domains:toolbar" client={client} domain={domain} tile={tile} />
          {!tile && domain && layer && !family && (
            <button className="ov-btn" onClick={() => setImportOpen(true)} title={`Import ${layerName || layer} records from CSV`}>
              ⇪ Import
            </button>
          )}
          {/* Governed create (POST /api/nodes via the two-lock gate). */}
          {!tile && <button className="ov-btn primary" onClick={() => setCreateOpen(true)}>+ New node</button>}
          <span className="ov-facet-count">
            {pagination && typeof pagination.totalCount === 'number' ? `${pagination.totalCount} record${pagination.totalCount === 1 ? '' : 's'}` : ''}
          </span>
        </div>

        {/* Active column-filter chips (per-chip clear + clear-all). */}
        {!tile && colFilters.length > 0 && (
          <div className="ov-filterchips">
            {colFilters.map((f) => {
              const col = allColumns().find((c) => c.filter?.column === f.column);
              const val = Array.isArray(f.value) ? f.value.join(' → ') : f.value;
              return (
                <span className="ov-filterchip" key={f.column}>
                  <span className="ov-filterchip-col">{col?.label || f.column}</span>
                  {' '}{opLabel(col?.filter?.kind || 'text', f.operator)} “{val}”
                  <button className="ov-filterchip-x" onClick={() => setColFilter(f.column, null)}
                          aria-label={`Clear ${col?.label || f.column} filter`}>×</button>
                </span>
              );
            })}
            <button className="ov-linkbtn" onClick={() => setColFilters([])}>Clear all</button>
          </div>
        )}

        {/* The bulk action bar + honest result reporting. */}
        {!tile && selected.size > 0 && (
          <BulkBar client={client} count={selected.size} busy={bulkBusy}
                   statusOptions={bulkStatusOpts} showRestore={includeArchived}
                   onSetStatus={(v) => runBulk('updated', (ids) => client.bulkUpdateNodes(ids, { statusValue: v }))}
                   onAssign={(seat, id) => runBulk('updated', (ids) => client.bulkUpdateNodes(ids, { [seat]: id }))}
                   onArchive={() => setConfirmBulk({ action: 'archive' })}
                   onRestore={openRestoreConfirm}
                   onClear={() => setSelected(new Set())} />
        )}
        {!tile && bulkNote && (
          <div className={'ov-bulk-note ' + bulkNote.kind} role="status">
            {bulkNote.kind === 'refused' ? '◆ ' : ''}{bulkNote.text}
            <button className="ov-bulk-note-x" onClick={() => setBulkNote(null)} aria-label="Dismiss">×</button>
          </div>
        )}

        {/* A mode an extension brings may say what its index could reach, ABOVE the results and before the
            empty state, so "nothing is indexed" can never be read as "no matches". */}
        {(() => { const B = !modeRefusal && modeSpec(mode).Banner; return B ? <B mode={mode} data={data} /> : null; })()}

        {error ? (
          <div className="ov-error">Couldn’t load records: {error}</div>
        ) : modeRefusal ? (
          /* The server refused this mode on purpose. Show its own words. */
          <ModeRefusal mode={mode} error={modeRefusal} />
        ) : !modeReady ? (
          /* An anchored mode with no anchor yet: working as designed, just not aimed at anything. */
          <AnchorNeeded mode={mode} />
        ) : loading && !data ? (
          <div className="ov-loading">Loading records…</div>
        ) : !rows.length ? (
          <div className="ov-empty">
            No records{domain ? ` in ${domain}` : ''}{search ? ` matching “${search}”` : ''}
            {(statusFilter.length || family || layer) ? ' for the selected filters' : ''}.
            <div className="ov-empty-hint">No nodes yet.</div>
          </div>
        ) : tile ? (
          <TileView nodes={rows} onToggleActive={onToggleActive} onOpen={setSel} client={client} />
        ) : (
          <ListView nodes={rows} cols={colsWithWhy} client={client} sortBy={sortBy} sortOrder={sortOrder} onSort={onSort}
                    onDetails={(n) => setPanel({ node: n, mode: 'view' })}
                    onEdit={(n) => setPanel({ node: n, mode: 'edit' })}
                    onArchive={(n) => setPanel({ node: n, mode: 'view', archive: true })}
                    onDrill={onDrill} onDrillUp={onDrillUp} loading={loading}
                    selected={selected} onToggleRow={toggleRow} selBusy={bulkBusy}
                    allOnPage={allOnPage} someOnPage={someOnPage} onTogglePage={togglePage}
                    colFilters={colFilters} onSetColFilter={setColFilter} />
        )}

        {!error && rows.length > 0 && <Pager pagination={pagination} page={page} onPage={setPage} loading={loading} />}
      </div>
      {/* Tile working-doc surface keeps the compact drawer. */}
      {sel && <NodeDrawer node={sel} client={client} onClose={() => setSel(null)} />}
      {/* The governed detail/edit slide-in for list-view actions. */}
      {panel && (
        <NodePanel
          nodeId={panel.node.id}
          seed={panel.node}
          client={client}
          initialMode={panel.mode}
          initialArchive={!!panel.archive}
          onClose={() => setPanel(null)}
          onChanged={() => setRefreshKey((k) => k + 1)}
        />
      )}
      {/* Governed create; on success refresh the table and open the node's panel. */}
      {createOpen && (
        <CreateNodeDialog client={client} initialDomain={domain || ''} initialLayer={family ? null : layer}
                          onClose={() => setCreateOpen(false)}
                          onCreated={(node) => { setCreateOpen(false); setRefreshKey((k) => k + 1); setPanel({ node, mode: 'view' }); }} />
      )}
      {/* Save the current browse shape as a named view (upsert = overwrite). */}
      {saveViewOpen && (
        <SaveViewDialog existing={(views.data || []).map((v) => (v.preferenceKey || '').slice(viewPrefix.length))}
                        onClose={() => setSaveViewOpen(false)}
                        onSave={async (name) => { await saveView(name); setSaveViewOpen(false); }} />
      )}
      {/* CSV import wizard into the pinned domain+layer. */}
      {importOpen && domain && layer && (
        <ImportDialog client={client} domainCode={domain} layerCode={layer}
                      layerLabel={layerName || layer} isRootLayer={layer === rootLayer}
                      onClose={() => setImportOpen(false)}
                      onImported={() => setRefreshKey((k) => k + 1)} />
      )}
      {/* Bulk archive/restore confirm (count stated; same reason-first tone as NodePanel). */}
      {confirmBulk && (
        <div className="ov-dialog-overlay" onClick={() => !bulkBusy && setConfirmBulk(null)}>
          <div className="ov-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="ov-dialog-title">
              {confirmBulk.action === 'archive' ? `Archive ${selected.size} record${selected.size === 1 ? '' : 's'}?` : `Restore ${selected.size} record${selected.size === 1 ? '' : 's'}?`}
            </div>
            <p className="ov-dialog-msg">
              {confirmBulk.action === 'archive'
                ? 'Soft-deletes the selected records (isActive → false); they stay restorable via the Archived filter.'
                : <>Re-activates the selected archived records. Only rows that are actually archived are touched, and the result reports any skipped.
                   {' '}Restore also resets each record’s status: {confirmBulk.status
                     ? <>it becomes <strong>{confirmBulk.status}</strong> (this layer’s lead status).</>
                     : <>the server sets <strong>LIVE</strong> (its restore default: the prior status is not kept).</>}</>}
            </p>
            <div className="ov-gov-note" style={{ margin: '0 0 4px' }}>
              ◆ Governed write: {confirmBulk.action === 'archive' ? 'DELETE /api/nodes/bulk' : 'POST /api/nodes/bulk/restore'} through the two-lock gate; one audit row per record.
            </div>
            <div className="ov-dialog-actions">
              <button className="ov-btn" onClick={() => setConfirmBulk(null)} disabled={bulkBusy}>Cancel</button>
              {confirmBulk.action === 'archive' ? (
                <button className="ov-btn danger" onClick={() => runBulk('archived', (ids) => client.bulkArchiveNodes(ids))} disabled={bulkBusy}>
                  {bulkBusy ? 'Archiving…' : `⧉ Archive ${selected.size}`}
                </button>
              ) : (
                <button className="ov-btn primary" onClick={() => runBulk('restored', (ids) => client.bulkRestoreNodes(ids, confirmBulk.status))} disabled={bulkBusy}>
                  {bulkBusy ? 'Restoring…' : `↩ Restore ${selected.size}`}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// `client` is passed to the cells as a render CONTEXT rather than added to every column's
// signature. Almost no column needs anything but the row; a column that needs to fetch reads the
// client from the second argument, and every other column ignores it.
function ListView({ nodes, cols, client, sortBy, sortOrder, onSort, onDetails, onEdit, onArchive, onDrill, onDrillUp, loading,
                    selected, onToggleRow, selBusy, allOnPage, someOnPage, onTogglePage,
                    colFilters, onSetColFilter }) {
  return (
    <table className={'ov-table' + (loading ? ' ov-table-loading' : '')}>
      <thead>
        <tr>
          {/* Leading selection column (native checkboxes = keyboard-accessible).
              Disabled while a bulk write is in flight so a mid-flight toggle isn't silently wiped
              by the post-write selection clear. */}
          <th className="ov-sel-th">
            <input type="checkbox" className="ov-selbox" checked={allOnPage} onChange={onTogglePage} disabled={selBusy}
                   ref={(el) => { if (el) el.indeterminate = someOnPage && !allOnPage; }}
                   aria-label="Select all records on this page" />
          </th>
          {cols.map((c) => (
            <th key={c.key} className={c.sort ? 'ov-sortable' : ''} onClick={() => onSort(c)}
                title={c.sort ? 'Sort by ' + c.label : undefined}>
              {c.label}
              {c.sort && sortBy === c.sort && <span className="ov-sortcaret">{sortOrder === 'asc' ? '▲' : '▼'}</span>}
              {/* Per-column server-side filter (whitelisted columns only). */}
              {c.filter && onSetColFilter && (
                <HeaderFilter col={c} filter={(colFilters || []).find((f) => f.column === c.filter.column) || null}
                              onSet={(f) => onSetColFilter(c.filter.column, f)} />
              )}
            </th>
          ))}
          <th className="ov-actions-th" aria-label="Actions" />
        </tr>
      </thead>
      <tbody>
        {nodes.map((n) => (
          <tr key={n.id} className={n.isActive === false ? 'ov-row-archived' : undefined}>
            <td className="ov-sel-td">
              <input type="checkbox" className="ov-selbox" checked={selected.has(n.id)} onChange={() => onToggleRow(n.id)}
                     disabled={selBusy} aria-label={`Select ${n.name || n.omnitrexId || 'node'}`} />
            </td>
            {cols.map((c) => (
              <td key={c.key} className={c.mono ? 'ov-mono' : undefined}>{c.render(n, { client })}</td>
            ))}
            <td className="ov-actions-td"><RowActions node={n} onDetails={onDetails} onEdit={onEdit} onArchive={onArchive} onDrill={onDrill} onDrillUp={onDrillUp} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// The selection action bar: status, seats, archive,
// restore. Every action rides the bulk wire (PATCH/DELETE /api/nodes/bulk +
// /bulk/restore). The principal roster loads lazily — only once a selection actually exists.
function BulkBar({ client, count, busy, statusOptions, showRestore, onSetStatus, onAssign, onArchive, onRestore, onClear }) {
  const principals = useAsync(() => client.principals(), []);
  const humans = principals.data?.users || [];
  const seatOpts = [
    { value: '', label: '(clear seat)' },
    ...humans.map((u) => ({ value: u.id, label: personName(u) || u.email || u.id })),
  ];
  return (
    <div className="ov-bulkbar" role="toolbar" aria-label="Bulk actions">
      <span className="ov-bulk-count">{count} selected</span>
      <ActionMenu label="Set status" disabled={busy} options={statusOptions.map((v) => ({ value: v, label: v }))}
                  onPick={onSetStatus} emptyHint="No status is valid for every selected record" />
      <ActionMenu label="Assign owner" disabled={busy || principals.loading} options={seatOpts}
                  onPick={(v) => onAssign('headId', v || null)} />
      <ActionMenu label="Assign assignee" disabled={busy || principals.loading} options={seatOpts}
                  onPick={(v) => onAssign('assigneeId', v || null)} />
      <button className="ov-btn danger" disabled={busy} onClick={onArchive}>⧉ Archive</button>
      {showRestore && <button className="ov-btn" disabled={busy} onClick={onRestore}>↩ Restore</button>}
      <span className="ov-facet-spacer" />
      <button className="ov-btn" disabled={busy} onClick={onClear}>× Clear</button>
    </div>
  );
}

// Per-column filter popover behind a funnel button in the column header. Operator +
// value(s), mirroring the server's buildColumnFilterCondition sets; Apply/Clear write through to the
// table's colFilters state (server-side filtering, not client-side row hiding).
function HeaderFilter({ col, filter, onSet }) {
  const kind = col.filter.kind;
  const [open, setOpen] = useState(false);
  const [op, setOp] = useState(filter?.operator || (kind === 'date' ? 'gte' : 'contains'));
  const [v1, setV1] = useState(() => (Array.isArray(filter?.value) ? filter.value[0] : filter?.value) || '');
  const [v2, setV2] = useState(() => (Array.isArray(filter?.value) ? filter.value[1] : '') || '');
  const openMenu = (e) => {
    e.stopPropagation(); // the th click is the sort toggle
    setOp(filter?.operator || (kind === 'date' ? 'gte' : 'contains'));
    setV1((Array.isArray(filter?.value) ? filter.value[0] : filter?.value) || '');
    setV2((Array.isArray(filter?.value) ? filter.value[1] : '') || '');
    setOpen((o) => !o);
  };
  const apply = () => {
    if (!v1 || (op === 'between' && !v2)) return;
    onSet({ operator: op, value: op === 'between' ? [v1, v2] : v1 });
    setOpen(false);
  };
  const clear = () => { onSet(null); setOpen(false); };
  const inputType = kind === 'date' ? 'date' : 'text';
  return (
    <span className="ov-facet ov-colfilter" onClick={(e) => e.stopPropagation()}>
      <button className={'ov-colfilter-btn' + (filter ? ' active' : '')} onClick={openMenu}
              title={`Filter by ${col.label}`} aria-label={`Filter by ${col.label}`}>⧩</button>
      {open && (
        <>
          <div className="ov-facet-backdrop" onClick={() => setOpen(false)} />
          <div className="ov-facet-menu ov-colfilter-menu">
            <select className="ov-select" value={op} onChange={(e) => setOp(e.target.value)}>
              {FILTER_OPS[kind].map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <input className="ov-input" type={inputType} value={v1} onChange={(e) => setV1(e.target.value)}
                   placeholder="Value…" autoFocus onKeyDown={(e) => e.key === 'Enter' && apply()} />
            {op === 'between' && (
              <input className="ov-input" type={inputType} value={v2} onChange={(e) => setV2(e.target.value)}
                     placeholder="…and" onKeyDown={(e) => e.key === 'Enter' && apply()} />
            )}
            <div className="ov-colfilter-actions">
              {filter && <button className="ov-btn" onClick={clear}>Clear</button>}
              <button className="ov-btn primary" onClick={apply} disabled={!v1 || (op === 'between' && !v2)}>Apply</button>
            </div>
          </div>
        </>
      )}
    </span>
  );
}

// The saved-views menu: apply on pick, per-view delete, save-current at the bottom.
function ViewsMenu({ views, prefix, loading, onApply, onDelete, onSave }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="ov-facet">
      <button className={'ov-facet-btn' + (views.length ? ' active' : '')} onClick={() => setOpen((o) => !o)}>
        Views{views.length ? <span className="ov-facet-badge">{views.length}</span> : null}
        <span className="ov-caret">▾</span>
      </button>
      {open && (
        <>
          <div className="ov-facet-backdrop" onClick={() => setOpen(false)} />
          <div className="ov-facet-menu">
            {loading ? (
              <div className="ov-facet-empty">Loading views…</div>
            ) : views.length === 0 ? (
              <div className="ov-facet-empty">No saved views for this scope yet</div>
            ) : views.map((v) => (
              <div className="ov-view-row" key={v.preferenceKey}>
                <button className="ov-menu-item" onClick={() => { setOpen(false); onApply(v); }}>
                  {(v.preferenceKey || '').slice(prefix.length)}
                </button>
                <button className="ov-view-del" onClick={() => onDelete(v.preferenceKey)}
                        title="Delete this view" aria-label={`Delete view ${(v.preferenceKey || '').slice(prefix.length)}`}>×</button>
              </div>
            ))}
            <button className="ov-facet-clear" onClick={() => { setOpen(false); onSave(); }}>Save current view…</button>
          </div>
        </>
      )}
    </div>
  );
}

// Name prompt for saving a view; an existing name overwrites (PUT upserts).
function SaveViewDialog({ existing, onClose, onSave }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const trimmed = name.trim();
  const overwriting = existing.includes(trimmed);
  const submit = async () => {
    if (!trimmed || busy) return;
    setBusy(true); setErr(null);
    try { await onSave(trimmed); }
    catch (e) { setErr(e?.message || String(e)); setBusy(false); }
  };
  return (
    <div className="ov-dialog-overlay" onClick={() => !busy && onClose()}>
      <div className="ov-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="ov-dialog-title">Save current view</div>
        <p className="ov-dialog-msg">Saves columns, sort, filters and layer as a named view for this scope (stored as a user preference).</p>
        <input className="ov-input" autoFocus placeholder="View name…" value={name}
               onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} disabled={busy} />
        {overwriting && <p className="ov-dialog-msg" style={{ margin: '8px 0 0' }}>A view named “{trimmed}” exists. Saving overwrites it.</p>}
        {err && <div className="ov-panel-err" style={{ margin: '10px 0 0' }}>Couldn’t save: {err}</div>}
        <div className="ov-dialog-actions">
          <button className="ov-btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="ov-btn primary" onClick={submit} disabled={busy || !trimmed}>
            {busy ? 'Saving…' : overwriting ? 'Overwrite view' : 'Save view'}
          </button>
        </div>
      </div>
    </div>
  );
}

// Single-pick action menu — the FacetMenu chrome, but each option FIRES rather than filters.
function ActionMenu({ label, options, onPick, disabled, emptyHint }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="ov-facet">
      <button className="ov-facet-btn" disabled={disabled} onClick={() => setOpen((o) => !o)}>
        {label} <span className="ov-caret">▾</span>
      </button>
      {open && (
        <>
          <div className="ov-facet-backdrop" onClick={() => setOpen(false)} />
          <div className="ov-facet-menu">
            {options.length === 0 ? (
              <div className="ov-facet-empty">{emptyHint || 'No options'}</div>
            ) : options.map((o) => (
              <button key={o.value || '∅'} className="ov-menu-item" onClick={() => { setOpen(false); onPick(o.value); }}>
                {o.label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// Node dropdown — a small menu (scales to more actions). Drill-through descends into this node's
// children; Ancestors is the reverse family direction — the chain above this node; See
// details opens the governed slide-in (view), Edit details opens it straight into edit, Archive
// opens its reason+confirm dialog. The last three route through NodePanel (governed writes).
function RowActions({ node, onDetails, onEdit, onArchive, onDrill, onDrillUp }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const pick = (fn) => { close(); fn && fn(node); };
  return (
    <div className="ov-facet ov-rowmenu" onClick={(e) => e.stopPropagation()}>
      <button className="ov-rowmenu-btn" onClick={() => setOpen((o) => !o)} title="Node actions" aria-label="Node actions">⋯</button>
      {open && (
        <>
          <div className="ov-facet-backdrop" onClick={close} />
          <div className="ov-facet-menu ov-rowmenu-menu">
            <button className="ov-menu-item" onClick={() => pick(onDrill)}>⤵ Drill-through</button>
            <button className="ov-menu-item" onClick={() => pick(onDrillUp)}>⤴ Ancestors</button>
            <button className="ov-menu-item" onClick={() => pick(onDetails)}>◎ See details</button>
            <button className="ov-menu-item" onClick={() => pick(onEdit)}>✎ Edit details</button>
            <button className="ov-menu-item" onClick={() => pick(onArchive)}>⧉ Archive</button>
          </div>
        </>
      )}
    </div>
  );
}

// Multi-select facet popover (server-side filter). Reuses the chip/menu idiom; no new colours.
// Exported for reuse by the agent cockpit's Seat holdings section.
export function FacetMenu({ label, options, selected, onChange, disabled, emptyHint }) {
  const [open, setOpen] = useState(false);
  const toggle = (v) => onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  return (
    <div className="ov-facet">
      <button className={'ov-facet-btn' + (selected.length ? ' active' : '')} disabled={disabled} onClick={() => setOpen((o) => !o)}>
        {label}{selected.length ? <span className="ov-facet-badge">{selected.length}</span> : null}
        <span className="ov-caret">▾</span>
      </button>
      {open && (
        <>
          <div className="ov-facet-backdrop" onClick={() => setOpen(false)} />
          <div className="ov-facet-menu">
            {options.length === 0 ? (
              <div className="ov-facet-empty">{emptyHint || 'No options'}</div>
            ) : options.map((o) => (
              <label key={o.value} className="ov-facet-opt">
                <input type="checkbox" checked={selected.includes(o.value)} onChange={() => toggle(o.value)} />
                <span>{o.label}</span>
              </label>
            ))}
            {selected.length > 0 && <button className="ov-facet-clear" onClick={() => onChange([])}>Clear</button>}
          </div>
        </>
      )}
    </div>
  );
}

// Column show/hide picker (list view). `name` is always on; Domain is hidden when a domain is selected.
function ColumnPicker({ visible, onToggle, domain }) {
  const [open, setOpen] = useState(false);
  const items = allColumns().filter((c) => !c.always && !(c.key === 'domainCode' && domain));
  return (
    <div className="ov-facet">
      <button className="ov-facet-btn" onClick={() => setOpen((o) => !o)}>Columns <span className="ov-caret">▾</span></button>
      {open && (
        <>
          <div className="ov-facet-backdrop" onClick={() => setOpen(false)} />
          <div className="ov-facet-menu">
            {items.map((c) => (
              <label key={c.key} className="ov-facet-opt">
                <input type="checkbox" checked={visible.has(c.key)} onChange={() => onToggle(c.key)} />
                <span>{c.label}</span>
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// Offset pager (no flat row cap). Exported for the agent cockpit.
export function Pager({ pagination, page, onPage, loading }) {
  const pages = pagination?.totalPages || 1;
  const total = pagination?.totalCount;
  return (
    <div className="ov-pager">
      <button className="ov-btn" disabled={page <= 1 || loading} onClick={() => onPage(page - 1)}>‹ Prev</button>
      <span className="ov-pager-info">
        Page {page}{pages ? ` of ${pages}` : ''}{typeof total === 'number' ? ` · ${total} record${total === 1 ? '' : 's'}` : ''}
      </span>
      <button className="ov-btn" disabled={(pages && page >= pages) || loading} onClick={() => onPage(page + 1)}>Next ›</button>
    </div>
  );
}

/**
 * Catalogue-style cards, with two extension slots.
 *
 * THE LEAD SLOT (`node-tile:lead`, e.g. a poster) rides on `.ov-tile-top`, where the name already
 * lives, so a record with nothing to show keeps exactly the tile it had — the slot takes no more than
 * a small square rather than reserving a
 * band of empty grey across every card in the estate. That is the whole reason it is a slot beside
 * the name and not a hero image above it: most governed records are prose, and a layout that budgets
 * for a picture makes the common case look broken. How the slot's content is resolved belongs to the
 * installed extension that fills it.
 *
 * THE BADGES SLOT (`node-tile:badges`) sits under the name; the extension that fills it decides
 * which records it draws on.
 */
function TileView({ nodes, onToggleActive, onOpen, client }) {
  return (
    <div className="ov-tiles">
      {nodes.map((n) => {
        const operable = OPERATING.has(n.domainCode);
        // A launchable Tool asset (convention: sourceId `asset:*`, in list data) gets a one-click
        // "Open" that opens its work link — the first URL in the node's working doc — in the real
        // browser (window.open → main setWindowOpenHandler → shell.openExternal). The URL stays
        // single-sourced in the vault (the working doc); the tile resolves it lazily on click.
        const launchable = typeof n.sourceId === 'string' && n.sourceId.startsWith('asset:');
        return (
          <div className={'ov-tile' + (n.isActive === false ? ' disabled' : '')} key={n.id}
               onClick={() => onOpen && onOpen(n)} style={{ cursor: onOpen ? 'pointer' : 'default' }}>
            <div className="ov-tile-top">
              {client && <Slot name="node-tile:lead" client={client} node={n} />}
              <span className="ov-tile-name">{n.name || '(unnamed)'}</span>
              {launchable && client && <LaunchButton node={n} client={client} />}
              {operable && onToggleActive && (
                <Switch active={n.isActive !== false} onToggle={(next) => onToggleActive(n, next)} />
              )}
            </div>
            {client && <Slot name="node-tile:badges" client={client} node={n} />}
            {n.description && <div className="ov-tile-desc">{n.description}</div>}
            <div className="ov-tile-meta">
              <StatusPill value={n.statusValue} active={n.isActive} />
              <span className="ov-pill">{n.domainCode}</span>
              {(n.groupLayerConfig?.singularLabel || n.layerCode) && (
                <span className="ov-pill">{n.groupLayerConfig?.singularLabel || n.layerCode}</span>
              )}
            </div>
            <div className="ov-mono" style={{ marginTop: 2 }}>{n.omnitrexId || ''}</div>
          </div>
        );
      })}
    </div>
  );
}

// Launch a Tool asset in the real browser. The work link is the first http(s) URL in the node's
// working doc (single source of truth); resolved lazily on click, then opened via window.open —
// which the desktop shell's setWindowOpenHandler routes to shell.openExternal. No new field, no
// duplicate registry: the vault node IS the launcher entry.
function LaunchButton({ node, client }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const launch = async (e) => {
    e.stopPropagation();
    setBusy(true); setErr(false);
    try {
      const wd = await client.getWorkingDoc(node.id);
      const body = (wd && wd.body) || '';
      const m = body.match(/\]\((https?:\/\/[^)\s]+)\)/) || body.match(/https?:\/\/[^\s)]+/);
      const url = m ? (m[1] || m[0]) : null;
      if (url) window.open(url, '_blank', 'noopener');
      else setErr(true);
    } catch (_) { setErr(true); }
    setBusy(false);
  };
  return (
    <button className="ov-btn" onClick={launch} disabled={busy}
            title={err ? 'No work link found in this asset' : 'Open this tool in your browser'}
            style={{ fontSize: 11, padding: '2px 8px' }}>
      {busy ? '…' : err ? 'no link' : 'Open ↗'}
    </button>
  );
}

// Enable/disable switch for an operating tile — archive/restore through the two-lock write gate.
function Switch({ active, onToggle }) {
  const [busy, setBusy] = useState(false);
  return (
    <label className={'ov-switch' + (active ? ' on' : '')} onClick={(e) => e.stopPropagation()}
           title={active ? 'Enabled: click to disable' : 'Disabled: click to enable'}>
      <input type="checkbox" checked={active} disabled={busy}
             onChange={async (e) => { setBusy(true); await onToggle(e.target.checked); setBusy(false); }} />
      <span className="ov-knob" />
    </label>
  );
}

// Detail drawer (node-native). Shows the governed node's core fields
// (Details tab) and an editable Working-doc tab.
// recordClass does not gate working-doc capability (enforced server-side) — every
// node may carry one. recordClass routes evidence treatment/retention only.
function NodeDrawer({ node, client, onClose }) {
  const [tab, setTab] = useState('details'); // 'details' | 'workingdoc'
  const R = (k, v) => (v == null || v === '' ? null : (
    <div className="ov-d-row" key={k}><span className="ov-d-k">{k}</span><span className="ov-d-v">{String(v)}</span></div>
  ));
  const layer = node.groupLayerConfig?.singularLabel || node.layerCode;
  return (
    <aside className={'ov-drawer' + (tab === 'workingdoc' ? ' wide' : '')} onClick={(e) => e.stopPropagation()}>
      <div className="ov-d-head">
        <div>
          <div className="ov-d-name">{node.name || '(unnamed)'}</div>
          <div className="ov-d-cat">{node.domainCode}{layer ? ` · ${layer}` : ''}</div>
        </div>
        <button className="ov-d-close" onClick={onClose}>×</button>
      </div>
      <div className="ov-cat-badges" style={{ marginBottom: 10 }}>
        <StatusPill value={node.statusValue} active={node.isActive} />
      </div>
      <div className="ov-d-tabs">
        <button className={'ov-d-tab' + (tab === 'details' ? ' active' : '')} onClick={() => setTab('details')}>Details</button>
        <button className={'ov-d-tab' + (tab === 'workingdoc' ? ' active' : '')} onClick={() => setTab('workingdoc')}>Working doc</button>
      </div>
      {tab === 'workingdoc' ? (
        <WorkingDocPanel client={client} nodeId={node.id} />
      ) : (
        <div className="ov-d-meta">
          {R('ID', node.omnitrexId)}
          {R('Record class', node.recordClass)}
          {R('Owner', node.head?.name)}
          {R('Assignee', node.assignee?.name || node.agentAssignee?.name)}
          {R('Description', node.description)}
          {R('Source', node.sourceSystem ? `${node.sourceSystem} · ${node.sourceId || ''}` : node.sourceId)}
          {R('Notes', node.notes)}
        </div>
      )}
    </aside>
  );
}

// The working-doc panel lives in WorkingDoc.jsx — shared by the NodeDrawer tab
// here and the NodePanel "Controlled document" section.

function StatusPill({ value, active }) {
  const ok = active !== false && value && !/(INACTIVE|ARCHIVED|RETIRED|DISABLED)/i.test(value);
  return <span className={'ov-pill ov-dot' + (ok ? ' ok' : '')}>{value || (active ? 'ACTIVE' : 'INACTIVE')}</span>;
}

// Governance — the domain's four-seat 2×2 read surface. Mirrors the principals roster's
// two-lock admin palette (human = info, agent = warn). Two ORTHOGONAL status badges, never conflated:
// `governed` (owner set AND primary live) vs `pending-primary` (the assigned chief isn't live yet).
function SeatCard({ label, seat }) {
  if (!seat) return (
    <div className="ov-seat empty">
      <div className="ov-seat-label">{label}</div>
      <div className="ov-seat-name muted">(none)</div>
    </div>
  );
  const isAgent = seat.kind === 'agent';
  return (
    <div className={'ov-seat ' + seat.kind}>
      <div className="ov-seat-label">{label}</div>
      <div className="ov-seat-name">{seat.name}</div>
      <div className="ov-seat-sub">
        <span className={'ov-badge-kind ' + seat.kind}>{isAgent ? 'Non-human principal (system actor)' : 'Human principal'}</span>
        {isAgent && seat.status && <span className={'ov-badge-life ' + seat.status}>{seat.status.replace(/_/g, ' ')}</span>}
      </div>
    </div>
  );
}

// `domain` is the domain OBJECT (not just the code) so the header can show the real name and blurb —
// the description was already fetched for the chip bar and was being spent on a tooltip.
function DomainSeats({ client, domain }) {
  // Keyed on the CODE, not the object: the caller may hand us a fresh literal each render, and an object
  // dep would then never compare equal → refetch on every render.
  const { data, error, loading } = useAsync(() => client.domainPrincipals(domain.code), [domain.code]);
  if (loading) return <div className="ov-loading">Loading governance seats…</div>;
  if (error) return <div className="ov-error">Couldn’t load governance seats: {error}</div>;
  if (!data) return (
    <div className="ov-empty">
      No governance seat assigned for {domain.code} yet.
      <div className="ov-empty-hint">No seats yet.</div>
    </div>
  );
  return (
    <div className="ov-seats-wrap ov-twolock">
      <div className="ov-seats-head">
        <span className="ov-title">{domain.name} governance</span>
        {data.governed
          ? <span className="ov-badge-gov">◆ Governed</span>
          : <span className="ov-badge-pending">◇ Pending-primary</span>}
      </div>
      {domain.description && (
        <p className="muted" style={{ marginTop: 0, fontSize: 12.5 }}>{domain.description}</p>
      )}
      <p className="muted" style={{ marginTop: 0, fontSize: 12.5 }}>
        The domain-scoped 2×2: the always-human <span style={{ color: 'var(--human)' }}>owner</span> and the
        working <span style={{ color: 'var(--agent)' }}>agentic primary</span>, each with an optional secondary.
        {data.pendingPrimary && ' The assigned chief isn’t live yet. The seat resolves to Governed automatically when it goes live.'}
      </p>
      <div className="ov-seats-grid">
        <SeatCard label="Human owner" seat={data.humanOwner} />
        <SeatCard label="Agentic primary" seat={data.agenticPrimary} />
        <SeatCard label="Human secondary" seat={data.humanSecondary} />
        <SeatCard label="Agentic secondary" seat={data.agenticSecondary} />
      </div>
      {/* WHY these principals hold this seat. Most domains have no recorded reason — render NOTHING
          rather than an empty state, so absence stays quiet instead of looking like a gap to fill. */}
      {data.rationale && (
        <p className="muted" style={{ marginBottom: 0, fontSize: 12.5 }}>
          <strong>Why this seat:</strong> {data.rationale}
        </p>
      )}
    </div>
  );
}

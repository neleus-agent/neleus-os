/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { extensionStyles } from './extensions.js';
/**
 * OmniVault island stylesheet — injected once into <head>. Scoped under `.ov-root` so it
 * cannot leak into the vanilla shell. Reuses the shell's CSS variables (--bg, --fg, --accent…)
 * defined in renderer/styles.css so the island matches the app theme.
 */
const CSS = `
.ov-root { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--fg); font: 14px/1.5 var(--font); }
.ov-root * { box-sizing: border-box; }
/* Headings and titles take the display face. The accent is a mark (focus, the primary action, a selection
   edge), never text and never a status. */
.ov-root h1, .ov-root h2, .ov-root h3, .ov-panel-title, .ov-dialog-title, .ov-toolbar .ov-title { font-family: var(--font-display); color: var(--text-brand); }

.ov-head { display: flex; align-items: center; gap: 16px; padding: 14px 20px 0; }
.ov-head h1 { margin: 0; font-size: 21px; font-weight: 600; letter-spacing: .1px; }
.ov-head .ov-sub { color: var(--muted); font-size: 12.5px; }
.ov-head .ov-spacer { flex: 1; }

.ov-tabs { display: flex; gap: 4px; padding: 8px 20px 0; border-bottom: 1px solid var(--line); }
.ov-tab { background: none; border: 0; color: var(--muted); font: inherit; font-size: 13px; padding: 8px 14px; border-radius: 8px 8px 0 0; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; }
.ov-tab:hover { color: var(--fg); background: var(--bg-2); }
.ov-tab.active { color: var(--fg); border-bottom-color: var(--accent); }

.ov-body { flex: 1; min-height: 0; overflow: auto; padding: 16px 20px 24px; }

/* domain filter bar */
.ov-dombar { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
.ov-chip { background: var(--bg-2); border: 1px solid var(--border-control); color: var(--muted); font: inherit; font-size: 12px; padding: 5px 11px; border-radius: 999px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.ov-chip:hover { color: var(--fg); border-color: var(--accent); }
.ov-chip.active { color: var(--text-brand); background: var(--accent-subtle); border-color: var(--accent); font-weight: 600; }
.ov-chip .ov-count { font-size: 11px; opacity: .8; }
.ov-chip.active .ov-count { opacity: .9; }

/* the page breadcrumb — the domain trail that heads the page.
   Same class vocabulary and the same weighting as the shell's Settings crumb (.page-head h1.crumb
   in renderer/styles.css): trunk and separator recede to --muted, the leaf keeps the heading's own
   --fg and 600, so where you are is what the eye lands on. It is DECLARED here rather than shared
   with that rule because the island is served to hosts that do not ship renderer/styles.css — such
   a host loads tokens.renderer.css and nothing else — and a crumb whose looks lived in the
   shell would render bare there. The seam the two surfaces genuinely share is the TOKENS, which
   both load; class rules are per-surface, exactly as .ov-toolbar and .ov-chip already are.
   Each clickable step is a real <button> (it runs local React state, it has no href), so it needs
   the button reset; the reset takes the heading's family/size but NOT its weight, which is what
   lets .crumb-root's 500 still separate trunk from leaf.
   (No backticks anywhere in this file — the CSS lives in a JS template literal.) */
.ov-root h1.ov-crumb { margin: 0 0 14px; font-size: 21px; font-weight: 600; display: flex; align-items: baseline; flex-wrap: wrap; gap: 7px; }
.ov-root h1.ov-crumb .crumb-root { color: var(--muted); font-weight: 500; }
.ov-root h1.ov-crumb .crumb-sep { color: var(--muted); font-weight: 400; }
.ov-root h1.ov-crumb button.crumb-root { background: none; border: 0; padding: 0; cursor: pointer; font-family: inherit; font-size: inherit; line-height: inherit; }
.ov-root h1.ov-crumb button.crumb-root:hover { color: var(--fg); text-decoration: underline; }
/* --focus-ring, NOT --accent. Both are exported by tokens.renderer.css (which every host of this
   island loads), and the difference is measured: base --accent is 2.66:1
   against the page ground and a focus indicator has to clear 3:1, while --focus-ring is 5.35:1. It
   is also what the shell's own focus states use (.subnav-scroller, .auth-*), so the ring on a crumb
   step is the same ring as everywhere else rather than a second opinion. */
.ov-root h1.ov-crumb button.crumb-root:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; border-radius: 4px; }

/* toolbar (view toggle + search) */
.ov-toolbar { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
.ov-toolbar .ov-title { font-size: 15px; font-weight: 600; }
.ov-toolbar .ov-spacer { flex: 1; }
.ov-search { background: var(--bg-2); border: 1px solid var(--border-interactive); color: var(--fg); font: inherit; font-size: 13px; padding: 6px 10px; border-radius: 8px; min-width: 200px; }
.ov-search:focus { outline: none; border-color: var(--accent); }
.ov-viewtoggle { display: inline-flex; background: var(--bg-2); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.ov-viewtoggle button { background: none; border: 0; color: var(--muted); font: inherit; font-size: 13px; padding: 6px 12px; cursor: pointer; }
.ov-viewtoggle button.active { background: var(--bg-3); color: var(--fg); }
/* scope widener (my unit ↔ all holding). Mirrors the view toggle; the widened
   "all holding" state gets an accent tint so a rolled-up view is unmistakable at a glance. */
.ov-scopetoggle { display: inline-flex; margin-right: 8px; background: var(--bg-2); border: 1px solid var(--border-control); border-radius: 8px; overflow: hidden; }
.ov-scopetoggle button { background: none; border: 0; color: var(--muted); font: inherit; font-size: 13px; padding: 6px 12px; cursor: pointer; }
.ov-scopetoggle button.active { background: var(--bg-3); color: var(--fg); }
.ov-scopetoggle button.wide-active { background: color-mix(in srgb, var(--accent) 22%, var(--bg-3)); color: var(--fg); box-shadow: inset 0 0 0 1px var(--accent); }

/* progressive-disclosure domain⇄layer row + family chip + node menu */
.ov-dombar.ov-narrow-scroll { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: thin; padding-bottom: 2px; }
.ov-chip.ov-back { color: var(--fg); font-weight: 600; }
.ov-chip.ov-back:hover { background: var(--bg-3); border-color: var(--line); }
.ov-layer-dom { align-self: center; font-size: 13px; font-weight: 600; color: var(--fg); margin: 0 6px 0 2px; white-space: nowrap; }
.ov-layer-hint { align-self: center; font-size: 12px; color: var(--muted); }
.ov-chip.ov-layer { white-space: nowrap; }
/* the active layer is darkly coloured — reuses .ov-chip.active (accent fill, dark text) */

/* family-filter chip lives INSIDE the search bar (not a breadcrumb row) */
.ov-searchwrap { display: inline-flex; align-items: center; gap: 6px; background: var(--bg-2); border: 1px solid var(--border-interactive); border-radius: 8px; padding: 3px 5px 3px 6px; }
.ov-searchwrap:focus-within { border-color: var(--accent); }
.ov-searchwrap .ov-search { background: none; border: 0; padding: 3px 4px; min-width: 170px; }
.ov-searchwrap .ov-search:focus { outline: none; border: 0; }
.ov-familychip { display: inline-flex; align-items: center; gap: 5px; max-width: 220px; font-size: 11.5px; color: var(--fg); padding: 2px 3px 2px 8px; border-radius: 999px; border: 1px solid var(--accent); background: color-mix(in srgb, var(--accent) 16%, var(--bg-3)); }
.ov-familychip-ico { color: var(--accent); font-size: 11px; }
.ov-familychip-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ov-familychip-x { background: none; border: 0; color: var(--muted); cursor: pointer; font-size: 14px; line-height: 1; padding: 0 3px; }
.ov-familychip-x:hover { color: var(--fg); }

/* per-row node actions menu */
.ov-table th.ov-actions-th, .ov-table td.ov-actions-td { width: 34px; text-align: right; padding-right: 8px; }
.ov-rowmenu { display: inline-block; }
.ov-rowmenu-btn { background: none; border: 1px solid transparent; color: var(--muted); font-size: 16px; line-height: 1; padding: 1px 7px; border-radius: 7px; cursor: pointer; }
.ov-rowmenu-btn:hover { color: var(--fg); background: var(--bg-3); border-color: var(--line); }
/* two-class specificity so this right-anchor beats .ov-facet-menu{left:0} regardless of source order */
.ov-facet-menu.ov-rowmenu-menu { left: auto; right: 0; min-width: 170px; }
.ov-menu-item { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; background: none; border: 0; color: var(--fg); font: inherit; font-size: 12.5px; padding: 7px 9px; border-radius: 7px; cursor: pointer; }
.ov-menu-item:hover:not(:disabled) { background: var(--bg-3); }
.ov-menu-item:disabled { color: var(--muted); opacity: .55; cursor: default; }

/* list view (table) */
.ov-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.ov-table th { text-align: left; color: var(--muted); font-weight: 500; font-size: 11.5px; text-transform: uppercase; letter-spacing: .4px; padding: 6px 10px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--bg); }
.ov-table td { padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
.ov-table tr:hover td { background: var(--bg-2); }
.ov-table .ov-mono { font-family: var(--mono); font-size: 12px; color: var(--muted); }
.ov-table th.ov-sortable { cursor: pointer; user-select: none; }
.ov-table th.ov-sortable:hover { color: var(--fg); }
.ov-table th .ov-sortcaret { margin-left: 4px; font-size: 9px; color: var(--accent); }
.ov-table.ov-table-loading { opacity: .6; transition: opacity .1s; }

/* facet / column-picker / pager bar (browse controls) */
.ov-facets { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
.ov-facets .ov-facet-spacer { flex: 1; }
.ov-facets .ov-facet-count { color: var(--muted); font-size: 12px; }
.ov-facet { position: relative; }
.ov-facet-btn { background: var(--bg-2); border: 1px solid var(--border-control); color: var(--muted); font: inherit; font-size: 12.5px; padding: 5px 11px; border-radius: 8px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.ov-facet-btn:hover:not(:disabled) { color: var(--fg); border-color: var(--accent); }
.ov-facet-btn:disabled { opacity: .5; cursor: default; }
.ov-facet-btn.active { color: var(--fg); border-color: var(--accent); }
.ov-facet-btn .ov-caret { font-size: 9px; opacity: .8; }
.ov-facet-badge { font-size: 10.5px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 999px; background: var(--accent); color: var(--accent-contrast); display: inline-flex; align-items: center; justify-content: center; font-weight: 600; }
.ov-facet-backdrop { position: fixed; inset: 0; z-index: 10; }
.ov-facet-menu { position: absolute; z-index: 11; top: calc(100% + 4px); left: 0; min-width: 180px; max-height: 320px; overflow: auto; background: var(--bg-2); border: 1px solid var(--line); border-radius: 10px; padding: 6px; box-shadow: 0 8px 24px rgba(0,0,0,.35); display: flex; flex-direction: column; gap: 1px; }
.ov-facet-opt { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 7px; font-size: 12.5px; cursor: pointer; }
.ov-facet-opt:hover { background: var(--bg-3); }
.ov-facet-opt input { accent-color: var(--accent); }
.ov-facet-empty { color: var(--muted); font-size: 12px; padding: 8px; }
.ov-facet-clear { margin-top: 4px; background: none; border: 0; border-top: 1px solid var(--line); color: var(--muted); font: inherit; font-size: 12px; padding: 7px 8px 2px; text-align: left; cursor: pointer; }
.ov-facet-clear:hover { color: var(--fg); }

.ov-pager { display: flex; align-items: center; justify-content: center; gap: 12px; margin-top: 14px; }
.ov-pager .ov-pager-info { color: var(--muted); font-size: 12.5px; }

/* tile view (cards) */
.ov-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 12px; }
.ov-tile { background: var(--bg-2); border: 1px solid var(--line); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 6px; }
.ov-tile:hover { border-color: var(--accent); }
.ov-tile.disabled { opacity: .55; border-style: dashed; }
.ov-tile .ov-tile-top { display: flex; align-items: center; gap: 8px; }
.ov-tile .ov-tile-top .ov-switch { margin-left: auto; }
.ov-tile .ov-tile-name { font-weight: 600; font-size: 14px; flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ov-tile .ov-tile-desc { color: var(--muted); font-size: 12px; }
.ov-tile .ov-tile-meta { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 4px; }

/* status pill */
.ov-pill { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--bg-3); color: var(--muted); border: 1px solid var(--border-control); }
.ov-pill.ok { color: var(--ok); }
.ov-pill.ov-dot::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }

/* summary tiles (overview) */
.ov-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; margin-bottom: 18px; }
.ov-card { background: var(--bg-2); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; }
.ov-card .ov-card-num { font-size: 26px; font-weight: 700; letter-spacing: .5px; }
.ov-card .ov-card-lbl { color: var(--muted); font-size: 12px; margin-top: 2px; }

.ov-section-h { font-size: 13px; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: .5px; margin: 6px 0 10px; }

/* bars (domain / status breakdown) */
.ov-bars { display: flex; flex-direction: column; gap: 6px; max-width: 560px; }
.ov-barrow { display: grid; grid-template-columns: 120px 1fr 40px; align-items: center; gap: 10px; font-size: 12.5px; }
.ov-barrow .ov-bartrack { height: 10px; background: var(--bg-3); border-radius: 999px; overflow: hidden; }
.ov-barrow .ov-barfill { height: 100%; background: var(--accent); border-radius: 999px; }
.ov-barrow .ov-barval { color: var(--muted); text-align: right; }

/* states */
.ov-empty, .ov-loading, .ov-error { padding: 40px 20px; text-align: center; color: var(--muted); }
.ov-error { color: var(--danger); }
.ov-chunk-notice { margin: 8px 12px; padding: 8px 12px; border: 1px solid var(--danger); border-radius: 6px; color: var(--danger); font-size: 12px; }
.ov-empty .ov-empty-hint { font-size: 12px; margin-top: 6px; }

.ov-graph-wrap { border: 1px solid var(--line); border-radius: 12px; background: var(--bg-2); overflow: hidden; position: relative; }

/* buttons */
.ov-btn { background: var(--bg-3); border: 1px solid var(--border-control); color: var(--fg); font: inherit; font-size: 12.5px; padding: 6px 12px; border-radius: 8px; cursor: pointer; }
.ov-btn:hover { border-color: var(--accent); }
.ov-btn.primary { background: var(--accent); color: var(--accent-contrast); border-color: var(--accent); font-weight: 600; }
.ov-btn.primary:hover:not(:disabled) { background: var(--accent-hover); border-color: var(--accent-hover); }
.ov-btn.danger { border-color: var(--danger); color: var(--danger); }
.ov-btn.danger:hover { border-color: var(--danger); background: var(--danger-subtle); }
.ov-btn:disabled { opacity: .5; cursor: default; }

/* ── the two-lock grant admin (HUMANS → AGENTS → DOMAINS) ──────────────────
   Colour language, from the status tokens: human = info, agent = warn, allow = ok, deny = danger. */
.ov-twolock { --human: var(--info); --agent: var(--warn); --allow: var(--ok); --deny: var(--danger); }
.ov-tl-grid { display: grid; grid-template-columns: 210px 210px 1fr; gap: 14px; align-items: start; }
.ov-tl-col { background: var(--bg-2); border: 1px solid var(--line); border-radius: 12px; padding: 10px; min-height: 120px; }
.ov-tl-col h4 { margin: 2px 4px 10px; font-size: 11.5px; text-transform: uppercase; letter-spacing: .5px; color: var(--muted); display: flex; align-items: center; gap: 6px; }
.ov-tl-col.people h4 { color: var(--human); }
.ov-tl-col.agents h4 { color: var(--agent); }
.ov-tl-pick { display: flex; flex-direction: column; gap: 3px; max-height: 340px; overflow: auto; }
.ov-tl-item { text-align: left; background: none; border: 1px solid transparent; color: var(--fg); font: inherit; font-size: 13px; padding: 7px 9px; border-radius: 8px; cursor: pointer; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ov-tl-item:hover { background: var(--bg-3); }
.ov-tl-item.sel { border-color: var(--accent); background: var(--bg-3); }
.ov-tl-item .ov-tl-sub { font-size: 10.5px; color: var(--muted); }
.ov-tl-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; }

.ov-tl-panel { background: var(--bg-2); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; }
.ov-tl-hint { color: var(--muted); padding: 30px; text-align: center; }
.ov-tl-status { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--line); }
.ov-tl-status .ov-tl-pair { font-size: 14px; font-weight: 600; }
.ov-tl-status .ov-tl-pair .h { color: var(--human); } .ov-tl-status .ov-tl-pair .a { color: var(--agent); }
.ov-tl-flags { display: flex; gap: 6px; flex-wrap: wrap; }
.ov-tl-flag { font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line); background: var(--bg-3); color: var(--muted); }
.ov-tl-flag.on { color: var(--allow); border-color: color-mix(in srgb, var(--allow) 40%, var(--line)); }
.ov-tl-flag.off { color: var(--deny); border-color: color-mix(in srgb, var(--deny) 40%, var(--line)); }
.ov-tl-actions { margin-left: auto; display: flex; gap: 8px; }

.ov-locktable { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.ov-locktable th { text-align: left; color: var(--muted); font-weight: 500; font-size: 10.5px; text-transform: uppercase; letter-spacing: .4px; padding: 5px 8px; border-bottom: 1px solid var(--line); }
.ov-locktable th.k1 { color: var(--human); } .ov-locktable th.k2 { color: var(--agent); }
.ov-locktable td { padding: 5px 8px; border-bottom: 1px solid var(--line); }
.ov-locktable tr.zero td:first-child { color: var(--muted); }
.ov-role { font-family: var(--mono); font-size: 11.5px; padding: 1px 7px; border-radius: 6px; border: 1px solid var(--line); background: var(--bg-3); color: var(--muted); }
.ov-role.human { color: var(--human); } .ov-role.agent { color: var(--agent); }
.ov-role.eff-allow { color: var(--allow); border-color: color-mix(in srgb, var(--allow) 40%, var(--line)); }
.ov-role.eff-deny { color: var(--deny); }
.ov-roleselect { background: var(--bg-3); border: 1px solid var(--border-interactive); color: var(--agent); font: inherit; font-family: var(--mono); font-size: 11.5px; padding: 2px 6px; border-radius: 6px; cursor: pointer; }
.ov-eff { display: inline-flex; align-items: center; gap: 6px; }
.ov-eff .arrow { color: var(--muted); }

/* ── Catalogue ───────────────────────────────────────────────────────────── */
.ov-cat-toolbar { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; flex-wrap: wrap; }
.ov-cat-tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.ov-cat-tab { background: var(--bg-2); border: 1px solid var(--border-control); color: var(--muted); font: inherit; font-size: 12.5px; padding: 5px 11px; border-radius: 999px; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; }
.ov-cat-tab:hover { color: var(--fg); border-color: var(--accent); }
.ov-cat-tab.active { color: var(--text-brand); background: var(--accent-subtle); border-color: var(--accent); font-weight: 600; }
.ov-cat-tab .ov-count { font-size: 11px; opacity: .85; }

.ov-cat-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 10px; align-content: start; }
.ov-cat-card { background: var(--bg-2); border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; display: flex; align-items: center; gap: 12px; cursor: pointer; }
.ov-cat-card:hover { border-color: var(--accent); }
.ov-cat-ico { font-size: 20px; width: 34px; height: 34px; display: grid; place-items: center; background: var(--bg-3); border-radius: 9px; flex: none; color: var(--accent); }
.ov-cat-main { flex: 1; min-width: 0; }
.ov-cat-name { font-weight: 600; font-size: 13.5px; }
.ov-cat-sub { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ov-cat-badges { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 5px; }
.ov-badge { font-size: 10.5px; padding: 1px 7px; border-radius: 999px; background: var(--bg-3); border: 1px solid var(--line); color: var(--muted); }

.ov-status { font-size: 11.5px; }
.ov-status.on { color: var(--ok); } .ov-status.off { color: var(--dorm); }
/* toggle switch */
.ov-switch { position: relative; display: inline-block; width: 38px; height: 21px; flex: none; }
.ov-switch input { opacity: 0; width: 0; height: 0; }
.ov-switch .ov-knob { position: absolute; inset: 0; background: var(--bg-3); border: 1px solid var(--line); border-radius: 999px; transition: .15s; }
.ov-switch .ov-knob::before { content: ""; position: absolute; width: 15px; height: 15px; left: 2px; top: 2px; background: var(--muted); border-radius: 50%; transition: .15s; }
.ov-switch.on .ov-knob { background: color-mix(in srgb, var(--ok) 30%, var(--bg-3)); border-color: var(--ok); }
.ov-switch.on .ov-knob::before { transform: translateX(17px); background: var(--ok); }

/* detail drawer */
.ov-drawer { width: 300px; flex: none; background: var(--bg-2); border: 1px solid var(--line); border-radius: 12px; padding: 14px; position: sticky; top: 0; max-height: calc(100vh - 200px); overflow: auto; }
.ov-d-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; margin-bottom: 10px; }
.ov-d-name { font-weight: 650; font-size: 15px; }
.ov-d-cat { color: var(--muted); font-size: 11.5px; }
.ov-d-close { background: none; border: 0; color: var(--muted); font-size: 20px; cursor: pointer; line-height: 1; }
.ov-d-close:hover { color: var(--fg); }
.ov-d-meta { display: flex; flex-direction: column; gap: 2px; }
.ov-d-row { display: grid; grid-template-columns: 40% 60%; gap: 8px; font-size: 12px; padding: 3px 0; border-bottom: 1px solid var(--line); }
.ov-d-k { color: var(--muted); } .ov-d-v { word-break: break-word; }
.ov-d-note { margin-top: 10px; font-size: 12px; color: var(--muted); background: var(--bg-3); border-radius: 8px; padding: 8px 10px; }

/* Working-doc tab — reuses the drawer look; widens the drawer while editing */
.ov-drawer.wide { width: 460px; }
.ov-d-tabs { display: flex; gap: 4px; margin-bottom: 10px; border-bottom: 1px solid var(--line); }
.ov-d-tab { background: none; border: 0; color: var(--muted); font: inherit; font-size: 12.5px; padding: 6px 10px; cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; }
.ov-d-tab:hover { color: var(--fg); }
.ov-d-tab.active { color: var(--fg); border-bottom-color: var(--accent); }
.ov-wd { display: flex; flex-direction: column; gap: 10px; }
.ov-wd-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; }
.ov-wd-notice { font-size: 12px; color: var(--fg); background: color-mix(in srgb, var(--accent) 12%, var(--bg-3)); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; }
.ov-wd-editor { border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.ov-wd-editor .cm-editor { font-size: 12.5px; }
.ov-wd-editor .cm-editor.cm-focused { outline: none; }
.ov-wd-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.ov-wd-snaps { border-top: 1px solid var(--line); padding-top: 10px; }
.ov-wd-snaps-head { font-size: 11px; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin-bottom: 6px; }
.ov-wd-snaplist { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.ov-wd-snap-group { display: flex; flex-direction: column; gap: 4px; }
.ov-wd-snap { display: flex; align-items: center; gap: 8px; font-size: 12px; }
.ov-wd-snap .ov-wd-snap-when { margin-left: auto; color: var(--muted); font-size: 11px; }
.ov-wd-render { padding-left: 16px; border-left: 2px solid var(--line); margin-left: 4px; }
.ov-btn.tiny { padding: 2px 8px; font-size: 11px; border-radius: 6px; margin-left: 8px; }

/* controlled-doc live markdown preview (Edit | Preview | Split).
   The preview is a read-only VIEW: it never writes, recomputes or touches slot
   provenance; the frozen evidence snapshot stays the raw markdown source. */
.ov-wd-viewbar { display: flex; align-items: center; gap: 8px; }
.ov-seg { display: inline-flex; background: var(--bg-2); border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.ov-seg button { background: none; border: 0; color: var(--muted); font: inherit; font-size: 12px; padding: 5px 11px; cursor: pointer; }
.ov-seg button:hover { color: var(--fg); }
.ov-seg button.active { background: var(--bg-3); color: var(--fg); }
.ov-wd-panes { display: flex; gap: 10px; align-items: stretch; }
.ov-wd-panes.split > * { flex: 1 1 50%; min-width: 0; }
.ov-wd-panes:not(.split) > * { flex: 1 1 100%; min-width: 0; }
.ov-wd-preview { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; height: 260px; overflow: auto; background: var(--bg-2); }
/* rendered-markdown typography (scoped to the preview body) */
.ov-md { font-size: 13px; line-height: 1.55; color: var(--fg); word-wrap: break-word; }
.ov-md > :first-child { margin-top: 0; }
.ov-md > :last-child { margin-bottom: 0; }
.ov-md h1, .ov-md h2, .ov-md h3, .ov-md h4, .ov-md h5, .ov-md h6 { margin: 14px 0 6px; font-weight: 650; line-height: 1.25; }
.ov-md h1 { font-size: 19px; } .ov-md h2 { font-size: 17px; } .ov-md h3 { font-size: 15px; }
.ov-md h4 { font-size: 13.5px; } .ov-md h5, .ov-md h6 { font-size: 12.5px; color: var(--muted); }
.ov-md p { margin: 6px 0; }
.ov-md a { color: var(--text-brand); text-decoration: underline; text-decoration-color: var(--accent); text-underline-offset: 2px; }
.ov-md a:hover { text-decoration: underline; }
.ov-md strong { font-weight: 650; } .ov-md em { font-style: italic; } .ov-md del { opacity: .7; }
.ov-md ul, .ov-md ol { margin: 6px 0; padding-left: 22px; }
.ov-md li { margin: 3px 0; }
.ov-md li.task-item { list-style: none; margin-left: -18px; }
.ov-md li.task-item input { margin-right: 6px; vertical-align: middle; }
.ov-md code { font-family: var(--mono); font-size: 12px; background: var(--bg-3); border: 1px solid var(--line); border-radius: 5px; padding: 1px 5px; }
.ov-md pre { background: var(--bg-3); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; overflow-x: auto; margin: 8px 0; }
.ov-md pre code { background: none; border: 0; padding: 0; font-size: 12px; }
.ov-md blockquote { margin: 8px 0; padding: 2px 12px; border-left: 3px solid var(--line); color: var(--muted); }
.ov-md hr { border: 0; border-top: 1px solid var(--line); margin: 12px 0; }
.ov-md table { border-collapse: collapse; width: 100%; margin: 8px 0; font-size: 12.5px; }
.ov-md th, .ov-md td { border: 1px solid var(--line); padding: 6px 9px; text-align: left; }
.ov-md th { background: var(--bg-3); font-weight: 600; }
.ov-md img { max-width: 100%; }
.ov-md .mermaid-container { margin: 8px 0; }

/* Kanban (PRTF domain view) */
.ov-kanban { display: flex; gap: 12px; overflow-x: auto; padding-bottom: 8px; align-items: flex-start; }
.ov-kcol { flex: 0 0 240px; background: var(--bg-2); border: 1px solid var(--line); border-radius: 12px; display: flex; flex-direction: column; max-height: 100%; }
.ov-kcol.dragover { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, var(--bg-2)); }
.ov-kcol-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-top: 3px solid var(--line); border-radius: 12px 12px 0 0; font-weight: 600; font-size: 13px; }
.ov-kdot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.ov-kcol-name { flex: 1; }
.ov-kcol-body { display: flex; flex-direction: column; gap: 8px; padding: 8px; overflow-y: auto; min-height: 40px; }
.ov-kcard { background: var(--bg-3); border: 1px solid var(--line); border-radius: 9px; padding: 9px 10px; cursor: grab; display: flex; flex-direction: column; gap: 5px; }
.ov-kcard:hover { border-color: var(--accent); }
.ov-kcard.dragging { opacity: .5; }
.ov-kcard-name { font-weight: 600; font-size: 13px; }
.ov-kcard-prog { color: var(--muted); font-size: 11px; }
.ov-kprog { height: 5px; background: var(--bg-2); border-radius: 999px; overflow: hidden; }
.ov-kprog-fill { height: 100%; background: var(--accent); }
.ov-kcard-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.ov-kblocked { color: var(--danger); font-size: 11px; font-weight: 600; }
.ov-kempty { color: var(--muted); text-align: center; font-size: 12px; padding: 6px 0; }

/* ── the board's two-lock column + its refusal toast ────
   Direction: the board already spends its colour on the column accents, so neither of these
   introduces a hue. The gated column is marked with the SAME ◆ the panel uses for a governed write
   (one mark, one meaning, estate-wide), and the toast is the .ov-bulk-note rhythm — a bordered
   strip above the content, dismissible, never a floating overlay that steals a click. */
.ov-kanban-wrap { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
.ov-kcol.gated .ov-kcol-head { background: color-mix(in srgb, var(--line) 25%, transparent); }
.ov-klock { color: var(--muted); font-size: 11px; }
.ov-ktoast { border: 1px solid var(--line); border-left: 3px solid var(--danger); border-radius: 8px;
             background: var(--bg-2); padding: 9px 11px; font-size: 12.5px; }
.ov-ktoast.gate { border-left-color: var(--accent); }
.ov-ktoast-head { display: flex; align-items: baseline; gap: 8px; font-weight: 600; }
.ov-ktoast-mark { color: var(--accent); }
.ov-ktoast-code { font-size: 10.5px; color: var(--muted); margin-left: 8px; }
.ov-ktoast-x { margin-left: auto; background: none; border: 0; color: var(--muted); cursor: pointer; font-size: 15px; line-height: 1; padding: 0 2px; }
.ov-ktoast-msg { color: var(--muted); margin-top: 4px; line-height: 1.45; }
.ov-ktoast-pips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 7px; }
/* one failing check: 9px mono, no fill, the border doing the work */
.ov-pip { display: inline-block; font-family: var(--mono); font-size: 9.5px; line-height: 1;
          padding: 3px 4px; border-radius: 4px; border: 1px solid var(--line); color: var(--muted);
          background: var(--bg-2); letter-spacing: .02em; cursor: default; }

/* ── Principals roster + agent book-of-work ────────────────────────────
   kind = human (info) / agent (warn); lifecycle + eval are TWO SEPARATE badges. */
.ov-badge-kind { font-size: 10.5px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--line); background: var(--bg-3); white-space: nowrap; }
.ov-badge-kind.human { color: var(--info); border-color: color-mix(in srgb, var(--info) 40%, var(--line)); }
.ov-badge-kind.agent { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 40%, var(--line)); }
.ov-badge-life { font-size: 10.5px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--line); background: var(--bg-3); color: var(--muted); white-space: nowrap; text-transform: capitalize; }
.ov-badge-life.live { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, var(--line)); }
.ov-badge-life.retired { color: var(--muted); opacity: .8; }
.ov-badge-eval { font-size: 10.5px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--line); background: var(--bg-3); color: var(--muted); white-space: nowrap; }
.ov-badge-eval.passed { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, var(--line)); }
.ov-badge-eval.needs_rework { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 40%, var(--line)); }
.ov-table tr.clickable { cursor: pointer; }

.ov-back { background: none; border: 0; color: var(--muted); font: inherit; font-size: 13px; cursor: pointer; padding: 4px 0; margin-bottom: 8px; }
.ov-back:hover { color: var(--fg); }

/* agent detail — the 7 book-of-work sections */
.ov-bow-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 4px; }
.ov-bow-head h2 { margin: 0; font-size: 19px; font-weight: 600; }
.ov-bow-badges { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin: 8px 0 4px; }
.ov-bow-axis { display: inline-flex; flex-direction: column; gap: 3px; }
.ov-bow-axis .ov-bow-axis-lbl { font-size: 10px; text-transform: uppercase; letter-spacing: .5px; color: var(--muted); }
.ov-bow-sec { margin-top: 22px; }
.ov-bow-disclosure { margin-top: 10px; font-size: 12px; color: var(--fg); background: color-mix(in srgb, var(--warn) 10%, var(--bg-2)); border: 1px solid color-mix(in srgb, var(--warn) 30%, var(--line)); border-radius: 8px; padding: 9px 11px; line-height: 1.5; }
.ov-bow-disclosure.blocked { background: color-mix(in srgb, var(--danger) 12%, var(--bg-2)); border-color: color-mix(in srgb, var(--danger) 40%, var(--line)); }
.ov-kv { display: grid; grid-template-columns: 160px 1fr; gap: 4px 14px; font-size: 13px; }
.ov-kv dt { color: var(--muted); }
.ov-kv dd { margin: 0; word-break: break-word; }
.ov-chips-inline { display: flex; flex-wrap: wrap; gap: 6px; }
.ov-runrow.superseded td { opacity: .55; }
.ov-runrow .ov-run-head { font-size: 10px; color: var(--text-brand); text-transform: uppercase; letter-spacing: .4px; margin-left: 6px; }
.ov-lens-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 6px; margin: 6px 0 2px; }
.ov-lens { font-size: 11px; border: 1px solid var(--line); border-radius: 7px; padding: 4px 7px; background: var(--bg-3); }
.ov-lens.fail { border-color: color-mix(in srgb, var(--danger) 40%, var(--line)); color: var(--danger); }
.ov-timeline { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.ov-timeline li { display: grid; grid-template-columns: 150px 1fr; gap: 10px; font-size: 12.5px; padding-bottom: 8px; border-bottom: 1px solid var(--line); }
.ov-timeline .ov-tl-when { color: var(--muted); font-size: 11.5px; }
.ov-timeline .ov-tl-trans { font-weight: 600; }
.ov-timeline .ov-tl-locks { color: var(--muted); font-size: 11.5px; margin-top: 2px; }
.ov-linkbtn { background: none; border: 0; color: var(--text-brand); font: inherit; font-size: 11.5px; cursor: pointer; padding: 0; text-decoration: underline; text-decoration-color: var(--accent); text-underline-offset: 2px; }
.ov-linkbtn:hover { text-decoration: underline; }

/* domain governance — the four-seat 2×2 */
.ov-seats-head { display: flex; align-items: center; gap: 12px; margin-bottom: 6px; }
.ov-badge-gov { font-size: 11px; padding: 2px 9px; border-radius: 999px; background: color-mix(in srgb, var(--ok) 14%, var(--bg-2)); border: 1px solid color-mix(in srgb, var(--ok) 45%, var(--line)); color: var(--ok); white-space: nowrap; }
.ov-badge-pending { font-size: 11px; padding: 2px 9px; border-radius: 999px; background: color-mix(in srgb, var(--warn) 14%, var(--bg-2)); border: 1px solid color-mix(in srgb, var(--warn) 45%, var(--line)); color: var(--warn); white-space: nowrap; }
.ov-seats-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin-top: 10px; }
.ov-seat { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; background: var(--bg-2); }
.ov-seat.human { border-left: 3px solid var(--human); }
.ov-seat.agent { border-left: 3px solid var(--agent); }
.ov-seat.empty { opacity: .7; border-style: dashed; }
.ov-seat-label { font-size: 10px; text-transform: uppercase; letter-spacing: .5px; color: var(--muted); }
.ov-seat-name { font-size: 15px; font-weight: 600; margin: 3px 0 7px; }
.ov-seat-sub { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }

/* ── the detail/edit slide-in panel (NodePanel) ─────────────────
   Right-anchored ~60vw slide-in that serves the list actions.
   Reuses the shell tokens (--bg*/--line/--accent) + the two-lock human/agent tints. */
.ov-panel-overlay { position: fixed; inset: 0; z-index: 40; }
.ov-panel-backdrop { position: absolute; inset: 0; background: color-mix(in srgb, #000 45%, transparent); backdrop-filter: blur(2px); opacity: 0; transition: opacity .3s ease-out; }
.ov-panel-backdrop.in { opacity: 1; }
.ov-panel { position: absolute; top: 0; right: 0; bottom: 0; width: min(60vw, 760px); background: var(--bg); border-left: 1px solid var(--line);
            display: flex; flex-direction: column; box-shadow: -18px 0 50px rgba(0,0,0,.4); transform: translateX(100%); transition: transform .3s ease-out; }
.ov-panel.in { transform: translateX(0); }

.ov-panel-head { display: flex; align-items: center; gap: 12px; padding: 14px 18px; border-bottom: 1px solid var(--line); background: var(--bg); position: sticky; top: 0; z-index: 2; }
.ov-panel-bar { width: 3px; align-self: stretch; min-height: 34px; background: var(--accent); border-radius: 2px; flex: none; }
.ov-panel-titles { min-width: 0; flex: 1; }
.ov-panel-title { font-size: 17px; font-weight: 600; letter-spacing: .1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ov-panel-sub { display: flex; align-items: center; gap: 6px; margin-top: 5px; flex-wrap: wrap; }
.ov-panel-actions { display: flex; align-items: center; gap: 7px; flex: none; }
.ov-panel-x { background: none; border: 0; color: var(--muted); font-size: 22px; line-height: 1; cursor: pointer; padding: 2px 6px; border-radius: 7px; }
.ov-panel-x:hover { color: var(--fg); background: var(--bg-3); }
.ov-saved { font-size: 11px; font-weight: 600; color: var(--ok); letter-spacing: .3px; }

.ov-gov-note { font-size: 12px; color: var(--fg); background: color-mix(in srgb, var(--warn) 12%, var(--bg-2)); border: 1px solid color-mix(in srgb, var(--warn) 32%, var(--line)); border-radius: 8px; padding: 8px 12px; margin: 12px 18px 0; }
.ov-panel-err { font-size: 12px; color: var(--danger); background: var(--danger-subtle); border: 1px solid color-mix(in srgb, var(--danger) 40%, var(--line)); border-radius: 8px; padding: 8px 12px; margin: 12px 18px 0; }

.ov-panel-body { flex: 1; min-height: 0; overflow-y: auto; }
.ov-panel-loading { color: var(--muted); font-size: 12.5px; padding: 12px 18px; }

/* accordion */
.ov-acc { border-bottom: 1px solid var(--line); }
.ov-acc-head { width: 100%; display: flex; align-items: center; gap: 10px; padding: 13px 18px; background: none; border: 0; color: var(--fg); font: inherit; cursor: pointer; text-align: left; }
.ov-acc-head:hover { background: var(--bg-2); }
.ov-acc-title { flex: 1; font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .6px; color: var(--muted); }
.ov-acc-badge { font-size: 10px; font-family: var(--mono); color: var(--muted); background: var(--bg-3); border: 1px solid var(--line); padding: 1px 7px; border-radius: 999px; }
.ov-acc-chev { font-size: 11px; color: var(--muted); transition: transform .2s; }
.ov-acc-chev.closed { transform: rotate(-90deg); }
.ov-acc-body { padding: 4px 18px 20px; }

/* field grid + inputs */
.ov-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 12px 20px; }
.ov-field { min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.ov-field.wide { grid-column: 1 / -1; }
.ov-field-label { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: .5px; color: var(--muted); }
.ov-field-val { font-size: 13px; color: var(--fg); word-break: break-word; white-space: pre-wrap; }
.ov-field-hint { font-size: 11px; color: var(--muted); line-height: 1.4; }
.ov-field-hint.err { color: var(--danger); }
.ov-input, .ov-select, .ov-textarea { background: var(--bg-2); border: 1px solid var(--border-interactive); color: var(--fg); font: inherit; font-size: 13px; padding: 7px 10px; border-radius: 8px; width: 100%; }
.ov-input:focus, .ov-select:focus, .ov-textarea:focus { outline: none; border-color: var(--accent); }
.ov-textarea { resize: vertical; min-height: 60px; line-height: 1.45; }
.ov-select { cursor: pointer; }

/* governance seats (panel reuses .ov-seat* from the domain-governance surface) */
.ov-seat-note { font-size: 12px; color: var(--muted); margin-bottom: 12px; }
.ov-panel .ov-seats-grid { margin-top: 0; }
.ov-panel .ov-seat select.ov-select { margin-top: 3px; }
.ov-seat-spacer { display: none; }

.ov-child-list { list-style: none; margin: 12px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.ov-child-list li { font-size: 12.5px; display: flex; gap: 8px; align-items: baseline; }
.ov-child-name { color: var(--fg); }


/* ── the Attachments accordion ─────────────────────────
   Direction: a RECORD surface. It stays in the panel's existing language — the uppercase
   micro-label field grid for the facts, .ov-child-list for the rows. */

/* attachment rows — the .ov-child-list rhythm with a right-aligned action */
.ov-att-row { display: flex; align-items: baseline; gap: 8px; font-size: 12.5px; padding: 5px 0; border-bottom: 1px solid var(--line); }
.ov-att-row:last-child { border-bottom: 0; }
.ov-att-name { flex: 1; min-width: 0; color: var(--fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ov-att-size { font-family: var(--mono); font-size: 11px; color: var(--muted); }
/* bulk upload: the section is the drop zone; per-file rows while a batch runs */
.ov-att-drop { border: 1px dashed transparent; border-radius: 8px; padding: 4px; margin: -4px; transition: border-color .12s, background .12s; }
.ov-att-drop.can:hover { border-color: var(--line); }
/* the kanban drop-target idiom, so the two drop targets read the same */
.ov-att-drop.over { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, var(--bg-2)); }
.ov-att-drop.over.busy { border-color: var(--muted); background: var(--bg-2); }
.ov-att-bar { display: flex; align-items: center; gap: 10px; padding-bottom: 8px; }
.ov-att-uploads { padding-bottom: 8px; margin-bottom: 6px; border-bottom: 1px solid var(--line); max-height: 240px; overflow: auto; }
.ov-att-row.refused { flex-wrap: wrap; }
.ov-att-row.refused .ov-att-reason { flex-basis: 100%; }
.ov-att-row.uploading .ov-pill { color: var(--work); }
.ov-att-row.done .ov-pill { color: var(--ok); }
.ov-att-row.refused .ov-pill { color: var(--danger); }

/* dialogs (unsaved-changes guard + archive confirm) */
.ov-dialog-overlay { position: fixed; inset: 0; z-index: 50; display: flex; align-items: center; justify-content: center; background: color-mix(in srgb, #000 55%, transparent); }
.ov-dialog { background: var(--bg-2); border: 1px solid var(--line); border-radius: 14px; padding: 20px; width: min(92vw, 420px); box-shadow: 0 20px 60px rgba(0,0,0,.5); }
.ov-dialog-title { font-size: 15.5px; font-weight: 600; margin-bottom: 6px; }
.ov-dialog-msg { font-size: 12.5px; color: var(--muted); margin: 0 0 14px; line-height: 1.5; }
.ov-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }

/* ── manage (create · selection · bulk actions) ─────────────── */
/* the create dialog is a wider ov-dialog reusing the panel's field grid */
.ov-dialog.wide { width: min(94vw, 560px); max-height: 88vh; overflow-y: auto; }

/* leading selection column — native checkboxes, tight width */
.ov-table th.ov-sel-th, .ov-table td.ov-sel-td { width: 30px; padding-right: 0; }
.ov-selbox { accent-color: var(--accent); width: 14px; height: 14px; cursor: pointer; margin: 2px 0 0; }
.ov-selbox:disabled { cursor: default; opacity: .5; }

/* truncation hint under a capped picker (create dialog parent / org-unit lists) */
.ov-pick-hint { font-size: 11px; color: var(--muted); }
.ov-table tr.ov-row-archived td { opacity: .55; }
.ov-table tr.ov-row-archived td.ov-sel-td, .ov-table tr.ov-row-archived td.ov-actions-td { opacity: 1; }

/* bulk action bar — accent-washed toolbar, appears only while a selection exists */
.ov-bulkbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; padding: 7px 10px;
              border: 1px solid color-mix(in srgb, var(--accent) 40%, var(--line));
              background: color-mix(in srgb, var(--accent) 8%, var(--bg-2)); border-radius: 10px; }
.ov-bulkbar .ov-bulk-count { font-size: 12.5px; font-weight: 600; }
.ov-bulkbar .ov-facet-spacer { flex: 1; }

/* ── power-table (column filters · saved views · CSV wizard) ── */
/* per-column filter funnel in the header + its popover */
.ov-colfilter { display: inline-block; margin-left: 4px; position: relative; }
.ov-colfilter-btn { background: none; border: 0; color: var(--muted); font-size: 11px; line-height: 1; padding: 0 3px; cursor: pointer; border-radius: 4px; }
.ov-colfilter-btn:hover { color: var(--fg); background: var(--bg-3); }
.ov-colfilter-btn.active { color: var(--accent); }
.ov-facet-menu.ov-colfilter-menu { min-width: 210px; gap: 6px; padding: 8px; text-transform: none; letter-spacing: normal; font-weight: 400; }
.ov-colfilter-menu .ov-select, .ov-colfilter-menu .ov-input { font-size: 12.5px; padding: 5px 8px; }
.ov-colfilter-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 2px; }

/* active-filter chips row */
.ov-filterchips { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
.ov-filterchip { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; color: var(--fg); padding: 2px 4px 2px 9px; border-radius: 999px; border: 1px solid var(--accent); background: color-mix(in srgb, var(--accent) 14%, var(--bg-3)); }
.ov-filterchip-col { font-weight: 600; }
.ov-filterchip-x { background: none; border: 0; color: var(--muted); cursor: pointer; font-size: 13px; line-height: 1; padding: 0 3px; }
.ov-filterchip-x:hover { color: var(--fg); }

/* saved-views menu rows (apply + per-view delete) */
.ov-view-row { display: flex; align-items: center; gap: 2px; }
.ov-view-row .ov-menu-item { flex: 1; }
.ov-view-del { background: none; border: 0; color: var(--muted); font-size: 14px; line-height: 1; cursor: pointer; padding: 2px 6px; border-radius: 6px; }
.ov-view-del:hover { color: var(--danger); background: var(--bg-3); }

/* import wizard */
.ov-imp-steps { display: flex; gap: 4px; margin-bottom: 14px; }
.ov-imp-step { font-size: 10.5px; text-transform: uppercase; letter-spacing: .5px; color: var(--muted); padding: 2px 9px; border-radius: 999px; border: 1px solid var(--line); background: var(--bg-3); }
.ov-imp-step.active { color: var(--text-brand); background: var(--accent-subtle); border-color: var(--accent); font-weight: 600; }
.ov-imp-step.done { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, var(--line)); }
.ov-imp-modes { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.ov-imp-mode { display: flex; flex-direction: column; gap: 5px; text-align: left; background: var(--bg-3); border: 1px solid var(--line); border-radius: 10px; padding: 12px; cursor: pointer; color: var(--fg); font: inherit; }
.ov-imp-mode:hover { border-color: var(--accent); }
.ov-imp-mode.sel { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--bg-3)); }
.ov-imp-mode-title { font-weight: 650; font-size: 13px; }
.ov-imp-mode-desc { font-size: 11.5px; color: var(--muted); line-height: 1.45; }
.ov-imp-upload { display: flex; flex-direction: column; align-items: flex-start; }
.ov-imp-file { font-size: 12.5px; color: var(--muted); }
.ov-imp-fileinfo { font-size: 12px; color: var(--ok); margin-top: 8px; }
.ov-imp-previewwrap { max-height: 240px; overflow: auto; border: 1px solid var(--line); border-radius: 8px; }
.ov-imp-preview th, .ov-imp-preview td { font-size: 12px; padding: 5px 8px; white-space: nowrap; max-width: 220px; overflow: hidden; text-overflow: ellipsis; }
.ov-imp-errors { list-style: none; margin: 10px 0 0; padding: 8px 10px; max-height: 200px; overflow: auto; display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--danger); border: 1px solid color-mix(in srgb, var(--danger) 40%, var(--line)); border-radius: 8px; background: var(--danger-subtle); }

/* ── per-domain layer-settings gear drawer ─────────────────────────
   Gear chip rides the dissolved layer row (pushed right); the drawer reuses the
   NodePanel slide-in chrome at a narrow width. Rows reuse the .ov-switch toggle. */
.ov-chip.ov-gear { margin-left: auto; flex: none; font-size: 13px; padding: 5px 9px; }
.ov-panel.ov-panel-narrow { width: min(440px, 94vw); }
.ov-lay-list { list-style: none; margin: 0; padding: 12px 18px 20px; display: flex; flex-direction: column; gap: 8px; }
.ov-lay-row { display: flex; align-items: center; gap: 10px; border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; background: var(--bg-2); }
.ov-lay-row.off { opacity: .65; border-style: dashed; }
.ov-lay-lvl { font-family: var(--mono); font-size: 11px; color: var(--muted); flex: none; }
.ov-lay-name { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ov-lay-title { font-size: 13px; font-weight: 600; }
.ov-lay-sub { font-size: 11px; color: var(--muted); line-height: 1.4; }
.ov-lay-row .ov-switch input:disabled + .ov-knob { opacity: .55; cursor: default; }

/* honest bulk result reporting — ok / warn (partial) / refused (gate 403) / err */
.ov-bulk-note { display: flex; align-items: center; gap: 8px; font-size: 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg-2); color: var(--fg); padding: 8px 10px; margin-bottom: 10px; }
.ov-bulk-note.ok { border-color: color-mix(in srgb, var(--ok) 40%, var(--line)); color: var(--ok); }
.ov-bulk-note.warn { border-color: color-mix(in srgb, var(--warn) 45%, var(--line)); background: color-mix(in srgb, var(--warn) 10%, var(--bg-2)); }
.ov-bulk-note.refused { border-color: color-mix(in srgb, var(--danger) 45%, var(--line)); background: color-mix(in srgb, var(--danger) 10%, var(--bg-2)); }
.ov-bulk-note.err { border-color: color-mix(in srgb, var(--danger) 40%, var(--line)); color: var(--danger); }
.ov-bulk-note-x { margin-left: auto; background: none; border: 0; color: var(--muted); font-size: 15px; line-height: 1; cursor: pointer; padding: 0 2px; }
.ov-bulk-note-x:hover { color: var(--fg); }

/* ── Audit trail (global page + NodePanel accordion) — the governance ledger ─
   Quiet hairline ov-table on the canvas; the mono face carries timestamps,
   omnitrexIds and chain hashes. Provenance reuses the two-lock agent colour for the AI
   chip (the --warn token, as the .ov-twolock surfaces use); the chain-hash column is
   the one signature element — everything else stays restrained. */
.ov-audit-root { display: flex; flex-direction: column; min-height: 0; }
.ov-audit-root .ov-toolbar { margin-bottom: 10px; }
.ov-audit-sub { color: var(--muted); font-size: 12px; }
.ov-audit-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
.ov-audit-filters .ov-select { width: auto; min-width: 150px; font-size: 12.5px; padding: 5px 9px; }

.ov-audit-table td { vertical-align: top; }
.ov-audit-when { font-family: var(--mono); font-size: 11.5px; color: var(--muted); white-space: nowrap; }
.ov-audit-action { font-size: 10.5px; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; white-space: nowrap; }
.ov-audit-rec-name { font-weight: 550; }
.ov-audit-rec-id { font-family: var(--mono); font-size: 11px; color: var(--muted); margin-top: 1px; }
.ov-audit-deleted { color: var(--muted); font-style: italic; }
.ov-audit-change { display: inline-flex; align-items: baseline; gap: 6px; min-width: 0; max-width: 300px; }
.ov-audit-old, .ov-audit-new { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 130px; }
.ov-audit-old { color: var(--muted); }
.ov-audit-arrow { color: var(--muted); flex: none; }
.ov-audit-actor { display: flex; flex-direction: column; gap: 1px; }
.ov-audit-actor .name, .ov-audit-actor-inline .name { font-weight: 550; }
.ov-audit-actor .for { font-size: 11.5px; }
.ov-audit-ai { display: inline-block; margin-left: 6px; font-family: var(--mono); font-size: 9.5px; font-weight: 700; letter-spacing: .5px; padding: 0 5px; border-radius: 999px; color: var(--warn); border: 1px solid color-mix(in srgb, var(--warn) 55%, var(--line)); background: color-mix(in srgb, var(--warn) 16%, var(--bg-3)); vertical-align: 1px; }
.ov-audit-hash { font-family: var(--mono); font-size: 11px; color: var(--muted); white-space: nowrap; }

/* node-level feed (NodePanel accordion) — timeline, not a table */
.ov-audit-feed { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.ov-audit-item { padding: 10px 0; border-bottom: 1px solid var(--line); }
.ov-audit-item:last-child { border-bottom: 0; }
.ov-audit-item-head { display: flex; align-items: baseline; gap: 8px; font-size: 12.5px; }
.ov-audit-item-head .rule { flex: 1; height: 1px; background: var(--line); align-self: center; }
.ov-audit-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 8px; }
.ov-audit-card { background: var(--bg-2); border: 1px solid var(--line); border-radius: 8px; padding: 7px 9px; min-width: 0; }
.ov-audit-card .cap { font-size: 9.5px; font-weight: 700; letter-spacing: .6px; text-transform: uppercase; color: var(--muted); }
.ov-audit-card .val { font-size: 12.5px; margin-top: 2px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; word-break: break-word; }
.ov-audit-card.prev .val { color: var(--muted); font-style: italic; }
.ov-audit-item-foot { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 12px; }
.ov-audit-item-foot .ov-audit-hash { margin-left: auto; }
.ov-audit-more { display: flex; justify-content: center; margin-top: 12px; }

/* ── one search bar, four modes ────────────────────────────────────────────────────────── */
/* The mode dropdown sits INSIDE the search bar, right of the input, as a small dropdown next
   to it. Borderless so the bar still reads as one control rather than two. */
.ov-modepick { background: none; border: 0; border-left: 1px solid var(--line); color: var(--muted); font-size: 11.5px; padding: 2px 2px 2px 7px; margin-left: 2px; cursor: pointer; outline: none; }
.ov-modepick:hover, .ov-modepick:focus { color: var(--fg); }

/* The anchor, once picked: same chip idiom as the family filter, different colour so "what I am
   traversing FROM" is never mistaken for "what I am filtering BY". */
.ov-anchorchip { display: inline-flex; align-items: center; gap: 5px; max-width: 220px; font-size: 11.5px; color: var(--fg); padding: 2px 3px 2px 8px; border-radius: 999px; border: 1px solid var(--ok); background: color-mix(in srgb, var(--ok) 16%, var(--bg-3)); }
.ov-anchorchip-ico { color: var(--ok); font-size: 11px; }
.ov-anchorchip-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ov-anchorchip-x { background: none; border: 0; color: var(--muted); cursor: pointer; font-size: 14px; line-height: 1; padding: 0 3px; }
.ov-anchorchip-x:hover { color: var(--fg); }

/* The candidate list. Absolutely positioned so it overlays rather than shoving the toolbar around
   while the operator is mid-decision. */
.ov-anchorhint { font-size: 11.5px; color: var(--muted); padding: 0 6px; white-space: nowrap; }
.ov-anchorhint-err { color: var(--danger); }
.ov-searchwrap { position: relative; }
.ov-anchorlist { position: absolute; top: calc(100% + 5px); left: 0; z-index: 40; min-width: 320px; max-width: 460px; max-height: 300px; overflow-y: auto; background: var(--bg-2); border: 1px solid var(--line); border-radius: 9px; box-shadow: 0 10px 28px rgba(0,0,0,.42); padding: 5px; }
.ov-anchorlist-head { font-size: 10.5px; font-weight: 700; letter-spacing: .5px; text-transform: uppercase; color: var(--muted); padding: 5px 8px 7px; }
/* The server could not rank this set and said so — the operator must not read alphabetical order as best-match. */
.ov-anchorlist-unranked { color: var(--warn); font-weight: 700; }
.ov-anchorcand { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; width: 100%; text-align: left; background: none; border: 0; border-radius: 7px; padding: 6px 8px; cursor: pointer; color: var(--fg); }
.ov-anchorcand:hover, .ov-anchorcand:focus { background: var(--bg-3); outline: none; }
.ov-anchorcand-name { font-size: 12.5px; }
.ov-anchorcand-meta { font-size: 11px; color: var(--muted); font-family: var(--mono); }

/* The "why did this match?" cell. */
/* align-items:flex-start, not center: a 3-hop chain WRAPS, and a centred hop count then floats
   opposite the middle link as though it were labelling that one link rather than the whole path. */
.ov-why { display: inline-flex; align-items: flex-start; gap: 5px; font-size: 11px; white-space: nowrap; }
.ov-why-link { max-width: 230px; }
.ov-why-lineage { font-weight: 700; font-family: var(--mono); padding: 1px 7px; border-radius: 999px; border: 1px solid currentColor; }
/* Up and down are OPPOSITE CLAIMS about the estate, so they never share a colour — an ancestor and a
   descendant three hops away must not be able to look like the same result at a glance. */
.ov-why-lineage.up { color: var(--info); }
.ov-why-lineage.down { color: var(--ok); }
.ov-why-hops { font-family: var(--mono); font-weight: 700; color: var(--text-brand); }
.ov-why-chain { display: inline-flex; align-items: center; gap: 3px; flex-wrap: wrap; }
.ov-why-linktype { font-size: 9.5px; font-weight: 700; letter-spacing: .4px; color: var(--muted); background: var(--bg-3); border-radius: 4px; padding: 1px 5px; }
.ov-why-arrow { color: var(--muted); font-size: 10px; }
.ov-why-direct { color: var(--muted); font-style: italic; }

/* A refused mode, rendered as a result rather than as a dismissible error. */
.ov-moderefusal { border: 1px solid var(--line); border-left: 3px solid var(--danger); border-radius: 10px; background: var(--bg-2); padding: 14px 16px; margin: 8px 0; }
.ov-moderefusal.notbuilt { border-left-color: var(--warn); }
.ov-moderefusal-head { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--fg); }
.ov-moderefusal-ico { color: var(--warn); }
.ov-moderefusal-code { font-family: var(--mono); font-size: 10px; letter-spacing: .4px; color: var(--muted); background: var(--bg-3); border-radius: 4px; padding: 2px 6px; margin-left: auto; }
.ov-moderefusal-body { font-size: 12.5px; color: var(--muted); margin-top: 7px; line-height: 1.5; }
.ov-moderefusal-foot { font-size: 11.5px; color: var(--muted); margin-top: 9px; padding-top: 9px; border-top: 1px solid var(--line); font-style: italic; }
`;

export function injectStyles() {
  if (document.getElementById('ov-styles')) return;
  const style = document.createElement('style');
  style.id = 'ov-styles';
  style.textContent = CSS + '\n' + extensionStyles(); // the island's own, then what installed extensions bring
  document.head.appendChild(style);
}

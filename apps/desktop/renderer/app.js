/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus renderer — the ONE surface: a conversational command-line. Everything you type/say goes to
// Neleus; a line starting with `!` runs in a real interactive PTY inline. The Vault is a separate
// view. Talks to main over window.neleus.
import { ensureAuth } from './auth.js'; // gate the app behind a per-user sidecar sign-in
import { execDenied } from '../../../packages/shared/cmd-denylist.mjs'; // shared denylist — the `!` user-command floor
import { mayPersistSlots, classifySessionRead, slotDisposition, mintChatKey } from '../../../packages/shared/slot-gate.mjs'; // the keep-or-destroy decisions, pure
import { replayDisposition, brainBusyVerdict } from '../../../packages/shared/restore-reconcile.mjs'; // the boot-overlay decisions, pure
import { emptyLaneStore, normalizeLaneStore, migratePositionalSlots, lanesInOrder, laneCount, resolveStorageUid } from '../../../packages/shared/slot-store.mjs'; // the keyed lane store's pure ops
import { flattenTranscript } from '../../../packages/shared/transcript.mjs'; // the composer's insert path flattens what it is handed
import { loadShellExtensions, shellExtensions, feature } from './extensions.js'; // installed shell extensions: their pages, menu entries and features (voice among them)
import { CORE_CHAT_MODEL_CATALOGUE } from '../../brain/chat-model-core.mjs'; // the core lane's driving catalogue (pure module, no Node imports); the brain's /api/health states the full one. The server is still the gate: the select is a REQUEST
import { renderBubble, appendBubble, bubbleText } from './chat-markdown.js'; // chat markdown: _raw canonical, sanitized HTML derived, fails closed
import { initDockLayout } from './splitter.js'; // dock placement (above/beside) + the draggable divider
import { createImageViewer } from './image-viewer.js'; // zoom/pan camera over the read-only image preview
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
function setSub(t) { const s = $('#neleus-sub'); if (s) s.textContent = t; } // the status line in the chat bar (index.html)
const el = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };

// Installed extensions add their menu entries, pages and features BEFORE anything below binds to the DOM
// (extensions.js). With nothing installed this does nothing.
await loadShellExtensions();
// Prebuilt vault-island chunks of installed extensions (omnivault/app/chunks.js), loaded before the island's first
// mount. A refused chunk is named on the island's pages; a missing island bundle leaves this a no-op.
await Promise.resolve(window.OmniVault?.loadIslandChunks?.(window.neleus?.islandChunks || [])).catch((e) => console.error('[neleus] island chunks:', e));

// Voice is a feature an installed add-on provides. Without it every call below lands on this no-op object, the
// composer carries no mic and nothing speaks.
const NO_VOICE = { earcon() {}, reflectMic() {}, decoratePane() {}, paneClosing() {}, reflectChatbar() {}, reflectTts() {}, ttsCancelOwn() {}, ttsFeed() {}, ttsFinish() {}, init() {} };
const voice = feature('voice')?.({
  $, el,
  visibleLane: () => visibleLane(), appendTool: (t) => appendTool(t), lastSentence: (t) => lastSentence(t),
  get panes() { return panes; }, get focusedPane() { return focusedPane; },
}) ?? NO_VOICE;

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------
let neleusInit = false;

// The second brain lane, offered only when an installed extension provides one: its preload states the lane's id
// (`capabilities.harnessLane`, the extension's own name for it). The core names no harness lane; without one it
// offers the sovereign lane only. The brain's lane gate (driver-select.mjs) is the real check.
const HARNESS = (() => {
  const l = window.neleus?.capabilities?.harnessLane;
  return typeof l === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(l) && l !== 'neleus' ? l : null;
})();
const isLane = (d) => d === 'neleus' || (!!HARNESS && d === HARNESS);

// Page → second-bar GROUP. A group is a set of pages that share one second bar and one lit
// top-bar entry, so Analytics stays lit while you read the Audit trail, and Principals stays lit on
// either People or Agents. A page absent from this map simply has no second bar; the row disappears.
const PAGE_GROUP = {
  neleus: 'chat',
  domains: 'domains',
  audit: 'insights',
  grants: 'principals', // authority is a fact about a principal
  humans: 'principals', agents: 'principals',
  settings: 'settings',
};
for (const [page, def] of shellExtensions.pages) if (def.group) PAGE_GROUP[page] = def.group; // pages of installed extensions
// Groups whose STATIC set supersedes an island group of the same meaning.
// The Domains island publishes a 'bundle' group (All plus one entry per floor) purely so the top-bar
// Domains ▾ entries can drive it via data-nav="bundle:…"; the menu already renders that choice one
// level up, so painting it here would duplicate it AND change the unscoped chip bar. Skipped.
const SUBNAV_SKIP = { domains: ['bundle'] };
let curPage = null;
const ovHandles = new Map();   // page → the island handle returned by mountOmniVault
const ovNavModel = new Map();  // page → the nav model the island last published
const pendingNav = new Map();  // page → [group, item] requested before the island could answer

// Paint the second bar: the page group's static set, then whatever the island is
// publishing for this page. Either half may be empty; if BOTH are, the row disappears entirely.
function paintSubnav(page, group) {
  const bar = $('#subnav'); if (!bar) return;
  let shown = false;
  $$('.subnav-set', bar).forEach((set) => {
    if (set.id === 'subnav-island') return; // painted below
    const on = set.dataset.set === group;
    set.hidden = !on;
    if (on) shown = true;
  });
  shown = paintIslandSubnav(page, group) || shown;
  reflectSubItems(page);
  bar.hidden = !shown;
  // The row's content just changed — re-derive the chevrons. This runs AFTER `bar.hidden` is set on
  // purpose: a bar that is about to disappear measures 0x0 and so takes its chevrons down with it.
  // And the pair can never be what keeps an empty bar alive — `shown` is computed from the SETS
  // alone, above, and nothing here can add to it.
  // A new PAGE gets the row back at its left edge. A repaint of the SAME page must NOT: the island
  // republishes on every chip click and every drill step, and yanking the run back to 0 under the
  // user's hand would be the bar moving itself for no reason the user asked for.
  if (page !== subnavScrolledPage) { subnavScrolledPage = page; if (subnavScroll) subnavScroll.scrollLeft = 0; }
  reflectSubnavScrollers();
}

// Render the island's published nav model into the bar. Everything here is created with
// createElement + textContent — the labels come from vault data (domain names), so this must never
// be an innerHTML path.
//
// ── the pinned left rail ─────────────────────────────────────────────────────
// An ANCHOR — the item that takes you back out of wherever the row has led you — is the one entry
// you must not be able to lose by using the row: without the rail, the Domains chip bar's All chip
// and the drilled bar's ‹ Back would both scroll away.
// Two anchors qualify, by two different routes, deliberately:
//   • `model.back` — pinned BY CONSTRUCTION. "Back" is the definition of an anchor; a model that
//     publishes one is publishing an anchor, and asking it to also say `pin` would be asking it to
//     repeat itself.
//   • any group item carrying `pin: true` — DomainsView.jsx puts it on `__all`. A flag, not a rule
//     the shell infers from the id or from the position, because "the first item of the group named
//     domains" is the shell knowing what a domain is, and it isn't supposed to.
// MOVED, NOT COPIED. `seen` below skips the pinned item when the run is filled, so the model's one
// item becomes the DOM's one button — it keeps its own `active` class, its own badge and its own
// handler, and simply lives at a fixed address. The alternative (a separate always-there "All"
// control beside the published one) would give one destination two controls, either of which could
// light; that is the defect class this estate deletes, so it is not what this does.
// Both hosts are wiped and rebuilt on every publish, which is exactly why the CHEVRONS live outside
// both (see their block below): they are chrome and must survive a repaint; these are content.
function paintIslandSubnav(page, group) {
  const host = $('#subnav-island'); if (!host) return false;
  const rail = $('#subnav-pinned');
  const model = ovNavModel.get(page);
  const skip = SUBNAV_SKIP[group] || [];
  host.textContent = '';
  if (rail) { rail.textContent = ''; rail.hidden = true; }
  if (!model) { host.hidden = true; return false; }

  const mk = (cls, label, title) => {
    const b = el('button', cls, label);
    if (title) b.title = title;
    return b;
  };
  // Where an anchor goes when there is no rail in this document (the hosted build renders no second
  // bar of its own): back into the run, i.e. precisely the old behaviour. A missing rail costs the
  // pinning, never the control.
  const anchorHost = rail || host;
  let pinned = false;
  if (model.back) {
    const b = mk('sub-item sub-back', model.back.label || '‹ Back', model.back.title);
    b.addEventListener('click', () => ovHandles.get(page)?.navTo('__back'));
    anchorHost.append(b);
    pinned = !!rail;
  }
  if (model.title) host.append(el('span', 'subnav-title', model.title));

  // `painted` seeds from the TITLE alone now: it gates the leading separator, and back — the other
  // thing that used to seed it — is no longer in the run to be separated from.
  let painted = !!model.title;
  const seen = new Set(); // items already drawn into the rail, skipped when the run is filled
  for (const g of model.groups || []) {
    if (skip.includes(g.id) || !g.items?.length) continue;
    for (const it of g.items) {
      if (!rail || !it.pin) continue;
      const b = mk(`sub-item${it.active ? ' active' : ''}`, it.label, it.title);
      if (it.badge != null) b.append(el('span', 'sub-badge', String(it.badge)));
      b.addEventListener('click', () => ovHandles.get(page)?.navTo(g.id, it.id));
      rail.append(b);
      seen.add(`${g.id}:${it.id}`);
      pinned = true;
    }
  }
  for (const g of model.groups || []) {
    if (skip.includes(g.id) || !g.items?.length) continue;
    const rest = g.items.filter((it) => !seen.has(`${g.id}:${it.id}`));
    if (!rest.length) continue; // a group whose every item pinned leaves no rule behind in the run
    if (painted) host.append(el('div', 'subnav-sep'));
    for (const it of rest) {
      const b = mk(`sub-item${it.active ? ' active' : ''}`, it.label, it.title);
      if (it.badge != null) b.append(el('span', 'sub-badge', String(it.badge)));
      b.addEventListener('click', () => ovHandles.get(page)?.navTo(g.id, it.id));
      host.append(b);
    }
    painted = true;
  }
  if (rail) rail.hidden = !pinned;
  host.hidden = !painted;
  // The BAR stays up for a rail-only publish: an anchor is content, so a row holding nothing else is
  // still a row with something in it.
  return painted || pinned;
}

// ── the second bar's two chevrons ────────────────────────────────────────────
// Two buttons, `<` and `>`, at the top right of the second bar, so you can scroll through the
// domains that are otherwise invisible.
//
// They scroll #subnav-scroll — the box that wraps ALL the sets, not just the island host — because
// overflow is a fact about the ROW, not about who filled it: an extension's set runs out of bar at
// a narrow window exactly as the domain chips do. See the markup comments in index.html for why the
// scroll box exists at all (the chevrons need an edge that does not scroll) and why the buttons live
// outside #subnav-island (paintIslandSubnav wipes and rebuilds that host, so a button in there would
// be destroyed on every publish; the price of living outside is this function).
//
// The three things that can change the answer, all wired below:
//   1. the CONTENT changed  → paintSubnav calls us (page switch, island publish, set show/hide)
//   2. the POSITION changed → the box's own scroll event, including keyboard focus scrolling and
//      trackpad/shift-wheel, which move the row without either button being touched
//   3. the SIZE changed     → a ResizeObserver on the box (window resize, chat dock, zoom) AND on
//      each set (content that reflows without the box changing width — a late webfont swap widening
//      every chip is the case a resize listener alone would miss, and it would leave a right chevron
//      absent while the tail really was unreachable).
const subnavScroll = $('#subnav-scroll');
const subnavScrollers = $('#subnav-scrollers');
const subnavLeft = $('#subnav-scroll-left');
const subnavRight = $('#subnav-scroll-right');
let subnavScrolledPage = null; // which page the run is currently scrolled for (see paintSubnav)

function reflectSubnavScrollers() {
  if (!subnavScroll || !subnavScrollers || !subnavLeft || !subnavRight) return;
  // The pair takes width out of the row, so "does this row overflow?" has to be asked about the row
  // WITHOUT it. Skip that and the state is bistable: the same chip set that fits when the buttons
  // are absent overflows once they are present, so whether you see them depends on which side you
  // arrived from — and in that band the right chevron's only job is to scroll past the buttons
  // themselves, which is a control doing nothing worth doing. `offsetWidth` covers the pair's
  // border and padding; #subnav carries no flex `gap`, deliberately, so there is no third width.
  const reserve = subnavScrollers.hidden ? 0 : subnavScrollers.offsetWidth;
  // 1px of slack: the run's width is fractional (rem padding, sub-pixel glyph advances) and a
  // half-pixel of "overflow" is not content anyone is missing.
  const overflows = subnavScroll.scrollWidth > subnavScroll.clientWidth + reserve + 1;
  subnavScrollers.hidden = !overflows;
  if (!overflows) return; // absent, not dim — nothing is off-screen, so there is nothing to press
  const max = subnavScroll.scrollWidth - subnavScroll.clientWidth;
  const x = subnavScroll.scrollLeft;
  setScroller(subnavLeft, x > 1, 'Scroll the bar left', 'Already at the start of the row');
  setScroller(subnavRight, x < max - 1, 'Scroll the bar right', 'Already at the end of the row');
}

// aria-disabled, never the `disabled` attribute — the same rule .auth-submit already follows: `disabled`
// drops focus to <body> the instant a control you are USING goes inactive, and clicking ▸ until the
// row ends is exactly that. The title carries the REASON, so a dimmed button can always say why it
// will not fire; the aria-label stays constant so the accessible name never shifts underfoot.
function setScroller(btn, live, why, whyNot) {
  btn.setAttribute('aria-disabled', live ? 'false' : 'true');
  btn.title = live ? why : whyNot;
}

if (subnavScroll && subnavScrollers && subnavLeft && subnavRight) {
  // ── how far one press goes ──────────────────
  // Not a screenful, i.e. not a PAGE: this is a bar of chips you nudge along, not a document you
  // page through, and a near-screenful press means every landing is a run of labels with no
  // relation to the last one — you navigate by re-reading rather than by moving.
  //
  // Two decisions, and they are separate:
  //
  // 1. THE BUDGET — how far a press is *worth*. A quarter of the visible run, floored at 120px.
  //    Measured on the 18-domain bar: at a 1400px window that is 308px, and a press moved ~295px =
  //    just under four chips; at a 480px window the floor takes over and a press moved 144px = two
  //    chips. "A few chips" at both ends, without a magic pixel count that means different things at
  //    different widths. The floor is what keeps a very narrow bar moving at all. (For scale, a
  //    four-fifths step would be 986px at that same 1400px window.)
  //
  // 2. THE LANDING — where it actually stops. NOT the budget: a fixed distance lands mid-chip, so
  //    the leading edge is permanently a sliver of a label you cannot read and cannot safely click.
  //    So the budget picks a target and we snap to the NEAREST chip edge to it. Every press
  //    therefore moves a whole number of chips and the row always starts flush against the rail.
  //    Nearest, not "the last edge at or before the target": snapping only backwards makes the
  //    budget a ceiling that is systematically undershot, and on a narrow bar where one chip is half
  //    the budget it degenerates to one chip per press (measured: 60px moved against a 120px budget
  //    at a 313px bar; nearest gives 137). Nearest keeps the error under half a chip in either
  //    direction, which is the honest reading of "a press is worth about a quarter of the run".
  //    Rejected alternatives: a fixed px step (same sliver, and a different number of chips per
  //    press depending on which chips), and "advance exactly one chip" (correct landings, but a
  //    twenty-domain bar becomes twenty presses — the budget exists to buy several at once).
  //
  // Two guarantees the arithmetic below has to keep:
  //   • a live press ALWAYS moves — the candidate set is edges strictly ahead of (or behind) where
  //     we are, so even a chip wider than the whole budget is taken rather than refused. A button
  //     that says it is live and then does not move is worse than one that overshoots.
  //   • the ends are hard — clamped to [0, max], so the last press lands flush at the row's end
  //     rather than at a chip edge that is past it.
  //
  // Everything is read at CLICK time, never cached: paintIslandSubnav wipes and rebuilds these
  // nodes on every publish, so a cached edge list would be a list of nodes that no longer exist.
  const stepBudget = () => Math.max(120, Math.round(subnavScroll.clientWidth * 0.25));
  // The landing edges, in the box's own scroll coordinates. `.subnav-sep` rules are excluded on
  // purpose — a separator is a mark between chips, not a place to park the row against.
  // MINUS scrollLeft, not plus: a child's rect.left is already the SCROLLED position, so the box's
  // own rect.left has to be walked back by however far the row has moved to recover the content
  // coordinate. (Getting that sign wrong is invisible at scrollLeft 0 and doubles the error at every
  // other position.)
  const chipEdges = () => {
    const base = subnavScroll.getBoundingClientRect().left - subnavScroll.scrollLeft;
    return $$('.subnav-set:not([hidden]) .sub-item, .subnav-set:not([hidden]) .subnav-title', subnavScroll)
      .map((n) => Math.round(n.getBoundingClientRect().left - base))
      .sort((a, b) => a - b);
  };
  const nudge = (btn, dir) => {
    if (btn.getAttribute('aria-disabled') === 'true') return; // the guard aria-disabled needs to be true
    const max = subnavScroll.scrollWidth - subnavScroll.clientWidth;
    const x = subnavScroll.scrollLeft;
    const want = x + dir * stepBudget();
    // 1px of slack so an edge we are already parked on does not count as one we could move to.
    const candidates = chipEdges().filter((e) => (dir > 0 ? e > x + 1 : e < x - 1));
    // No candidate means the row has no chip edge left in that direction: run to the end instead,
    // which is still a real move (the tail of the last chip, or the head of the first).
    const target = candidates.length
      ? candidates.reduce((best, e) => (Math.abs(e - want) < Math.abs(best - want) ? e : best))
      : (dir > 0 ? max : 0);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; // read live, not at boot
    subnavScroll.scrollTo({ left: Math.max(0, Math.min(max, target)), behavior: reduce ? 'auto' : 'smooth' });
  };
  subnavLeft.addEventListener('click', () => nudge(subnavLeft, -1));
  subnavRight.addEventListener('click', () => nudge(subnavRight, 1));
  subnavScroll.addEventListener('scroll', reflectSubnavScrollers, { passive: true });
  const ro = new ResizeObserver(reflectSubnavScrollers);
  ro.observe(subnavScroll);
  $$('.subnav-set', subnavScroll).forEach((set) => ro.observe(set)); // static nodes; never rebuilt
  reflectSubnavScrollers();
}

// The third sub-item kind. `data-page` navigates, `data-nav` drives the island, and
// `data-view` switches a view WITHIN a vanilla page by calling the setView() that page's module
// registered on first load. A page that never registers one simply has no view switching — the
// buttons stay inert-proof because they are only rendered for pages that do.
const pageViews = new Map();   // page → { setView(name) }, registered by the page module
const pageCurView = new Map(); // page → the view name currently shown

// ── the chat page has ONE view ───────────────────────────────────────────────
// The file tree lives inside the lane register (one left panel, lanes or files), so the chat page
// has no view switcher: no `data-view` on #page-neleus, no 'neleus' entry in pageCurView, no
// `neleus.chatView.<uid>` store. (A stale `neleus.chatView.<uid>` key is simply never read; it is
// not worth a migration to delete a string nothing looks at.)
// `pageViews` / `pageCurView` / `setPageView` serve `settings` and any extension page; the chat page does
// not participate.
//
// The dock's placement (above / beside-left / beside-right) + the draggable divider. With one view
// there is one arrangement, so `currentView` answers the constant 'chat'. (Anything stored under
// other view keys such as 'explorer'/'multi' is left in place and ignored — the dock falls back to
// its CSS defaults once, and the next drag writes the 'chat' key.)
// The stage + splitter are static DOM; all track math lives in styles.css. Prefs are uid-scoped
// the key closure reads the LIVE storageUid, canPersist reads storeWritable, and
// splitter.js defers the first read to the first apply() — always after resolveUidOnce.
const dockLayout = initDockLayout({
  stage: document.getElementById('chat-stage'),
  splitter: document.getElementById('dock-splitter'),
  dock: document.getElementById('editor-dock'),
  currentView: () => 'chat',
  storageKey: () => 'neleus.dockLayout.' + storageUid,
  canPersist: () => storeWritable, // a degraded-auth boot applies the layout but never writes it
});

function setPageView(page, view) {
  const mod = pageViews.get(page);
  if (!mod?.setView) return; // module not loaded yet — showPage's loader applies the default instead
  pageCurView.set(page, view);
  mod.setView(view);
  reflectSubItems(page);
}

// Static sub-items light by page, and — when they also carry a `data-nav` — only when the island
// confirms that item is the active one. Without the second half, Agents and Grants (both the agents
// page) would light together and the bar would lie about where you are.
function reflectSubItems(page) {
  const model = ovNavModel.get(page);
  const active = new Set();
  for (const g of model?.groups || []) for (const it of g.items || []) if (it.active) active.add(`${g.id}:${it.id}`);
  const view = pageCurView.get(page);
  $$('.sub-item[data-page]').forEach((b) => {
    const onPage = b.dataset.page === page;
    const navOk = !b.dataset.nav || active.has(b.dataset.nav);
    const viewOk = !b.dataset.view || b.dataset.view === view;
    b.classList.toggle('active', onPage && navOk && viewOk);
  });
}

// A navTo requested before the island had mounted cannot land — the bus has no handler yet. Hold it
// and replay it on the island's next publish, once we can see the group really exists.
function applyPendingNav(page) {
  const want = pendingNav.get(page); if (!want) return;
  const model = ovNavModel.get(page); if (!model) return; // not mounted yet — wait for onNavChange
  const [gid, iid] = want;
  const g = (model.groups || []).find((x) => x.id === gid);
  const it = g?.items?.find((x) => x.id === iid);
  if (!it) return;              // the group has not appeared yet; keep waiting
  pendingNav.delete(page);
  if (!it.active) ovHandles.get(page)?.navTo(gid, iid);
}

function showPage(page) {
  if (!document.getElementById(`page-${page}`)) return; // a page that is not installed (or was removed) is not a destination
  const group = PAGE_GROUP[page] || null;
  // Top-bar lighting: every page has a `.nav-item[data-page]` entry — a bar-level
  // header (Chat, 👤) or a row inside a menu or a nested submenu — so items light by PAGE, and a
  // `data-view` entry lights only when its view is the one showing (mirrors reflectSubItems, so
  // ≡ ▸ Settings ▸ Organisation cannot claim to be lit while another Settings view is open). The 👤 icon carries
  // no `data-view` — `account` is a PAGE, so it lights as itself, and the ≡
  // menu correctly stops lighting when you are on it. A menu HEADER lights via the `:has(.nav-item.active)`
  // CSS rule; a bar-level nav-item lights as itself. Both rules live together in
  // styles.css. `group` stays: it picks the second-bar set below.
  //
  // Chat is a bar-level `.nav-item[data-page="neleus"]` with NO `data-view`, so it lights
  // unconditionally the moment you are on the chat page — by whatever route you arrived. (A chat
  // entry carrying a `data-view` would need pageCurView seeded first, so a deep link that never
  // seeded it would light nothing and leave the bar asserting you are nowhere.)
  $$('.nav-item').forEach((b) => {
    const viewOk = !b.dataset.view || b.dataset.view === pageCurView.get(page);
    b.classList.toggle('active', b.dataset.page === page && viewOk);
  });
  curPage = page;
  $$('.page').forEach((p) => p.classList.toggle('active', p.id === `page-${page}`));
  if (page === 'neleus' && !neleusInit) initNeleus();
  if (page === 'settings') loadSettings();
  if (page === 'account') loadAccount();          // the person is a page of its own, not a Settings view
  shellExtensions.pages.get(page)?.onShow?.(shellContext()); // a page an installed extension brought
  if (page in OV_PAGES) mountOmnivault(page);
  paintSubnav(page, group); // static set + whatever the island is currently publishing
  // (The file tree lives inside #register, which lives inside #page-neleus, so leaving the chat page
  // hides it structurally. Nothing to force.)
  // Landing on the chat page: repaint the register and re-apply the dock arrangement.
  if (page === 'neleus') { renderRegister(); dockLayout.apply(); }
  reflectChatbar();
}
// Top-bar entries route exactly like second-bar entries: `data-page` navigates, `data-nav` drives
// the island's sub-nav (Principals ▾ → Agents lands on the Roster), and `data-view` switches a view
// WITHIN a vanilla page (≡ ▸ Settings ▸ API keys = settings + apikeys, one click). The 👤 icon is a
// plain `data-page="account"` — a page of its own, not a settings view.
// A nested submenu row is an ordinary `.nav-item` too — nesting is presentation, not routing.
$$('.nav-item').forEach((b) => b.addEventListener('click', () => {
  const target = b.dataset.nav;
  if (target) pendingNav.set(b.dataset.page, target.split(':'));
  if (b.dataset.view) pageCurView.set(b.dataset.page, b.dataset.view); // read by the loader on first visit
  showPage(b.dataset.page);
  if (target) applyPendingNav(b.dataset.page); // if the island is already mounted this lands now; else on its next publish
  if (b.dataset.view) setPageView(b.dataset.page, b.dataset.view);
}));
// Second-bar entries that are themselves pages (People / Agents / Grants / Overview / Command graph /
// Audit trail) route through the same function — the second bar is navigation, not a separate router.
// `data-nav="group:item"` additionally drives the island's sub-nav, so one click can do both hops:
// Grants = "go to the Agents page AND switch it to Grant admin".
$$('.sub-item[data-page]').forEach((b) => b.addEventListener('click', () => {
  const target = b.dataset.nav;
  if (target) pendingNav.set(b.dataset.page, target.split(':'));
  if (b.dataset.view) pageCurView.set(b.dataset.page, b.dataset.view); // read by the loader on first visit
  showPage(b.dataset.page);
  applyPendingNav(b.dataset.page); // if the island is already mounted this lands now; else on its next publish
  if (b.dataset.view) setPageView(b.dataset.page, b.dataset.view);
}));

// ── OmniVault island ────────────────────────────────────────────────────────
// The React island (window.OmniVault, built by `npm run build:omnivault`) is mounted lazily the
// first time its page is shown. It talks to the sidecar (:3001) through the same authed channel the
// rest of the desktop uses — window.neleus.sidecar.request — so the island never fetches directly
// (the renderer CSP forbids cross-origin fetch anyway). Data envelopes vary per endpoint; the
// island's api.js unwraps them.
// ONE island, many pages: each entry maps a #topnav page to the locked `view` the island renders
// there. Mounted lazily per page. There is no separate Vault page: its Overview renders as the
// Analytics page ('analytics' view).
const OV_PAGES = { humans: 'humans', agents: 'agents', domains: 'domains', grants: 'grants', audit: 'audit', more: 'more' };
for (const [page, def] of shellExtensions.pages) if (def.island) OV_PAGES[page] = def.island; // island views of installed extensions
// The top bar is a text bar, so there is no .ico node to fill with icons.
const ovMounted = new Set(); // page names already mounted
const omnivaultApi = {
  async request(method, path, body) {
    const r = await window.neleus.sidecar.request(method, path, body);
    if (!r || r.status === 0) throw new Error(r?.error || 'sidecar unreachable');
    if (r.status === 401) throw new Error('session expired: sign in again');
    if (r.status >= 400) {
      // Carry the refusal's OWN vocabulary, additively. The message is the same for every caller; a
      // caller who wants to render a refusal honestly can also reach its `code` and its explanation
      // instead of re-deriving them from prose. The search contract
      // refuses with codes (MODE_NOT_IMPLEMENTED, MODE_WRONG_SURFACE, UNKNOWN_SEARCH_MODE) precisely so
      // a surface can say WHY rather than "something went wrong".
      const err = new Error((r.json && (r.json.error || r.json.message)) || `HTTP ${r.status}`);
      err.status = r.status;
      if (r.json?.code) err.code = r.json.code;
      if (r.json?.message) err.detail = r.json.message;
      if (r.json?.route) err.route = r.json.route;
      // A status gate refuses with its own code and the checks that failed; carried, never re-derived.
      if (r.json?.failing) err.failing = r.json.failing;
      if (r.json?.pips) err.pips = r.json.pips;
      throw err;
    }
    return r.json;
  },
  // Export a frozen snapshot to a stamped PDF (main does the binary work + printToPDF);
  // returns the created derived-render attachment, or throws on failure.
  async exportSnapshotPdf(nodeId, attachmentId) {
    const r = await window.neleus.sidecar.exportSnapshotPdf(nodeId, attachmentId);
    if (!r || r.ok === false) throw new Error((r && r.error) || 'PDF export failed');
    return r.attachment;
  },
  // The evidence lane (pick + upload to the governed attachment route; verify-on-read download). Presence-checked
  // by the caller: a mount without them says WHY evidence cannot be attached rather than showing a dead button.
  evidenceUpload(nodeId, description) { return window.neleus.evidence.pickAndUpload(nodeId, description); },
  evidenceDownload(nodeId, attachmentId, fileName) { return window.neleus.evidence.download(nodeId, attachmentId, fileName); },
};
Object.assign(omnivaultApi, shellExtensions.vaultApi); // methods installed extensions add for their island views
function mountOmnivault(page) {
  const host = document.getElementById(`page-${page}`);
  if (!host || ovMounted.has(page)) return;
  if (!window.OmniVault?.mountOmniVault) {
    host.innerHTML = '<div style="padding:2rem;color:var(--muted)">The vault view is missing its bundle: run <code>npm run build:omnivault</code>.</div>';
    return;
  }
  // The nav bridge. The island publishes its sub-navigation as plain JSON; the shell
  // renders it into the global second bar and routes clicks back through the returned handle. The
  // island's own in-page controls keep working either way — this is additive.
  const handle = window.OmniVault.mountOmniVault(host, {
    api: omnivaultApi,
    onNavigate: showPage,
    view: OV_PAGES[page],
    onNavChange: (model) => {
      ovNavModel.set(page, model);
      applyPendingNav(page);                                    // a click that arrived before the mount
      if (curPage === page) paintSubnav(page, PAGE_GROUP[page]); // repaint only the bar on screen
    },
  });
  ovHandles.set(page, handle);
  ovMounted.add(page);
}

// (#chats, the ONE pane host, stays in #chat-stage where the markup declares it: moving a subtree
// resets scrollTop on every overflow container. The AudioContext is created and resumed by earcon()
// itself. Agent↔floor assignment lives on Principals → Agents.)

// System failure notice — transient, page-independent. It stays OUT of the lane on purpose: a lane
// that failed its start preflight is a fact about the app, not about any conversation,
// and dropping it into a transcript would put a line in the saved record of a chat that had nothing
// to do with it. It hangs off #main rather than off a page, so it is visible from wherever you
// are. That is also why the earcon is unconditional: the notice can never be on a page you are not
// looking at, but a failure still has to be audible when the window itself is not the thing you
// are looking at.
let systemToastTimer = null;
function systemNotice(text) {
  const box = $('#system-toast');
  if (box) {
    box.textContent = text; box.hidden = false;
    clearTimeout(systemToastTimer);
    systemToastTimer = setTimeout(() => { box.hidden = true; }, 6000);
  }
  voice.earcon('error');
}


// ---------------------------------------------------------------------------
// Interactive terminals — the `!` fast-path. A line starting with `!` runs in a REAL interactive PTY
// rendered inline in the conversation: full stdin (vim, dev servers, REPLs, (y/n) prompts, Ctrl-C). Each
// `!` opens a fresh shell that runs the command and stays live — you can keep typing into the block, or
// Stop it. Destructive commands are blocked by the shared denylist floor (execDenied) before spawning.
// ---------------------------------------------------------------------------
// The terminal draws on a canvas and cannot read a CSS variable, so its colours are read from the
// tokens when a terminal is made. A hex written here would be a second palette.
const tokenValue = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const termTheme = () => ({
  background: tokenValue('--bg'), foreground: tokenValue('--fg'), cursor: tokenValue('--accent'),
  cursorAccent: tokenValue('--accent-contrast'), selectionBackground: tokenValue('--surface-selected'),
});
const terms = new Map(); // id → { term, fit, block, status, pending, sent, onExit }
let termSeq = 0;

function setupTerminals() {
  // One global data/exit stream from the PTY host, routed to the inline block by id.
  window.neleus.term.onData(({ id, data }) => {
    const rec = terms.get(id);
    if (!rec) return;
    rec.term?.write(data);
    // Fire the queued command once the shell has produced its first output (its prompt is ready).
    if (rec.pending != null && !rec.sent) { rec.sent = true; window.neleus.term.input(id, rec.pending + '\r'); }
    if (rec.logEl && logAtBottom(rec.logEl)) rec.logEl.scrollTop = rec.logEl.scrollHeight;
  });
  window.neleus.term.onExit(({ id, code }) => terms.get(id)?.onExit?.(code));
  window.addEventListener('resize', () => { for (const r of terms.values()) { try { r.fit?.fit(); } catch {} } });
}

// `!` runs inline in the pane it was typed into (the pane carries the chat-log to render into).
function runBang(cmd, pane) {
  cmd = String(cmd || '').trim();
  if (!cmd) return;
  const log = pane.logEl;
  if (execDenied(cmd)) { pane.appendTool(`✗ blocked: "${cmd}" matches a destructive pattern (denylisted) and was not run. Run it in your own terminal if you really need it.`); return; }

  const id = `u${++termSeq}`;
  const wrap = el('div', 'msg neleus');
  const block = el('div', 'exec-block running term-interactive'); block.dataset.id = id;
  const head = el('div', 'exec-head');
  const cmdEl = el('div', 'exec-cmd');
  cmdEl.append(el('span', 'exec-caret', '▾'));
  cmdEl.append(el('span', 'exec-dollar', '!'));
  cmdEl.append(el('span', 'exec-text', cmd));
  const status = el('span', 'exec-status', 'running…');
  const stop = el('button', 'exec-stop', 'Stop');
  stop.addEventListener('click', (e) => { e.stopPropagation(); window.neleus.term.kill(id); status.textContent = 'stopping…'; });
  head.append(cmdEl, status, stop);
  const body = el('div', 'exec-body');
  const stick = logAtBottom(log);
  block.append(head, body); wrap.append(block); log.append(wrap); if (stick) log.scrollTop = log.scrollHeight;

  let term = null, fit = null;
  if (window.Terminal) {
    term = new window.Terminal({ theme: termTheme(), fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace", fontSize: 12, cursorBlink: true, scrollback: 6000 });
    fit = new window.FitAddon.FitAddon(); term.loadAddon(fit); term.open(body);
    term.onData((d) => window.neleus.term.input(id, d)); // your keystrokes → the live shell
    requestAnimationFrame(() => { try { fit.fit(); } catch {} window.neleus.term.start(id, { cols: term.cols, rows: term.rows }); });
    term.focus();
  } else { body.textContent = '(terminal renderer unavailable)'; }

  // collapse/expand on header click (ignore clicks on the Stop button)
  head.addEventListener('click', () => { block.classList.toggle('collapsed'); if (!block.classList.contains('collapsed')) requestAnimationFrame(() => { try { fit?.fit(); } catch {} }); });

  terms.set(id, {
    term, fit, block, status, pending: cmd, sent: false, logEl: log,
    // collapse on exit so a finished block stops trapping the scroll wheel (you can re-expand by clicking).
    onExit: (code) => {
      block.classList.remove('running'); block.classList.add(code === 0 ? 'ok' : 'err'); status.textContent = `exit ${code}`; stop.remove(); block.classList.add('collapsed');
      // Freeze the scrollback to static text and DISPOSE the xterm. A finished shell left live would
      // keep a full terminal instance (6000-line buffer + renderer) alive forever, and the global resize
      // handler would re-fit every dead one on every window resize. Freeze → dispose → drop from the map.
      freezeTerm(id);
    },
  });
}

// Serialize a finished terminal's visible buffer into a static <pre>, dispose the live xterm
// (releasing its renderer + scrollback), and remove it from `terms` so the resize handler stops touching it.
function freezeTerm(id) {
  const rec = terms.get(id); if (!rec) return;
  try {
    if (rec.term) {
      const buf = rec.term.buffer?.active;
      const lines = [];
      if (buf) for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '');
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      const body = rec.block?.querySelector('.exec-body');
      if (body) { const pre = el('pre', 'exec-frozen'); pre.textContent = lines.join('\n'); body.innerHTML = ''; body.append(pre); }
    }
  } catch { /* best-effort freeze; dispose regardless */ }
  try { rec.term?.dispose(); } catch {}
  terms.delete(id);
}

// ---------------------------------------------------------------------------
// Folder tree + editor
// ---------------------------------------------------------------------------
let openPath = null;
// LAZY lookups, not handles captured once at script load: the dock DOM can be restructured (the
// stage wrapper, the register around it), and a handle captured before a restructure would let
// open/save silently act on a detached node. Resolve at use, every time.
const editorEl = () => document.getElementById('editor');
const saveBtnEl = () => document.getElementById('save-btn');

async function buildTree(rel, container) {
  let entries;
  try { entries = await window.neleus.fs.list(rel); }
  catch (e) {
    // The file view is for administrators (main refuses everyone else): say so where the tree would be, and let the
    // next reveal ask again, as after signing in as an administrator.
    if (rel === '.' && /available to administrators/.test(String(e?.message))) {
      treeLoaded = false;
      container.replaceChildren(el('div', 'muted', 'The file view is available to administrators.'));
    }
    return;
  }
  container.innerHTML = '';
  for (const ent of entries) {
    const childRel = rel === '.' ? ent.name : `${rel}/${ent.name}`;
    const row = el('div', `row ${ent.dir ? 'dir' : 'file'}`);
    row.append(el('span', 'twist', ent.dir ? '▸' : ''));
    row.append(el('span', 'label', ent.name));
    container.append(row);
    if (ent.dir) {
      const kids = el('div', 'children'); kids.style.display = 'none'; container.append(kids);
      let loaded = false;
      row.addEventListener('click', async () => {
        const open = kids.style.display === 'none';
        kids.style.display = open ? 'block' : 'none';
        row.querySelector('.twist').textContent = open ? '▾' : '▸';
        if (open && !loaded) { loaded = true; await buildTree(childRel, kids); }
      });
    } else {
      row.addEventListener('click', () => openFile(childRel, row));
    }
  }
}

// Binary files must NEVER be opened in the utf8 text editor: fs.read/fs.write are utf8, so loading a
// binary shows garbage and SAVING it (Ctrl+S / Save) rewrites it as UTF-8 and corrupts every byte
// Guard the file-tree open + save; main also refuses binary writes.
// .svg is text (XML) → editable; every other listed type is binary and must not go through the utf8 editor.
const BINARY_EXT = new Set(['png','jpg','jpeg','webp','gif','bmp','ico','mp4','webm','mov','mkv','avi','m4v','mp3','wav','flac','ogg','m4a','aac','pdf','zip','gz','tgz','tar','7z','rar','exe','dll','bin','wasm','ttf','otf','woff','woff2','onnx','node','psd','heic']);
const IMAGE_EXT = new Set(['png','jpg','jpeg','webp','gif','bmp','ico']); // binaries we can PREVIEW (not edit)
const extOf = (p) => (String(p).split('.').pop() || '').toLowerCase();
// The editor-pane hosts either the textarea (text) or the read-only image viewport — both STATIC
// DOM. The zoom/pan camera (image-viewer.js) attaches once, on first image
// open; it resets to fit on every img load, so file switches never carry a transform over.
const imageViewportEl = () => document.getElementById('image-viewport');
const editorImageEl = () => document.getElementById('editor-image');
let imageViewer = null;
function ensureImageViewer() { if (!imageViewer) imageViewer = createImageViewer(imageViewportEl(), editorImageEl()); return imageViewer; }

// #open-path carries either the open file's path or a MESSAGE about it (refusal, preview failure,
// binary notice, open error). In a beside dock the element is narrow and ellipsizes, so EVERY write
// mirrors into `title` — a message truncated to invisibility is a message the operator never got.
// One writer for the whole class, so a future message cannot forget the fallback.
function setOpenPath(text) {
  const n = $('#open-path');
  n.textContent = text; n.title = text;
  n.classList.remove('muted');
}

async function openFile(rel, row) {
  $('#editor-dock').hidden = false; // dock the editor onto the chat stage (above or beside, per view)
  $('#open-path').removeAttribute('title'); // no message may outlive its file across the awaits below
  $$('.tree .row.file').forEach((r) => r.classList.remove('open'));
  row?.classList.add('open');
  const ext = extOf(rel);
  const editor = editorEl(), saveBtn = saveBtnEl();
  const viewport = imageViewportEl(), preview = editorImageEl();
  if (BINARY_EXT.has(ext)) {
    // NEVER read binary into the utf8 editor — clear the buffer + disable save so nothing can overwrite it.
    openPath = null; editor.value = ''; saveBtn.disabled = true;
    if (IMAGE_EXT.has(ext)) {
      // Show a READ-ONLY preview (bytes → data URL, never into the editor) in the zoom/pan viewport.
      ensureImageViewer();
      editor.hidden = true; viewport.hidden = false; preview.removeAttribute('src');
      setOpenPath(rel);
      preview.onload = () => setOpenPath(`${rel}  (${preview.naturalWidth}×${preview.naturalHeight}, read-only)`);
      preview.onerror = () => { viewport.hidden = true; editor.hidden = false; setOpenPath(`${rel}: cannot preview (file may be corrupt)`); };
      try {
        const u = await window.neleus.fs.readImage(rel);
        if (u && u.error === 'too-large') {
          // Stat-before-read cap refusal — a friendly card, no retry (the file won't shrink).
          const mb = (n) => `${(n / 1048576).toFixed(1).replace(/\.0$/, '')} MB`;
          viewport.hidden = true; editor.hidden = false;
          setOpenPath(`${rel} is too large to preview: ${mb(u.size)} (cap ${mb(u.cap)}); open externally`);
          return;
        }
        if (!u) throw new Error('no data');
        preview.src = u; // the viewer's img load listener resets the camera to fit
      }
      catch (e) { viewport.hidden = true; editor.hidden = false; setOpenPath(`${rel}: cannot preview (${e.message})`); }
    } else {
      viewport.hidden = true; editor.hidden = false;
      setOpenPath(`${rel}: binary file (not editable here; open externally to avoid corrupting it)`);
    }
    return;
  }
  // text file — normal edit path
  viewport.hidden = true; editor.hidden = false;
  try {
    const { data } = await window.neleus.fs.read(rel);
    editor.value = data; openPath = rel;
    setOpenPath(rel);
    saveBtn.disabled = false;
  } catch (e) { setOpenPath(`cannot open ${rel}: ${e.message}`); }
}

async function saveFile() {
  if (!openPath) return;
  const saveBtn = saveBtnEl();
  if (BINARY_EXT.has(extOf(openPath))) { saveBtn.textContent = 'Blocked (binary)'; setTimeout(() => (saveBtn.textContent = 'Save'), 1500); return; } // never text-save a binary
  try { await window.neleus.fs.write(openPath, editorEl().value); saveBtn.textContent = 'Saved'; setTimeout(() => (saveBtn.textContent = 'Save'), 1000); }
  catch (e) { saveBtn.textContent = 'Error'; console.error(e); }
}
saveBtnEl().addEventListener('click', saveFile);
editorEl().addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); saveFile(); } });

// The file tree lives INSIDE the lane register. One left panel shows EITHER the lanes OR the files;
// the tablist at the bottom of #register switches between them, and the tree is lazy-built on first
// reveal.
let treeLoaded = false;
function ensureTree() { if (!treeLoaded) { treeLoaded = true; buildTree('.', $('#tree')); } }
// The panel switch. `data-panel` on #register is the single source of truth — CSS shows one child
// and hides the other off it, so nothing here has to know which nodes exist. The tabs carry
// aria-selected because they are a real tablist, not two buttons that happen to look like one.
function setRegisterPanel(panel) {
  const reg = $('#register'); if (!reg) return;
  const p = panel === 'files' ? 'files' : 'lanes';
  reg.dataset.panel = p;
  $$('.panel-tab', reg).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.panel === p)));
  if (p === 'files') ensureTree();
}

// (Agent+floor assignment is on Principals → Agents, which reaches the /api/registry routes over
// sidecar.request.)

function setStatus(ok, msg) {
  const s = $('#status'); if (s) { s.classList.toggle('bad', !ok); s.title = ok ? 'registry connected (neleus-db)' : `registry offline: ${msg || ''}`; } // null-safe: #status dot was removed from the DOM
}

// ---------------------------------------------------------------------------
// Neleus chat — N concurrent lanes, each its own ChatPane; ONE displayed at a time.
// A pane encapsulates its own chat state + DOM (chat-log, composer, working indicator) and
// its own onBrainEvent. The brain stream is multiplexed by streamId (main.cjs); `dispatchBrainEvent`
// routes each tagged event to the owning pane. Shared chrome (top bar, left panel, editor, Voice)
// acts on `focusedPane`; build, History and Compact are per-pane. Agent exec (`run_command`) arrives untagged → routed
// to the pane that started the most recent turn (`activeTurnPane`).
// ---------------------------------------------------------------------------
// ---- Keyed lane persistence (supersedes the older positional slot store) ----
// Store `neleus.chatLanes.<uid>` (user-scoped):
//   { lanes: { <chatKey>: {born, stream, order} }, focus: <chatKey>|null, mru: [<chatKey>…] }.
// A lane's IDENTITY is its chatKey — never an order index in panes[] (a positional index is a
// failure class of its own) and never the streamId, which is a per-window routing tag (paneSeq
// restarts every reload).
// `order` is explicit display order; `stream` rides along as auxiliary replay-mapping data only:
// it lets a replayed in-flight stream from the previous window generation find its restored pane.
// `born` rides with each lane (only the lane can tell restore what a 404 MEANS).
// The store holds N lanes and every lane gets a pane (the register lists them all; only the
// focused lane's pane is displayed). There is no pane cap: what a view shows is a per-view
// concern, never a cap on what the store holds.
const SESSION_LS_KEY = 'neleus.sessionKey'; // oldest single-slot pointer — migrated in readSlots
const chatSlotsLegacyKey = () => 'neleus.chatSlots.' + storageUid; // older positional blob — read-only, retired after keyed read-back
const chatLanesKey = () => 'neleus.chatLanes.' + storageUid;
let bootSlots = null; // the lane-store snapshot read ONCE at boot (pre-attach), immune to mid-restore persists
let laneMru = []; // most-recent-first focus history, persisted as store.mru
function readSlots() {
  try {
    const raw = localStorage.getItem(chatLanesKey());
    if (raw) {
      const parsed = normalizeLaneStore(JSON.parse(raw));
      if (parsed) {
        // The keyed shape has been READ BACK — the legacy blobs have served their purpose. Deleting
        // them any earlier would make the migration the deletion path.
        localStorage.removeItem(chatSlotsLegacyKey()); localStorage.removeItem(SESSION_LS_KEY);
        return parsed;
      }
    }
  } catch {}
  // one-time migration: adopt the positional blob (or, older still, the single-slot pointer) as keyed
  // lanes. Neither legacy key is removed here — a crash before the keyed store is read back would
  // otherwise lose the only pointer; the read-back branch above retires them.
  try {
    const rawOld = localStorage.getItem(chatSlotsLegacyKey());
    if (rawOld) return migratePositionalSlots(JSON.parse(rawOld));
  } catch {}
  const legacy = localStorage.getItem(SESSION_LS_KEY);
  if (legacy) return migratePositionalSlots({ slots: [{ key: legacy, stream: null }], focus: 0 });
  return null;
}
// The slot store is the ONLY durable pointer to the open threads, and boot mints an empty pane
// (initNeleus → focusPane → here) long before restoreSlots reopens anything. An ungated write would
// persist `{slots:[null]}` straight over the pointer; `bootSlots` is an in-memory snapshot, so it
// protects the CURRENT boot only. Any boot that never reached restoreSlots — brain still starting,
// brain dead because :4180 was held, a second dev live-reload inside the window — would lose the
// conversation permanently while the session file sat intact on disk.
// This gate REFUSES every write until the store has been read back, so a boot that cannot restore leaves
// the store exactly as it found it. The recovery path must never be the deletion path.
let slotsRestored = false;
function persistSlots() {
  // The gate lives in packages/shared/slot-gate.mjs so a test can watch it REFUSE.
  // Requires BOTH: a pane model, and a store that has already been read back. Never widen this to a union.
  if (!mayPersistSlots({ inited: neleusInit, restored: slotsRestored })) return;
  // a degraded-auth boot grounds READ-ONLY in the last-known-good namespace: it may
  // open and show everything, but it must never write under an identity it could not confirm.
  if (!storeWritable) return;
  const store = emptyLaneStore();
  // a pane's lane key = its live session, or the key KEPT through a transient restore failure
  // (pendingSlotKey) — a brain blip must never cost a lane its conversation.
  panes.forEach((p, i) => {
    // PRECEDENCE IS LOAD-BEARING. Every pane mints a key at construction, so on a boot that could NOT
    // restore (brain dead) `p.sessionKey || p.pendingSlotKey` would let the pane's brand-new placeholder
    // key outrank the real conversation held in pendingSlotKey — and the store would be overwritten
    // with keys pointing at nothing. pendingSlotKey is only ever set when restore failed on a known
    // conversation, so it must win.
    const pending = p.pendingSlotKey;
    const key = pending || p.sessionKey || null;
    // `born` rides with the key because only the lane can tell restore what a 404 MEANS.
    // Through a transient failure it must describe the KEPT conversation, not the placeholder pane —
    // writing born:false over a real chat would make a later genuine deletion restore as "fresh" and
    // silently swallow it.
    const born = pending ? p.pendingSlotBorn !== false : !!p.born;
    if (!key) return;
    store.lanes[key] = { born, stream: pending ? null : p.streamId, order: i };
  });
  // (Every lane in the store has a pane, so panes[] IS the full lane set and nothing exists beyond
  // it to carry.)
  store.focus = focusedPane ? (focusedPane.pendingSlotKey || focusedPane.sessionKey || null) : null;
  if (store.focus && !(store.focus in store.lanes)) store.focus = null;
  store.mru = laneMru.filter((k) => k in store.lanes);
  try {
    localStorage.setItem(chatLanesKey(), JSON.stringify(store));
  } catch {}
}
let agentRoster = []; // enabled subagent names (from /api/agents) — for "@agent" direct addressing
// Read again at start, when the window gets the focus back, after a brain restart and on /agents: the brain
// follows the agent registry while it runs, so an agent enabled or disabled since shows without a restart.
const loadAgentRoster = () => window.neleus.brain.agents().then((r) => { agentRoster = r?.subagents || []; }).catch(() => {});
const WORK_WORDS = ['Combobulating', 'Orchestrating', 'Synthesising', 'Pondering', 'Marshalling', 'Cogitating', 'Routing', 'Deliberating'];
// The renderer's mirror of main's per-lane status feed (working/needs_input/idle/error/unknown
// + unread). Kept current by lane:status pushes and seeded by lane:statusAll at boot; the register
// (renderRegister) renders FROM THIS, never from spinner inference — the pane's own spinner
// stays authoritative only for the in-pane working row.
const laneStatus = new Map(); // chatKey → { state, unread, pending, turnId, since }
let laneBrainReachable = false; // rides lane:statusAll — false ⇒ render unknown, never confident idle
window.__neleusLaneStatus = laneStatus; // diagnostic + e2e handle — read-only by convention
let paneSeq = 0;
const panes = [];                 // live ChatPane instances — one per lane, register order
const panesByStream = new Map();  // streamId → pane (brain-event routing)
let focusedPane = null;           // shared controls act on this pane
let activeTurnPane = null;        // last pane to start a turn — routes untagged agent-exec output

// There is no per-pane bar: the ONE shared #chatbar (index.html) carries the title/meter/selects/
// Build/History chrome for the visible lane. What stays in the pane is
// deliberately un-shared — the per-chat PANELS (build/history panels, tier banner, brain picker,
// slash pop) remain in-flow inside the lane's own column, so what arms a chat is unmissable IN it.
const PANE_HTML = `
<div class="chat-pane">
  <div class="chat-col">
    <div class="build-panel" hidden></div>
    <div class="history-panel" hidden></div>
    <div class="tier-banner" hidden></div>
    <div class="brain-picker" hidden>
      <div class="picker-lede">Which brain runs this chat?</div>
      <div class="picker-btns">
        <button class="pick-brain" data-driver="neleus">Governed</button>
        <button class="pick-brain" data-driver="harness"></button>
      </div>
    </div>
    <div class="chat-log"></div>
    <div class="slash-pop" hidden></div>
    <div class="composer">
      <textarea class="chat-input" rows="1" placeholder="What's on your mind?"></textarea>
      <div class="chat-send-col">
        <button class="chat-send btn-send">Send</button>
      </div>
    </div>
  </div>
</div>`;

// Scroll honesty, terminal semantics. The exec/agent log blocks use this snapshot
// predicate; the chat panes use a per-pane FOLLOW flag instead (see ChatPane.scrollDown) — a
// per-append <40px snapshot un-sticks PERMANENTLY the first time layout grows >40px between appends
// (the .working row appearing shrinks the log viewport, addMsg scrolls before the caller sets the
// bubble text, reconcileDone rewrites the final bubble, images hydrate async), after which nothing
// ever re-sticks and the reply grows below the fold. The flag flips only on REAL scroll events, so
// layout growth can't silently release it, and a send forces it back on.
// Function declaration on purpose: hoisted, so the earlier terminal handlers can use it too.
function logAtBottom(log) { return log.scrollHeight - log.scrollTop - log.clientHeight < 40; }

// Runtime-flip, per chat. Two keys, mirroring the tier idiom:
//   'neleus.brain.driver'          — the operator's NEW-CHAT DEFAULT, written ONLY by Settings → Brains
//                                    (rewriting it on every pane flip would make reopening a chat of one
//                                    lane on the other lane's default silently switch it);
//   'neleus.driver.<sessionKey>'   — THIS chat's own lane, written on every driver change, restored by
//                                    openSession.
// Sovereignty floor: an install without a harness extension has no harness lane at all. The default is pinned to
// 'neleus' and any other lane is refused client-side too (the server's driver-select.mjs floor is the real gate;
// this keeps the UI from offering a lane the deployment cannot run).
const DRIVER_LS_KEY = 'neleus.brain.driver';
const driverKey = (sessionKey) => 'neleus.driver.' + sessionKey;
function defaultDriver() { if (!HARNESS) return 'neleus'; try { return localStorage.getItem(DRIVER_LS_KEY) === 'neleus' ? 'neleus' : HARNESS; } catch { return HARNESS; } }
function setDefaultDriver(d) { if (isLane(d)) { try { localStorage.setItem(DRIVER_LS_KEY, d); } catch {} } return defaultDriver(); }

// ── Slash commands ────────────────────────────────────────
// Parsed from OPERATOR KEYSTROKES IN THE COMPOSER only — never from message bodies, model output, SSE
// text or voice transcripts. Every command maps to an
// EXISTING pane action, which is what makes the palette lane-agnostic for free: /build walks the Build
// button's exact path (same confirm panel, same broker endpoint, same TOTP when enrolled — a command
// must never be a softer route into an arming action than the control it mirrors), /stop is the Stop
// button, /brain is the lane flip (the bar badge is display-only — the server locks the lane,
// and the session echo corrects the label if the server refuses). Commands act immediately and never
// create a turn; unknown
// leading-slash input is REFUSED rather than sent, because the vendored runtime interprets its own
// slash vocabulary in inbound text — a passed-through /compact would trigger FORK behaviour on the
// sovereign lane only, silently and lane-asymmetrically.
const SLASH_COMMANDS = [
  { name: 'agents', args: '', desc: 'List the specialists you can @-address', run: (p) => p.cmdAgents() },
  // /brain exists only where an installed extension brings a second lane: with one lane there is nothing to flip.
  ...(HARNESS ? [{ name: 'brain', args: `[${HARNESS}|neleus]`, desc: 'Flip which brain runs this chat', run: (p, a) => p.cmdBrain(a) }] : []),
  { name: 'build', args: '[on|off]', desc: 'Build mode for this chat (the Build button’s exact gate)', run: (p, a) => p.cmdBuild(a) },
  { name: 'clear', args: '', desc: 'Clear the brain’s context for this chat (the transcript stays saved)', run: (p) => p.cmdClear() },
  { name: 'compact', args: '', desc: 'Recap this thread and start a lean fresh one', run: (p) => compactContext(p) },
  { name: 'exit', args: '', desc: 'Close this chat. The record stays and /resume brings it back', run: (p) => p.cmdExit() },
  { name: 'new', args: '', desc: 'Start a fresh chat in this pane', run: (p) => p.cmdNew() },
  { name: 'resume', args: '[query]', desc: 'Reopen a past conversation: browse or search', run: (p, a) => p.cmdResume(a) },
  { name: 'stop', args: '', desc: 'Interrupt the running turn', run: (p) => p.cmdStop() },
];

// What the Autonomous tier means is stated per install: it auto-approves only on a lane an installed extension
// brings. With the governed lane alone it changes nothing, and the copy says so.
function confirmAutonomous() {
  if (!HARNESS) return window.confirm('⚠ Autonomous mode for this chat\n\nIn this install every edit, command and web fetch still asks for your approval, in every mode. Every action is logged, and you can switch back any time.\n\nEnable Autonomous for this chat?');
  return window.confirm('⚠ Autonomous mode for this chat\n\nOn the governed lane every edit, command and web fetch still asks for your approval. On other lanes this chat will auto-approve edits, commands, web fetches, and low-risk connector actions WITHOUT asking. The hard limits still apply: a command or file that names a protected path (secrets, .env) or a path outside the workspace is refused, so is a denylisted command, and Bash is off. These limits judge what the command line says; they are not a sandbox, and a script or a path built at run time can get past them. Every action is logged, and you can switch back any time.\n\nEnable Autonomous for this chat?');
}

class ChatPane {
  constructor() {
    this.streamId = 'p' + (++paneSeq);
    // The CLIENT mints chat identity, not the provider. If the key came from the brain (the harness's
    // session_id announced over SSE), a pane that had never sent a turn would have sessionKey === null
    // and could not be persisted into a slot AT ALL — a null-key window in which a boot could clobber a
    // conversation — and the turn lock (keyed on `sessionKey || resumeId`) could not fire on a new
    // chat's first sends, both being null. Minting here means the key exists before the first byte is
    // sent, so neither hole has a window.
    this.resumeId = null; this.sessionKey = mintChatKey(); this.asking = false;
    // `born` = this chat has at least one completed turn, i.e. the brain has a file for it. Until then a
    // 404 on its key is EXPECTED (an untouched pane), not a deletion — see slotDisposition().
    this.born = false;
    this.queuedTexts = []; // turn supersession guard — messages sent mid-turn queue here and fire on finishAsk (never race the in-flight turn)
    this.pendingSlotKey = null; // a slot key kept through a TRANSIENT restore failure (retried next launch)
    this.pendingSlotBorn = true; // …and whether THAT conversation was born (defaults safe: treat as real)
    this.liveTurn = null; // {id, from}: an UNFINISHED turn rendered from disk, awaiting the boot overlay's verdict
    this.curBubble = null; this.boardCards = new Map(); this.pendingAskId = null;
    this.follow = true; // terminal-follow — pinned to the newest line until the operator scrolls up (see scrollDown)
    this.pendingCards = 0; // unresolved permission/ask cards in THIS pane (spinner relights only at zero)
    // `ctxReported` separates "no usage has ever been reported for this chat" from "the usage is
    // zero". Painting both as a hidden meter would read as the second when it is the first: the
    // sovereign gateway does not always send usage_update, and silence must not show as an empty window.
    this.ctxPct = 0; this.ctxUsed = 0; this.ctxLimit = 0; this.ctxReported = false; this.compactAfterDone = false;
    this.workTimer = null; this.workConcrete = false; this.tier = 'guarded'; // per-chat autonomy; factory floor
    this.buildArmed = false; // per-chat build mode — armed on THIS chat's broker session, never globally
    this.driver = defaultDriver(); // runtime-flip: which brain runs this chat — starts at the operator's new-chat default
    this.hasChat = false; // false until the first composer dispatch/restore; while false the brain PICKER shows (the lock is server-side)
    this.title = 'Neleus'; // the lane's NAME, printed by the shared bar; a resumed session's title replaces it
    const host = el('div'); host.innerHTML = PANE_HTML.trim(); this.el = host.firstElementChild;
    // An install without the harness lane never renders the harness choice —
    // one picker button. Gone, not hidden. (The shared bar's model select builds from the pane's own
    // lane catalogue in reflectChatbar, so no sdk entry can ever exist there without the harness lane.)
    { const b = this.el.querySelector('.pick-brain[data-driver="harness"]'); if (b) { if (!HARNESS) b.remove(); else { b.dataset.driver = HARNESS; b.textContent = laneLabel(HARNESS); } } }
    if (!HARNESS) { const lede = this.el.querySelector('.picker-lede'); if (lede) lede.textContent = 'This chat runs on the governed brain.'; } // one lane: nothing to choose
    { const b = this.el.querySelector('.pick-brain[data-driver="neleus"]'); if (b) b.textContent = laneLabel('neleus'); }
    panesByStream.set(this.streamId, this); panes.push(this);
    this.wire(); this.reflectTier(); this.reflectDriver(); this.reflectBuild(); this.reflectPicker(); this.reflectMic();
    this.syncTierFromBroker(); // a fresh pane's EFFECTIVE tier is the broker's (factory ∪ operator default) — reflect it, don't assert Guarded over it
  }
  get logEl()  { return this.el.querySelector('.chat-log'); }
  get inputEl(){ return this.el.querySelector('.chat-input'); }
  get sendEl() { return this.el.querySelector('.chat-send'); }

  wire() {
    voice.decoratePane(this); // an installed voice add-on puts its own control in the composer
    this.sendEl.addEventListener('click', () => this.send());
    this.inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.slashPopEl()?.hidden) { e.preventDefault(); this.hideSlashPop(); return; }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.send(); }
    });
    this.inputEl.addEventListener('input', () => { this.growComposer(); this.updateSlashPop(); });
    this.inputEl.addEventListener('blur', () => setTimeout(() => this.hideSlashPop(), 150)); // delay so a palette click still lands
    this.inputEl.addEventListener('focus', () => focusPane(this));
    // 'viewed' means the OPERATOR looked, so it rides the pointer gesture, NOT focusPane:
    // finishAsk() programmatically refocuses its pane on done, and a focus-derived ping would mark
    // every completed background turn read the instant it finished.
    this.el.addEventListener('mousedown', () => { focusPane(this); const k = this.pendingSlotKey || this.sessionKey || null; if (k) window.neleus.lane?.viewed?.(k); });
    // Terminal-follow: derive `follow` from real scroll positions ONLY. A programmatic pin lands
    // exactly at the bottom (→ stays true); a wheel/drag up releases it; scrolling back down re-sticks.
    this.logEl.addEventListener('scroll', () => { this.follow = logAtBottom(this.logEl); });
    // (Compact/Build/History/tier live on the shared #chatbar, wired once in wireChatbar() against
    // the VISIBLE lane; the register is the way lanes open and close.)
    // The pre-first-turn picker: choosing a brain sets THIS pane's lane and hands focus to the
    // composer so the chat starts in it. Mid-chat the lane is locked server-side — /brain
    // still exists and the session echo corrects the label if the server refuses.
    for (const b of this.el.querySelectorAll('.pick-brain')) b.addEventListener('click', () => { this.applyDriver(b.dataset.driver); this.inputEl.focus(); });
  }

  // ── Per-chat brain selector (runtime-flip) ───────────────────────────────────
  // MANUAL toggle only (no auto-failover): 'neleus' = the sovereign lane, HARNESS = an installed harness lane.
  // The choice rides on each turn's brain.ask payload as `driver`; main forwards only recognised values
  // and the server fail-closes on anything else. Persisted PER SESSION (mirroring the tier idiom) —
  // a single global key would silently switch a reopened chat of one lane onto the other lane's default.
  applyDriver(driver) {
    if (!isLane(driver)) return; // sovereignty floor: only the lanes installed here (UI mirror of driver-select.mjs)
    this.driver = driver;
    this.persistDriver();
    this.reflectDriver();
  }
  persistDriver() { if (this.sessionKey) { try { localStorage.setItem(driverKey(this.sessionKey), this.driver); } catch {} } }
  reflectDriver() {
    for (const b of this.el.querySelectorAll('.pick-brain')) b.classList.toggle('sel', b.dataset.driver === this.driver); // picker mirrors the pane's lane
    this.el.classList.toggle('brain-neleus', this.driver === 'neleus');
    this.reflectWorking(); // Stop is lane-gated (canStop) — flipping the lane must re-derive it, not leave it stale
    if (this === visibleLane()) reflectChatbar(); // the shared bar's badge/model select follow the visible lane
    renderRegister(); // the card's brain line follows the lane
  }
  // The pre-first-turn state machine, one writer: while a pane has no chat yet, the two prominent
  // picker buttons replace the bar's select; the first composer dispatch, a
  // restored session or a replayed turn flips it to the mid-chat state (select shown, picker gone).
  reflectPicker() {
    const picker = this.el.querySelector('.brain-picker'); if (picker) picker.hidden = this.hasChat;
  }
  markChatStarted() { if (!this.hasChat) { this.hasChat = true; this.reflectPicker(); } }
  // A fresh chat's tier select must show what the broker will actually enforce for this key — the
  // operator default (Settings → Brains) layered over factory — not assert Guarded over it. Guarded:
  // only while the pane is still fresh, and only if the key hasn't changed under the async read.
  syncTierFromBroker() {
    const key = this.sessionKey;
    window.neleus.brain.tier.status(key || '').then((r) => {
      if (!r || r.error || this.sessionKey !== key || this.hasChat) return;
      if (['guarded', 'balanced', 'autonomous'].includes(r.tier) && r.tier !== this.tier) { this.tier = r.tier; this.reflectTier(); }
    }).catch(() => {});
  }

  // ── Per-chat autonomy tier ───────────────────────────────────────────────────
  // The selector sets THIS chat's tier on the broker (keyed by sessionKey); the broker resolves the
  // effective gating. Autonomous asks for confirmation and shows a persistent banner. Persisted
  // to localStorage so the choice survives a reload — but Autonomous is fail-safe: it reverts to Guarded
  // on (re)load until re-asserted. Hard floors always apply server-side regardless of tier.
  async applyTier(tier, { fromUser = false } = {}) {
    if (!['guarded', 'balanced', 'autonomous'].includes(tier)) return;
    if (fromUser && tier === 'autonomous' && !confirmAutonomous()) { this.reflectTier(); return; } // cancelled → revert select
    const prev = this.tier;
    this.tier = tier;
    this.reflectTier(); // update the UI immediately — never gate it on the (possibly slow/offline) brain IPC
    if (this.sessionKey) localStorage.setItem('neleus.tier.' + this.sessionKey, tier);
    let r = null;
    try { r = await window.neleus.brain.tier.set(this.sessionKey || '', tier); } catch {}
    if (fromUser && r && r.error) { // refused (a wider tier is for administrators): say so and put the select back
      this.tier = prev; this.reflectTier();
      if (this.sessionKey) localStorage.setItem('neleus.tier.' + this.sessionKey, prev);
      this.appendTool('✗ ' + r.error);
    }
  }
  reflectTier() {
    if (this === visibleLane()) reflectChatbar(); // the shared bar's tier select follows the visible lane
    this.el.classList.remove('tier-guarded', 'tier-balanced', 'tier-autonomous');
    this.el.classList.add('tier-' + this.tier);
    const banner = this.el.querySelector('.tier-banner');
    if (banner) {
      banner.hidden = this.tier !== 'autonomous';
      if (this.tier === 'autonomous') banner.textContent = !HARNESS ? '⚠ Autonomous. In this install every edit, command and web fetch still asks for your approval. Every action is logged.' : '⚠ Autonomous. On the governed lane every edit, command and web fetch still asks for your approval; on other lanes this chat auto-approves them, and low-risk connector actions, without asking. Hard limits still apply (secrets, workspace, command denylist, Bash-off). Every action is logged.';
    }
    renderRegister(); // the ⚡ autonomous badge must appear/vanish with the tier, off-screen included
  }

  // ── Per-chat build mode ──────────────────────────────────────────────────────
  // Build mode lets agents WRITE files. It is not a global switch; it is armed per conversation, on this chat's broker session (`enterBuildSession`), exactly like tier and standing
  // approvals. Arming one pane leaves every other pane read-only. Each edit STILL needs a per-edit
  // Approve/Deny — this button only decides whether the write tools are reachable at all in this chat.
  //
  // Key handling: a pane that hasn't sent its first turn has no sessionKey, so it arms the broker's
  // `__default__` session. The brain mints the real key on that first turn, so the `session` event
  // re-asserts the arm under it (see reduceEvent) — otherwise the button would read ON while the gate
  // it actually consults stayed OFF, which is the inert-control failure mode, inverted.
  buildPanelEl() { return this.el.querySelector('.build-panel'); }
  async refreshBuild() {
    const s = await window.neleus.brain.build.status(this.sessionKey || '').catch(() => null);
    if (!s) return; // brain unreachable — keep the last known state rather than claiming read-only
    this.buildArmed = !!s.active; this.reflectBuild();
  }
  reflectBuild() {
    // The Build button is shared bar chrome; it paints from the VISIBLE lane only.
    if (this === visibleLane()) reflectChatbar();
  }
  async setBuild(on, code = null) {
    const r = await window.neleus.brain.build.set(on, code, this.sessionKey || '').catch(() => null);
    if (r && !r.error) { this.buildArmed = !!r.active; this.reflectBuild(); }
    return r;
  }
  async onBuildClick() {
    if (this.buildArmed) {
      await this.setBuild(false);
      this.appendTool('🔒 Build mode off for this chat. Agents are read-only here again.');
      this.closeBuildPanel(); this.refreshBuild(); return;
    }
    const panel = this.buildPanelEl();
    if (!panel.hidden) { this.closeBuildPanel(); return; }
    await this.renderBuildPanel();
  }
  closeBuildPanel() { const p = this.buildPanelEl(); if (p) { p.hidden = true; p.innerHTML = ''; } }
  // Arming needs a TOTP code, and a box that has never enrolled must enrol first. The broker refuses
  // both cases on its own; this panel only makes the steps possible from the app (without a code, the
  // button could never arm on any enrolled box).
  async renderBuildPanel() {
    const p = this.buildPanelEl(); p.hidden = false; p.innerHTML = '';
    p.append(el('h3', null, '⚠ Enable build mode for this chat?'));
    const warn = el('div');
    warn.innerHTML = 'Agents in <b>this conversation</b> will be able to <b>write &amp; edit files</b> in the workspace. Your other chats stay read-only. Every change and every command still needs your <b>Approve / Deny</b>. Click Build again any time to return this chat to read-only.';
    p.append(warn);
    const cancel = el('button', 'cancel', 'Cancel');
    cancel.addEventListener('click', () => this.closeBuildPanel());
    if (!this.sessionKey) {
      p.append(el('div', 'err', 'Send this chat its first message, then enable build mode. It is armed per chat, and a new chat has no session yet.'));
      const row = el('div', 'row'); row.append(cancel); p.append(row); return;
    }
    const st = await window.neleus.brain.build.status(this.sessionKey || '').catch(() => null);
    if (!st) { const row = el('div', 'row'); row.append(cancel, el('span', 'err', 'Brain offline. Start the app, then try again.')); p.append(row); return; }
    if (st.mfaEnrolment === 'unreadable') {
      p.append(el('div', 'err', 'The build-mode authenticator enrolment (secrets/build-totp.json) cannot be read, so build mode stays off. Restore or remove that file, then restart the app.'));
      const row = el('div', 'row'); row.append(cancel); p.append(row); return;
    }
    if (st.mfaEnrolment !== 'enrolled') {
      const e = await window.neleus.brain.build.enroll().catch(() => null);
      if (!e || e.error || !e.secret) {
        p.append(el('div', 'err', 'Could not start authenticator enrolment' + (e && e.error ? ` (${e.error})` : '') + '.'));
        const row = el('div', 'row'); row.append(cancel); p.append(row); return;
      }
      p.append(el('div', null, 'First, add this secret to your authenticator app (any TOTP app: SHA-1, 6 digits, 30 seconds). It is shown until your first code proves it works.'));
      p.append(el('div', 'secret', e.secret));
      const uri = el('div'); uri.append(el('code', null, e.otpauth)); p.append(uri);
    }
    const row = el('div', 'row');
    const input = el('input'); input.inputMode = 'numeric'; input.autocomplete = 'one-time-code'; input.maxLength = 6; input.placeholder = '123456'; input.setAttribute('aria-label', 'Authenticator code');
    const go = el('button', 'go', 'Enable building here');
    const errSpan = el('span', 'err');
    const submit = async () => {
      const code = input.value.replace(/\D/g, '');
      if (code.length !== 6) { errSpan.textContent = 'Enter the 6-digit code from your authenticator.'; input.focus(); return; }
      go.disabled = true; errSpan.textContent = '';
      const r = await this.setBuild(true, code);
      if (r && r.active) { this.appendTool('🔓 Build mode on for this chat. Bob may now propose edits here (each needs your approval).'); this.closeBuildPanel(); this.refreshBuild(); }
      else {
        const why = { 'invalid-code': 'That code was not accepted. Check the time on this machine and try the next code.', 'mfa-not-enrolled': 'Enrol your authenticator first (close and reopen this panel).', 'mfa-unreadable': 'The enrolment file cannot be read.', 'audit-chain-unverified': 'The action log (var/audit/build-audit.jsonl) does not verify, so build mode stays off. To see why, run: node apps/brain/build-audit-verify.mjs' };
        errSpan.textContent = (r && r.error) ? (why[r.error] || r.error) : 'Brain offline. Start the app, then try again.'; go.disabled = false; input.select();
      }
    };
    go.addEventListener('click', submit);
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); submit(); } });
    row.append(input, go, cancel, errSpan); p.append(row);
    input.focus();
  }

  // Autosize up to a 10-line cap (257px), then the textarea stops growing and scrolls internally. The
  // +2 is the 1px top/bottom border: under box-sizing:border-box, scrollHeight omits the border, so
  // without it the box sits 2px short and shows a permanent scrollbar even on a single line.
  growComposer() { const i = this.inputEl; i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight + 2, 257) + 'px'; }

  // ── THE INSERT PATH. Read this one carefully; it is the safety property. ───────────
  // A spoken transcript enters the app HERE and only here, and what it does is set the value of a
  // textarea. It does not send. It CANNOT send: this function is incapable of dispatching a keyboard
  // event, clicking a control, or reaching any code path that calls ask(). Every call this body makes
  // must stay inside the allowlist (setRangeText/growComposer/focus/scrollDown/appendTool + string ops);
  // `this.send()`, a synthetic Enter or a `.click()` here would break the property.
  //
  // There is NO opt-out switch for auto-send, and none may be added. The whole point of speaking into a
  // chat that can run commands is that a mis-hearing costs you a keystroke, not an action: a recogniser that hears
  // "delete the branch" in room noise and it sits in the composer looking wrong, where you can see it.
  //
  // Caret rule: insert at the caret when this lane is the one on screen AND its composer holds focus —
  // otherwise append at the end. A background lane's selection offsets are stale (0/0 on a textarea
  // nobody has touched), so honouring them would splice dictation in front of text already typed there.
  insertTranscript(text) {
    const clean = flattenTranscript(text);
    if (!clean) return false;
    const i = this.inputEl;
    const live = this === visibleLane() && document.activeElement === i;
    const start = live ? i.selectionStart : i.value.length;
    const end = live ? i.selectionEnd : i.value.length;
    // a space between what was already there and what was said, so two dictations don't run together
    const before = i.value.slice(0, start);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    i.setRangeText(pad + clean, start, end, 'end');
    this.growComposer();
    // DICTATION MUST BE NEITHER MORE NOR LESS DANGEROUS THAN TYPING. Setting .value fires no `input`
    // event — that is precisely how this path avoids the composer's handlers — but the same silence
    // would also skip updateSlashPop, so a dictated "/clear" would sit in the composer with LESS
    // warning than the identical string typed by hand, and Enter would then run the command. The
    // asymmetry is the defect, not the slash itself: the transcript is the operator's words and is
    // never escaped, prefixed or diverted (that would corrupt the data this path exists to protect).
    // So we run the one affordance a keystroke would have run, and the popup a typed /clear shows, a
    // spoken one shows too. updateSlashPop only reads the value and renders rows whose clicks
    // COMPLETE text — no row executes.
    this.updateSlashPop();
    if (this === visibleLane()) i.focus(); // a hidden lane's textarea is display:none — focus would be a no-op anyway
    this.scrollDown();
    return true;
  }
  reflectMic() { voice.reflectMic(this); }

  // Terminal-follow: pin the log to the newest line while `follow` is on. Called AFTER every
  // append/growth. `follow` flips only on real user scrolls (wire): up = release (no mid-read yank),
  // back to the bottom = re-stick. `force` re-arms it — a SEND is explicit intent to watch the reply.
  scrollDown(force) {
    if (force) this.follow = true;
    if (this.follow) this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  addMsg(who, cls) {
    const m = el('div', `msg ${cls}`); m.append(el('div', 'who', who));
    const bubble = el('div', 'bubble'); m.append(bubble);
    this.logEl.append(m); this.scrollDown(); return bubble;
  }
  // Tool/status lines CONTAINERIZE the turn: any line seals the current response bubble, so the next
  // delta opens a fresh bubble BELOW the line instead of back-filling the bubble above it
  // (response // work // response — otherwise a post-work reply lands off-screen above the tool trail).
  appendTool(txt) { this.sealBubble(); const line = el('div', 'tool-line'); const [ico = '', ...rest] = Array.from(String(txt)); line.append(el('span', 't-ico', ico), ' ' + rest.join('')); this.logEl.append(line); this.scrollDown(); } // text only: tool arguments and brain errors reach here, so never innerHTML
  appendDone(txt) { this.sealBubble(); const line = el('div', 'tool-line done-line'); line.textContent = txt; this.logEl.append(line); this.scrollDown(); }
  // Close off the current Neleus bubble when an approval/ask/completion card lands, so the
  // continuation streams into a NEW bubble *below* the card (not appended to the bubble above it).
  sealBubble() {
    if (!this.curBubble) return;
    if (bubbleText(this.curBubble).trim()) this.bubbleSplit = true; // real text precedes the card — keep it, continue below
    else this.curBubble.parentElement?.remove();                    // drop an empty placeholder so the card sits flush
    this.curBubble = null;
  }

  send() {
    const input = this.inputEl; const text = input.value.trim(); if (!text) return;
    // Slash commands run FIRST — before the ask-card and mid-turn guards, deliberately: /stop exists
    // precisely for a running turn (the queue branch below would swallow it), and a command is a UI
    // action, never a turn or an answer. Leading-slash text NEVER reaches a brain (see SLASH_COMMANDS).
    if (text.startsWith('/')) {
      input.value = ''; this.growComposer(); this.hideSlashPop();
      this.runSlash(text); input.focus(); return;
    }
    // "Discuss" mode: this line is the answer to the open question (brain.answer), not a turn.
    if (this.pendingAskId && !text.startsWith('!')) {
      const id = this.pendingAskId; this.pendingAskId = null;
      this.addMsg(principalLabel(), 'user').textContent = text; input.value = ''; this.growComposer(); this.scrollDown(true); // send = follow again
      window.neleus.brain.answer(id, text);
      this.cardResolved(); // answer sent → the turn resumes: spinner back on once no other card is pending
      const card = this.logEl.querySelector(`.perm.askq[data-id="${id}"]`);
      if (card && !card.classList.contains('resolved')) { card.classList.add('resolved'); const b = card.querySelector('.perm-btns'); if (b) b.innerHTML = '<span class="muted">answer sent</span>'; }
      input.focus(); return;
    }
    // Turn supersession guard — a mid-turn send must NEVER race the in-flight turn (main.cjs kills the
    // prior stream per streamId, and a same-session resume forks the CLI transcript before the dangling
    // tool_use). Queue it VISIBLY instead: it fires automatically the moment this turn finishes.
    if (this.asking) {
      this.queuedTexts.push(text); input.value = ''; this.growComposer();
      this.appendTool('⏳ a turn is still running. Your message is queued and sends the moment it finishes.');
      this.scrollDown(true); // send = follow again, even queued
      return;
    }
    // The first real composer dispatch (a turn or a ! command) ends the pre-first-turn picker
    // state. Slash commands above are UI actions, not chat; the queue/ask branches only exist mid-turn.
    this.markChatStarted();
    if (text.startsWith('!')) { this.addMsg(principalLabel(), 'user').textContent = text; input.value = ''; this.growComposer(); this.scrollDown(true); runBang(text.slice(1), this); input.focus(); return; }
    if (text.startsWith('@')) {
      const at = text.match(/^@([\w-]*)(?:\s+([\s\S]+))?$/);
      const name = (at?.[1] || '').toLowerCase(), task = (at?.[2] || '').trim();
      const known = agentRoster.find((a) => a.toLowerCase() === name);
      if (!name) { this.appendTool(`↳ direct-address a specialist with @<name> <task>. Available: ${agentRoster.join(', ') || '(roster unavailable)'}.`); return; }
      if (!known) { this.appendTool(`✗ no agent “@${name}”. Available: ${agentRoster.join(', ') || '(roster unavailable)'}.`); return; }
      if (!task) { this.appendTool(`↳ add a task after @${known}, e.g. “@${known} summarise the open risks in the vault”.`); return; }
    }
    voice.ttsCancelOwn(this); // a new turn cuts off THIS chat's speech only; another lane keeps the speakers
    this.asking = true; this.sendEl.disabled = true; this.reflectWorking(); activeTurnPane = this;
    this.lastSentText = text; this.busyRetries = 0; this.suppressDone = false; // a turn_in_flight reject retries THIS text; a fresh user send resets the retry budget
    this.addMsg(principalLabel(), 'user').textContent = text; input.value = ''; this.growComposer();
    this.scrollDown(true); // terminal-follow — sending ALWAYS jumps to the bottom (addMsg scrolled before the text landed)
    this.boardCards.clear(); this.clearTodos(); this.bubbleSplit = false;
    this.curBubble = renderBubble(this.addMsg('Neleus', 'neleus'), '');
    seenSeq.set(this.streamId, 0); // reset the dedupe watermark for each new turn (main reseeds its seq from a durable high-water); safe: reload-replay starts from an empty seenSeq, so this never fires during replay
    window.neleus.brain.ask({ streamId: this.streamId, message: text, sessionKey: this.sessionKey, resumeId: this.resumeId, origin: 'chat', driver: this.driver, ...(this.model ? { model: this.model } : {}) }); // tag GUI chats; carry the per-chat brain + model REQUEST (server echoes the truth)
  }

  // The SSE→canonical map. Everything STRUCTURAL is expressed as a canonical event and drawn
  // by the ONE reducer (reduceEvent) that also draws a reopened trail, so live and reload cannot drift.
  // What stays here is EPHEMERAL — chrome that is never history: pings, work/context labels, session
  // identity, permission & ask cards, errors, and the turn lifecycle (compact + finishAsk).
  onBrainEvent(evt) {
    switch (evt.type) {
      // ── ephemeral / lifecycle (never persisted, never replayed) ──
      case '_user': this.markChatStarted(); this.addMsg(principalLabel(), 'user').textContent = evt.text; break; // replay-only: rebuild the prompt bubble after a reload (a replayed turn is a chat — picker off)
      // The server's per-turn lane/model coercions (driver-select.mjs floor, gateDrivingModel
      // fallback) arrive as 'notice'. Unhandled, a sovereign-only pane asking for another lane would run on
      // the floor with NOTHING shown. Surface the refusal inline, in the pane.
      case 'notice': this.appendTool('⚠ ' + (evt.text || 'notice')); break;
      case 'session': {
        // The key is OURS, so this event does not name the chat; it only carries the
        // provider's resume handle. `minted` therefore stays false in normal operation. The one case it
        // can still fire is a pane whose key was somehow lost (a legacy slot restored without one), where
        // adopting the brain's key is better than staying keyless. If the brain answers with a DIFFERENT
        // key than we sent, that is a real desync — say so loudly rather than silently following it, since
        // whichever side is wrong, one of the two conversations is about to be written to the wrong file.
        const minted = !this.sessionKey && evt.key; // only a keyless pane still gets named by the brain
        if (this.sessionKey && evt.key && evt.key !== this.sessionKey) {
          console.error('[neleus] session key desync — sent', this.sessionKey, 'brain answered', evt.key, '(keeping ours)');
        }
        this.resumeId = evt.id; this.sessionKey = this.sessionKey || evt.key; this.pendingSlotKey = null; persistSlots();
        // TRUTH ECHO (so the label never disagrees with the destination): the session event states
        // the lane+model that actually ran. The pane's select/label follow the SERVER, so a coerced or
        // locked turn corrects the UI within one turn instead of showing the requested lane forever.
        if (evt.lane && isLane(evt.lane) && evt.lane !== this.driver) {
          this.driver = evt.lane; this.persistDriver(); this.reflectDriver();
        }
        if (evt.model) { this.model = evt.model; this.persistModel(); } // the truth, for the bar's readout; requests ride send() (cached per key so a reopened chat states it too)
        if (evt.ctxLimit) { this.ctxLimit = evt.ctxLimit; reflectCtx(this); } // the server's honest per-model limit — the bar's `used / limit` denominator (used still rides 'context' events)
        if (this === visibleLane()) reflectChatbar(); // model truth echo lands on the bar within the turn
        if (this.sessionKey && this.tier !== 'guarded') { try { window.neleus.brain.tier.set(this.sessionKey, this.tier); } catch {} localStorage.setItem('neleus.tier.' + this.sessionKey, this.tier); } // re-assert this chat's tier under its real session key (the slot persists per pane, not per focus)
        // Build mode is not carried across a key mint: arming needs a TOTP code,
        // so the panel only arms a chat that already has its minted key (see renderBuildPanel).
        break;
      }
      case 'context': this.updateContext(evt); break;
      case 'thinking': this.workLabel('Thinking…'); break;
      case 'tool': if (!evt.name || evt.name === 'Task' || evt.name === 'Agent') break; this.workLabel('⚙ ' + evt.label); break; // the workLabel-only SSE — NOT the canonical 'tool' kind (that one is SSE 'tool_input')
      case 'agent_tokens': break;
      case 'permission_request': this.renderPermission(evt); break;
      case 'permission_resolved': this.resolvePermission(evt); break;
      case 'ask_question': this.renderAskQuestion(evt); break;
      case 'error':
        // the brain refused this send because the session's previous turn still holds the
        // lock. The message was NOT processed: recover it (idle + auto-retry) instead of losing it.
        if (evt.code === 'turn_in_flight') { this.retryBusyTurn(); break; }
        // Main refused the send because a turn is genuinely still running on this stream.
        // Unlike turn_in_flight there is nothing to retry into: the pane is busy and stays busy.
        if (evt.code === 'stream_busy') { this.recoverBusySend(); break; }
        this.appendTool(`✗ ${evt.message}`); this.finishAsk(); break;
      case '_end': this.finishAsk(); break;

      // ── structural: canonical event → the single reducer (the live user bubble is drawn by ask(), so
      //    no 'user' kind is emitted here — re-emitting it would double the prompt) ──
      case 'direct': this.reduceEvent({ k: 'direct', agent: evt.agent }); break;
      // An installed voice add-on may read this lane's reply aloud; with none, ttsFeed is a no-op.
      case 'delta': this.reduceEvent({ k: 'delta', text: evt.text }); voice.ttsFeed(this, evt.text, false); this.workLabel('Responding…'); break;
      case 'tool_input': this.reduceEvent({ k: 'tool', id: evt.id, name: evt.name, input: evt.input }); break;
      case 'tool_result': this.reduceEvent({ k: 'result', id: evt.id, isError: evt.isError, result: evt.result }); break;
      case 'todos': this.reduceEvent({ k: 'todos', items: evt.items }); break;
      // Subagent work is a collapsible thread nested under the parent turn, via the
      // SAME primitives a reopen uses (live and reload render identically). agent_step feeds the thread body.
      case 'agent_spawn': this.reduceEvent({ k: 'spawn', id: evt.id, name: evt.name, desc: evt.desc, parent: evt.parent }); this.workLabel('Delegating to ' + evt.name + '…'); break;
      case 'agent_step': this.reduceEvent({ k: 'astep', id: evt.id, label: evt.label }); break;
      case 'agent_done': this.reduceEvent({ k: 'agent_done', id: evt.id, name: evt.name, isError: evt.isError, steps: evt.steps, tokens: evt.tokens }); break;
      case 'done':
        // the trailing done of a turn_in_flight-rejected stream must not render '✓ Done.'
        // (nothing ran); retryBusyTurn already returned the pane to idle and owns recovery.
        if (this.suppressDone) { this.suppressDone = false; this.finishAsk(); break; }
        this.busyRetries = 0; // a real completed turn ends any retry episode
        // The chat is BORN: the brain has written a file for this key, so from here a 404 on it
        // means deletion, not "never used". Persisted with the slot so restore can tell the two apart.
        // Set on the real done only — the suppressed turn_in_flight done above ran nothing.
        if (!this.born) { this.born = true; persistSlots(); }
        // A turn finishing under the operator's eyes is already read; main marks unread on
        // done, this clears it in the same beat. Any other lane keeps its unread until focused.
        if (this === focusedPane && !document.hidden) window.neleus.lane?.viewed?.(this.sessionKey);
        this.reduceEvent({ k: 'done', text: evt.text }); // no status live ⇒ the '✓ Done.' terminal
        voice.ttsFinish(this, evt.text); // flush this lane's trailing sentence; the speaker frees when its queue drains
        if (this.compactAfterDone) { this.compactAfterDone = false; this.clearCtx(); this.ctxPct = 0; this.ctxUsed = 0; this.ctxLimit = 0; this.ctxReported = false; reflectCtx(this); this.resumeId = null; this.sessionKey = mintChatKey(); this.born = false; seenSeq.set(this.streamId, 0); persistSlots(); this.persistDriver(); /* the compacted thread keeps its lane under the NEW key */ /* a compacted thread restarts fresh; clear the dedupe watermark + stale ctx meter. "Fresh" means a newly MINTED key, never a null one — a compacted pane stays persistable */ setSub('Compacted. Your next message starts a fresh, lean thread (the recap stays in this chat above).'); this.appendTool('↻ Compacted. The context is reset and the recap above stays in this chat. Continue when ready.'); }
        this.finishAsk();
        break;
    }
  }

  // ── THE events→DOM reducer ───────────────────────────────────────────────────────────────────────
  // ONE pure function from a canonical event to DOM + per-pane state. No I/O, no async, no network:
  // the live path feeds it mapped SSE, a reopen feeds it the persisted trail (steps[] or events[]),
  // so both directions render through identical code and cannot drift.
  //   turn_start                → reset the per-turn state
  //   user                      → the prompt bubble (reopen only; live draws it in ask())
  //   delta                     → progressive append into the open bubble (live)
  //   text                      → a whole coalesced bubble (reopen — one per live bubble-seal point)
  //   tool | result | todos     → tool line + diff / completion card / todo panel
  //   spawn | astep | agent_done→ the nested subagent thread
  //   direct                    → the "answering directly" line
  //   done                      → reconcileDone (the one terminal, live and reopened)
  // Why no drift: a live `delta` appends to the open bubble and a reopen `text` sets the whole bubble,
  // but the persisted text segment is the concatenation of exactly the deltas that streamed between the
  // SAME structural seals — so the resulting textContent is identical. Do not move where bubbles seal.
  reduceEvent(ev) {
    if (!ev || !ev.k) return;
    switch (ev.k) {
      case 'turn_start': this.boardCards.clear(); this.clearTodos(); this.bubbleSplit = false; this.curBubble = null; break;
      case 'user': this.addMsg(principalLabel(), 'user').textContent = ev.text || ''; break;
      case 'delta':
        if (ev.text) {
          if (!this.curBubble) { this.curBubble = renderBubble(this.addMsg('Neleus', 'neleus'), ''); }
          appendBubble(this.curBubble, ev.text); // re-renders the accumulated _raw — partial markdown resolves as it streams
          this.scrollDown();
        }
        break;
      case 'text': {
        this.sealBubble(); // no-op for the first segment; for later ones it records the split, exactly as live
        const b = renderBubble(this.addMsg('Neleus', 'neleus'), ev.text || '');
        b._fromText = true; // already final — reconcileDone must not re-write it (see there)
        this.curBubble = b;
        this.decorateBubble(b); // a reopened bubble is offered to the extension too
        break;
      }
      case 'tool': this.renderToolDetail(ev); break;
      case 'result': this.renderToolResult(ev); break;
      case 'todos': this.renderTodos(ev.items); break;
      case 'spawn': this.agentThreadStart(ev); break;
      case 'astep': this.agentThreadStep(ev); break;
      case 'agent_done': this.agentThreadDone(ev); break;
      case 'direct':
        if (this.curBubble) { const who = this.curBubble.parentElement?.querySelector('.who'); if (who) who.textContent = '↳ ' + ev.agent; }
        this.appendTool(`↳ ${ev.agent} is answering directly (bypassing orchestration)`);
        break;
      case 'done': this.reconcileDone(ev); break;
    }
  }

  // THE turn terminal, live and reopened, in one place.
  // Every turn shape gets an honest ending:
  //  (a) single live bubble + result text → reconcile to the final text (streamed ≈ final drift)
  //  (b) no bubble + result text (turn ended right after a tool line; the reply exists only in the
  //      result message) → a fresh Neleus bubble carrying it
  //  (c) no bubble + no usable text (tool-only turn, or a split turn with no trailing bubble) →
  //      '✓ Done.' so completion is never silent
  //  (d) an EMPTY trailing bubble + no result text → '✓ Done.' (its sealBubble drops the empty bubble)
  // A split turn whose trailing bubble holds streamed text keeps it — each bubble owns its own text.
  // `ev.status` is absent live (⇒ '✓ Done.'); a reopen passes the persisted turn status so a turn that
  // was killed mid-flight still reads '(interrupted)'.
  // (a) is skipped for a bubble rebuilt from a persisted {k:'text'} segment: that text IS the final text
  // (the brain flushes the trailing segment as the last text step), and re-writing textContent would
  // drop what decorateBubble just appended.
  reconcileDone(ev) {
    const text = ev.text || '';
    const marker = (ev.status === 'in-progress' || ev.status === 'interrupted') ? '(interrupted)' : '✓ Done.';
    const streamed = (this.curBubble && !this.curBubble._fromText) ? this.curBubble : null;
    if (!this.bubbleSplit && streamed && text) renderBubble(streamed, text);
    else if (!this.bubbleSplit && !this.curBubble && text) { this.curBubble = renderBubble(this.addMsg('Neleus', 'neleus'), text); }
    else if (!this.curBubble) this.appendDone(marker);
    else if (!text && !bubbleText(this.curBubble).trim()) this.appendDone(marker);
    if (this.curBubble) this.decorateBubble(this.curBubble);
    this.scrollDown(); // the final-text rewrite above can grow the bubble past the fold
  }

  renderToolResult(evt) {
    const sub = this.boardCards.get(evt.id);
    if (!sub) return; // no delegation card: nothing to show
    this.sealBubble(); // continuation after a subagent-completion card starts a fresh bubble below it
    const wrap = el('div', 'msg neleus'); const box = el('div', 'completion');
    const head = el('div', 'comp-head'); head.append(el('span', 'comp-caret', '▾')); head.append(el('span', 'comp-title', `${evt.isError ? '✗' : '✓'} ${sub.name || 'subagent'} finished`));
    const body = el('div', 'comp-body'); body.textContent = (evt.result || '').trim() || '(no summary returned)';
    box.append(head, body); head.addEventListener('click', () => box.classList.toggle('collapsed'));
    wrap.append(box); this.logEl.append(wrap); this.scrollDown();
    this.decorateBubble(body, evt.result);
  }

  // A finished bubble is offered to an installed extension, which may add to it. `extra` is text shown beside
  // the bubble that the bubble itself does not hold. With no such extension the bubble stays as rendered.
  decorateBubble(bubble, extra) {
    const decorate = feature('chat-bubble');
    if (!bubble || !decorate) return;
    const setText = (t) => { if (bubble._raw != null) renderBubble(bubble, t); else bubble.textContent = t; };
    const failed = (e) => console.error('[neleus] a chat bubble extension failed:', e);
    try { Promise.resolve(decorate({ bubble, extra, text: bubbleText(bubble), setText, grown: () => this.scrollDown() })).catch(failed); } catch (e) { failed(e); }
  }

  // One line per tool call. The core names a connector call; a lane an installed extension brings states its own
  // tools through the 'chat-tool-detail' feature: (name, input) -> { line, diff? } to show one, null to show none.
  renderToolDetail(evt) {
    if (!evt) return;
    let inp = {}; try { inp = JSON.parse(evt.input); } catch {}
    const name = String(evt.name);
    const named = feature('chat-tool-detail')?.(name, inp);
    if (named === null) return;
    const line = named?.line ?? (name.startsWith('mcp__') ? `🔌 ${name.split('__')[1]} · ${name.split('__')[2] || ''}`.trim() : '');
    if (!line) return;
    this.appendTool(line); this.workLabel(line);
    if (named?.diff) this.renderDiff(named.diff.removed, named.diff.added);
  }
  renderDiff(oldS, newS) {
    if (!oldS && !newS) return;
    const box = el('div', 'diff');
    const add = (text, cls, sign) => { for (const l of String(text).split('\n')) box.append(el('div', `dline ${cls}`, sign + l)); };
    if (oldS) add(oldS, 'del', '- '); if (newS) add(newS, 'add', '+ ');
    this.logEl.append(box); this.scrollDown();
  }

  finishAsk() {
    // Spinner lifecycle: the spinner is strictly derived from in-flight state,
    // so EVERY terminal event (done, error, turn_in_flight reject, _end/stream teardown) clears it —
    // even when asking is already false. A zombie spinner from a dead stream must not survive.
    // And so must a zombie SPEAKER: every terminal releases this lane's claim once its queue
    // drains, or a severed stream would hold the one set of speakers against every other lane forever.
    voice.ttsFinish(this, '');
    if (!this.asking) { this.sendEl.disabled = false; this.reflectWorking(); return; }
    this.asking = false; this.sendEl.disabled = false; this.reflectWorking();
    this.pendingAskId = null;      // a stale ask id would silently post the NEXT message as an answer to a dead question
    this.compactAfterDone = false; // consumed by the done-branch BEFORE finishAsk runs; never carries into another turn
    this.pendingCards = 0;         // unresolved-card count dies with the turn
    this.inputEl.focus();
    // Turn supersession guard — deliver everything queued mid-turn as the NEXT turn (one joined message).
    // Deferred a beat so the old stream's trailing '_end' drains first (a no-op now that asking=false) —
    // an instant re-send would race it and get the fresh turn's spinner killed. Reuses send() wholesale
    // (bang/@-routing, bubbles, guard) and preserves whatever is currently typed.
    if (this.queuedTexts.length) {
      setTimeout(() => {
        if (this.asking || !this.queuedTexts.length) return; // a turn started meanwhile → the queue flushes at ITS end
        const queued = this.queuedTexts.join('\n'); this.queuedTexts = [];
        const typed = this.inputEl.value;
        this.inputEl.value = queued; this.send();
        this.inputEl.value = typed; this.growComposer();
      }, 250);
    }
  }

  // the brain answered this send with error {code:'turn_in_flight'}: the previous turn
  // still held the session lock, and THIS message was never processed. Recovery contract: the pane
  // returns to idle immediately, the text is NEVER lost, and we retry automatically with backoff
  // (1s, 3s, 3s) instead of telling the owner to resend. If all retries are refused, the text is restored
  // into the composer with a visible notice.
  retryBusyTurn() {
    const text = this.lastSentText || '';
    this.suppressDone = true; // the refused stream's trailing done must not render '✓ Done.'
    this.finishAsk(); // idle NOW — asking=false, spinner cleared (queuedTexts is empty here, so no auto-flush fires)
    this.busyRetries = (this.busyRetries || 0) + 1;
    if (!text || this.busyRetries > 3) {
      this.busyRetries = 0;
      if (text) { this.inputEl.value = this.inputEl.value ? text + '\n' + this.inputEl.value : text; this.growComposer(); }
      this.appendTool('✗ this chat stayed busy after 3 retries. Your message was NOT sent and is restored in the composer below.');
      return;
    }
    const delay = this.busyRetries === 1 ? 1000 : 3000;
    this.appendTool(`⏳ the previous turn is still wrapping up, retrying automatically in ${delay / 1000}s (attempt ${this.busyRetries}/3)…`); // sealBubble inside drops the refused send's empty reply bubble
    setTimeout(() => {
      if (this.asking) { this.queuedTexts.push(text); return; } // a newer turn started meanwhile → deliver at its end
      this.resend(text);
    }, delay);
  }
  // Main's destruction-site refusal. The pane's `asking` was wrong (that is the only way a
  // send reaches main while a turn runs), so the honest recovery is to make it right and give the message
  // back rather than lose it. Deliberately NOT retryBusyTurn(): that clears `asking` and auto-retries,
  // which here would blank the spinner over a turn that is genuinely still streaming, then bounce again.
  // Deliberately NOT queuedTexts either: send() already drew this text's bubble, and the queue flush
  // redraws it — the message would appear twice. The composer is the one place it can wait visibly.
  recoverBusySend() {
    const text = this.lastSentText || '';
    this.asking = true; this.sendEl.disabled = true; this.reflectWorking(); // the turn IS running: stay busy
    this.appendTool('⏳ a turn is still running in this chat, so your message was NOT sent. It is back in the composer and Send unlocks when the turn ends.'); // seals the refused send's empty reply bubble
    if (text) { this.inputEl.value = this.inputEl.value ? text + '\n' + this.inputEl.value : text; this.growComposer(); }
  }
  // Re-issue a refused message on the SAME session without redrawing the user bubble (it already
  // rendered when send() first fired). Same per-turn state reset as send(), minus the DOM writes.
  resend(text) {
    this.asking = true; this.sendEl.disabled = true; this.reflectWorking(); activeTurnPane = this;
    this.lastSentText = text; this.suppressDone = false;
    this.bubbleSplit = false;
    if (!this.curBubble) { this.curBubble = renderBubble(this.addMsg('Neleus', 'neleus'), ''); }
    seenSeq.set(this.streamId, 0); // the same watermark reset every fresh turn performs
    window.neleus.brain.ask({ streamId: this.streamId, message: text, sessionKey: this.sessionKey, resumeId: this.resumeId, origin: 'chat', driver: this.driver, ...(this.model ? { model: this.model } : {}) });
  }

  // per-pane "working" indicator (spinner + rotating status), inserted above this pane's composer
  workEl() {
    let w = this.el.querySelector('.working');
    if (!w) {
      w = el('div', 'working'); w.hidden = true;
      w.append(el('span', 'spinner')); w.append(el('span', 'working-label'));
      // STOP. Without it the only ways to halt a turn would be closing the pane or restarting the
      // brain (both destructive), and the apparent workaround — send again — is the defect.
      const stop = el('button', 'work-stop', '⏹ Stop');
      stop.title = 'Interrupt this turn';
      stop.addEventListener('click', () => this.stopTurn());
      w.append(stop);
      const composer = this.el.querySelector('.composer'); composer.parentElement.insertBefore(w, composer);
    }
    return w;
  }
  // ── Slash palette ──────────────────────────────────────────────────────────
  slashPopEl() { return this.el.querySelector('.slash-pop'); }
  hideSlashPop() { const p = this.slashPopEl(); if (p) { p.hidden = true; p.innerHTML = ''; } }
  updateSlashPop() {
    const p = this.slashPopEl(); if (!p) return;
    const v = this.inputEl.value;
    // Only a leading-slash FIRST token drives the palette; once a space follows a full command name the
    // operator is typing arguments and the list would just cover the log.
    const m = v.match(/^\/([a-z]*)$/i);
    if (!m) { this.hideSlashPop(); return; }
    const q = m[1].toLowerCase();
    const hits = SLASH_COMMANDS.filter((c) => c.name.startsWith(q));
    if (!hits.length) { this.hideSlashPop(); return; }
    p.innerHTML = '';
    for (const c of hits) {
      const row = el('div', 'slash-row');
      row.append(el('span', 'slash-name', `/${c.name}`), ' ', el('span', 'slash-args', c.args), el('span', 'slash-desc', c.desc));
      row.addEventListener('click', () => {
        // Click completes, never executes: the operator's Enter stays the ONLY trigger for a command,
        // exactly like the send button — no palette row is a one-click state change.
        this.inputEl.value = `/${c.name}${c.args ? ' ' : ''}`;
        this.inputEl.focus(); this.updateSlashPop();
      });
      p.append(row);
    }
    p.hidden = false;
  }
  runSlash(text) {
    const m = text.match(/^\/(\S*)\s*([\s\S]*)$/);
    const name = (m?.[1] || '').toLowerCase(); const arg = (m?.[2] || '').trim();
    this.appendTool(`⌘ ${text}`);
    const cmd = SLASH_COMMANDS.find((c) => c.name === name);
    if (!cmd) {
      this.appendTool(`✗ unknown command “/${name}”: nothing was sent to the brain. Available: ${SLASH_COMMANDS.map((c) => '/' + c.name).join(' · ')}`);
      return;
    }
    cmd.run(this, arg);
  }
  async cmdAgents() {
    await loadAgentRoster();
    this.appendTool(agentRoster.length
      ? `👥 Specialists: ${agentRoster.join(', ')}. Address one with @<name> <task>.`
      : '👥 Roster unavailable. Is the brain up?');
  }
  cmdBrain(arg) {
    const want = (arg || '').toLowerCase();
    if (!HARNESS) { this.appendTool('✗ This install runs the governed lane only: there is no other lane to switch to.'); return; } // say the floor, never fake the flip
    if (want && !isLane(want)) { this.appendTool(`✗ /brain takes “${HARNESS}” or “neleus” (or nothing to toggle).`); return; }
    const next = want || (this.driver === HARNESS ? 'neleus' : HARNESS);
    if (next === this.driver) { this.appendTool(`🧠 This chat already runs on ${laneDescription(next)}.`); return; }
    this.applyDriver(next);
    this.appendTool(`🧠 This chat now runs on ${laneDescription(next)}.`);
  }
  cmdBuild(arg) {
    const want = (arg || '').toLowerCase();
    if (want && want !== 'on' && want !== 'off') { this.appendTool('✗ /build takes “on” or “off” (or nothing to toggle).'); return; }
    if (want === 'on' && this.buildArmed) { this.appendTool('🔓 Build mode is already on for this chat.'); return; }
    if (want === 'off' && !this.buildArmed) { this.appendTool('🔒 Build mode is already off for this chat.'); return; }
    // The Build BUTTON's exact path: arming opens the same confirm panel (and TOTP when enrolled),
    // disarming is the same immediate off. No brain round-trip happens here that the button doesn't make.
    this.onBuildClick();
  }
  cmdStop() {
    if (!this.asking) { this.appendTool('⏹ No turn is running in this chat.'); return; }
    this.stopTurn();
  }
  cmdNew() {
    if (this.asking) { this.appendTool('✗ A turn is still running: /stop it or let it finish before starting a fresh chat.'); return; }
    this.newChat();
  }
  // ── Lifecycle commands ───────────────────────────────────────
  // /clear — the PROVIDER's memory of this chat, not the chat. The transcript is untouched on disk and
  // reads back through /resume; what goes is the lane's resume handle (and, on the sovereign lane, the
  // gateway-side history via the generation bump). Eager, durable and lane-resolved SERVER-side by
  // the reset endpoint — this surface never guesses which lane a chat is locked to.
  async cmdClear() {
    if (this.asking) { this.appendTool('✗ A turn is still running: /stop it or let it finish before clearing the context.'); return; }
    if (!this.sessionKey) { this.appendTool('✗ This chat has no key yet, so there is nothing to clear.'); return; }
    const key = this.sessionKey;
    let r; try { r = await window.neleus.brain.sessions.reset(key); } catch (e) { r = { error: String(e?.message || e) }; }
    // The two refusals are DIFFERENT outcomes and must read differently: 409 means the reset did not
    // happen (say so, keep the handle), 404 means there is no record to reset — a chat that has never
    // completed a turn is already as fresh as this command can make it.
    if (r?.error === 'turn_in_flight') { this.appendTool('✗ The brain is still finishing a turn on this chat, so the context was NOT cleared. /stop it or wait, then /clear again.'); return; }
    if (!r?.ok && r?.error !== 'not found') { this.appendTool('✗ clear failed: ' + (r?.error || 'brain unreachable') + '. The context was NOT cleared.'); return; }
    // Only now is the renderer-side handle safe to drop (a refused reset that wiped the handle would
    // leave the chat resuming nothing for a reset that never ran).
    this.resumeId = null;
    seenSeq.set(this.streamId, 0);
    this.logEl.innerHTML = ''; this.curBubble = null; this.bubbleSplit = false; this.boardCards.clear(); this.clearTodos(); this.liveTurn = null;
    // Zeroed, not hidden: the LIMIT survives (the model did not change), so the bar reads a truthful
    // "0 / <limit>" — visible proof the window is empty rather than the absence of a meter.
    // The cached record is REPLACED rather than removed (not clearCtx() alone): an
    // empty provider context is a MEASURED fact, and dropping the cache would make the meter come back
    // from a reload reading "n/a — not reported" — unknown, when we know it is zero. persistCtx()
    // overwrites the key outright, so there is deliberately no clearCtx() call to undo first.
    this.ctxPct = 0; this.ctxUsed = 0; this.ctxReported = true; this.persistCtx(); reflectCtx(this);
    persistSlots();
    this.appendTool('↻ context cleared. The full transcript is still saved; /resume this chat to read it back');
    // The Autonomous fail-safe, the same rule a resumed chat obeys: an Autonomous tier is standing permission granted
    // against a state of mind that no longer exists. Memory changed hands — ask again rather than carry it.
    if (this.tier === 'autonomous') {
      this.appendTool('⚠ Autonomous was on for this chat, and the brain’s memory of it has just been cleared. Confirm it again to keep it.');
      if (confirmAutonomous()) this.applyTier('autonomous');
      else { this.applyTier('guarded'); this.appendTool('🛡 back to Guarded: this chat asks before it acts.'); }
    }
  }
  // /exit — close the CHAT, terminal-chat semantics. The record stays on disk; what ends is this surface's
  // hold on it. Every teardown the pane owes happens here, in dependency order.
  cmdExit() {
    if (this.asking) { this.appendTool('✗ A turn is still running: /stop first, then /exit.'); return; }
    this.closeChat();
  }
  closeChat() {
    const oldKey = this.sessionKey;
    // Captured BEFORE newChat() resets it. A chat that never completed a turn has no file on disk
    // (the brain's ENOENT/404 semantics), so promising "/resume brings it back" would be an
    // announce-X-do-Y claim in the one command whose whole job is honest lifecycle.
    const wasBorn = this.born;
    this.queuedTexts = [];                                   // …nothing fires into whatever comes next
    try { window.neleus.brain.abort(this.streamId); } catch {} // belt-and-braces: no turn should be live here
    // The build gate is armed on the BROKER's session for the old key and would outlive this pane's hold
    // on it — a chat left write-armed is exactly the state that must not survive being closed.
    if (this.buildArmed && oldKey) { try { window.neleus.brain.build.set(false, null, oldKey); } catch {} }
    this.clearCtx(oldKey);
    // Register semantics: a closed lane LEAVES THE REGISTER — the record stays on disk and
    // /resume reopens it. The last lane is never removed (removePane's own floor), so it recycles
    // into a fresh chat instead.
    if (panes.length > 1) { removePane(this); return; }
    this.newChat();
    setSub(wasBorn
      ? 'Chat closed. The record is saved; /resume brings it back.'
      : 'Chat closed. It had no completed turn, so there is no record to resume and nothing was saved.');
  }
  // /resume — the picker, or a direct hit. Exactly one search hit opens it; anything else opens the
  // picker pre-filtered, so a miss never silently does nothing and an ambiguous query never guesses.
  async cmdResume(arg) {
    const q = String(arg || '').trim();
    if (!q) { toggleResumePicker(this); return; }
    let r; try { r = await window.neleus.brain.sessions.search(q); } catch { r = null; }
    if (!r || r.error) { this.appendTool('✗ search failed: ' + (r?.error || 'brain unreachable')); return; }
    const hits = r.hits || [];
    if (hits.length === 1) { resumeInto(this, hits[0].key); return; }
    this.appendTool(hits.length
      ? `🔎 ${hits.length} conversations match “${q}”. Pick one.`
      : `🔎 nothing matches “${q}”. Browse instead.`);
    renderResumePicker(this, q);
  }

  // BOTH lanes stop for real. Aborting the stream closes the response socket; the harness branch answers
  // with `q.interrupt()`, and the sovereign branch with a runtime cancel — bridge-stdin
  // {t:'cancel'} → ACP session/cancel → the gateway's own chat.abort — plus AUTO-DENY of any pending
  // approval card. A sovereign stop leaves the bridge tree gone, the status `interrupted` and the next
  // turn's gate intact. Per the inert-control doctrine, a Stop that
  // cannot fire must stay visibly gated instead.
  canStop() { return true; }
  stopTurn() {
    if (!this.asking || !this.canStop()) return;
    try { window.neleus.brain.abort(this.streamId); } catch {}
    // Say what actually happened. The brain's `finally` still runs and finalizes this turn as
    // `interrupted`, so the session file and this line agree — reopening the chat shows the same thing.
    this.appendTool('⏹ stopped: the turn was interrupted. Nothing further will arrive for it.');
    this.queuedTexts = []; // stopping means stopping: a queued follow-up must not fire off the back of it
    this.finishAsk();
  }
  // Zombie spinner: `.working { display:flex }` in styles.css overrides the UA's
  // [hidden]{display:none} (author origin wins), which would make every hide call here visually
  // INERT — so styles.css carries an explicit .working[hidden] rule, AND this is hardened here: visibility is STRICTLY DERIVED from ONE predicate, re-evaluated after every
  // state change — never paired show/hide calls that can desync.
  workingNow() { return this.asking && this.pendingCards === 0; } // in-flight AND the ball is not with the operator
  reflectWorking() {
    const w = this.workEl(); const on = this.workingNow(); w.hidden = !on;
    // Derived, never toggled in pairs — same rule as the indicator itself. A Stop that is visible while
    // the lane cannot honour it is worse than no Stop at all.
    const stop = w.querySelector('.work-stop'); if (stop) stop.hidden = !this.canStop();
    if (this === visibleLane()) reflectChatbar(); // the shared bar's Stop mirrors the visible lane's in-flight state
    this.scrollDown(); // the row appearing shrinks the log viewport — keep the pinned bottom line visible
    if (!on) { this.workConcrete = false; if (this.workTimer) { clearInterval(this.workTimer); this.workTimer = null; } return; }
    if (!this.workTimer) { // off→on transition: fresh rotating label until a concrete one lands
      this.workConcrete = false; const lbl = w.querySelector('.working-label'); lbl.textContent = WORK_WORDS[0] + '…';
      let i = 1; this.workTimer = setInterval(() => { if (!this.workConcrete) lbl.textContent = WORK_WORDS[i++ % WORK_WORDS.length] + '…'; }, 2500);
    }
  }
  workLabel(text) { this.reflectWorking(); if (!this.workingNow()) return; this.workConcrete = true; this.workEl().querySelector('.working-label').textContent = text; } // label rides ON TOP of the derived visibility — it can never force the indicator on

  // Context occupancy: stored AND rendered per pane. Each pane owns the meter in its own header,
  // so every open chat keeps its own %/fill current regardless of which pane is focused.
  updateContext(evt) { this.ctxPct = Math.max(0, Math.min(100, Math.round(evt.pct || 0))); this.ctxUsed = evt.used || 0; this.ctxLimit = evt.limit || 0; this.ctxReported = true; reflectCtx(this); this.persistCtx(); }
  // Persist/restore the pane's last-known context so the meter paints on reload
  // for an idle/resumed chat, not just after its next turn completes. Keyed by sessionKey (mirrors the
  // 'neleus.tier.<key>' idiom); guarded so a pre-session (null/temp key) pane never writes a stray entry.
  // Gated on `ctxReported`, not on a non-zero pct: a chat sitting at a genuine 0% (just cleared)
  // is a fact worth persisting, and a non-zero guard would silently drop it as if nothing had been measured.
  persistCtx() { if (!this.sessionKey || !this.ctxReported) return; try { localStorage.setItem('neleus.ctx.' + this.sessionKey, JSON.stringify({ pct: this.ctxPct, used: this.ctxUsed, limit: this.ctxLimit })); } catch {} }
  restoreCtx() { this.ctxPct = 0; this.ctxUsed = 0; this.ctxLimit = 0; this.ctxReported = false; if (!this.sessionKey) { reflectCtx(this); return; } try { const raw = localStorage.getItem('neleus.ctx.' + this.sessionKey); if (raw) { const c = JSON.parse(raw); this.ctxPct = Math.max(0, Math.min(100, Math.round(c.pct || 0))); this.ctxUsed = c.used || 0; this.ctxLimit = c.limit || 0; this.ctxReported = true; } } catch {} reflectCtx(this); }
  clearCtx(key) { const k = key || this.sessionKey; if (!k) return; try { localStorage.removeItem('neleus.ctx.' + k); } catch {} }
  // The MODEL truth, cached per chat exactly as the meter is. `evt.model` is the server's echo of
  // what actually ran, so it is only known after a turn; without this cache a reopened chat's bar
  // would fall back to the catalogue's first entry, which is a guess dressed as a readout. Not cleared on
  // close: it is the last true statement about THAT key, and a fresh chat always mints a new one.
  persistModel() { if (!this.sessionKey || !this.model) return; try { localStorage.setItem('neleus.model.' + this.sessionKey, this.model); } catch {} }
  restoreModel() { this.model = null; if (!this.sessionKey) return; try { this.model = localStorage.getItem('neleus.model.' + this.sessionKey) || null; } catch {} }

  // boardCards only maps spawn-id → name so the inline completion card
  // and the ✓ done-line can badge which specialist finished.
  boardSpawn(evt) { if (!this.boardCards.has(evt.id)) this.boardCards.set(evt.id, { name: evt.name }); }

  // Nested subagent thread. ONE primitive set shared by the live path and replaySteps
  // so a reopened turn's DOM matches what streamed. Reuses the .completion/comp-head/comp-caret collapsible
  // (same structure as renderToolResult); the body carries one .astep line per subagent step.
  agentThreadStart(evt) {
    const wrap = el('div', 'msg neleus'); const box = el('div', 'completion agent-thread');
    const head = el('div', 'comp-head'); head.append(el('span', 'comp-caret', '▾')); head.append(el('span', 'comp-title', `⚙ ${evt.name}${evt.desc ? ' — ' + evt.desc : ''}`));
    const body = el('div', 'comp-body');
    box.append(head, body); head.addEventListener('click', () => box.classList.toggle('collapsed'));
    wrap.append(box); this.logEl.append(wrap); this.scrollDown();
    const cur = this.boardCards.get(evt.id) || {}; cur.name = evt.name; cur.box = box; cur.body = body; this.boardCards.set(evt.id, cur);
  }
  agentThreadStep(evt) {
    const c = this.boardCards.get(evt.id); if (!c || !c.body) return;
    c.body.append(el('div', 'astep', evt.label || ''));
    this.scrollDown();
  }
  agentThreadDone(evt) {
    const c = this.boardCards.get(evt.id); const nm = c?.name || evt.name || 'subagent';
    const summary = `${evt.isError ? '✗' : '✓'} ${nm} finished: ${evt.steps} steps · ${evt.tokens} tok`;
    if (c && c.box) { const t = c.box.querySelector('.comp-title'); if (t) t.textContent = summary; c.box.classList.add('collapsed'); }
    else this.appendDone(summary); // no thread box (defensive) — fall back to a plain done line
    this.sealBubble(); // seal on agent_done so post-delegation text opens a fresh bubble below (no-op during replay: curBubble is null)
  }

  clearTodos() { const t = this.el.querySelector('.todos'), h = this.el.querySelector('.todos-head'); if (t) { t.innerHTML = ''; t.hidden = true; } if (h) h.hidden = true; }
  renderTodos(items) {
    const t = this.el.querySelector('.todos'), h = this.el.querySelector('.todos-head'); if (!t) return;
    const list = Array.isArray(items) ? items : []; if (!list.length) { this.clearTodos(); return; }
    h.hidden = false; t.hidden = false; t.innerHTML = '';
    for (const it of list) { const status = it.status || 'pending'; const row = el('div', `todo ${status}`); row.append(el('span', 'todo-ico', status === 'completed' ? '✓' : status === 'in_progress' ? '▸' : '○')); row.append(el('span', 'todo-text', (status === 'in_progress' && it.activeForm) ? it.activeForm : (it.content || ''))); t.append(row); }
  }

  renderPermission(evt) {
    this.sealBubble(); // the agent's response above is final; continuation streams below this card
    this.cardOpened(); // the ball is with the operator — no spinner while waiting on a human decision (counted)
    const wrap = el('div', 'msg neleus'); const p = el('div', 'perm'); p.dataset.id = evt.id;
    p.append(el('div', 'perm-head', `Approval needed (${evt.kind || 'action'}): ${evt.tool}${evt.target ? ' → ' + evt.target : ''}`));
    // The protected class (broker trustPath): named on the card, and never offered as "approve all".
    if (evt.riskClass) p.append(el('div', 'perm-head', `This ${evt.riskClass}.`));
    if (evt.preview) { const pre = el('pre'); pre.textContent = evt.preview; p.append(pre); }
    const btns = el('div', 'perm-btns'); const approve = el('button', 'approve', 'Approve'); const deny = el('button', 'deny', 'Deny');
    approve.addEventListener('click', () => { window.neleus.brain.permission(evt.id, 'approve'); this.markPerm(p, 'approved'); });
    deny.addEventListener('click', () => { window.neleus.brain.permission(evt.id, 'deny'); this.markPerm(p, 'denied'); });
    btns.append(approve); btns.append(deny);
    // "Approve all like this" — approve now AND arm a standing auto-approve for this KIND (until disarmed).
    if (KIND_LABEL[evt.kind] && !evt.riskClass) {
      const all = el('button', 'approve-all', `Approve all ${KIND_LABEL[evt.kind]}`);
      all.title = `Auto-approve all ${KIND_LABEL[evt.kind]} this session (disarm from the ⚡ chip up top)`;
      all.addEventListener('click', () => { window.neleus.brain.permission(evt.id, 'approve'); setAutoApprove(evt.kind, true, this.sessionKey); this.markPerm(p, `approved · auto-approving ${KIND_LABEL[evt.kind]} in this chat`); });
      btns.append(all);
    }
    p.append(btns);
    wrap.append(p); this.logEl.append(wrap); this.scrollDown();
  }
  markPerm(p, label) { p.classList.add('resolved'); const b = p.querySelector('.perm-btns'); if (b) b.replaceChildren(el('span', 'muted', label)); this.cardResolved(); } // decision made → spinner back on ONLY once no other card is pending
  // Spinner honesty across MULTIPLE pending cards: one resolve must not relight the spinner while
  // another permission/ask card still waits on the owner. Count unresolved cards per pane; the spinner may
  // only relight when the count returns to zero (and goes dark whenever it rises above zero).
  cardOpened() { this.pendingCards = (this.pendingCards || 0) + 1; this.reflectWorking(); }
  cardResolved() { this.pendingCards = Math.max(0, (this.pendingCards || 0) - 1); this.reflectWorking(); }
  resolvePermission(evt) { const p = this.logEl.querySelector(`.perm[data-id="${evt.id}"]`); if (p && !p.classList.contains('resolved')) this.markPerm(p, evt.decision?.toLowerCase() || 'resolved'); }

  renderAskQuestion(evt) {
    this.sealBubble(); // close the bubble above so the post-answer continuation lands below this card
    this.cardOpened(); // waiting on the operator's answer — spinner off until they reply (counted)
    const wrap = el('div', 'msg neleus'); const box = el('div', 'perm askq'); box.dataset.id = evt.id;
    box.append(el('div', 'perm-head', 'Neleus needs your input'));
    const picks = [];
    for (const q of (evt.questions || [])) {
      const qd = el('div', 'askq-q'); const sel = new Set(); picks.push({ q, sel });
      if (q.header) qd.append(el('div', 'askq-label', q.header));
      qd.append(el('div', 'askq-text', q.question));
      const opts = el('div', 'askq-opts');
      for (const opt of (q.options || [])) {
        const b = el('button', 'askq-opt', opt);
        b.addEventListener('click', () => { if (q.multiSelect) { if (sel.has(opt)) { sel.delete(opt); b.classList.remove('sel'); } else { sel.add(opt); b.classList.add('sel'); } } else { sel.clear(); sel.add(opt); [...opts.children].forEach((c) => c.classList.remove('sel')); b.classList.add('sel'); } });
        opts.append(b);
      }
      qd.append(opts); box.append(qd);
    }
    const btns = el('div', 'perm-btns'); const send = el('button', 'approve', 'Send answer');
    // (The Send-answer path must relight the spinner like the composer Discuss path does;
    // cardResolved() in the click handler below covers it, gated on the pending-card count.)
    send.addEventListener('click', () => { const answer = picks.map(({ q, sel }) => `${q.header || q.question}: ${[...sel].join(', ') || '(no choice)'}`).join('\n'); window.neleus.brain.answer(evt.id, answer); if (this.pendingAskId === evt.id) this.pendingAskId = null; box.classList.add('resolved'); btns.innerHTML = '<span class="muted">answer sent</span>'; this.cardResolved(); }); // answer sent → the turn resumes: spinner back on once no card is pending
    const discuss = el('button', 'btn-discuss', 'Discuss / none of these');
    discuss.addEventListener('click', () => { this.pendingAskId = evt.id; box.classList.add('discussing'); if (!box.querySelector('.askq-hint')) box.append(el('div', 'askq-hint', '↳ Type your reply in the composer below. It goes back as your answer and Neleus continues.')); this.sendEl.disabled = false; this.inputEl.focus(); });
    const discWrap = el('div', 'askq-discuss'); discWrap.append(discuss);
    btns.append(send); box.append(btns); box.append(discWrap);
    wrap.append(box); this.logEl.append(wrap); this.scrollDown();
  }

  // A replayed turn is a RUNNING turn. Restoring the content without setting `asking` would bring
  // the pane back looking idle: the spinner off, Send enabled, and the composer's in-flight guard
  // unable to fire. The next keystroke would then sever the running turn AND itself be refused with
  // `turn_in_flight` — two losses from one keystroke, and dev live-reload fires on any renderer/
  // save, so an agent editing the renderer would trip this on the owner mid-turn.
  //
  // Marking BEFORE the replay is what makes this self-clearing rather than a second piece of state to
  // keep in sync: main only journals turns that are still in flight, and every terminal event in that
  // journal (`done`, `error`, `_end`) already routes through finishAsk(). If the turn ended between the
  // attach snapshot and this call, its terminal event arrives in the boot buffer moments later and
  // clears it there. Nothing has to decide when the turn is over twice.
  markInFlightFromReplay() {
    this.asking = true; this.sendEl.disabled = true; activeTurnPane = this;
    this.reflectWorking();
  }
  // Remove the unfinished turn this pane rendered from disk, so the live replay of that SAME
  // turn redraws it instead of appending a second copy below it. Everything from the turn's first child
  // onwards goes: a turn is a prompt bubble plus a reply plus any tool lines, and they are contiguous
  // because it is the LAST turn in the log. Only ever called on the 'trim' verdict.
  trimLiveTurn() {
    const from = this.liveTurn?.from;
    this.liveTurn = null;
    if (!Number.isInteger(from) || from < 0) return;
    while (this.logEl.children.length > from) this.logEl.lastElementChild.remove();
    this.curBubble = null; this.bubbleSplit = false; this.boardCards.clear();
  }
  // The brain still has a turn running for this chat, but main has no journal to replay (its heap died
  // with a restart, or failStream dropped it when the socket broke). Show the truth — busy, and why —
  // and NEVER auto-resend (re-running tool calls that already took effect is the owner's
  // call). The busy state is polled off, not left to hope: an unclearable spinner is its own defect.
  markBusyFromBrain() {
    if (this.asking) return;
    this.asking = true; this.sendEl.disabled = true; this.reflectWorking();
    this.appendTool('⏳ this chat is still running in the brain, but the live output can’t be replayed here. It unlocks the moment the turn ends.');
    const started = Date.now();
    const poll = async () => {
      if (!this.asking) return; // a real event took over (or the user aborted) — the spinner is theirs now
      let report = null;
      try { report = await window.neleus.brain.turns(); } catch {}
      const busy = brainBusyVerdict({ report, chatKey: this.sessionKey });
      if (busy === false) { this.appendTool('✓ the running turn finished. Reopen this chat to see it.'); this.finishAsk(); return; }
      // busy === null is UNKNOWN, not idle: keep waiting rather than clearing on a failed probe. The
      // wall-clock cap is the backstop so an unanswerable brain can't hold the composer hostage forever.
      if (Date.now() - started > 15 * 60 * 1000) { this.appendTool('⚠ gave up waiting on the brain and unlocked. Check the chat before resending.'); this.finishAsk(); return; }
      setTimeout(poll, 4000);
    };
    setTimeout(poll, 4000);
  }
  // Result triage: 'ok' | 'gone' | 'transient'. brainJson NEVER rejects on transport failure
  // (it resolves { error: 'brain unreachable: …' }), and the brain's GENUINE missing-session shape is
  // exactly { error: 'not found' } (apps/brain/server.mjs GET /api/sessions/:key). Only that shape may be
  // treated as deletion — anything else error-shaped is a blip and must not cost the slot its key.
  // Replay a persisted steps[] trail through the SAME primitives the live path uses,
  // so a reopened turn's DOM matches what streamed. Each text segment owns its own bubble — exactly as the
  // mid-turn flushes sealed them live.
  // steps[] IS the canonical event vocabulary, so a replay is just the reducer over the
  // trail followed by the turn's terminal. Per-turn state starts as a fresh turn does: curBubble null (so
  // the first sealBubble early-returns) and bubbleSplit false.
  replaySteps(msg) {
    this.curBubble = null; this.bubbleSplit = false;
    for (const s of (msg.steps || [])) this.reduceEvent(s);
    this.reduceEvent({ k: 'done', text: msg.text, status: msg.status });
  }
  async openSession(key) {
    // ABSENT vs UNREADABLE — the one distinction that decides whether a conversation survives. Classified
    // in packages/shared/slot-gate.mjs so the refusal is testable; 'gone' (the only key-dropping verdict) needs the
    // brain's explicit 404, and a success needs a positive session shape — `{}` from an unparseable body
    // must not render as an empty chat and null the slot.
    let s, threw = false;
    try { s = await window.neleus.brain.sessions.get(key); } catch { threw = true; }
    const verdict = classifySessionRead(s, { threw });
    if (verdict !== 'ok') return verdict;
    voice.ttsCancelOwn(this); // loading another thread into this lane stops this lane's speech, never another's
    seenSeq.set(this.streamId, 0); // switching sessions on a stable streamId must not carry the prior thread's dedupe watermark
    this.logEl.innerHTML = ''; this.boardCards.clear(); this.clearTodos(); this.liveTurn = null;
    // A session that carries an event log renders straight through the ONE reducer. Legacy
    // sessions (messages[] only) keep the path below.
    if (Array.isArray(s.events)) {
      // ⚠ NELEUS_EVENTLOG path — no liveTurn is recorded here, so the boot overlay has nothing to
      // reconcile against and a mid-turn reload would draw the running turn twice. The flag is OFF and
      // has its own reasons to stay off (deleteSession unlinks only .json, so a deleted chat resurrects
      // from its .jsonl). Flipping it means teaching this branch to report its trailing turn_start first.
      this.curBubble = null;
      for (const ev of s.events) this.reduceEvent(ev);
    } else {
    // Remember WHERE each turn's rendering starts, so the boot overlay can remove an
    // unfinished one rather than draw it a second time. session-store writes the in-progress placeholder
    // at turn START, so a mid-turn reload always renders the running turn here first, as "(interrupted)";
    // main's journal is then about to replay that same turn live. Index-into-logEl (not element handles)
    // because a turn is several children — the prompt bubble, the reply, any tool lines.
    const turnStartAt = new Map(); // turnId → index of its first child in logEl
    let pairStart = 0;   // …and a positional fallback for legacy messages that carry no turnId at all
    let lastNeleus = null;
    for (const msg of (s.messages || [])) {
      if (msg.turnId != null && !turnStartAt.has(msg.turnId)) turnStartAt.set(msg.turnId, this.logEl.children.length);
      if (msg.role === 'user') { pairStart = this.logEl.children.length; this.addMsg(principalLabel(), 'user').textContent = msg.text || ''; continue; }
      lastNeleus = msg;
      // A persisted render trail reopens via the SAME live primitives (visual == actual).
      // GUARDED on msg.steps presence so legacy sessions (no steps) render as plain bubbles.
      if (Array.isArray(msg.steps) && msg.steps.length) this.replaySteps(msg);
      else {
        // Never a blank Neleus bubble on reopen: a tool-only/interrupted turn persisted no
        // text, so render its status marker (in-progress ⇒ the brain was killed mid-turn) instead of an empty bubble.
        const marker = (msg.status === 'in-progress' || msg.status === 'interrupted') ? '(interrupted)' : '✓ Done';
        renderBubble(this.addMsg('Neleus', 'neleus'), msg.text || marker);
      }
      if (Array.isArray(msg.todos)) this.renderTodos(msg.todos); // restore the last todos snapshot into the panel
    }
    // The trailing placeholder — and ONLY a trailing one — can be the turn that is still running. An
    // 'interrupted' status is a FINISHED record (finalizeTurn wrote it), so it is deliberately not
    // claimed here: trimming it would delete a real, closed turn from the log.
    if (lastNeleus && lastNeleus.status === 'in-progress') {
      const from = lastNeleus.turnId != null ? turnStartAt.get(lastNeleus.turnId) : pairStart;
      this.liveTurn = { id: lastNeleus.turnId ?? null, from: from ?? pairStart };
    }
    }
    this.curBubble = null; // a reopened log is closed: the next live delta opens its own bubble
    // A session that reads back from the brain has a file, so it is born by definition.
    this.sessionKey = s.key; this.resumeId = s.resumeId || null; this.born = true;
    this.title = s.title || 'Neleus'; // the shared bar prints the lane's name; a resumed chat is named by its record
    this.restoreModel(); // this chat's LAST OBSERVED model, not a catalogue guess; the next session echo restates the truth
    // The durable lane lock (the server binds it into the record on the first persisted turn). Kept so
    // the resume gesture can warn when this install cannot run the brain that holds the chat's memory.
    this.lockedLane = typeof s.lane === 'string' ? s.lane : null;
    this.pendingSlotKey = null; // a real session owns this pane's slot now
    this.restoreCtx(); // paint the last-known context meter immediately — an idle/resumed chat shouldn't wait for its next turn
    this.closeBuildPanel(); this.buildArmed = false; this.reflectBuild(); this.refreshBuild(); // build mode belongs to the chat, not the pane — read the reopened chat's own gate
    persistSlots();
    // Restore the chat's tier (fail-safe: a persisted Autonomous comes back Guarded until re-asserted).
    const storedTier = localStorage.getItem('neleus.tier.' + s.key);
    this.tier = storedTier === 'balanced' ? 'balanced' : 'guarded';
    try { window.neleus.brain.tier.set(s.key, this.tier); } catch {}
    this.reflectTier();
    // Restore THIS chat's brain lane (per-session, mirroring the tier idiom above). No stored
    // choice → the operator's new-chat default; a stored lane this install does not run is floored to the default.
    const storedDrv = localStorage.getItem(driverKey(s.key));
    this.driver = isLane(storedDrv) ? storedDrv : defaultDriver();
    this.reflectDriver();
    this.markChatStarted(); // a resumed conversation is mid-chat by definition — select shown, picker gone
    const hp = this.el.querySelector('.history-panel'); if (hp) hp.hidden = true; // the panel is per-pane
    setSub(`Resumed “${s.title || s.key}”. Your next message continues this thread.`);
    renderRegister(); // the card carries the resumed conversation's name + key
    return 'ok';
  }
  newChat() {
    voice.ttsCancelOwn(this); // loading another thread into this lane stops this lane's speech, never another's
    // A message queued mid-turn must not survive the chat it was queued in. finishAsk defers the
    // flush by 250ms, so a /new (or /exit, or a History-panel "＋ New chat", or a session delete) landing
    // in that window would mint a fresh key and THEN the timer would fire — one operator's sentence sent
    // into a brand-new conversation, on the default lane, under the guarded tier, addressed to nobody. The
    // queue belongs to the chat that was open; it dies with it. Cleared HERE so every close path is covered.
    this.queuedTexts = [];
    // …and the old key's context cache goes with it, before the new key exists to shadow it (otherwise
    // it would be orphaned in localStorage under `neleus.ctx.<oldkey>` for the life of the profile).
    this.clearCtx();
    seenSeq.set(this.streamId, 0); // a fresh chat on this pane's stable streamId starts its dedupe watermark clean
    this.logEl.innerHTML = ''; this.boardCards.clear(); this.clearTodos(); this.liveTurn = null;
    // A fresh chat gets a fresh CLIENT-minted key immediately, rather than going keyless until
    // the brain names it. The slot stays persistable across the whole life of the pane.
    this.resumeId = null; this.sessionKey = mintChatKey(); this.born = false; this.pendingAskId = null; this.pendingSlotKey = null;
    this.title = 'Neleus'; this.model = null; this.lockedLane = null; // a fresh chat sheds the previous conversation's name + model truth, and its lane lock (nothing is bound until its first turn)
    this.ctxPct = 0; this.ctxUsed = 0; this.ctxLimit = 0; this.ctxReported = false; reflectCtx(this); // a fresh chat has no context yet — hide the stale meter
    this.tier = 'guarded'; this.reflectTier(); // a fresh chat starts at the factory floor…
    this.syncTierFromBroker(); // …then reflects the broker's operator default for new chats, if one is set
    this.closeBuildPanel(); this.buildArmed = false; this.reflectBuild(); // …and read-only, like every new chat
    // A fresh chat returns to the picker state: the operator's new-chat default, no inheritance
    // from whatever lane the PREVIOUS conversation in this pane happened to be on.
    this.driver = defaultDriver(); this.reflectDriver();
    this.hasChat = false; this.reflectPicker();
    const hp = this.el.querySelector('.history-panel'); if (hp) hp.hidden = true;
    persistSlots();
    setSub('New conversation.');
    renderRegister(); // a recycled lane sheds its old title/key on the card too
  }
}

// ---- pane registry + shared routing ----
// The focused lane IS the visible lane: .pane-active is the one displayed pane (CSS hides the
// rest), so focusing is switching. Shared chrome (the bar) binds to focusedPane.
function focusPane(p) {
  if (!p || focusedPane === p) { if (p) for (const x of panes) x.el.classList.toggle('pane-active', x === p); return; }
  const prev = focusedPane;
  focusedPane = p;
  for (const x of panes) x.el.classList.toggle('pane-active', x === p);
  reflectCtx(p);
  refreshAutoApprove(); // the ⚡ chip reflects the newly-focused chat's standing approvals
  const mruKey = p.pendingSlotKey || p.sessionKey || null; // same precedence as the persisted lane key
  if (mruKey) laneMru = [mruKey, ...laneMru.filter((k) => k !== mruKey)];
  // (No viewed ping here: focusPane also fires from PROGRAMMATIC focus (finishAsk on done),
  // which is not the operator looking. The ping rides the pane's mousedown, the done-under-eyes
  // case, and switchToPane — the register/keyboard gesture.)
  persistSlots(); // focus is part of the restored shape (a chatKey, not an index)
  // the newly visible lane laid out at 0×0 while hidden: re-pin the follow scroll and refit any
  // live terminals it holds (the same treatment the window-resize handler gives them)
  requestAnimationFrame(() => {
    p.scrollDown();
    for (const r of terms.values()) { try { r.fit?.fit(); } catch {} }
    for (const b of execBlocks.values()) { try { b.fit?.fit(); } catch {} }
  });
  renderRegister();
  // An ABANDONED pre-first-turn lane evaporates on switch-away: unborn, no turn ever sent,
  // nothing rendered, nothing typed, no kept key — a stillborn register entry helps nobody. Gated
  // off during boot (booting): restore/attach move focus programmatically, and a restored UNBORN
  // lane must survive the boot that reopens it.
  if (!booting && prev && panes.includes(prev) && panes.length > 1
      && !prev.born && !prev.hasChat && !prev.asking && !prev.pendingSlotKey
      && prev.logEl.children.length === 0 && !prev.inputEl.value.trim()) {
    removePane(prev);
  }
}
// The register/keyboard switch: focus (= show) the lane AND mark it viewed — a card click or
// a lane chord is the operator LOOKING, exactly the gesture the unread flag waits for (green fades).
function switchToPane(p) {
  if (!p || !panes.includes(p)) return;
  focusPane(p);
  const k = p.pendingSlotKey || p.sessionKey || null;
  if (k) window.neleus.lane?.viewed?.(k);
  p.inputEl?.focus?.();
}
// The meter is shared bar chrome: a pane's ctx state repaints the bar only when that pane
// IS the visible lane (each pane still OWNS its numbers — switching lanes repaints from the new one).
function reflectCtx(p) { if (p && p === visibleLane()) reflectChatbar(); }

// ── the shared per-chat chrome bar ───────────────────────────────────────────────
// ONE bar for the Chat ▾ views, always bound to the ONE visible lane. A global chat bar could only
// lie about which pane it acted on; this one cannot, by construction — the bar prints the lane's
// name in itself and every control routes through visibleLane().
// Every view answers with the SAME thing: the focused pane.
function visibleLane() {
  return curPage === 'neleus' ? focusedPane : null;
}
// /api/health's answer, read once at boot: { driver, model }. The bar's model FALLBACK, for a
// chat that has not run a turn yet and so has no server echo to state. Null until the probe answers
// (and if it never does, the catalogue alone stands — a missing fallback, never a wrong one).
let healthLane = null;
// The brain's full catalogue (the core lane plus the lanes installed harnesses bring), from the same probe.
let healthCatalogue = null;
// The lanes' display names and the provider behind the sovereign model, from the same probe. Nothing here is
// fixed copy: the sovereign lane is named for what it is, a harness lane by the name its extension declares,
// and the provider is whatever the installation configured (null: nothing configured).
let healthLaneLabels = null;
let healthSovereignProvider = null;
let healthSovereignKnown = false;
function laneLabel(lane) {
  return healthLaneLabels?.[lane] || (lane === 'neleus' ? 'Governed' : String(lane || ''));
}
function laneDescription(lane) {
  if (lane !== 'neleus') return laneLabel(lane);
  const p = healthSovereignProvider;
  return p ? `the governed brain (${p.label}, ${p.model})` : 'the governed brain (no model configured yet: Settings > Brain)';
}
function laneModelOptions(lane) {
  const base = (healthCatalogue || CORE_CHAT_MODEL_CATALOGUE)[lane] || [];
  // Listed FIRST so it is also `models[0]` — the value the select falls back to. A deployment running a
  // model the catalogue never listed (NELEUS_RUNTIME_MODEL) must be able to say so on the bar.
  if (healthLane?.driver === lane && healthLane.model && !base.includes(healthLane.model)) return [healthLane.model, ...base];
  return base;
}
function reflectChatbar() {
  const bar = $('#chatbar'); if (!bar) return;
  bar.hidden = curPage !== 'neleus';
  if (bar.hidden) return;
  const elt = (id) => bar.querySelector(id);
  const title = elt('#lane-title'), badge = elt('#lane-brain'), modelSel = elt('#lane-model');
  const ctx = elt('#lane-ctx'), compact = elt('#lane-compact'), tierSel = elt('#lane-tier');
  const build = elt('#lane-build'), stop = elt('#lane-stop'); // no history button: /resume is the way back to a past conversation
  voice.reflectChatbar(bar);
  // Every view falls through to the same paint — one bar, one code path, and no view in which a
  // control silently means something different.
  const p = focusedPane;
  if (!p) { // pre-init chat page: identity only, no controls to act with
    title.textContent = 'Neleus'; badge.hidden = true; bar.removeAttribute('data-driver'); bar.removeAttribute('data-tier');
    for (const n of [modelSel, ctx, compact, tierSel, build, stop]) if (n) n.hidden = true;
    return;
  }
  title.textContent = p.title || 'Neleus';
  badge.hidden = false;
  // The lane's name; for the sovereign lane, the configured provider rides as the tooltip (or says there is none).
  const unconfigured = p.driver === 'neleus' && healthSovereignKnown && !healthSovereignProvider;
  badge.textContent = unconfigured ? 'Not configured' : laneLabel(p.driver);
  badge.classList.toggle('unconfigured', unconfigured);
  badge.title = p.driver === 'neleus' ? laneDescription('neleus') : laneLabel(p.driver);
  bar.dataset.driver = p.driver;
  // model select — THIS brain's catalogue only (the server remains the gate, this is a REQUEST).
  // Rebuilt only when the lane changed, so the open dropdown isn't yanked from under a click.
  if (modelSel) {
    // The catalogue plus, when it differs, the DEPLOYMENT's own lane default from /api/health.
    // The catalogue is compiled in; the running default is env-derived server-side (NELEUS_RUNTIME_MODEL),
    // so a deployment can legitimately run a model this list has never heard of. Showing the first
    // catalogue entry in that case is a guess printed as a readout — the honest fix is to carry the truth.
    const models = laneModelOptions(p.driver);
    if (modelSel.dataset.lane !== p.driver || modelSel.dataset.opts !== models.join('|')) {
      modelSel.textContent = '';
      for (const m of models) modelSel.append(new Option(m, m));
      modelSel.dataset.lane = p.driver; modelSel.dataset.opts = models.join('|');
    }
    modelSel.hidden = models.length === 0;
    modelSel.value = (p.model && models.includes(p.model)) ? p.model : (models[0] || '');
  }
  if (tierSel) { tierSel.hidden = false; tierSel.value = p.tier; }
  bar.dataset.tier = p.tier;
  if (build) {
    build.hidden = false;
    build.classList.toggle('armed', p.buildArmed);
    build.textContent = p.buildArmed ? 'Build ON' : 'Build';
    build.title = p.buildArmed
      ? 'This chat can write files. Click to return it to read-only (no code needed). Other chats are unaffected.'
      : 'Let agents write files in THIS chat. Each edit still needs your Approve/Deny. No code needed.';
  }
  // Token readout, honestly. Three states, not two: a lane with no chat yet shows nothing (there
  // is nothing to report and no failure to report it); a chat whose gateway has never sent usage says
  // "n/a — not reported" out loud; a measured chat prints `used / limit tokens` against the server's
  // real per-model limit. Hiding the meter for both of the first two would read as an empty context
  // window — the sovereign lane's silence would paint as 0% used.
  if (ctx) {
    ctx.hidden = !(p.hasChat || p.born);
    if (!ctx.hidden) {
      const pct = p.ctxReported ? p.ctxPct : 0;
      ctx.className = 'ctx-meter ' + (!p.ctxReported ? 'na' : pct >= 80 ? 'red' : pct >= 50 ? 'yellow' : 'green');
      // A reported `used` with no limit still states what it knows rather than dividing by a zero it
      // would then print (no `0 / 0 tokens`).
      ctx.querySelector('.ctx-text').textContent = !p.ctxReported ? 'n/a (not reported)'
        : p.ctxLimit ? `${p.ctxUsed.toLocaleString()} / ${p.ctxLimit.toLocaleString()} tokens`
        : `${p.ctxUsed.toLocaleString()} tokens`;
      ctx.querySelector('.ctx-fill').style.width = pct + '%';
      ctx.querySelector('.ctx-pct').textContent = p.ctxReported && p.ctxLimit ? pct + '%' : '';
      ctx.title = p.ctxReported
        ? `Context: ${p.ctxUsed.toLocaleString()}${p.ctxLimit ? ' / ' + p.ctxLimit.toLocaleString() : ''} tokens${p.ctxLimit ? ` (${pct}%)` : ''}`
        : 'This chat’s gateway has not reported token usage, so the number is unknown, not zero.';
    }
    if (compact) compact.hidden = !(p.ctxReported && p.ctxLimit && p.ctxPct >= 80); // Compact appears only under context pressure
  }
  if (stop) stop.hidden = !(p.asking && p.canStop());
}
// Wire the bar ONCE (it is static chrome, never rebuilt). Every handler resolves the visible lane at
// CLICK time — binding a lane at wire time is how shared chrome starts lying.
function wireChatbar() {
  const bar = $('#chatbar'); if (!bar || bar.dataset.wired) return;
  bar.dataset.wired = '1';
  // visibleLane() answers with a ChatPane or null; nothing else needs guarding.
  $('#lane-model')?.addEventListener('change', (e) => {
    const p = visibleLane(); if (!p) return;
    p.model = e.target.value; // the REQUEST for this chat's next turns; the session echo restates the truth
  });
  $('#lane-tier')?.addEventListener('change', (e) => {
    const p = visibleLane(); if (!p) { reflectChatbar(); return; }
    p.applyTier(e.target.value, { fromUser: true }); // autonomous keeps its confirm; cancel reverts via reflectTier
  });
  $('#lane-build')?.addEventListener('click', () => { visibleLane()?.onBuildClick(); });
  $('#lane-compact')?.addEventListener('click', () => { const p = visibleLane(); if (p) compactContext(p); });
  $('#lane-stop')?.addEventListener('click', () => { visibleLane()?.stopTurn(); });
}
// N free threads, ONE visible (no grid and no pane cap: the register is how lanes scale, and what a
// view shows is a per-view concern — the chat view shows the focused lane).
// Seam note: a pane's serialization identity is its CHATKEY (the lane store is keyed by it;
// `order` is explicit display order) — never its index in panes[], and never its streamId, which is
// a per-window-lifetime routing tag (paneSeq restarts every reload).
function reflectPaneChrome() {
  // data-count survives as a lane-count DIAGNOSTIC only (harnesses anchor on it); no CSS keys off it.
  const chats = $('#chats'); if (chats) chats.dataset.count = String(panes.length);
}
function addPane() {
  const p = new ChatPane(); $('#chats').append(p.el);
  reflectPaneChrome(); persistSlots();
  focusPane(p); p.inputEl.focus(); return p;
}
function removePane(p) {
  if (panes.length <= 1) return; // never close the last lane
  try { window.neleus.brain.abort?.(p.streamId); } catch {} // stop its in-flight stream
  // The queue dies INSIDE the shared close path, not above it. Clearing it only in
  // closeChat()/newChat() would leave this door open: the register card's × and __neleusPaneHooks.close
  // land here DIRECTLY, so finishAsk's pending 250ms flush would still find queuedTexts populated, pass
  // its `!this.asking` guard, and call send() on a pane already spliced out of panes[] and deleted from
  // panesByStream — a real turn, with tokens and tool access, from a lane with no visible pane and no
  // route home for its events. The × does not refuse mid-turn the way /exit does, which makes it the
  // MORE reachable door (the shape: the safety sitting above the shared path instead of in it).
  // Cleared FIRST so nothing below can skip it.
  p.queuedTexts = [];
  // Closing a lane tells an installed voice add-on, which stops THIS lane's recording and speech and never
  // another lane's. With none installed both calls are no-ops.
  voice.paneClosing(p);
  voice.ttsCancelOwn(p);
  panesByStream.delete(p.streamId); const i = panes.indexOf(p); if (i >= 0) panes.splice(i, 1);
  p.el.remove();
  const key = p.pendingSlotKey || p.sessionKey || null;
  if (key) laneMru = laneMru.filter((k) => k !== key);
  reflectPaneChrome(); persistSlots();
  if (focusedPane === p) { focusedPane = null; switchToPane(panes[Math.min(Math.max(i, 0), panes.length - 1)]); } // the neighbour becomes visible — and seen
  // A closed pane's turn attribution dies with it — reassigning to the focused pane would
  // silently misattribute later untagged exec output to an unrelated chat.
  if (activeTurnPane === p) activeTurnPane = null;
  renderRegister();
}

// ── the lane REGISTER ────────────────────────────────────────────────────────────────────────────
// Every lane as a status card, rendered FROM the per-lane status feed (laneStatus — server truth),
// never from client spinner inference. Card state is keyed by chatKey (never an storageUid
// string-concat); the DOM is rebuilt wholesale — N is small and a stale card
// is worse than a cheap repaint. All text lands via textContent (titles come from vault data).
const REGISTER_STATE_LABEL = { needs_input: 'needs answer', working: 'working', error: 'error', unread: 'finished', idle: 'idle', unknown: 'unknown' };
// The feed→card mapping: amber needs-answer outranks everything; blue working; red error;
// green finished-and-unread (only an IDLE lane reads green — unread survives under a new turn but
// the card says working); neutral idle. No feed entry: an unborn lane is honestly idle (nothing
// ever ran); a born lane with the brain unreachable is UNKNOWN, never a confident idle.
function laneRenderState(p) {
  const key = p.pendingSlotKey || p.sessionKey || null;
  const s = key ? laneStatus.get(key) : null;
  if (!s) return { state: p.born && !laneBrainReachable ? 'unknown' : 'idle', since: 0 };
  if (s.state === 'idle') return { state: s.unread ? 'unread' : 'idle', since: s.since };
  return { state: s.state, since: s.since };
}
function renderRegister() {
  const box = $('#register-cards'); if (!box) return;
  box.textContent = '';
  for (const p of panes) {
    const key = p.pendingSlotKey || p.sessionKey || '';
    const card = el('div', 'lane-card'); card.dataset.key = key;
    const { state, since } = laneRenderState(p);
    card.dataset.state = state;
    if (p === focusedPane) card.classList.add('active');
    const r1 = el('div', 'lc-row1');
    r1.append(el('span', 'lc-dot'));
    r1.append(el('span', 'lc-title', p.title || 'Neleus'));
    if (p.tier === 'autonomous') { // the ⚡ safety badge — an autonomous lane must be conspicuous off-screen
      const a = el('span', 'lc-auto', '⚡ auto'); a.title = 'Autonomous. On the governed lane every edit, command and web fetch still asks for your approval.'; r1.append(a);
    }
    if (panes.length > 1) {
      const x = el('button', 'lc-x', '×'); x.title = 'Close this lane';
      x.addEventListener('click', (e) => { e.stopPropagation(); removePane(p); });
      r1.append(x);
    }
    card.append(r1);
    card.append(el('div', 'lc-meta', `${laneLabel(p.driver)} · ${String(key).slice(0, 8)}`));
    const r3 = el('div', 'lc-state');
    r3.append(el('span', 'lc-state-label', REGISTER_STATE_LABEL[state] || state));
    if (since) r3.append(el('span', 'lc-time', relTime(since)));
    card.append(r3);
    card.addEventListener('click', () => switchToPane(p));
    box.append(card);
  }
}
// + mints a lane instantly and switches to it; the fresh pane's framed brain-picker is the welcome
// panel (the first turn locks the brain server-side). Abandoning it evaporates it (focusPane).
function newLane() { return addPane(); }
// Ctrl+Tab — MRU toggle between the last two lanes.
// Walks the MRU list past keys whose lane evaporated/closed; falls back to register order.
function mruToggle() {
  const curKey = focusedPane ? (focusedPane.pendingSlotKey || focusedPane.sessionKey) : null;
  for (const k of laneMru) {
    if (k === curKey) continue;
    const p = paneForChat(k);
    if (p && panes.includes(p)) { switchToPane(p); return; }
  }
  const i = panes.indexOf(focusedPane);
  if (panes.length > 1 && i >= 0) switchToPane(panes[(i + 1) % panes.length]);
}
// The left panel's fold (the whole panel, whichever of lanes/files it is showing) — state persisted
// per user, like every other user-scoped preference.
const REGISTER_LS_BASE = 'neleus.registerOpen'; // '.<uid>' → '1' | '0'
function reflectRegisterChevron(collapsed) {
  const chev = $('#register-chevron'); if (!chev) return;
  chev.classList.toggle('on', !collapsed);
  chev.textContent = collapsed ? '›' : '‹';
  chev.title = collapsed ? 'Show the left panel' : 'Hide the left panel';
}
function toggleRegister() {
  const collapsed = $('#register').classList.toggle('collapsed');
  reflectRegisterChevron(collapsed);
  if (storeWritable) { try { localStorage.setItem(REGISTER_LS_BASE + '.' + storageUid, collapsed ? '0' : '1'); } catch {} }
}
// e2e handle (like window.__neleusLaneStatus). Diagnostic surface, not user
// chrome — nothing in the app calls it. `focus` switches like a register card click (visibility
// follows focus); `pane`/`render` let the register harness reach a lane's state and repaint.
// `resume` exists for the same reason: a hidden pane's picker cannot be clicked, so the harness
// reaches the resume GESTURE (collision rule, lane warning, busy check) rather than openSession
// beneath it — testing around the rules would be testing the wrong thing.
// `lanes` states each lane's serialization identity (its chatKey), the only honest statement of
// "same lane" — comparing rendered text or a DOM node would pass just as happily against a faithful
// copy, which is the very bug. (`host` is always #chat-stage.)
window.__neleusPaneHooks = { add: () => addPane(), close: (i) => removePane(panes[i]), focus: (i) => switchToPane(panes[i]), pane: (i) => panes[i], render: () => renderRegister(), resume: (i, key) => resumeInto(panes[i], key),
  lanes: () => panes.map((p) => ({ key: p.pendingSlotKey || p.sessionKey || null, active: p === focusedPane, host: p.el.parentElement?.parentElement?.id || null })) };
function dispatchBrainEvent(evt) {
  // Routing: every brain event is stream-tagged at birth (main.cjs journal multiplex), so a
  // TAGGED event whose stream has no pane (closed mid-turn — with no pane cap, that is the only way
  // a tagged stream can be paneless) is DROPPED —
  // never focus-routed into an unrelated chat. The focused-pane fallback survives only for a truly
  // untagged event (main's own 'default' path, which this renderer never produces).
  const p = panesByStream.get(evt.streamId) || (evt.streamId == null ? focusedPane : null);
  if (!p) { console.warn('[chat] dropped event for unregistered stream', evt.streamId, evt.type); return; } // surface the drop as a diagnostic, never silently swallow it
  p.onBrainEvent(evt);
}

// ---------------------------------------------------------------------------
// Reload-resilience — the renderer is a stateless VIEW over main's per-stream journal. A reload (dev
// live-reload, a manual reload, or a crash) must not wipe an in-flight conversation while the brain keeps
// running. So: register the live listener (buffering until we've replayed), call brain.attach() to replay
// any in-flight turn from main's journal, then flush the buffer — deduping by per-stream `_seq` so replay
// and live events never double-render. Completed turns still rehydrate from the session file.
// ---------------------------------------------------------------------------
let booting = true;
const bootBuffer = [];
const seenSeq = new Map(); // streamId → last processed _seq
function rawBrainEvent(evt) { if (booting) { bootBuffer.push(evt); return; } routeBrainEvent(evt); }
function routeBrainEvent(evt) {
  if (evt._seq != null) { const last = seenSeq.get(evt.streamId) || 0; if (evt._seq <= last) return; seenSeq.set(evt.streamId, evt._seq); }
  dispatchBrainEvent(evt);
}
// WHICH PANE OWNS A REPLAY IS A QUESTION OF IDENTITY, NOT POSITION. streamIds (`p1`, `p2`, …) are
// minted from a counter that restarts at 0 on every reload, so the ids in the journal mean nothing to
// a fresh renderer; matching by a pane's ORDER INDEX would replay an in-flight turn into the WRONG
// conversation as soon as the panes were reordered or fewer were restored than recorded. Main journals
// by chatKey, so the pane that owns a replay is simply the pane holding that key. No index, no chase.
function paneForChat(chatKey) {
  if (!chatKey) return null;
  // (A key no open pane holds resolves to null, which is the
  // honest answer — that conversation has no open pane until /resume gives it one.)
  return panes.find((p) => p.sessionKey === chatKey || p.pendingSlotKey === chatKey) || null;
}
async function attachLiveStreams() {
  let live = {};
  try { live = await window.neleus.brain.attach(); } catch {}
  // Focus is part of the RESTORED shape, decided by restoreSlots just before this runs. An
  // unconditional focusPane(panes[0]) here would silently overrule the restored focus every boot.
  // Recovering a pane below may move focus too — put it back where the slot store said it belongs.
  const keepFocus = focusedPane;
  for (const [chatKey, entry] of Object.entries(live || {})) {
    // Tolerant reader: an older main hands back a bare events array keyed by streamId. Treat it as an
    // unidentifiable journal rather than refusing to replay — an additive shape rule.
    const legacy = Array.isArray(entry);
    const events = legacy ? entry : (entry?.events || []);
    const journalTurnId = legacy ? null : (entry?.turnId || null);
    const liveStreamId = legacy ? chatKey : (entry?.streamId || null);
    if (!events.length) continue;
    let p = paneForChat(chatKey);
    if (!p) {
      // A live conversation with no pane: its slot was closed or evicted. ALWAYS recover it into a
      // new lane — losing sight of a turn the brain is actively running is exactly the silent loss
      // this project exists to stop. (There is no "full": the register lists as many lanes as exist.)
      p = addPane(); p.sessionKey = chatKey; p.born = true; // a turn in flight means the brain has a file for it
      console.warn('[neleus] attach: recovered live chat', chatKey, 'into a new lane — it had no slot');
    }
    // ADOPT the in-flight routing tag. The request main holds is still tagged with the previous window
    // generation's id, so without this the rest of the turn arrives for a stream no pane answers to —
    // and a follow-up send would open a SECOND stream on the same conversation instead of superseding it.
    if (liveStreamId && liveStreamId !== p.streamId) {
      panesByStream.delete(p.streamId);
      p.streamId = liveStreamId; panesByStream.set(liveStreamId, p);
      if (paneSeq < 1e9) { const n = parseInt(String(liveStreamId).slice(1), 10); if (Number.isFinite(n) && n > paneSeq) paneSeq = n; } // never mint a fresh id that collides with an adopted one
    }
    const verdict = replayDisposition({ journalTurnId, historyTurnId: p.liveTurn?.id ?? null, historyStatus: p.liveTurn ? 'in-progress' : null });
    if (verdict === 'skip') { p.liveTurn = null; continue; } // history already holds this turn, finished
    if (verdict === 'trim') p.trimLiveTurn();
    p.liveTurn = null;
    seenSeq.set(p.streamId, 0); // the replay starts this stream's dedupe watermark clean
    p.markInFlightFromReplay?.(); // busy BEFORE the replay; the journal's own terminal event clears it
    // The journal hit its cap mid-turn and dropped its oldest events. Say so where
    // the operator reads (never a silent truncation); the full turn lands in the session record at end.
    if (!legacy && entry?.trimmed) p.appendTool('⚠ this turn outgrew the replay buffer, so earlier output is trimmed here. The full turn is in the session record once it completes');
    for (const evt of events) routeBrainEvent({ streamId: p.streamId, ...evt }); // replay the in-flight turn (seq order)
  }
  if (keepFocus && focusedPane !== keepFocus && panes.includes(keepFocus)) { focusPane(keepFocus); keepFocus.inputEl?.focus?.(); }
  await recoverBusyFromBrain(live);
  booting = false;
  for (const evt of bootBuffer.splice(0)) routeBrainEvent(evt); // events that arrived live during boot (deduped by seq)
}
// Main's journal is heap-only. It dies with a main restart, and failStream drops it the
// instant the SSE socket breaks — while the brain carries on running the turn and holding its lock. In
// that state the pane would look idle with Send enabled, so the next message would bounce off
// `turn_in_flight` with no explanation. The brain is the only process that knows, so ask it. Display only: never resend.
async function recoverBusyFromBrain(live) {
  let report = null;
  try { report = await window.neleus.brain.turns(); } catch {}
  for (const p of panes) {
    const hasJournal = !!(live && Object.prototype.hasOwnProperty.call(live, p.sessionKey));
    if (brainBusyVerdict({ report, chatKey: p.sessionKey, hasJournal }) === true) p.markBusyFromBrain();
  }
}
// Rebuild every lane from the per-user slot store: panes recreated in order,
// each slot's session reopened, focus restored. A slot whose session no longer exists on disk
// restores as an EMPTY pane with an honest note — never a crash, never silent disappearance.
// Panes that boot replay already populated (in-flight turns) are left alone.
async function restoreSlots() {
  const store = bootSlots;
  // Nothing to lose ⇒ open the write gate immediately, so a first-ever chat still persists its slot.
  if (!store || !laneCount(store)) { slotsRestored = true; return; }
  // Lanes in explicit order — EVERY lane gets a pane (there is no cap; the register shows
  // them all and only the focused lane's pane is displayed).
  const ordered = lanesInOrder(store);
  while (panes.length < ordered.length) addPane();
  for (let i = 0; i < panes.length; i++) {
    const slot = ordered[i]; const p = panes[i];
    // "Replay already owns this pane" cannot be spelled `p.sessionKey`: every pane mints a key at
    // construction, so that test is ALWAYS true and would skip every restore and silently boot empty
    // lanes. Rendered content is the honest signal.
    // Restore runs BEFORE attach, so on the boot path nothing can have populated a pane
    // ahead of this. The guard is kept as a precondition, not as a race-breaker — it is what makes the
    // ordering safe to state: restore only ever writes into a pane it finds empty.
    if (!slot?.key || p.born || p.logEl.children.length) continue; // empty slot, or replay owns this pane
    const res = await p.openSession(slot.key);
    const disposition = slotDisposition(res, { born: slot.born }); // 'own' | 'fresh' | 'keep' | 'drop'
    if (disposition === 'fresh') {
      // An UNBORN key: a pane that was opened and never typed into. The brain has never had a file for
      // it, so its 404 is expected and means nothing is missing. Adopt the key rather than keeping the
      // one this pane minted at construction, so the slot stays stable across restarts instead of
      // churning a new key every boot. No warning — nothing went wrong.
      p.sessionKey = slot.key; p.born = false;
    } else if (disposition === 'drop') {
      // The ONLY branch that drops a key for good, so say so loudly: a silent drop is indistinguishable
      // from the store clobber guarded against above, and that ambiguity makes it very hard to diagnose.
      console.error('[neleus] slot restore: dropping key', slot.key, '— the brain reports no such session');
      p.appendTool(`⚠ previous conversation (${String(slot.key).slice(0, 8)}…) no longer exists, so this pane starts fresh`);
    } else if (disposition === 'keep') {
      // a blip is not a deletion: keep the key so the reconcile below writes it back for next launch.
      // `born` is kept with it — the pane itself is unborn, and persisting that over a real conversation
      // would make a later genuine deletion look like an untouched pane.
      p.pendingSlotKey = slot.key; p.pendingSlotBorn = slot.born !== false;
      console.error('[neleus] slot restore: keeping key', slot.key, '— transient read failure, retried next launch');
      p.appendTool(`⚠ couldn’t load the previous conversation (brain unreachable), kept for next launch`);
    }
  }
  // (No lanes exist beyond the panes: the while-loop above opened one per lane.)
  laneMru = Array.isArray(store.mru) ? store.mru.slice() : [];
  const f = paneForChat(store.focus) || panes[0];
  if (f && panes.includes(f)) { focusPane(f); f.inputEl?.focus?.(); }
  slotsRestored = true; // the store has been consumed — slot writes are safe from here on
  persistSlots(); // reconcile: drops dead keys + fixes any mid-restore intermediate writes
}
// Shared chrome (Build/Brain) targets the focused pane via these thin shims, so their
// call sites stay unchanged. They no-op safely before the first pane exists. (There is no openSession
// shim: resume binds to the pane whose panel it is, never to focus.)
function appendTool(txt) { focusedPane?.appendTool(txt); }
// (Starting a lane is the register's ＋ card and Ctrl+N, both of which call newLane() directly.)

// ---------------------------------------------------------------------------
// The storage identity behind EVERY user-scoped namespace (`neleus.chatLanes.<uid>`,
// `neleus.dockLayout.<uid>`, the register's collapsed state). It is resolved ONCE
// per window, before any namespaced read, and NEVER reassigned after: re-keying all of it from a
// degraded auth answer ('local' fallback) would make the open chats vanish while their session files
// sat intact on disk. Resolution rules live in slot-store.mjs (resolveStorageUid).
let storageUid = 'local'; // the resolved storage uid — written only by resolveUidOnce below
let uidResolved = false;
let storeWritable = false; // degraded-auth boots ground READ-ONLY: right namespace, no persists
function resolveUidOnce(authUid) {
  if (uidResolved) {
    if (authUid && authUid === storageUid && !storeWritable) {
      // auth confirmed the identity a pre-auth entry grounded in — writes are safe now
      storeWritable = true;
      try { localStorage.setItem('neleus.lastUid', authUid); } catch {}
    } else if (authUid && authUid !== storageUid) {
      // a DIFFERENT operator signed in after the surface grounded in someone else's namespace.
      // Nothing was written (the gate held); reload rather than cross-write between users.
      location.reload();
    }
    return;
  }
  uidResolved = true;
  let lastUid = null;
  try { lastUid = localStorage.getItem('neleus.lastUid'); } catch {}
  const r = resolveStorageUid({ authUid: authUid || null, lastUid });
  storageUid = r.uid; storeWritable = r.writable;
  if (r.writable && authUid) try { localStorage.setItem('neleus.lastUid', authUid); } catch {}
}
// (Voice never auto-submits: sending a transcript at completion time would turn anything the STT
// thought it heard into a turn nobody had read. Voice names its lane at record START and TYPES into
// that lane's composer.)
function lastSentence(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim(); if (!t) return '';
  const parts = t.split(/(?<=[.!?])\s+/); return parts[parts.length - 1] || t;
}
// The signed-in identity. The email is the honest label: it is what the sidecar issued
// the session to, not a display name we invented.
// #who lives on the Your account PAGE, not the top bar (the person icon is a click-through, not a
// dropdown), so this runs twice for two different reasons: once at boot, to
// resolve and cache the email, and once per paint of that page, which calls it through `ctx.showWho`
// with the principal it already loaded. It stays the ONE place that decides what the identity line
// says — including the fallback below, which no other caller has to know about.
// The signed-in principal, exactly as main's typed auth channel handed it to ensureAuth():
// { id, email, firstName, lastName, role, isPlatformStaff, groupId, groupName }. The shell holds it
// so page modules never have to ask the network for a value the app already has — and, on the
// desktop, CANNOT ask: /api/auth/me is refused on the generic passthrough (main.cjs, AUTH_PATH).
// Handed to a page module through its ctx as a GETTER, so a module's refresh() re-reads the live
// value rather than closing over a boot-time snapshot.
let signedInUser = null;
/** The name on the user's own chat bubbles: the signed-in principal's first name, else their email, else "You". */
function principalLabel() {
  const u = signedInUser;
  return (u && (String(u.firstName || '').trim() || String(u.email || '').trim())) || 'You';
}
let signedInEmail = '';
function showWho(user) {
  // There is NO network fallback here, deliberately. A session restored from an older vault file can
  // carry tokens but no `user` record, and asking
  //     omnivaultApi.request('GET', '/api/auth/me')
  // cannot help: it routes through window.neleus.sidecar.request → ipcMain.handle('sidecar:request'),
  // which REFUSES every /api/auth/* path by design (main.cjs, AUTH_PATH: the renderer supplies the
  // path and main attaches the operator's bearer, so a passthrough that accepted the auth surface
  // would make the typed auth:* channels decorative). Such a fallback would always throw and be
  // silently dead code. There is no second source for the identity: the principal
  // ensureAuth() resolved (main's typed auth:status / auth:login) IS the source. When it carries no
  // user record, say so out loud instead of leaving a blank line next to a Sign out button — a
  // blank identity there reads as "signed out", which is the opposite of true.
  const email = user?.email || signedInEmail;
  signedInEmail = email;
  const who = $('#who'); if (!who) return; // the node lives on the Your account page — absent until it paints
  who.textContent = email || 'unknown: this session was restored without an identity record';
  who.title = email ? `Signed in as ${email}` : 'Sign out and sign in again to restore the identity record.';
}

// Sign out. Local state dies first so the button can never be blocked by a server that is down.
// The reload is what re-arms the sign-in gate:
// app.js re-runs, ensureAuth() finds no session, and the login overlay is drawn.
async function signOut() {
  try { await window.neleus.auth?.logout?.(); } catch { /* best-effort — the token is already gone */ }
  location.reload();
}

// Frameless top bar: window controls (min/max/close) and the menus.
// (Sign out is NOT wired here. #logout lives on the Your account page, where account.js binds it to
// the very same `signOut` it receives through ctx. A `$('#logout')` at boot would match nothing,
// which is a listener that silently never fires.)
function setupTopbar() {
  $('#win-min')?.addEventListener('click', () => window.neleus.win.minimize());
  $('#win-max')?.addEventListener('click', () => window.neleus.win.maximize());
  $('#win-close')?.addEventListener('click', () => window.neleus.win.close());
  const maxBtn = $('#win-max');
  // Both marks are inline SVG in index.html; CSS shows one and hides the other off data-state. So this
  // sets state and naming only — it never touches markup, and the button cannot end up holding a glyph
  // from a font we did not choose. index.html carries data-state="maximize" too, so the first paint is
  // already right in the window between here and isMaximized() resolving.
  // aria-label moves with the title: the buttons have no text, so it is the whole accessible name.
  const reflectMax = (m) => {
    if (!maxBtn) return;
    maxBtn.dataset.state = m ? 'restore' : 'maximize';
    maxBtn.title = m ? 'Restore' : 'Maximize';
    maxBtn.setAttribute('aria-label', m ? 'Restore' : 'Maximize');
  };
  window.neleus.win.isMaximized().then(reflectMax).catch(() => {});
  window.neleus.win.onMaximized(reflectMax);
  // ── the menubar: top-level menus, and (in ≡) nested submenus ────────────────────────────────
  // ONE interaction model, top level and nested alike, and it is the native menubar's: a menu opens
  // on CLICK, never on hover; but once ANY menu is open, moving across the bar (hoverSwap) or down a
  // pop opens what you move onto, because at that point you are already in the menu.
  const menus = $$('.menu');
  const submenus = $$('.submenu');
  const parentOf = (s) => s.querySelector(':scope > .sub-parent');
  const setExpanded = (btn, on) => btn?.setAttribute('aria-expanded', String(on));
  // Rows of ONE menu level, in visual order: a submenu contributes its parent row, not its contents.
  const rowsOf = (pop) => $$(':scope > button, :scope > .submenu > .sub-parent', pop).filter((b) => !b.hidden);
  const closeSubmenus = (except) => submenus.forEach((s) => {
    if (s === except) return;
    s.classList.remove('open');
    setExpanded(parentOf(s), false);
  });
  const openSubmenu = (s) => { closeSubmenus(s); s.classList.add('open'); setExpanded(parentOf(s), true); };
  const closeMenus = () => {
    closeSubmenus(null);
    menus.forEach((m) => { m.classList.remove('open'); setExpanded(m.querySelector(':scope > .menu-btn'), false); });
  };
  const hoverSwap = (m) => { if (menus.some((x) => x.classList.contains('open'))) { closeMenus(); m.classList.add('open'); setExpanded(m.querySelector(':scope > .menu-btn'), true); } };
  menus.forEach((m) => {
    const btn = m.querySelector(':scope > .menu-btn');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = m.classList.contains('open');
      closeMenus();
      if (!open) { m.classList.add('open'); setExpanded(btn, true); }
    });
    btn.addEventListener('mouseenter', () => hoverSwap(m));
    // (A menu's word IS its `.menu-btn`, so this one mouseenter binding covers the whole header.)

    // ArrowUp/Down walk the level the focus is on; ArrowRight/Left enter and leave a submenu. Escape
    // is deliberately NOT handled here — the window-level handler below owns it, one level per press,
    // so there is exactly one place that decides what Escape closes.
    m.addEventListener('keydown', (e) => {
      if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return;
      const focused = e.target instanceof Element ? e.target : null;
      // ArrowDown ON THE HEADER opens the menu and steps into it — the keyboard's version of the
      // click. Without this the only way in is Enter (which opens but leaves focus on the header)
      // followed by Tab, which is not what a menubar answers to.
      if (e.key === 'ArrowDown' && focused === btn) {
        e.preventDefault();
        if (!m.classList.contains('open')) { closeMenus(); m.classList.add('open'); setExpanded(btn, true); }
        rowsOf(m.querySelector(':scope > .menu-pop'))[0]?.focus();
        return;
      }
      const parentBtn = focused?.closest('.sub-parent');
      const sub = focused?.closest('.submenu-pop');
      const pop = sub || focused?.closest('.menu-pop');
      if (e.key === 'ArrowRight' && parentBtn) {
        e.preventDefault();
        const s = parentBtn.parentElement;
        openSubmenu(s);
        rowsOf(s.querySelector(':scope > .submenu-pop'))[0]?.focus();
        return;
      }
      if (e.key === 'ArrowLeft' && sub) {
        e.preventDefault();
        const s = sub.parentElement;
        s.classList.remove('open'); setExpanded(parentOf(s), false);
        parentOf(s)?.focus();
        return;
      }
      if (!pop || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      const rows = rowsOf(pop);
      if (!rows.length) return;
      e.preventDefault();
      const i = rows.indexOf(focused);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      rows[i < 0 ? (step > 0 ? 0 : rows.length - 1) : (i + step + rows.length) % rows.length].focus();
    });
  });
  // Submenu parents: click toggles, and — once the owning menu is open — hovering one opens it while
  // hovering any OTHER row of the same pop closes whatever was open. That is the menubar idiom, and
  // it is the same "open on click, then track the pointer" rule hoverSwap applies along the bar.
  submenus.forEach((s) => {
    const p = parentOf(s);
    p?.addEventListener('click', (e) => {
      e.stopPropagation(); // …or the document click-outside below would close the whole menu
      if (s.classList.contains('open')) { s.classList.remove('open'); setExpanded(p, false); } else openSubmenu(s);
    });
    p?.addEventListener('mouseenter', () => openSubmenu(s));
  });
  // …the "any OTHER row" half. Scoped to TOP-LEVEL pops (`.menu > .menu-pop`) on purpose: bind it to
  // every .menu-pop and a submenu's own rows would close the submenu the moment you reached them.
  $$('.menu > .menu-pop').forEach((pop) => {
    for (const row of pop.children) {
      if (row.classList.contains('submenu')) continue;
      row.addEventListener('mouseenter', () => closeSubmenus(null));
    }
  });
  document.addEventListener('click', closeMenus); // click-outside dismisses everything, submenus included
  // Escape dismisses ONE level: an open submenu first (focus returns to its parent row), then the
  // menu itself. Guarded on something actually being open so Escape goes on meaning whatever it
  // means elsewhere (stopping a recording, closing a slash pop) when this row is idle.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const openSub = submenus.find((s) => s.classList.contains('open'));
    if (openSub) { const p = parentOf(openSub); openSub.classList.remove('open'); setExpanded(p, false); p?.focus(); return; }
    if (menus.some((m) => m.classList.contains('open'))) closeMenus();
  });
  // Every row that ACTS closes the menu. `.sub-parent` is excluded: it opens a level, it does not act.
  // (The register's ＋ card and Ctrl+N are the two ways to start a lane, and neither goes through a menu.)
  $$('.menu-pop button:not(.sub-parent)').forEach((b) => b.addEventListener('click', () => {
    closeMenus();
    if (b.dataset.menuact) window.neleus.win.menu(b.dataset.menuact);
    else if (b.dataset.action === 'quit') window.neleus.win.menu('quit');
  }));
  // Developer tools open only when the app was started with them switched on (main refuses the action otherwise),
  // so the row is offered only then.
  window.neleus.sidecar?.info?.().then((i) => { if (!i?.devTools) document.querySelector('[data-menuact="toggleDevTools"]')?.remove(); }).catch(() => {});
}

async function initNeleus() {
  neleusInit = true;
  // a pre-auth entry (any chrome wired before ensureAuth resolves can reach here)
  // grounds in the last-known-good namespace, read-only, instead of silently re-keying to 'local'.
  // On the normal path ensureAuth already resolved this and the call is a no-op.
  resolveUidOnce(null);
  bootSlots = readSlots(); // snapshot the lane store BEFORE any pane exists (persists can't clobber it)
  // paneSeq restarts at 0 every window, so a fresh mint could equal a recorded
  // old-generation id (clobbered replay aliases / id-coincidence early-returns). Advance past the
  // max recorded seq before the first pane mints; attachLiveStreams does the same for journal keys.
  for (const s of lanesInOrder(bootSlots)) { const n = parseInt(String(s?.stream || '').slice(1), 10); if (n > paneSeq) paneSeq = n; }
  const first = new ChatPane(); $('#chats').append(first.el); reflectPaneChrome(); focusPane(first); // the default single pane
  // (`first`, plus whatever else the lane store restores, is all there is.)
  wireChatbar(); // the shared per-chat bar: static chrome, wired ONCE; handlers resolve the visible lane at click time
  reflectChatbar(); // …and paint it for whichever chat view boot landed on
  window.neleus.brain.onEvent(rawBrainEvent); // buffer until attach replays, then route each tagged event to its pane
  // Subscribe the lane feed mirror (pushes), then seed it (snapshot). ?.-guarded: a stale preload
  // (a main without the lane feed) leaves the map empty and the register renders honest idles.
  // Every update repaints the register — it is the feed's visual consumer.
  window.neleus.lane?.onStatus?.((s) => { if (s && s.chatKey) { laneStatus.set(s.chatKey, s); renderRegister(); } });
  window.neleus.lane?.statusAll?.().then((snap) => {
    if (!snap) return;
    laneBrainReachable = snap.brainReachable === true;
    for (const [k, v] of Object.entries(snap.lanes || {})) if (!laneStatus.has(k)) laneStatus.set(k, { chatKey: k, ...v });
    renderRegister();
  }).catch(() => {});
  // The register's own controls: the + ghost card mints a lane and switches to it; the
  // chevron folds the register (state per user, restored here); relative times refresh on a slow
  // tick so an idle register never shows "2m ago" an hour later.
  $('#register-new')?.addEventListener('click', () => newLane());
  $('#register-chevron')?.addEventListener('click', toggleRegister);
  try {
    const collapsed = localStorage.getItem(REGISTER_LS_BASE + '.' + storageUid) === '0';
    $('#register')?.classList.toggle('collapsed', collapsed);
    reflectRegisterChevron(collapsed);
  } catch {}
  setInterval(() => { if (curPage === 'neleus') renderRegister(); }, 30000);
  // Lane chords (chat page only; note xterm captures keys while an exec block has focus):
  //   Ctrl+1..9  — switch by register order
  //   Ctrl+Tab   — MRU toggle between the last two lanes
  //   Ctrl+N     — new lane (the + flow)
  // Ctrl+Shift+B (brain restart) is taken — shifted chords are left alone.
  window.addEventListener('keydown', (e) => {
    if (curPage !== 'neleus' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    // Autorepeat is not intent: holding Ctrl+N would otherwise mint a lane per repeat tick, and a
    // held Ctrl+Tab would strobe the MRU toggle. One press, one action.
    if (e.repeat) return;
    // Inside a live exec block the keystrokes belong to the SHELL, not to us — Ctrl+N is bash
    // next-history, Ctrl+1..9 are readline/tmux bindings. This guard is EXPLICIT rather than
    // inherited: the listener is bubble-phase on window, so an xterm that only called
    // preventDefault (without stopPropagation) would still reach here and mint a lane out from
    // under someone typing in a terminal. Containment test, so it holds for the helper textarea
    // xterm actually focuses as well as for the canvas rows.
    if (e.target instanceof Element && e.target.closest('.exec-block, .xterm')) return;
    if (e.key === 'Tab') { e.preventDefault(); mruToggle(); return; }
    if (e.key >= '1' && e.key <= '9') { const p = panes[Number(e.key) - 1]; if (p) { e.preventDefault(); switchToPane(p); } return; }
    if (e.key === 'n' || e.key === 'N') { e.preventDefault(); newLane(); }
  });
  window.neleus.exec.onStart(execStart); // live terminal block per AGENT command
  window.neleus.exec.onData(execData);
  window.neleus.exec.onExit(execExit);
  setupTerminals(); // the `!` fast-path: user-typed commands in inline interactive PTYs
  // (The history panel lives inside the pane it acts on; /resume opens it.)
  // The left panel's Lanes/Files tablist. Lanes is the resting state; the tree is built the first time Files is chosen.
  $$('.panel-tab').forEach((b) => b.addEventListener('click', () => setRegisterPanel(b.dataset.panel)));
  $('#editor-close').addEventListener('click', () => { $('#editor-dock').hidden = true; });
  // (no global Build wiring — Build is per chat, on the shared bar, wired in wireChatbar)
  // (There is no `Restart brain` menu row — Settings ▸ Brain is the Brains settings view, which
  // carries health, defaults AND restart. restartBrain() and the chord below are the other routes.)
  // Window-local chord (not a global shortcut): Ctrl+Shift+B / Cmd+Shift+B → restart the brain.
  // Safe even mid-typing — the modifier chord doesn't collide with text entry.
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'B' || e.key === 'b')) { e.preventDefault(); restartBrain(); }
  });
  voice.init();
  loadAgentRoster(); // roster for "@agent"
  window.addEventListener('focus', loadAgentRoster);
  // ONE BOOT PIPELINE, IN ONE ORDER. Running attach before restore would route live events into panes
  // that have no conversation identity yet, and the replay would have to guess which pane it belongs to
  // because nothing had read the slot store into them.
  // So: health → restore (panes get their keys and their history) → attach (overlay the in-flight turn,
  // reconciled by turnId) → booting=false. Every event that arrives before restore has finished stays in
  // bootBuffer and routes afterwards, by identity, into a pane that knows which chat it is.
  // poll health until the brain (spawned on app start) is up, then reflect it + the build state
  let healthy = false;
  for (let i = 0; i < 20 && !healthy; i++) {
    healthy = await window.neleus.brain.health();
    if (healthy) break;
    setSub('Brain is starting…');
    await new Promise((r) => setTimeout(r, 1500));
  }
  setSub(healthy
    ? 'Brain online.'
    : 'Brain offline. Check the app console.');
  // The same probe's BODY, once: the deployment's driving lane + its default model, which the
  // compiled-in catalogue cannot know (it is env-derived server-side). Fire-and-forget and non-blocking —
  // a bar that has to wait on a fetch to name a model is worse than one that names it a beat later.
  if (healthy) window.neleus.brain.healthInfo?.().then((h) => { if (h && !h.error && h.driver) { healthLane = { driver: h.driver, model: h.model || null }; if (h.catalogue && typeof h.catalogue === 'object') healthCatalogue = h.catalogue; if (h.laneLabels && typeof h.laneLabels === 'object') healthLaneLabels = h.laneLabels; healthSovereignProvider = h.sovereignProvider || null; healthSovereignKnown = true; for (const b of document.querySelectorAll('.pick-brain')) b.textContent = laneLabel(b.dataset.driver); reflectChatbar(); } }).catch(() => {});
  // ALWAYS restore, healthy or not. Restoring only inside the success branch would make a boot that
  // lost the 30s health race skip it entirely — leaving the persistSlots gate shut forever. On the
  // offline path every slot resolves 'transient', which
  // KEEPS its key and writes it straight back: a slow brain costs you a retry, never the conversation.
  await restoreSlots(); // rebuild every lane (panes in order + sessions + focus) from the slot store
  await attachLiveStreams(); // …then overlay any in-flight turn onto panes that now know who they are
  if (healthy) refreshBuildAll(); // per-chat build state, read once the panes hold their real keys
  refreshAutoApprove();      // reflect any standing "approve all" kinds armed before the reload
}

// ---------------------------------------------------------------------------
// Standing "approve all like this" — arm an auto-approve KIND so matching actions stop prompting until you
// disarm them (a header chip lists what's armed; ✕ revokes). The hard floors still apply server-side
// (denylist, secret paths, workspace confinement, build-mode-for-writes, Bash/KillShell-off). Resets on a
// brain restart. The button to arm it lives on each permission card (renderPermission).
// ---------------------------------------------------------------------------
const KIND_LABEL = { write: 'edits', exec: 'commands', egress: 'web fetches', 'connector-write': 'connector sends' };
let autoApproveKinds = [];
async function refreshAutoApprove() { // chip reflects the FOCUSED chat's standing approvals (per-chat)
  try { const r = await window.neleus.brain.autoApproveStatus(focusedPane?.sessionKey || ''); autoApproveKinds = r?.kinds || []; } catch { autoApproveKinds = []; }
  renderAutoApproveChip();
}
async function setAutoApprove(kind, on, sessionKey = focusedPane?.sessionKey) { // arm/disarm for ONE chat
  const r = await window.neleus.brain.autoApprove(kind, on, sessionKey || '');
  if (r?.error) { appendTool('✗ ' + r.error); return; }
  autoApproveKinds = r?.kinds || []; renderAutoApproveChip();
}
function renderAutoApproveChip() {
  const box = $('#autoapprove'); if (!box) return;
  box.innerHTML = '';
  if (!autoApproveKinds.length) { box.hidden = true; return; }
  box.hidden = false; box.append(el('span', 'aa-label', '⚡ auto:'));
  for (const k of autoApproveKinds) {
    const chip = el('span', 'aa-kind'); chip.append(el('span', 'aa-name', KIND_LABEL[k] || k));
    const x = el('button', 'aa-x', '×'); x.title = `Stop auto-approving ${KIND_LABEL[k] || k}`;
    x.addEventListener('click', () => setAutoApprove(k, false));
    chip.append(x); box.append(chip);
  }
}

// ---- build mode: lets agents write files; each edit still needs a per-edit approval ----
// The logic lives on ChatPane (refreshBuild/onBuildClick/renderBuildPanel there). Build mode is a
// PER-CHAT gate: Build arms only that conversation's broker session; there is no global switch and
// no app-wide `buildArmed`. The helper below is the one shared piece — every pane re-reads its own
// gate after the brain's state can have changed.
function refreshBuildAll() { for (const p of panes) p.refreshBuild(); }

// ---- Restart the brain (header button + Ctrl/Cmd+Shift+B) ----
// Kills + re-spawns server.mjs in main without bouncing the app. The brain is briefly down (~1–2s).
// We DON'T touch resumeId/sessionKey: the brain reloads with no memory, but the next message resumes
// the persisted session server-side via resumeId. We reuse the same #status dot + #neleus-sub + health
// poll the launch path uses, and re-check build status (build mode reverts to read-only on a fresh brain).
let restarting = false;
async function restartBrain() {
  if (restarting) return;
  restarting = true;
  try {
    // Administrators only: a refusal leaves the brain and every turn as they were, and says why.
    const r = await window.neleus.brain.restart();
    if (r && r.error) { appendTool('✗ ' + r.error); return; }
    for (const p of panes) p.finishAsk();  // any in-flight turns: their SSE is being torn down in main
    // (Every lane is in `panes`, so the finishAsk sweep above covers them all.)
    appendTool('↻ Brain restarting…');
    setStatus(false, 'brain restarting…');
    setSub('Brain restarting…');
    let healthy = false;
    for (let i = 0; i < 20; i++) {       // ~30s ceiling; the brain is usually back in 1–2s
      await new Promise((r) => setTimeout(r, 1500));
      if (await window.neleus.brain.health()) { healthy = true; break; }
    }
    if (healthy) {
      setStatus(true);
      setSub('Brain online.');
      appendTool('↻ Brain restarted. Session continuity is preserved and your next message resumes it.');
      refreshBuildAll();                 // a fresh brain starts read-only — reflect that on every pane's build button
      loadAgentRoster();
    } else {
      setStatus(false, 'brain offline');
      setSub('Brain offline. Check the app console.');
      appendTool('✗ Brain did not come back. Check the app console.');
    }
  } finally {
    restarting = false;
  }
}

// ---------------------------------------------------------------------------
// Chat history: browse, resume (full server-side context via resumeId), rename, delete.
// ---------------------------------------------------------------------------
function relTime(ts) {
  if (!ts) return ''; const m = Math.floor((Date.now() - ts) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60); return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}
// The panel lives INSIDE each pane's column (like the build panel), owned by the pane that opened it:
// resume/rename/delete bind to THAT pane, never to whichever pane happens to hold focus. The list
// itself stays flat and global — listSessions() has no pane concept, deliberately (per-thread scoping
// is not attempted) — and delete clears EVERY pane holding the deleted key.
// This panel is /resume's picker. It carries a live filter (the brain's own session search),
// keyboard selection, and the three resume RULES — never open a chat twice, warn when this install
// cannot run the brain that holds the chat's memory, and never leave Send armed over a turn the
// brain is still running.
async function toggleResumePicker(pane, query) {
  const p = pane || focusedPane; if (!p) return;
  const panel = p.el.querySelector('.history-panel'); if (!panel) return;
  if (!panel.hidden && !query) { panel.hidden = true; p.inputEl.focus(); return; }
  await renderResumePicker(p, query || '');
}
const RESUME_LIMIT = 50;
/** One row shape from either source — the list (newest-first) or the search (best-match-first). */
async function resumeRows(query) {
  const q = String(query || '').trim();
  if (q) {
    let r; try { r = await window.neleus.brain.sessions.search(q); } catch { r = null; }
    return (r?.hits || []).map((h) => ({ key: h.key, title: h.title, updatedAt: h.updatedAt, meta: h.snippet || '' }));
  }
  let r; try { r = await window.neleus.brain.sessions.list(); } catch { r = null; }
  // Newest-first is STATED here rather than assumed of listSessions, which promises no order.
  return (r?.sessions || []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, RESUME_LIMIT)
    .map((s) => ({ key: s.key, title: s.title, updatedAt: s.updatedAt, meta: `${s.count} msgs` }));
}
/**
 * The one way a conversation is reopened. Every rule that makes a resume safe lives here, so no caller
 * can reach openSession() around them.
 */
async function resumeInto(pane, key) {
  if (!pane || !key) return 'gone';
  // COLLISION — the same chat in two lanes means two panes writing one record and a slot store that
  // would persist the duplicate. Focus the lane that already holds it; never open a second copy.
  const holder = panes.find((x) => x !== pane && (x.sessionKey === key || x.pendingSlotKey === key));
  if (holder) {
    switchToPane(holder);
    holder.appendTool(`↪ “${holder.title || key}” is already open in this lane, so it was focused rather than opened a second time.`);
    return 'focused';
  }
  const verdict = await pane.openSession(key);
  if (verdict !== 'ok') {
    pane.appendTool(verdict === 'gone'
      ? '✗ that conversation no longer exists: its record is gone from the brain.'
      : '✗ could not read that conversation: the brain answered, but not with a session. Nothing was changed here.');
    return verdict;
  }
  // WRONG LANE, said AT RESUME TIME rather than discovered on the next turn's coercion notice. The
  // transcript reads back either way; what does not come back is the model's own memory of it.
  if (pane.lockedLane && !isLane(pane.lockedLane)) {
    pane.appendTool('⚠ this conversation is locked to a lane this install does not run. The transcript above is here; the model’s memory of it is not. The governed brain answers from what it can read, and will say so.');
  }
  // BUSY — exactly what boot does (attachLiveStreams). A chat whose last turn is still running in the
  // brain must not come back with Send armed over it; markBusyFromBrain holds and polls it off.
  let report = null; try { report = await window.neleus.brain.turns(); } catch {}
  if (brainBusyVerdict({ report, chatKey: pane.sessionKey }) === true) pane.markBusyFromBrain();
  return 'ok';
}
async function renderResumePicker(pane, query = '') {
  const panel = pane.el.querySelector('.history-panel'); if (!panel) return;
  panel.hidden = false; panel.innerHTML = '';
  const head = el('div', 'hist-head');
  head.append(el('span', null, 'Resume a conversation'));
  const neu = el('button', 'btn-sm', '＋ New chat');
  neu.addEventListener('click', () => { pane.newChat(); panel.hidden = true; }); // pane-bound: a fresh chat in THIS pane
  head.append(neu); panel.append(head);
  const search = el('input', 'hist-search');
  search.placeholder = 'Search conversations… (↑ ↓ to pick, Enter to open, Esc to close)';
  search.value = query;
  panel.append(search);
  const list = el('div', 'hist-list'); panel.append(list);

  let rows = [], sel = 0, timer = null;
  const close = () => { panel.hidden = true; pane.inputEl.focus(); };
  const open = (r) => { if (!r) return; panel.hidden = true; resumeInto(pane, r.key); };
  const paint = () => {
    list.textContent = '';
    if (!rows.length) { list.append(el('div', 'muted hist-empty', search.value.trim() ? 'Nothing matches that.' : 'No past conversations yet.')); return; }
    rows.forEach((s, i) => {
      // `.current` marks the conversation open in the OWNING pane — not focusedPane: clicking the
      // panel focuses its pane, but any earlier render could then highlight another pane's session.
      const row = el('div', 'hist-row'); if (s.key === pane.sessionKey) row.classList.add('current');
      if (i === sel) row.classList.add('sel');
      const openBtn = el('button', 'hist-open');
      openBtn.append(el('div', 'hist-title', s.title || '(untitled)'));
      openBtn.append(el('div', 'hist-meta', `${s.meta} · ${relTime(s.updatedAt)}`));
      openBtn.addEventListener('click', () => open(s));
      const ren = el('button', 'btn-sm ghost', '✎'); ren.title = 'Rename';
      ren.addEventListener('click', (e) => {
        e.stopPropagation();
        const inp = el('input', 'hist-rename'); inp.value = s.title || ''; openBtn.replaceWith(inp); inp.focus(); inp.select();
        let done = false;
        const commit = async () => {
          if (done) return; done = true; const t = inp.value.trim();
          if (t && t !== s.title) {
            await window.neleus.brain.sessions.rename(s.key, t);
            // the shared bar prints the lane's name: renaming an OPEN conversation renames its lane
            for (const x of panes) if (x.sessionKey === s.key) { x.title = t; if (x === visibleLane()) reflectChatbar(); }
            renderRegister(); // the register card carries the same name
          }
          load(search.value);
        };
        inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } else if (ev.key === 'Escape') { done = true; load(search.value); } });
        inp.addEventListener('blur', commit);
      });
      const del = el('button', 'btn-sm ghost', '🗑'); del.title = 'Delete';
      del.addEventListener('click', async (e) => { e.stopPropagation(); if (confirm(`Delete “${s.title || s.key}”?`)) { await window.neleus.brain.sessions.delete(s.key); panes.filter((x) => x.sessionKey === s.key).forEach((x) => x.newChat()); load(search.value); } }); // clear EVERY pane holding the deleted session (not just the opener) so no slot points at a dead key
      row.append(openBtn, ren, del); list.append(row);
    });
  };
  const load = async (q) => { rows = await resumeRows(q); sel = 0; paint(); };

  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load(search.value), 150); }); // debounced: the search is a full scan of the session directory
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(sel + 1, rows.length - 1); paint(); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(sel - 1, 0); paint(); return; }
    if (e.key === 'Enter') { e.preventDefault(); open(rows[sel]); }
  });
  await load(query);
  search.focus(); search.select();
}
function compactContext(pane) {
  const p = pane || focusedPane; if (!p) return;
  if (p.asking) { p.appendTool('↻ Finish the current turn before compacting.'); return; }
  p.inputEl.value = 'We are compacting this session to keep it lean. Summarise everything important so far (key decisions, current state, and any open threads or next steps) in this chat, so it stays in the history above. Then give me a 3 to 4 sentence recap. After this I will start a fresh thread.';
  p.compactAfterDone = true;
  p.send();
}


// ---------------------------------------------------------------------------
// Inline watchable terminal: each agent command gets a live xterm block in the chat,
// streaming output as it runs, collapsible, with a Stop (Ctrl-C) button. You watch
// the agent work without leaving the conversation. (One-shot/read-only: no interactive stdin.)
// ---------------------------------------------------------------------------
const execBlocks = new Map(); // reqId → { term, fit, status, stop, block, logEl }
function execStart(evt) {
  if (execBlocks.has(evt.id)) return;
  // The exec is TAGGED at birth: server.mjs stamps the owning sessionKey, main translates
  // it to the live streamId. Route by identity; an exec whose chat has no open pane is dropped
  // here on purpose (its output still reaches the brain — this only skips the chat terminal block).
  // The heuristic below exists ONLY as the fallback for an untagged event (older brain).
  let pane = null;
  if (evt.streamId != null) {
    const owner = panesByStream.get(evt.streamId);
    // tagged but ownerless (pane closed mid-turn): DROP, loudly — an identified
    // orphan must never be guessed into an unrelated chat (same discipline as dispatchBrainEvent).
    if (!owner || !panes.includes(owner)) { console.warn('[exec] no chat pane for tagged command', evt.id, '(stream', evt.streamId + ')'); return; }
    pane = owner;
  } else {
    // fallback (untagged: an older brain without the source tag): exactly ONE asking pane is
    // unambiguous; otherwise the last-turn-started pane.
    const asking = panes.filter((x) => x.asking);
    pane = (asking.length === 1 ? asking[0] : activeTurnPane) || focusedPane;
  }
  if (!pane) return;
  const log = pane.logEl;
  const wrap = el('div', 'msg neleus');
  const block = el('div', 'exec-block running'); block.dataset.id = evt.id;
  const head = el('div', 'exec-head');
  const cmd = el('div', 'exec-cmd'); cmd.append(el('span', 'exec-caret', '▾')); cmd.append(el('span', 'exec-dollar', '$')); cmd.append(el('span', 'exec-text', evt.command || ''));
  const status = el('span', 'exec-status', 'running…');
  const stop = el('button', 'exec-stop', 'Stop');
  stop.addEventListener('click', (e) => { e.stopPropagation(); window.neleus.exec.interrupt(evt.id); status.textContent = 'stopping…'; });
  head.append(cmd, status, stop);
  const body = el('div', 'exec-body');
  const stick = logAtBottom(log);
  block.append(head, body); wrap.append(block); log.append(wrap); if (stick) log.scrollTop = log.scrollHeight;

  let term = null, fit = null;
  if (window.Terminal) {
    term = new window.Terminal({ theme: termTheme(), fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace", fontSize: 12, cursorBlink: false, disableStdin: true, convertEol: true, scrollback: 5000 });
    fit = new window.FitAddon.FitAddon(); term.loadAddon(fit); term.open(body);
    requestAnimationFrame(() => { try { fit.fit(); } catch {} });
  } else { body.textContent = '(terminal renderer unavailable)'; }
  head.addEventListener('click', () => { block.classList.toggle('collapsed'); if (!block.classList.contains('collapsed')) requestAnimationFrame(() => { try { fit?.fit(); } catch {} }); });
  execBlocks.set(evt.id, { term, fit, status, stop, block, logEl: log });
}
function execData(evt) { const b = execBlocks.get(evt.id); if (b?.term) { const stick = b.logEl && logAtBottom(b.logEl); b.term.write(evt.data); if (stick) b.logEl.scrollTop = b.logEl.scrollHeight; } }
function execExit(evt) {
  const b = execBlocks.get(evt.id); if (!b) return;
  b.block.classList.remove('running'); b.block.classList.add(evt.code === 0 ? 'ok' : 'err');
  b.status.textContent = `exit ${evt.code}`;
  b.stop?.remove();
  b.block.classList.add('collapsed'); // finished → collapse so it doesn't trap the scroll wheel
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
setupTopbar();      // frameless window controls + the ≡ application menu (independent of the chat init)
// Dev CSS hot-swap: re-attach the stylesheet(s) in place instead of reloading — zero disruption to chat.
window.neleus.dev?.onCssReload?.(() => {
  document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
    const href = link.getAttribute('href'); if (!href || !/\.css/i.test(href)) return;
    link.setAttribute('href', href.split('?')[0] + '?t=' + Date.now());
  });
});
// Lanes (sidecars) that failed their start preflight surface as system
// notices — a toast over whatever page you are on, plus an earcon, never a console line nobody
// reads. The buffer replays on boot (lanes start before this window existed); onDown streams later
// failures. This is the ONLY surface in the app for that failure class — do not let it go silent.
const laneNoticeShow = (n) => systemNotice(`⚠ ${n.lane} disabled: ${n.msg}`);
window.neleus.lanes?.notices?.().then((list) => (list || []).forEach(laneNoticeShow));
window.neleus.lanes?.onDown?.(laneNoticeShow);
// Gate the surface behind sign-in: initNeleus (which wakes the brain) only runs once
// the operator has a valid sidecar session. The topbar/view chrome above is harmless pre-login.
// A page an installed MODULE brought is shown only when that module is switched on for this organisation;
// otherwise it is removed. If the sidecar cannot say, every module page goes (fail closed). The API refuses the
// routes either way; this keeps the surface honest. With no module installed the map is empty.
const MODULE_PAGES = Object.fromEntries([...shellExtensions.pages].filter(([, d]) => d.module).map(([p, d]) => [p, d.module]));
async function hideDisabledModules() {
  if (!Object.keys(MODULE_PAGES).length) return;
  let on = new Set();
  try {
    const r = await window.neleus.sidecar.request('GET', '/api/modules');
    if (r?.status === 200) on = new Set((r.json?.data || []).filter((c) => c.isEnabled).map((c) => c.module?.code));
  } catch { /* unreachable: fail closed */ }
  for (const [page, code] of Object.entries(MODULE_PAGES)) {
    if (on.has(code)) continue;
    document.querySelector(`.nav-item[data-page="${page}"]`)?.remove();
    document.getElementById(`page-${page}`)?.remove();
  }
  if (!document.querySelector('[data-menu="modules"] .nav-item')) document.querySelector('[data-menu="modules"]')?.remove();
}
// The licence notice: GET /api/entitlements carries, per paid module, the renewal, grace or read-only
// notice. Renewal and grace notices are for administrators; the read-only notice is for everyone,
// because writes in that module now fail for everyone. Read on sign-in, after an import, and every six hours. Local
// only: the API answers from the licence files on this installation; nothing is asked of the publisher.
async function paintLicenceBanner() {
  const box = document.getElementById('licence-banner');
  const text = document.getElementById('licence-banner-text');
  if (!box || !text) return;
  let mods = [];
  try {
    const r = await window.neleus.sidecar.request('GET', '/api/entitlements');
    if (r?.status === 200) mods = r.json?.data?.modules || [];
  } catch { /* unreachable: show nothing rather than a guess */ }
  const admin = signedInUser?.role === 'ADMIN';
  const shown = mods.filter((m) => m.licenceRequired && m.notice && (admin || m.notice.level === 'readonly'));
  text.textContent = shown.map((m) => m.notice.text).join(' ');
  box.hidden = !shown.length;
}
setInterval(() => { if (signedInUser) paintLicenceBanner(); }, 6 * 3600 * 1000);

ensureAuth().then((user) => {
  signedInUser = user || null; // the ONE principal the shell holds; page modules read it through ctx
  resolveUidOnce(user?.id || null); // resolve the storage identity ONCE — never a silent re-key
  showWho(user);   // resolve and cache who is signed in (the line itself paints on the Your account page)
  voice.reflectTts();
  for (const fn of shellExtensions.signedIn) { try { fn(shellContext()); } catch (e) { console.error('[neleus] an extension failed after sign-in:', e); } }
  hideDisabledModules();    // a module the organisation does not have shows no page
  paintLicenceBanner();     // a paid module's renewal, grace or read-only notice
  // (The chat page has ONE view, so there is no view to restore — it simply opens.)
  showPage('neleus');
});


// ---------------------------------------------------------------------------
// Lazy page modules. Each vanilla page lives in its own module, imported on first visit so its
// code costs nothing until opened.
// ---------------------------------------------------------------------------
const pageMods = new Map();     // page → the module's returned handle
const pageModLoading = new Set(); // pages mid-import — a second click must not double-mount

/**
 * Lazily import a vanilla page module and register it for the second bar's `data-view` switching.
 * Re-visiting a loaded page calls its refresh() rather than re-importing.
 * @param {string} page      the page name (also the pageViews key)
 * @param {string} rootSel   the host element selector
 * @param {() => Promise<any>} load   the dynamic import
 * @param {string} exportName         the module's init export
 * @param {object} extra              extra ctx fields beyond { api, root }
 * @param {string} defaultView        the view to show when arriving without one chosen
 */
async function loadPageModule(page, rootSel, load, exportName, extra, defaultView) {
  const root = $(rootSel); if (!root) return;
  const existing = pageMods.get(page);
  if (existing) {
    // The view must change BEFORE the refresh, never after. A module's refresh() dispatches on the
    // view it is CURRENTLY showing, so refreshing first re-fetches the sub-page you are leaving —
    // and because that refresh is async and paints into this same root, its repaint lands on top of
    // the sub-page you switched to. You click Instances, the Builder paints back over it, and the
    // second bar asserts Instances while the Builder is on screen. Switching first also means the
    // sub-page you arrive on is the one that gets refetched, so publishing a template in the Builder
    // and clicking Templates shows the new template instead of the list from before you left.
    setPageView(page, pageCurView.get(page) || defaultView);
    existing.refresh?.();
    return;
  }
  if (pageModLoading.has(page)) return;
  pageModLoading.add(page);
  try {
    const mod = await load();
    const init = mod?.[exportName];
    if (typeof init !== 'function') throw new Error(`${exportName} is not exported`);
    const handle = init({ api: (m, p, b) => omnivaultApi.request(m, p, b), root, ...extra });
    pageMods.set(page, handle);
    pageViews.set(page, handle);
    // Apply whichever view the operator clicked to get here; otherwise the bar's first entry.
    setPageView(page, pageCurView.get(page) || defaultView);
  } catch (e) {
    // A failed import must SAY so on the page. Silently leaving "Loading…" is the same lie as an
    // inert control: the surface looks alive and is not.
    root.textContent = '';
    root.append(el('div', 'gl-empty', `${page} failed to load: ${e?.message || e}`));
  } finally { pageModLoading.delete(page); }
}

// The Brains view drives the desktop brain bridge through ctx: settings.js gets named capabilities, never window.neleus itself. `restart` reuses the
// full in-app restart path (status dot, health poll, per-pane recovery) rather than the bare IPC call.
const loadSettings = () => loadPageModule('settings', '#settings-root',
  () => import('./settings/settings.js'), 'initSettings', {
    // (signOut and showWho are not in this ctx — only the account page uses them, and passing a
    // capability a module cannot use is how a bridge outlives its reason. They are handed to
    // loadAccount below instead.)
    //
    // The signed-in principal. Sections that gate on the role (the company profile edit, for one)
    // read it here. Reaching it with api('GET', '/api/auth/me') would fail — main refuses that call
    // outright (AUTH_PATH) — and the views would render "unavailable: sidecar:request refused". The
    // shell already resolved this at sign-in, so it hands it over: no new IPC channel, no widening of
    // the auth wall, and no network at all for a value we hold. (The island gets it the same way.)
    principal: () => signedInUser,
    brain: {
      health: () => window.neleus.brain.health(),
      tierStatus: () => window.neleus.brain.tier.status(''),
      setDefaultTier: (t) => window.neleus.brain.tier.setDefault(t),
      restart: () => restartBrain(),
      // the model configuration (provider row, model, endpoint, encrypted key) and what the brain reports of it
      info: () => window.neleus.brain.healthInfo(),
      config: window.neleus.brain.config,
      laneLabel,
      defaultDriver,
      setDefaultDriver,
      harnessLane: HARNESS,
    },
    views: shellExtensions.settingsViews, // settings views of installed extensions
    licencesChanged: () => paintLicenceBanner(), // an import on Settings, Licences clears or changes the banner
  }, 'company');

// YOUR ACCOUNT — a page of its own, not a Settings view. Its heading reads just "Your account"; a
// breadcrumb without its root would assert a page that does not exist, so the page exists rather
// than the heading lying. Same lazy contract as Settings — no defaultView, because it has ONE
// surface and no views to switch between.
// It gets the two capabilities Settings does not carry, because it is the only thing that uses
// them: `signOut` (the shell's own — local token death first, then reload → login overlay) and
// `showWho` (the ONE place that decides how the identity line reads), plus the principal itself.
const loadAccount = () => loadPageModule('account', '#account-root',
  () => import('./account/account.js'), 'initAccount', {
    signOut,
    showWho,
    principal: () => signedInUser,
  }, null);

/** A loaded page module, or null after timeoutMs — the deep link must not hang on a failed import. */
function waitForPageMod(page, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => {
      const h = pageMods.get(page);
      if (h) return resolve(h);
      if (Date.now() - t0 > timeoutMs) return resolve(null);
      setTimeout(tick, 60);
    };
    tick();
  });
}

/**
 * What the shell hands an installed extension's callbacks (onShow, onSignedIn): named capabilities, never
 * window.neleus itself. See renderer/extensions.js.
 */
function shellContext() {
  return {
    $, el,
    api: (m, p, b) => omnivaultApi.request(m, p, b),
    vaultApi: omnivaultApi,
    loadPageModule, setPageView, pageCurView, showPage, waitForPageMod,
    principal: () => signedInUser,
    evidence: window.neleus?.evidence ? {
      upload: (nodeId, description) => omnivaultApi.evidenceUpload(nodeId, description),
      download: (nodeId, attachmentId, fileName) => omnivaultApi.evidenceDownload(nodeId, attachmentId, fileName),
    } : null,
  };
}

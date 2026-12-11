/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Explorer-view dock layout — the dock's PLACEMENT (above / beside-left /
// beside-right of the chat) and the draggable divider between dock and chat.
//
// The stage (#chat-stage) is a CSS grid whose template is chosen by data-dock-mode and sized by
// ONE custom property (--dock-size); this module only flips the attribute and the property — all
// track math (chat-column floor, collapse when the dock is hidden) lives in styles.css minmax().
// Drag uses pointerdown + setPointerCapture on the splitter itself — deliberately NOT
// window-global mousemove/mouseup listeners, which leak and fight
// other drags.
// Position + mode persist per VIEW (the dock is per-view, not per-lane). The
// chat page has ONE view, so the caller passes the constant 'chat' — the per-view shape stays because
// it costs nothing and is what any second view would need.

const LS_BASE = 'neleus.dockLayout'; // { [view]: { mode: 'above'|'left'|'right', above: px|null, beside: px|null } } — stored under storageKey()
const MODES = new Set(['above', 'left', 'right']);
const MIN_DOCK = 120;   // px — the dock never vanishes mid-drag (close it with ×, not the divider)
const MIN_CHAT_W = 520; // px — the chat column floor in beside modes (spec)
const MIN_CHAT_H = 160; // px — composer + a few lines stay reachable in above mode

// storageKey() is the caller's uid-scoped key (every user-scoped namespace hangs off
// the ONE resolved storage uid). Prefs load LAZILY on first use — the first apply() comes from
// showPage('neleus'), which only ever runs after resolveUidOnce — never at module eval, when the
// uid is still the 'local' placeholder.
// canPersist() is the caller's degraded-auth write gate: a boot that could not confirm
// the identity grounds READ-ONLY — it may READ the last-known-good namespace and show everything, but
// it must never WRITE under an identity it could not confirm. Same rule as persistSlots/persistChatView.
export function initDockLayout({ stage, splitter, dock, currentView, storageKey, canPersist }) {
  let prefs = null;
  const ensurePrefs = () => {
    if (prefs) return prefs;
    const key = storageKey();
    let raw = null;
    try {
      raw = localStorage.getItem(key);
      if (raw == null) {
        // adopt the legacy un-scoped key once, then retire it — a
        // read-only boot READS the legacy value but leaves both keys alone for a writable boot to migrate
        const legacy = localStorage.getItem(LS_BASE);
        if (legacy != null) {
          if (canPersist()) { localStorage.setItem(key, legacy); localStorage.removeItem(LS_BASE); }
          raw = legacy;
        }
      }
    } catch {}
    try { const p = JSON.parse(raw); prefs = p && typeof p === 'object' ? p : {}; } catch { prefs = {}; }
    return prefs;
  };
  const persist = () => {
    if (!canPersist()) return; // degraded-auth boot: the layout still applies for this session, it just isn't written
    try { localStorage.setItem(storageKey(), JSON.stringify(ensurePrefs())); } catch {}
  };
  const viewPrefs = () => {
    const P = ensurePrefs(), v = currentView();
    if (!P[v] || !MODES.has(P[v].mode)) P[v] = { mode: 'above', above: null, beside: null, ...(P[v] || {}) };
    if (!MODES.has(P[v].mode)) P[v].mode = 'above';
    return P[v];
  };
  const axisOf = (mode) => (mode === 'above' ? 'y' : 'x');
  const sizeKey = (mode) => (mode === 'above' ? 'above' : 'beside');

  // apply() re-paints the stage from the CURRENT view's prefs — called on every mode/size change and
  // by showPage('neleus') on boot + every view switch, so each view keeps its own dock arrangement.
  function apply() {
    const p = viewPrefs();
    stage.dataset.dockMode = p.mode;
    const size = p[sizeKey(p.mode)];
    if (Number.isFinite(size)) stage.style.setProperty('--dock-size', `${size}px`);
    else stage.style.removeProperty('--dock-size'); // CSS defaults (42vh above / 40% beside)
    for (const b of stage.querySelectorAll('.dock-modes [data-dockmode]')) b.classList.toggle('active', b.dataset.dockmode === p.mode);
  }

  // mode toggles (⊤ above · ⊢ beside-left · ⊣ beside-right) — statically declared in .editor-head;
  // scoped to THIS stage so a second dock head elsewhere could never double-bind
  for (const b of stage.querySelectorAll('.dock-modes [data-dockmode]')) {
    b.addEventListener('click', () => { viewPrefs().mode = b.dataset.dockmode; persist(); apply(); });
  }

  // ---- the divider drag: pointer capture, px clamps, rAF-throttled ----
  let dragging = null; // { id, axis, start, size } while a pointer is captured
  let raf = 0, pending = null;

  function clampSize(px, axis) {
    const r = stage.getBoundingClientRect(), s = splitter.getBoundingClientRect();
    const max = axis === 'y' ? r.height - s.height - MIN_CHAT_H : r.width - s.width - MIN_CHAT_W;
    return Math.round(Math.max(MIN_DOCK, Math.min(max, px)));
  }
  function applySize(px) { stage.style.setProperty('--dock-size', `${px}px`); }

  splitter.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || dock.hidden) return;
    const p = viewPrefs(), axis = axisOf(p.mode);
    const d = dock.getBoundingClientRect();
    dragging = { id: e.pointerId, axis, mode: p.mode, start: axis === 'y' ? e.clientY : e.clientX, size: axis === 'y' ? d.height : d.width };
    splitter.setPointerCapture(e.pointerId);
    splitter.classList.add('dragging');
    // dock-dragging kills the left panel's .16s width transition + pins the resize cursor for the drag
    document.body.classList.add('dock-dragging', axis === 'y' ? 'dock-dragging-y' : 'dock-dragging-x');
    e.preventDefault();
  });
  splitter.addEventListener('pointermove', (e) => {
    if (!dragging || e.pointerId !== dragging.id) return;
    const delta = (dragging.axis === 'y' ? e.clientY : e.clientX) - dragging.start;
    // in beside-RIGHT the dock sits after the divider, so dragging left (negative dx) grows it
    pending = clampSize(dragging.size + (dragging.mode === 'right' ? -delta : delta), dragging.axis);
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; if (pending != null) applySize(pending); });
  });
  function endDrag(e) {
    if (!dragging || (e && e.pointerId !== dragging.id)) return;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (pending != null) { applySize(pending); viewPrefs()[sizeKey(dragging.mode)] = pending; persist(); }
    pending = null; dragging = null;
    splitter.classList.remove('dragging');
    document.body.classList.remove('dock-dragging', 'dock-dragging-x', 'dock-dragging-y');
  }
  splitter.addEventListener('pointerup', endDrag);
  splitter.addEventListener('pointercancel', endDrag);
  splitter.addEventListener('lostpointercapture', () => endDrag(dragging && { pointerId: dragging.id }));

  // double-click resets THIS view's size on the current axis to the CSS default
  splitter.addEventListener('dblclick', () => {
    const p = viewPrefs();
    p[sizeKey(p.mode)] = null; persist();
    stage.style.removeProperty('--dock-size');
  });

  // no eager apply() here: the first paint waits for showPage('neleus') so the FIRST prefs read
  // happens after the storage uid is resolved (never against the pre-auth placeholder namespace)
  return { apply };
}

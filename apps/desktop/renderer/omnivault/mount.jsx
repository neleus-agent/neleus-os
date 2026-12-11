/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * OmniVault — React island mount contract.
 *
 * Bundled by `tools/build-omnivault.mjs` into `dist/omnivault.js` (IIFE, globalName `OmniVault`)
 * and loaded by `renderer/index.html`. `renderer/app.js` calls `mountOmniVault` when one of the
 * island's page sections becomes active, and `unmountOmniVault` on leave.
 *
 * Contract (stable):
 *   mountOmniVault(el, { api, onNavigate, view, onNavChange }) → mounts the React tree into `el`,
 *                                                                returns a handle (below).
 *   unmountOmniVault(el)                           → tears it down.
 *
 *   el          : a `<section class="page" id="page-*">` host element in index.html
 *                 (several pages mount this one bundle, each with its own locked view).
 *   api         : { request(method, path, body) } — authed proxy to the sidecar (:3001),
 *                 routed through window.neleus.sidecar.request in app.js. Returns the raw
 *                 response JSON ({ domains } | { nodes } | { success, data } — per endpoint).
 *   onNavigate  : (route) => void — lets the island ask the vanilla shell to switch pages.
 *   view        : locked view for this mount — one of the core views listed in
 *                 app/OmniVaultApp.jsx ('humans' | 'agents' | 'domains' | 'grants' | 'audit' |
 *                 'more'), or a view an installed extension registered (app/extensions.js).
 *   onNavChange : (model) => void — OPTIONAL. The external navigation bridge: called on mount and
 *                 on every sub-nav state change with the CURRENT nav model (plain JSON — see
 *                 app/nav.js). Safe to call often; the shell diffs it. Absent → the island behaves
 *                 exactly as before; every in-page control stays functional either way.
 *
 * The returned handle is the other half of that bridge:
 *   handle.navTo(groupId, itemId)  → drive the island's sub-nav from the shell's global bar.
 *                                    Unknown group/item is a NO-OP, never a throw.
 *   handle.navTo('__back')         → the back action, when model.back is non-null.
 *   handle.destroy()               → unmount (same as unmountOmniVault(el)).
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { OmniVaultApp } from './app/OmniVaultApp.jsx';
import { NavContext, createNavBus } from './app/nav.js';
import { publishIsland } from './app/island-api.js';
import { registrySummary } from './app/extensions.js';

// The island contract for prebuilt extension chunks (app/island-api.js), published as the bundle loads, so a chunk
// added after this script finds it. loadIslandChunks loads them (app/chunks.js); the shell calls it once at start.
publishIsland(globalThis);
export { loadIslandChunks, islandChunkState } from './app/chunks.js';
export { satisfiesIslandApi } from './app/island-api.js';
/** What installed extensions registered with the island (views, slots, grant targets, ...): names only. */
export const islandExtensions = registrySummary;

const _mounts = new WeakMap(); // el → { root, bus }

/**
 * Mount the OmniVault island into `el`. Idempotent: mounting twice on the same element reuses the root.
 * @param {HTMLElement} el
 * @param {{ api: { request: (m: string, p: string, b?: any) => Promise<any> }, onNavigate?: (route: string) => void, view?: string | null, onNavChange?: (model: any) => void }} opts
 * @returns {{ navTo: (groupId?: string, itemId?: string) => void, destroy: () => void }}
 */
export function mountOmniVault(el, opts = {}) {
  if (!el) throw new Error('mountOmniVault: host element required');
  let entry = _mounts.get(el);
  if (!entry) { entry = { root: createRoot(el), bus: createNavBus() }; _mounts.set(el, entry); }
  // Re-mounting the same element re-points the listener (and replays the current model to it).
  entry.bus.setListener(opts.onNavChange);
  entry.root.render(
    <React.StrictMode>
      <NavContext.Provider value={entry.bus}>
        <OmniVaultApp api={opts.api} onNavigate={opts.onNavigate} view={opts.view} />
      </NavContext.Provider>
    </React.StrictMode>
  );
  return {
    navTo: (groupId, itemId) => entry.bus.navTo(groupId, itemId),
    destroy: () => unmountOmniVault(el),
  };
}

/** Unmount the OmniVault island from `el`. No-op if nothing is mounted. */
export function unmountOmniVault(el) {
  const entry = _mounts.get(el);
  if (entry) { entry.root.unmount(); _mounts.delete(el); }
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The island contract: what an extension's island code may use, under ONE name, `@neleus/island`.
 *
 * Two ways an extension reaches it, the same names either way:
 *   - a source install (a development tree): tools/build-omnivault.mjs bundles `<ext>/ui/omnivault/index.jsx` into
 *     the island and aliases `@neleus/island` to this file;
 *   - prebuilt chunk (a closed module package): the module build, where the module is packaged, bundles the same entry into
 *     `<ext>/ui/omnivault/dist/island.js` with `@neleus/island`, `react` and `react/jsx-runtime` mapped to the global
 *     `window.__neleusIsland` this file publishes, so the chunk brings no second React. The island loads the chunk
 *     at start (app/chunks.js), after this global exists and before its first render.
 *
 * Versioned like the plugin-sdk: a chunk declares `"neleus": { "islandApi": "^1.0.0" }` in `<ext>/ui/package.json`
 * and the loader refuses one this island cannot satisfy. Adding a name is a minor bump; removing or changing one is
 * a major bump.
 */
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import {
  registerView, registerSlot, Slot, hasSlot, registerDomainView, registerColumn, registerClient,
  registerGrantTarget, registerStatusHue, registerStyles, registerSearchMode, on,
} from './extensions.js';
import { useAsync } from './hooks.js';
import { NavContext, useNavBridged, usePublishNav } from './nav.js';

export const ISLAND_API_VERSION = '1.0.0';

export {
  registerView, registerSlot, Slot, hasSlot, registerDomainView, registerColumn, registerClient,
  registerGrantTarget, registerStatusHue, registerStyles, registerSearchMode, on,
  useAsync, NavContext, useNavBridged, usePublishNav,
};

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * Does `version` satisfy `range`? Exact `x.y.z` or caret `^x.y.z` only (the plugin-sdk's rule); anything else
 * throws. As in that rule, `^0.y.z` pins the minor only, so `^0.0.3` accepts 0.0.5 (npm would pin the patch too).
 */
export function satisfiesIslandApi(range, version = ISLAND_API_VERSION) {
  const v = String(version).match(SEMVER);
  if (!v) throw new Error(`island API version "${version}" is not x.y.z`);
  const caret = typeof range === 'string' && range.startsWith('^');
  const r = (caret ? range.slice(1) : String(range)).match(SEMVER);
  if (!r) throw new Error(`islandApi range "${range}" is not x.y.z or ^x.y.z`);
  const [vM, vm, vp] = v.slice(1).map(Number);
  const [rM, rm, rp] = r.slice(1).map(Number);
  if (!caret) return vM === rM && vm === rm && vp === rp;
  if (vM !== rM) return false;
  if (rM === 0 && vm !== rm) return false;
  return vm > rm || (vm === rm && vp >= rp);
}

/** Publish the contract on `win` as `__neleusIsland` (frozen; a second publish is a no-op). */
export function publishIsland(win) {
  if (!win || win.__neleusIsland) return;
  win.__neleusIsland = Object.freeze({
    version: ISLAND_API_VERSION,
    React,
    jsxRuntime,
    registerView, registerSlot, Slot, hasSlot, registerDomainView, registerColumn, registerClient,
    registerGrantTarget, registerStatusHue, registerStyles, registerSearchMode, on,
    useAsync, NavContext, useNavBridged, usePublishNav,
  });
}

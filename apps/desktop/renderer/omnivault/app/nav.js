/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * OmniVault — external navigation bridge (the "nav bus").
 *
 * The island's sub-navigation (domain chips, layer chips, view toggle, sub-tabs) is local React
 * state. The vanilla shell wants to render that sub-navigation itself, as a GLOBAL second bar above
 * the island. This module is the bridge — nothing more. It is NOT a router: it publishes a plain-JSON
 * description of the current sub-nav upward, and accepts a (groupId, itemId) command downward.
 *
 * Contract (see mount.jsx):
 *   const handle = mountOmniVault(el, { …, onNavChange: (model) => {} });
 *   handle.navTo(groupId, itemId);   // shell → island; unknown group/item is a NO-OP, never a throw
 *   handle.navTo('__back');          // performs the back action when model.back is non-null
 *
 * The nav model is plain JSON — no React values, no functions:
 *   { back: { label, title } | null,
 *     title: string | null,
 *     groups: [ { id, items: [ { id, label, title?, active?, badge? } ] } ] }
 *
 * Exactly ONE component publishes per mounted view (the view root). A view that publishes `null`
 * neither publishes nor registers — that is how OmniVaultApp yields to a real publisher below it.
 */
import { createContext, useContext, useEffect, useRef } from 'react';

/** The bus, injected by mount.jsx. `null` outside a mount (or in any host that omits it). */
export const NavContext = createContext(null);

/**
 * Create a nav bus. One per mounted island element.
 * @returns {{ model: any, setListener(fn: ((m:any)=>void)|null|undefined): void,
 *             publish(m:any): void, setDispatch(fn:Function): void,
 *             clearDispatch(fn:Function): void, navTo(g?:string, i?:string): void }}
 */
export function createNavBus() {
  let listener = null;   // the shell's onNavChange
  let dispatch = null;   // the active view's (groupId, itemId) handler

  const emit = (model) => {
    if (!listener) return;
    // The shell is foreign code: a throwing listener must never break the island's render.
    try { listener(model); } catch (e) { console.warn('[omnivault] onNavChange threw', e); }
  };

  const bus = {
    model: null,
    /** (Re)attach the shell listener. Replays the current model so a late listener is never blind. */
    setListener(fn) {
      listener = typeof fn === 'function' ? fn : null;
      if (listener && bus.model) emit(bus.model);
    },
    /** Is a shell rendering our sub-nav for us? Views use this to drop the rows it has taken over. */
    hasListener() { return !!listener; },
    publish(model) { bus.model = model; emit(model); },
    setDispatch(fn) { dispatch = fn; },
    clearDispatch(fn) { if (dispatch === fn) dispatch = null; },
    navTo(groupId, itemId) {
      if (!dispatch || !groupId) return; // nothing mounted yet, or no group named → no-op
      try { dispatch(groupId, itemId); } catch (e) { console.warn('[omnivault] navTo threw', e); }
    },
  };
  return bus;
}

/**
 * Publish `model` upward and register `handlers` so `handle.navTo` can reach this view.
 *
 * @param {object|null} model     the nav model, or null to stay silent (yield to another publisher)
 * @param {Record<string, (itemId?: string) => void>|null} handlers
 *        keyed by group id, plus the reserved key '__back' for the back action. A group with no
 *        handler — or a handler that recognises no such item — is a no-op by construction.
 *
 * Publishing is keyed on the model's JSON, so an unchanged model does not re-notify the shell.
 * Handlers are read through a ref, so they are always the current render's closures without
 * re-registering on every render.
 */
/**
 * True when a shell is rendering this island's sub-navigation as its own bar, so the view should
 * NOT also render the rows that bar has taken over — otherwise the same controls appear twice and
 * the page loses the vertical space the shell bar is meant to win.
 *
 * Deliberately a plain read, not reactive state: mount.jsx calls `setListener` BEFORE `root.render`,
 * so the answer is already correct on the very first render and cannot flicker. A host that attaches
 * a listener later (nothing does today) would keep its in-page rows until the next render — which is
 * the safe direction to fail, because it leaves the operator MORE navigation rather than none.
 *
 * A host that passes no `onNavChange` keeps every in-page control untouched.
 */
export function useNavBridged() {
  const bus = useContext(NavContext);
  return !!(bus && bus.hasListener && bus.hasListener());
}

export function usePublishNav(model, handlers) {
  const bus = useContext(NavContext);
  const handlersRef = useRef(null);
  const dispatchRef = useRef(null);
  if (dispatchRef.current === null) {
    dispatchRef.current = (groupId, itemId) => {
      const map = handlersRef.current;
      const fn = map ? map[groupId] : null;
      if (typeof fn === 'function') fn(itemId);
    };
  }
  useEffect(() => { handlersRef.current = handlers || null; });

  const key = model == null ? null : JSON.stringify(model);
  const silent = key === null;

  useEffect(() => {
    if (!bus || silent) return undefined;
    const d = dispatchRef.current;
    bus.setDispatch(d);
    return () => bus.clearDispatch(d);
  }, [bus, silent]);

  useEffect(() => {
    if (!bus || key === null) return;
    bus.publish(JSON.parse(key)); // a fresh plain object per publish — the shell may keep it
  }, [bus, key]);
}

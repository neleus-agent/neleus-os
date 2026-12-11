/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Runtime-loaded island chunks.
 *
 * The preload lists every installed extension that ships a prebuilt chunk and no island source
 * (`window.neleus.islandChunks`: [{ kind, name, url, islandApi, refused? }], url relative to the renderer page). The
 * shell calls loadIslandChunks with that list once at start, before the island's first mount. Each chunk is one
 * classic script element (no inline code, no eval, no blob or data URL), which the page's CSP allows; what decides
 * WHICH files load is the preload's listing, not the CSP (under file:// `'self'` matches any file URL). A chunk
 * registers through `window.__neleusIsland` (app/island-api.js).
 *
 * A chunk is REFUSED, never fatal and never half-loaded, when the listing refused it (`refused`: a reason found in
 * main or the preload, where a signature and hash verifier hooks in: apps/desktop/main/preload.cjs), when it
 * declares no islandApi or a range this island cannot satisfy, or when it fails to load or run. While a chunk runs it
 * sees a staging copy of the contract: what it registers is recorded and applied to the island only after a clean
 * load, so a chunk that registers and then throws leaves nothing behind. The result names each refusal so the shell
 * can say so where it is read.
 */
import { satisfiesIslandApi, ISLAND_API_VERSION } from './island-api.js';
import { extraSearchModes } from './extensions.js';

const loaded = [];
const refused = [];

/** Contract names that change the island: staged per chunk. Everything else (React, Slot, hooks) passes through. */
const REGISTERS = [
  'registerView', 'registerSlot', 'registerDomainView', 'registerColumn', 'registerClient', 'registerGrantTarget',
  'registerStatusHue', 'registerStyles', 'registerSearchMode', 'on',
];

/**
 * A copy of `live` whose register calls are recorded until commit() (then applied, and later calls go straight
 * through) or drop() (then discarded, and later calls are ignored with a warning).
 */
function stageContract(live, id) {
  const calls = [];
  let mode = 'stage';
  const facade = { ...live };
  for (const name of REGISTERS) {
    facade[name] = (...args) => {
      if (mode === 'live') return live[name](...args);
      if (mode === 'dropped') { console.warn(`[omnivault] refused island chunk ${id} called ${name}; ignored`); return undefined; }
      // The one register call that can refuse: check it now, so the chunk throws here and commit() never can.
      if (name === 'registerSearchMode') {
        const sid = args[0]?.id;
        const taken = extraSearchModes().some((m) => m.id === sid) || calls.some(([n, a]) => n === name && a[0]?.id === sid);
        if (!sid || taken) throw new Error(`search mode ${sid} is registered twice or has no id`);
      }
      calls.push([name, args]);
      return undefined;
    };
  }
  return {
    facade: Object.freeze(facade),
    commit() { mode = 'live'; for (const [name, args] of calls.splice(0)) live[name](...args); },
    drop() { mode = 'dropped'; calls.length = 0; },
  };
}

/**
 * Add one classic script and wait for it. A script that throws while running reports through `error` on window,
 * between appending it and its load event. Under file:// the browser mutes that event ("Script error.", no file
 * name: a file URL is an opaque origin), so it is not matched by file name: chunks load one at a time, and an error
 * in that window is taken as the chunk's (it is then refused whole). The full error is still in the console.
 */
function addScript(doc, win, url) {
  return new Promise((resolve, reject) => {
    const s = doc.createElement('script');
    let thrown = null;
    const onError = (ev) => { thrown = thrown || ev?.error || new Error(ev?.message || 'it threw while running'); };
    win.addEventListener?.('error', onError);
    const done = (err) => { win.removeEventListener?.('error', onError); err ? reject(err) : resolve(); };
    s.onload = () => done(thrown);
    s.onerror = () => done(new Error(`could not load ${url}`));
    s.src = url;
    s.async = false;
    (doc.head || doc.documentElement).appendChild(s);
  });
}

/**
 * Load `list` in order. Returns { loaded: ['kind/name'], refused: [{ id, reason }] } for this call.
 * @param {Array<{ kind: string, name: string, url: string, islandApi?: string, refused?: string }>} list
 */
export async function loadIslandChunks(list, { doc = globalThis.document, win = globalThis } = {}) {
  const out = { loaded: [], refused: [] };
  const live = win.__neleusIsland;
  if (!live) throw new Error('loadIslandChunks: the island contract is not published (load omnivault.js first)');
  if (live.version !== ISLAND_API_VERSION) throw new Error(`loadIslandChunks: window.__neleusIsland is not this island's contract (${live.version})`);
  for (const c of list || []) {
    const id = `${c.kind}/${c.name}`;
    let reason = null;
    try {
      if (c.refused) reason = String(c.refused);
      else if (!c.islandApi) reason = 'the package.json of its ui folder declares no neleus.islandApi';
      else if (!satisfiesIslandApi(c.islandApi)) reason = `it needs island API ${c.islandApi}, this app has ${ISLAND_API_VERSION}`;
    } catch (e) { reason = e.message; }
    if (!reason) {
      const staged = stageContract(live, id);
      win.__neleusIsland = staged.facade;
      try { await addScript(doc, win, c.url); } catch (e) { reason = `it failed to load: ${e?.message || e}`; }
      finally { win.__neleusIsland = live; }
      if (reason) staged.drop();
      else staged.commit();
    }
    if (reason) { const r = { id, reason }; out.refused.push(r); refused.push(r); console.warn(`[omnivault] island chunk ${id} refused: ${reason}`); }
    else { out.loaded.push(id); loaded.push(id); }
  }
  return out;
}

/** Every chunk loaded or refused since start. */
export function islandChunkState() {
  return { loaded: [...loaded], refused: refused.map((r) => ({ ...r })) };
}

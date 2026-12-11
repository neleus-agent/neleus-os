/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The keyed lane store's pure decisions, extracted so they can be tested outside the renderer
// (same rationale as slot-gate.mjs — the branches that decide whether a conversation
// pointer survives must be provable by a test, not verified by reading).
//
// Store shape (localStorage `neleus.chatLanes.<uid>`):
//   { lanes: { <chatKey>: { born, stream, order, designation? } }, focus: <chatKey>|null, mru: [<chatKey>…] }
//
// A lane's IDENTITY is its chatKey — never an order index in panes[] (an index shifts when panes open or close).
// `order` is explicit display order; `stream` rides along as auxiliary replay-mapping data only;
// `designation` is RESERVED for the explorer/office pane bindings — normalize
// passes it through, nothing writes it yet. The store holds N lanes; any pane cap is a UI concern.

/** A fresh, empty lane store. */
export function emptyLaneStore() {
  return { lanes: {}, focus: null, mru: [] };
}

/**
 * Validate/repair a parsed lane-store blob. Returns a normalized store, or null when the value is
 * not a lane store at all (caller falls through to migration — same contract as a JSON.parse throw).
 * Repairs are conservative: an invalid lane is dropped, an unknown focus becomes null, mru is
 * filtered to known lanes. `born` defaults TRUE for the same reason slotDisposition's does: an
 * entry that carries no flag predates the flag, and every such key came from the brain.
 */
export function normalizeLaneStore(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (!parsed.lanes || typeof parsed.lanes !== 'object' || Array.isArray(parsed.lanes)) return null;
  const store = emptyLaneStore();
  for (const [key, lane] of Object.entries(parsed.lanes)) {
    if (!key || !lane || typeof lane !== 'object') continue;
    store.lanes[key] = {
      born: lane.born !== false,
      stream: typeof lane.stream === 'string' && lane.stream ? lane.stream : null,
      order: Number.isFinite(lane.order) ? lane.order : Number.MAX_SAFE_INTEGER,
      ...(typeof lane.designation === 'string' && lane.designation ? { designation: lane.designation } : {}),
    };
  }
  store.focus = typeof parsed.focus === 'string' && parsed.focus in store.lanes ? parsed.focus : null;
  store.mru = Array.isArray(parsed.mru) ? parsed.mru.filter((k) => typeof k === 'string' && k in store.lanes) : [];
  return store;
}

/**
 * One-time migration: positional `{ slots: [{key, born?, stream}|null …], focus: <index> }` →
 * keyed lanes. Null slots (a keyless pane — impossible now that keys are minted at construction,
 * but present in older blobs) carry no conversation, so they compact away; every KEYED slot keeps
 * its relative order and its born/stream verbatim. Focus follows the focused slot's KEY, not its
 * index, so it survives the compaction.
 *
 * The caller keeps the positional blob on disk until the keyed shape has been READ BACK once —
 * the recovery path must never be the deletion path.
 */
export function migratePositionalSlots(old) {
  if (!old || typeof old !== 'object' || !Array.isArray(old.slots)) return null;
  const store = emptyLaneStore();
  let order = 0;
  for (const slot of old.slots) {
    if (!slot || typeof slot !== 'object' || typeof slot.key !== 'string' || !slot.key) continue;
    if (slot.key in store.lanes) continue; // a duplicated key can only own one lane
    store.lanes[slot.key] = {
      born: slot.born !== false, // absent ⇒ predates client-minted keys ⇒ born by construction (slot-gate.mjs default)
      stream: typeof slot.stream === 'string' && slot.stream ? slot.stream : null,
      order: order++,
    };
  }
  const focused = old.slots?.[old.focus];
  store.focus = focused && typeof focused.key === 'string' && focused.key in store.lanes ? focused.key : null;
  return laneCount(store) ? store : null;
}

/** Lanes as an ordered array of `{ key, born, stream, order, designation? }`, ascending by order. */
export function lanesInOrder(store) {
  if (!store || !store.lanes) return [];
  return Object.entries(store.lanes)
    .map(([key, lane]) => ({ key, ...lane }))
    .sort((a, b) => a.order - b.order);
}

/** How many lanes the store holds. */
export function laneCount(store) {
  return store && store.lanes ? Object.keys(store.lanes).length : 0;
}

/** Insert or update a lane. Pure store op — no DOM, no cap (any cap is the UI's concern). */
export function upsertLane(store, key, { born = true, stream = null, order = 0, designation } = {}) {
  if (!store || !store.lanes || typeof key !== 'string' || !key) return store;
  store.lanes[key] = { born: born !== false, stream: stream || null, order, ...(designation ? { designation } : {}) };
  return store;
}

/** Remove a lane; focus/mru entries pointing at it are cleared. The ONLY op that forgets a lane. */
export function removeLane(store, key) {
  if (!store || !store.lanes || !(key in store.lanes)) return store;
  delete store.lanes[key];
  if (store.focus === key) store.focus = null;
  store.mru = (store.mru || []).filter((k) => k !== key);
  return store;
}

/** Set the focused lane (must exist; unknown keys clear focus rather than dangle). */
export function setFocus(store, key) {
  if (!store) return store;
  store.focus = key && store.lanes && key in store.lanes ? key : null;
  return store;
}

/** Move a key to the front of the MRU list (most recent first). */
export function touchMru(store, key) {
  if (!store || typeof key !== 'string' || !key) return store;
  store.mru = [key, ...(store.mru || []).filter((k) => k !== key)];
  return store;
}

/**
 * Resolve the storage identity for every user-scoped namespace — ONCE, before any namespaced read.
 * The failure this prevents: a user id that defaults to 'local' and is re-assigned
 * from a degraded auth answer silently RE-KEYS `neleus.chatSlots.<uid>` (and every sibling
 * namespace), so the open chats vanish while their session files sit intact on disk.
 *
 * The rule: NEVER fall back to a different namespace silently.
 *   • auth answered with a user  → that uid, writable; the caller records it as `neleus.lastUid`.
 *   • auth degraded, lastUid known → the last-known-good uid, READ-ONLY: the surface grounds in the
 *     right namespace (nothing vanishes) but persists are refused until an authed boot confirms the
 *     operator. An auth blip costs a retry, never a conversation.
 *   • neither → 'local', writable: a genuinely local, never-authed install keeps today's behavior.
 *
 * @param {{authUid?: string|null, lastUid?: string|null}} ids
 * @returns {{uid: string, writable: boolean}}
 */
export function resolveStorageUid({ authUid, lastUid } = {}) {
  if (typeof authUid === 'string' && authUid) return { uid: authUid, writable: true };
  if (typeof lastUid === 'string' && lastUid) return { uid: lastUid, writable: false };
  return { uid: 'local', writable: true };
}

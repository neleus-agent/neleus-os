/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The floor registry: which floors this installation has, the sensitivity of each (business | private) and the
 * one-word legacy `floor:` values (business | private | both) each floor answers to.
 *
 * The core has two floors: GRC (business) and PERSONAL (private). Any other floor is contributed by an installed
 * extension, through its loader: the API's loadExtensions() and the brain's extensions.mjs call registerFloor()
 * while the extensions register, then markFloorsLoaded() once all of them have. Every reader below throws when
 * it runs before that, because a registry read early silently lacks every contributed floor: an entry point
 * that classifies floors must load the extensions first.
 *
 * Order, wherever floors are listed: business before private, and within each the core floor before the
 * contributed ones (in registration order).
 *
 * One state per process, kept on globalThis, so every copy of this file a runner may load (a test runner's
 * transformed copy beside the native one, or a CommonJS caller beside an ES module one) reads the same registry.
 */
const STATE_KEY = Symbol.for('neleus.floor-registry');
const state = (globalThis[STATE_KEY] ??= { contributed: [], loaded: false });

const SENSITIVITIES = ['business', 'private'];
const LEGACY_WORDS = ['business', 'private', 'both'];
const CORE = Object.freeze([
  Object.freeze({ code: 'GRC', sensitivity: 'business', legacy: Object.freeze(['business', 'both']) }),
  Object.freeze({ code: 'PERSONAL', sensitivity: 'private', legacy: Object.freeze(['private', 'both']) }),
]);

/** The core floors, present in every installation. */
export const CORE_FLOORS = Object.freeze(CORE.map((f) => f.code));

/**
 * Add a floor an extension brings. `available`, when given, decides at each call whether the floor is usable
 * in this installation right now (floorUsable below); without it a registered floor is always usable.
 * Registering the same floor again with the same sensitivity and legacy words is a no-op (a given `available`
 * replaces the earlier one); registering it differently throws.
 */
export function registerFloor({ code, sensitivity, legacy = [], available } = {}) {
  const c = String(code ?? '');
  if (!/^[A-Z][A-Z0-9_]*$/.test(c)) throw new Error(`floor "${code}": a floor code is upper case letters, digits and _`);
  if (CORE_FLOORS.includes(c)) throw new Error(`floor "${c}" is a core floor and cannot be registered`);
  if (!SENSITIVITIES.includes(sensitivity)) throw new Error(`floor "${c}": unknown sensitivity "${sensitivity}" (business | private)`);
  if (!Array.isArray(legacy) || legacy.some((w) => !LEGACY_WORDS.includes(w))) {
    throw new Error(`floor "${c}": legacy must be a list of ${LEGACY_WORDS.join(' | ')}`);
  }
  if (available !== undefined && typeof available !== 'function') throw new Error(`floor "${c}": available must be a function`);
  const entry = Object.freeze({ code: c, sensitivity, legacy: Object.freeze([...new Set(legacy)]), available });
  const i = state.contributed.findIndex((f) => f.code === c);
  if (i < 0) { state.contributed.push(entry); return; }
  const prior = state.contributed[i];
  if (prior.sensitivity !== entry.sensitivity || prior.legacy.join() !== entry.legacy.join()) {
    throw new Error(`floor "${c}" is registered twice, differently`);
  }
  if (available) state.contributed[i] = entry;
}

/** Called by each extension loader once every installed extension has registered (and by a unit-test set-up
 *  that runs the core alone, which declares that state explicitly). */
export function markFloorsLoaded() {
  state.loaded = true;
}

function all(what) {
  if (!state.loaded) {
    throw new Error(`the floor registry (${what}) was read before the installed extensions were loaded: load them at this entry point first`);
  }
  const c = state.contributed;
  return SENSITIVITIES.flatMap((s) => [...CORE.filter((f) => f.sensitivity === s), ...c.filter((f) => f.sensitivity === s)]);
}

/** Every floor code of this installation, in the registry order. */
export function floorCodes() {
  return all('floorCodes').map((f) => f.code);
}

/** True when `code` is a floor of this installation (core or registered). */
export function isFloor(code) {
  return all('isFloor').some((f) => f.code === code);
}

/** The sensitivity of a floor (business | private), or undefined for a code this installation does not have. */
export function floorSensitivity(code) {
  return all('floorSensitivity').find((f) => f.code === code)?.sensitivity;
}

/** The floor set a legacy one-word `floor:` value stands for (business | private | both), or undefined for any
 *  other word. A new array on each call. */
export function legacyFloorSet(word) {
  const floors = all('legacyFloorSet');
  return LEGACY_WORDS.includes(word) ? floors.filter((f) => f.legacy.includes(word)).map((f) => f.code) : undefined;
}

/** True when `code` is a core floor, or a registered floor that is usable right now. */
export function floorUsable(code) {
  const f = all('floorUsable').find((x) => x.code === code);
  return !!f && (!f.available || f.available() === true);
}

/** The registered floors, as they were registered (test seam: lets a test put them back after a reset). */
export function contributedFloors() {
  return [...state.contributed];
}

/** Test seam: drop every registered floor (the core-only registry). Whether the registry counts as loaded is
 *  left as it is. */
export function resetFloorsForTest() {
  state.contributed = [];
}

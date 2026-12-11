/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Install mode — the runtime floor filter that makes Neleus separable into clean
// private-only OR business-only environments. Single source of truth,
// imported by the brain (connector + roster loading) and sync-agents (floor metadata).
//
// Modes:
//   full      — everything loads (the all-floors install; must be stamped explicitly).
//   business  — only the business floor + always-on "both" spine.
//   personal  — only the private floor + always-on "both" spine.  (`private` is an alias.)
//
// The RBAC wall is still enforced by agent NAME in the broker and in the synced grants (sync-agents.mjs);
// this filter is about which connectors/agents are *present* in a given install, not about
// widening any permission. A "both"-floor agent (Neleus, Ava) is the platform spine and
// always loads, so an install is never empty.
import { floorCodes, floorSensitivity } from './floor-registry.mjs';

/**
 * Resolve the install mode from an env bag. UNSET, blank and unrecognized values all resolve to
 * `spine`: only the always-on "both" agents/connectors load. The all-floors `full` install must be
 * stamped explicitly (NELEUS_INSTALL_MODE=full in the .env), so a forgotten build stamp yields the
 * narrowest install, never the widest (a permissive posture must never be the accident of a missing or
 * typo'd variable).
 */
export function resolveInstallMode(env = (typeof process !== 'undefined' ? process.env : {})) {
  const raw = String(env.NELEUS_INSTALL_MODE || '').toLowerCase().trim();
  if (raw === 'full') return 'full';
  if (raw === 'personal' || raw === 'private') return 'personal';
  if (raw === 'business') return 'business';
  return 'spine';
}

/** Is a connector on `floor` (business|private|both) included in this install `mode`? Agents use
 *  agentFloorsAllowed below, over their floor SET. */
export function floorAllowed(floor, mode = resolveInstallMode()) {
  if (mode === 'full') return true;
  const f = String(floor || 'both').toLowerCase();
  if (f === 'both') return true;            // the spine is always present
  if (mode === 'business') return f === 'business';
  if (mode === 'personal') return f === 'private';
  return false; // unknown mode (incl. `spine`): nothing beyond the spine loads — fail closed
}

// The sensitivity of each floor of this installation, { code: 'business' | 'private' }: the core floors and the
// ones installed extensions register (floor-registry.mjs), in the registry order. This is what turns an agent's
// floor SET into the business/personal install split below. A read-only live view: it answers from the registry
// at the moment it is read, and reading it before the extensions are loaded throws.
export const FLOOR_SENSITIVITY = new Proxy({}, {
  get: (_t, k) => (typeof k === 'string' ? floorSensitivity(k) : undefined),
  has: (_t, k) => typeof k === 'string' && floorSensitivity(k) !== undefined,
  ownKeys: () => floorCodes(),
  getOwnPropertyDescriptor: (_t, k) => {
    const v = typeof k === 'string' ? floorSensitivity(k) : undefined;
    return v === undefined ? undefined : { value: v, writable: false, enumerable: true, configurable: true };
  },
  set: () => false,
  defineProperty: () => false,
  deleteProperty: () => false,
});

/**
 * Is an AGENT holding the floor set `floors` (e.g. ['GRC', 'PERSONAL']) present in this install `mode`?
 * business → it holds a business-sensitivity floor; personal → it holds a private one; spine (and any
 * unknown mode) → it holds both, i.e. a cross-floor agent. FAIL CLOSED: a floor set that is missing,
 * empty or names an unknown floor loads in no mode but `full` — defaulting a missing
 * floor to `both` would load every agent into every install.
 */
export function agentFloorsAllowed(floors, mode = resolveInstallMode()) {
  if (mode === 'full') return true;
  if (!Array.isArray(floors) || floors.length === 0) return false;
  const sens = floors.map((f) => floorSensitivity(String(f).toUpperCase()));
  if (sens.includes(undefined)) return false;
  const business = sens.includes('business'), personal = sens.includes('private');
  if (mode === 'business') return business;
  if (mode === 'personal') return personal;
  return business && personal; // spine: only the cross-floor agents
}

// Which floor each connector belongs to. The core's own connectors are on every floor (`both`, also the
// default for a name that is not listed). A connector an installed extension brings is registered here with
// its floor by the brain's extension loader, so a business-only or personal-only install drops the others.
export const CONNECTOR_FLOOR = {};

/** Record the floor of a connector (business | private | both). Called by the brain's extension loader. */
export function registerConnectorFloor(name, floor) {
  const f = String(floor || 'both').toLowerCase();
  if (!['business', 'private', 'both'].includes(f)) throw new Error(`connector "${name}": unknown floor "${floor}"`);
  CONNECTOR_FLOOR[name] = f;
}

/** Is a connector (by registered server name) included in this install `mode`? */
export function connectorAllowed(name, mode = resolveInstallMode()) {
  return floorAllowed(CONNECTOR_FLOOR[name] || 'both', mode);
}

/** The mode resolved at import time — convenient for a one-shot boot read. */
export const INSTALL_MODE = resolveInstallMode();

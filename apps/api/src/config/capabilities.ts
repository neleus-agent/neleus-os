/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Capabilities: behaviours the core carries but ships SWITCHED OFF.
 *
 * There is no edition flag to set. A capability is off unless an installed extension switches it on while it
 * loads (extensions/index.ts), so what an installation can do follows from what is installed, never from an
 * environment variable. Off is always the more restrictive behaviour.
 *
 *   staff-access         a vendor staff account may act across tenants. Off: the staff flag on an account is
 *                        ignored everywhere and no staff account can be created.
 *   direct-writes        a tenant with more than one person changes records directly. Off: such a tenant
 *                        changes records by proposal, and a different person commits (maker-checker).
 *
 * Floors follow the same rule (floorAvailable below): the core floors are always there, any other floor only
 * when an installed extension registers it.
 */
import { Floor } from '@prisma/client';
import { floorRegistry } from '../extensions';

export type Capability = 'staff-access' | 'direct-writes';

const enabled = new Set<Capability>();

/** Switch a capability on. Called by an extension while it loads; there is no way to switch one off again. */
export function enableCapability(capability: Capability): void {
  enabled.add(capability);
}

export function hasCapability(capability: Capability): boolean {
  return enabled.has(capability);
}

/** The effective staff flag of an account: true only when staff access is on AND the account carries the flag. */
export function staffAccess(flag: unknown): boolean {
  return enabled.has('staff-access') && flag === true;
}

const SCHEMA_FLOORS = new Set<string>(Object.values(Floor));

/**
 * True when the named floor is usable in this installation: a core floor, or a floor an installed extension
 * registered and that is usable right now (packages/shared/floor-registry.mjs). A floor the schema carries but
 * this installation does not have is refused. No floor (null: the domain is unknown) or a value that is no floor
 * of the schema is not decided here; the gates after this one decide it.
 */
export function floorAvailable(floor: string | null | undefined): boolean {
  if (floor == null || !SCHEMA_FLOORS.has(floor)) return true;
  return floorRegistry().floorUsable(floor);
}

/** Test seam: return to the shipped state (every capability off, no registered floor: the core alone). */
export function resetCapabilitiesForTest(): void {
  enabled.clear();
  floorRegistry().resetFloorsForTest();
}

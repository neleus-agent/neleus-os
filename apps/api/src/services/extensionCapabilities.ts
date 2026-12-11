/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Named capabilities one extension offers another, so neither imports the other's files.
 *
 * The offering extension registers a function under a stable name in its register(); a user looks it up when it
 * needs it and handles "not installed" (undefined) itself. Names are `<area>.<what>`.
 * The core gives no meaning to a name. Notifications have their own typed seam (notificationCapability.ts).
 */
const capabilities = new Map<string, unknown>();

export function registerCapability<T>(name: string, impl: T): void {
  if (capabilities.has(name) && capabilities.get(name) !== impl) throw new Error(`two extensions register the capability "${name}"`);
  capabilities.set(name, impl);
}

/** The capability registered under `name`, or undefined when no installed extension offers it. */
export function capability<T>(name: string): T | undefined {
  return capabilities.get(name) as T | undefined;
}

/** Tests only: put a stand-in in place of (or remove) a capability. */
export function setCapabilityForTest(name: string, impl: unknown): void {
  if (impl === undefined) capabilities.delete(name);
  else capabilities.set(name, impl);
}

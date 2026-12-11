/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * What a supplier offers beyond its keyed accounts. The core registry knows suppliers and accounts, and
 * resolves an account key for a connector. An installed extension that catalogues the models a supplier
 * serves registers a provider here: the supplier list then carries its offerings, and a resolve that names
 * a capability carries the model chosen for it. With no provider the list carries no offerings and resolve
 * answers `model: null`.
 */
export interface SupplierOfferingProvider {
  /** Offerings per supplier id, already shaped for the UI. A supplier with none may be left out. */
  list(supplierIds: string[]): Promise<Record<string, unknown[]>>;
  /** The model a supplier serves for a capability, or null when it serves none. */
  pick(supplierId: string, capability: string): Promise<unknown | null>;
}

let provider: SupplierOfferingProvider | null = null;

export function registerSupplierOfferings(p: SupplierOfferingProvider): void {
  if (provider) throw new Error('a supplier offering provider is already registered');
  provider = p;
}

export function supplierOfferings(): SupplierOfferingProvider | null {
  return provider;
}

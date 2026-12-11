/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Status values the node listing leaves out. Empty in the shipped core, so every status is listed; an
 * installed extension may add to it while it loads (extensions/index.ts). It only narrows a listing: a
 * record read by id, search or traversal is unaffected.
 */
const excluded = new Set<string>();

/** Leave records with this status value out of node listings. Called by an extension while it loads. */
export function excludeStatusFromListings(statusValue: string): void {
  excluded.add(statusValue);
}

/** The status values a listing leaves out, or undefined when there are none. */
export function listingExclusions(): string[] | undefined {
  return excluded.size ? [...excluded] : undefined;
}

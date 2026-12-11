/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

/**
 * A database integration tests may write to: its name says it is scratch (a `test`, `tests` or `scratch`
 * word, e.g. neleus_tests, neleus_scratch). Any other name may be a real vault, whatever it is
 * called, so integration tests refuse it unless the run opts in with NELEUS_TESTS_AGAINST_LIVE=1.
 */
export function isScratchDatabaseName(name: string): boolean {
  return /(^|_)(test|tests|scratch)(_|$)/i.test(name);
}

/** The database name in a connection URL; undefined when unset or unparseable. */
export function databaseNameOf(url: string | undefined): string | undefined {
  try { return url ? decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) : undefined; } catch { return undefined; }
}

/** The databases among the given URLs that are not scratch. */
export function nonScratchDatabases(urls: (string | undefined)[]): string[] {
  return urls.map(databaseNameOf).filter((n): n is string => !!n && !isScratchDatabaseName(n));
}

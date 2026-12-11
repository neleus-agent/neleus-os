/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect } from 'vitest';
import { isScratchDatabaseName, nonScratchDatabases } from '../helpers/scratchDb';

// The integration-test guard (__tests__/setup.ts) refuses every database not named as scratch, not one known name.
describe('integration tests refuse any database not named as scratch', () => {
  it.each(['neleus_grc', 'neleus', 'neleus_client', 'vault', 'contest', 'neleus_testing', 'production'])('refuses %s', (db) => {
    expect(isScratchDatabaseName(db)).toBe(false);
  });
  it.each(['app_unit_tests', 'app_two_scratch', 'app_v1_test', 'app_demo_client_scratch', 'test', 'scratch_v43'])('admits %s', (db) => {
    expect(isScratchDatabaseName(db)).toBe(true);
  });
  it('reads the name from both URLs and reports each refused one', () => {
    expect(nonScratchDatabases([
      'postgresql://neleus_app:x@127.0.0.1:5433/neleus?schema=public',
      'postgresql://neleus:x@127.0.0.1:5433/app_two_scratch',
      undefined,
    ])).toEqual(['neleus']);
  });
});

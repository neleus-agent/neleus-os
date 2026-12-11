/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import dotenv from 'dotenv';
import path from 'path';
import { expect } from 'vitest';
import { markExtensionsLoadedForTest } from '../extensions';
import { nonScratchDatabases } from './helpers/scratchDb';

// Unit tests never read .env. A .env supplies a reachable database and install-mode flags that a CI
// runner does not have: a unit test that touches a database, or leans on an install-mode flag, would be green
// only where .env exists. So every host runs unit tests in the runner's conditions. The URLs point at a port nothing
// listens on, so a database touch fails the same way everywhere. dotenv/config (imported by pgAdapter and
// constants) honours DOTENV_CONFIG_PATH and never overrides a variable that is already set.
const IS_UNIT = (expect.getState().testPath ?? '').replace(/\\/g, '/').includes('/__tests__/unit/');
if (IS_UNIT) {
  process.env.DOTENV_CONFIG_PATH = path.resolve(__dirname, '.env.absent-for-unit-tests') // deliberately never created;
  const NO_DB = 'postgresql://unit_tests_have_no_database:none@127.0.0.1:9/unit_tests_have_no_database';
  process.env.DATABASE_URL = NO_DB;
  process.env.MIGRATION_DATABASE_URL = NO_DB;
  // Unit tests exercise core alone; an extension's own tests load what they need.
  markExtensionsLoadedForTest();
} else {
  // Load .env from backend root
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });
  // The installed extensions load in the next set-up file (load-extensions.setup.mjs): after the database
  // guards below, and after PG_POOL_MAX, since an extension's modules construct the database adapter on import.
}

// One database per run. Several suites open an OWNER connection from MIGRATION_DATABASE_URL to tamper
// with or tear down audit rows. Pointing DATABASE_URL alone at another database (a scratch
// rehearsal, say) would leave those owner writes aimed at the live vault — split brain.
// Refuse rather than run half the suite against each.
{
  const dbOf = (u: string | undefined) => {
    try { return u ? new URL(u).host + new URL(u).pathname : undefined; } catch { return undefined; }
  };
  const app = dbOf(process.env.DATABASE_URL);
  const owner = dbOf(process.env.MIGRATION_DATABASE_URL);
  if (app && owner && app !== owner) {
    throw new Error(`DATABASE_URL (${app}) and MIGRATION_DATABASE_URL (${owner}) name different databases — set both to the same one`);
  }
}

// Integration tests run only against a scratch database. .env points at the vault, so a bare `vitest run`
// would otherwise write test tenants, users, nodes and immutable audit rows there. A vault may be named
// anything, so the guard refuses every database whose name does not say scratch (helpers/scratchDb.ts),
// not one known name. Unit tests touch no database and are not refused. Point BOTH URLs at a scratch
// database, or opt in explicitly.
{
  const testPath = (expect.getState().testPath ?? '').replace(/\\/g, '/');
  const refused = nonScratchDatabases([process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]);
  if (testPath.includes('/__tests__/integration/') && refused.length && process.env.NELEUS_TESTS_AGAINST_LIVE !== '1') {
    throw new Error(`integration tests refuse a database not named as scratch (${[...new Set(refused)].join(', ')}): set DATABASE_URL and MIGRATION_DATABASE_URL to a scratch database (its name has a _test, _tests or _scratch word), or NELEUS_TESTS_AGAINST_LIVE=1`);
  }
}

// One pool per WORKER, and vitest gives every test file its own worker — so the suite's connection
// demand is (files × pool size), not (pool size). At the default 10 that is ~160 against Postgres's
// max_connections of 100, and the symptom is not "cannot connect": it is a transaction timeout in
// whichever suite asked last, which reads as that suite being flaky. See lib/pgAdapter.ts.
// Set BEFORE any module constructs the adapter — it reads the value at construction.
if (!process.env.PG_POOL_MAX) process.env.PG_POOL_MAX = '4';

// Fallback: ensure a test key is always available for unit tests
if (!process.env.MASTER_ENCRYPTION_KEY) {
  process.env.MASTER_ENCRYPTION_KEY =
    'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
}


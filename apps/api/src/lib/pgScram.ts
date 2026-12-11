/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Every pool this process opens sends a role password, so every pool signs in with SCRAM (SHA-256) only and accepts
// the server only after it proved it holds the role's verifier (packages/shared/pg-scram-only.cjs, required from
// the installation root like the other shared contracts). A listener on the database port that is not the database
// receives no password and no hash of it.
import fs from 'fs';
import path from 'path';
import pg from 'pg';

type PgScramOnly = { scramOnlyPoolConfig<T extends object>(pgModule: unknown, config: T): T };

function installRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, '.neleus-root'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('could not locate the installation root (no .neleus-root above ' + __dirname + ')');
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
const shared = require(path.join(installRoot(), 'packages', 'shared', 'pg-scram-only.cjs')) as PgScramOnly;

/** The PrismaPg / pg Pool config with its connections restricted to SCRAM (SHA-256). */
export function scramOnly<T extends object>(config: T): T {
  return shared.scramOnlyPoolConfig(pg, config);
}

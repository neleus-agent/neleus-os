/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'prisma/config';

// An installed module that brings its own schema is composed onto the core schema by
// tools/setup/extension-schema.mjs into prisma/composed/. When that folder exists it IS the schema and the
// migrations; a core-only install (or one whose schema already holds its modules) has none.
const COMPOSED = path.join(__dirname, 'prisma', 'composed');
const composed = fs.existsSync(path.join(COMPOSED, 'schema'));
if (composed) {
  // A composition older than its inputs (a core update, a module changed) would migrate and generate from stale
  // copies without a word: refuse instead.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { compositionStale } = require('../../tools/setup/extension-schema.mjs') as { compositionStale(root?: string): string | null };
  const stale = compositionStale();
  if (stale) throw new Error(`apps/api/prisma/composed is stale (${stale}): run node tools/setup/extension-schema.mjs (or npm run setup)`);
}

// Prisma 7 configuration. Connection URLs live here (for the CLI / Migrate)
// instead of in schema.prisma; the runtime connection is supplied via a
// driver adapter in src/lib/prisma.ts. See https://pris.ly/d/prisma7-client-config
//
// Two-URL split: the RUNTIME (src/lib/prisma.ts → pgAdapter) reads
// DATABASE_URL, which points at the non-owner `neleus_app` role.
// Prisma Migrate MUST run as the OWNER `neleus`
// (neleus_app has no DDL), so Migrate reads MIGRATION_DATABASE_URL.
// The owner URL is set for the migrate command only (npm run setup does this); the
// API server drops it from its own environment and refuses to serve with it set.
// Unset MIGRATION_DATABASE_URL and Migrate would try to run DDL as `neleus_app`
// and be refused.
export default defineConfig({
  schema: composed ? 'prisma/composed/schema' : 'prisma/schema',
  migrations: {
    // Prisma 7 + a schema *folder* does not default the migrations dir to
    // `prisma/migrations`; it must be declared, or `migrate` reports
    // "No migration found".
    path: composed ? 'prisma/composed/migrations' : 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  },
});

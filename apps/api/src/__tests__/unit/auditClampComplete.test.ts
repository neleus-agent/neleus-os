/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The clamp-completeness check ops/db/roles/neleus_app.sql promises. Hermetic: no database.
 *
 * The append-only clamp is a deny-list over a blanket grant, so a new hash-chained audit table inherits
 * UPDATE/DELETE and sits outside the clamp unless someone remembers to name it. This reads the schema the
 * API is built from: every model with a hash-chain column pair (prevHash + hash or entryHash) must be named
 * in a `REVOKE UPDATE, DELETE ON "<Model>" FROM neleus_app;` line of the core role file or of an installed
 * extension's <kind>/<name>/db/roles/neleus_app.sql. The plant: a chained model outside the set reads red.
 *
 * Some append-only records carry no hash chain, so the column test cannot find them. They are declared by name
 * below, and each must be clamped the same way.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { extensionKinds, extensionRoot } from '../../extensions';

/** Models (by name) that carry a hash-chain column pair, from Prisma schema text. */
export function chainedModels(schemaText: string): string[] {
  const out: string[] = [];
  for (const m of schemaText.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const fields = new Set([...m[2].matchAll(/^\s*(\w+)\s+\S/gm)].map((f) => f[1]));
    if (fields.has('prevHash') && (fields.has('hash') || fields.has('entryHash'))) out.push(m[1]);
  }
  return out.sort();
}

/** Tables the role SQL revokes UPDATE and DELETE on for neleus_app. */
export function clampedTables(sqlText: string): Set<string> {
  return new Set([...sqlText.matchAll(/REVOKE UPDATE, DELETE ON "([A-Za-z0-9_]+)" FROM neleus_app;/g)].map((m) => m[1]));
}

/** Append-only tables without a hash-chain column pair: the runtime only ever creates their rows. */
export const DECLARED_APPEND_ONLY = ['AgentLifecycleEvent'];

const ROOT = extensionRoot();
const SCHEMA_DIR = path.join(ROOT, 'apps', 'api', 'prisma', 'schema');
const roleFiles = [
  path.join(ROOT, 'ops', 'db', 'roles', 'neleus_app.sql'),
  ...extensionKinds(ROOT).flatMap((kind) => {
    const dir = path.join(ROOT, kind);
    return fs.existsSync(dir)
      ? fs.readdirSync(dir).sort().map((n) => path.join(dir, n, 'db', 'roles', 'neleus_app.sql')).filter((f) => fs.existsSync(f))
      : [];
  }),
];

describe('audit clamp completeness: every hash-chained table is inside the neleus_app clamp', () => {
  const schema = fs.readdirSync(SCHEMA_DIR).filter((f) => f.endsWith('.prisma')).map((f) => fs.readFileSync(path.join(SCHEMA_DIR, f), 'utf8')).join('\n');
  const chained = chainedModels(schema);
  const clamped = clampedTables(roleFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n'));

  it('finds the chained trails and the clamp (the parsers still match the files)', () => {
    expect(chained).toEqual(expect.arrayContaining(['AuditLog', 'NodeAuditLog']));
    expect(clamped.has('AuditLog') && clamped.has('NodeAuditLog')).toBe(true);
  });

  it('names every chained model in a REVOKE UPDATE, DELETE line', () => {
    expect(chained.filter((t) => !clamped.has(t))).toEqual([]);
  });

  it('names every declared append-only table in a REVOKE UPDATE, DELETE line, and each is a model of the schema', () => {
    expect(DECLARED_APPEND_ONLY.filter((t) => !new RegExp(`^model ${t}\\s*\\{`, 'm').test(schema))).toEqual([]);
    expect(DECLARED_APPEND_ONLY.filter((t) => !clamped.has(t))).toEqual([]);
  });

  it('plant: a chained model outside the clamp reads red', () => {
    const planted = chainedModels(`${schema}\nmodel GhostTrail {\n  id String @id\n  prevHash String?\n  entryHash String\n}\n`);
    expect(planted.filter((t) => !clamped.has(t))).toEqual(['GhostTrail']);
  });
});

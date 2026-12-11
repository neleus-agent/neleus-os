/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * rosterFilter.test.ts: the seed's roster filter.
 * Cases: unset (no manifest) path, empty manifest, listed-but-missing file; plus the manifest path.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { rosterFilter } from '../../services/rosterFilter';

let root: string;
const manifest = (name: string, slugs: string[]) =>
  writeFileSync(join(root, name), JSON.stringify({ personas: Object.fromEntries(slugs.map((s) => [s, { path: `catalogue/agents/${s}.md` }])) }));

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'roster-'));
  manifest('two.json', ['ava', 'bob']);
  manifest('empty.json', []);
  manifest('missing.json', ['ava', 'ghost']);
  writeFileSync(join(root, 'nopersonas.json'), '{}');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const files = ['ava.md', 'bob.md', 'offensive-seat.md'];

describe('rosterFilter (SEED_AGENTS_ROSTER)', () => {
  it('unset: every persona file is seeded (no manifest)', async () => {
    expect(await rosterFilter(files, undefined, root)).toEqual(files);
    expect(await rosterFilter(files, '', root)).toEqual(files);
  });

  it('a manifest keeps exactly the listed personas (Client)', async () => {
    expect(await rosterFilter(files, 'two.json', root)).toEqual(['ava.md', 'bob.md']);
  });

  it('an empty manifest fails the seed instead of seeding nothing', async () => {
    await expect(rosterFilter(files, 'empty.json', root)).rejects.toThrow(/lists no personas/);
    await expect(rosterFilter(files, 'nopersonas.json', root)).rejects.toThrow(/lists no personas/);
  });

  it('a listed persona whose file is absent fails the seed', async () => {
    await expect(rosterFilter(files, 'missing.json', root)).rejects.toThrow(/listed but absent: ghost\.md/);
  });

  it('a manifest path that does not exist fails the seed', async () => {
    await expect(rosterFilter(files, 'nope.json', root)).rejects.toThrow();
  });
});

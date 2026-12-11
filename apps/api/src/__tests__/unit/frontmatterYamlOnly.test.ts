/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Persona and overlay front matter is YAML only. gray-matter chooses its engine from the text after the opening
 * `---`, and its default `js` engine runs the block through eval: a persona file would be code, run by the seed
 * (with the database owner's URL), the brain and the agent sync. The shared parser refuses every other language
 * before anything runs, and it is the only reader: no other shipped source imports gray-matter.
 * The canary is a global a successful eval would set.
 */
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from '../../../../../packages/shared/agent-catalogue.mjs';
import { extensionRoot } from '../../extensions';

const g = globalThis as Record<string, unknown>;
afterEach(() => { delete g.__frontmatterCanary; });

describe('front matter: YAML only', () => {
  it.each(['js', 'javascript', 'JS', 'json', 'coffee'])('REFUSAL: ---%s front matter is refused and never runs', (lang) => {
    const body = lang === 'json' ? '{"name": "x"}' : '(globalThis.__frontmatterCanary = 1, { name: "x" })';
    expect(() => parseFrontmatter(`---${lang}\n${body}\n---\nbody\n`)).toThrow(/front matter refused|not registered/);
    expect(g.__frontmatterCanary).toBeUndefined();
  });

  it('CONTROL: YAML front matter parses, with and without the language named', () => {
    expect(parseFrontmatter('---\nname: bob\nfloors: [GRC]\n---\nThe body.\n')).toEqual({ data: { name: 'bob', floors: ['GRC'] }, content: 'The body.\n' });
    expect(parseFrontmatter('---yaml\nname: bob\n---\nx').data).toEqual({ name: 'bob' });
    expect(parseFrontmatter('no front matter').data).toEqual({});
  });

  it('every shipped reader goes through the shared parser: gray-matter is imported in one place', () => {
    const root = extensionRoot();
    const hits: string[] = [];
    const walk = (rel: string) => {
      const abs = path.join(root, rel);
      if (!fs.existsSync(abs)) return;
      for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'dist') continue;
        const r = `${rel}/${e.name}`;
        if (e.isDirectory()) walk(r);
        else if (/\.(m?[jt]s|cjs)$/.test(e.name) && /from\s+['"]gray-matter['"]|require\(\s*['"]gray-matter['"]\s*\)/.test(fs.readFileSync(path.join(root, r), 'utf8'))) hits.push(r);
      }
    };
    for (const d of ['apps/api/src', 'apps/api/prisma', 'apps/brain', 'packages', 'tools/setup']) walk(d);
    expect(hits).toEqual(['packages/shared/agent-catalogue.mjs']);
  });
});

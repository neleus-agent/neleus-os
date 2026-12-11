#!/usr/bin/env node
/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * tools/selfcheck/connector-dists.mjs: the rule packages/shared/README.md states, checked on the BUILT connectors
 * so a bundle can neither carry a stale copy of shared code nor crash at start. For every
 * catalogue/connectors/<name>/dist/*.js:
 *   - no packages/shared module is inlined: a reference to packages/shared/ is allowed only as an import
 *     specifier, and that specifier must resolve from the dist file to a real file;
 *   - no `__require("<module>")` call: in an ES module bundle esbuild's require shim throws
 *     `Dynamic require of "<module>" is not supported` the moment that line runs.
 * The core connectors must be built for the check to run at all.
 *
 *   node tools/selfcheck/connector-dists.mjs [root]      (npm run check runs it as `connector-dists`)
 */
import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { pathToFileURL } from 'node:url';

export const CORE = ['analytics-read', 'grc-write', 'delegate', 'llm'];

// An import or re-export of a packages/shared module, static or dynamic. The specifier is group 1 or 2.
const SHARED_IMPORT = /\b(?:from\s*|import\s*\(\s*|import\s+)["']([^"']*packages\/shared\/[^"']*)["']/g;
const REQUIRE_CALL = /\b__require\d*\(\s*["']([^"']+)["']\s*\)/g;

/** Problems in one built file: [{ file, problem }]. */
export function checkDistFile(file) {
  const out = [];
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(SHARED_IMPORT)) {
    const target = path.resolve(path.dirname(file), m[1]);
    if (!fs.existsSync(target)) out.push({ file, problem: `imports ${m[1]}, which does not resolve from dist/ (${target})` });
  }
  const rest = src.replace(SHARED_IMPORT, '');
  const inlined = new Set([...rest.matchAll(/[^\s"'`(]*packages\/shared\/[\w.-]+/g)].map((m) => m[0]));
  for (const ref of inlined) out.push({ file, problem: `inlines ${ref} (packages/shared must stay an external import)` });
  for (const m of src.matchAll(REQUIRE_CALL)) {
    const bare = m[1].replace(/^node:/, '');
    const kind = builtinModules.includes(bare) ? 'the node builtin' : 'the module';
    out.push({ file, problem: `calls __require("${m[1]}") (${kind}): an ES module bundle has no require, so it throws at start` });
  }
  return out;
}

/** Problems across every connector of the tree at `root`. A core connector without dist/index.js is a problem. */
export function checkConnectorDists(root) {
  const dir = path.join(root, 'catalogue', 'connectors');
  const problems = [];
  const checked = [];
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, 'package.json'))).sort() : [];
  for (const name of CORE) {
    if (!fs.existsSync(path.join(dir, name, 'dist', 'index.js'))) problems.push({ file: path.join(dir, name, 'dist', 'index.js'), problem: 'missing: build the connectors first (npm run setup -- --check)' });
  }
  for (const name of names) {
    const dist = path.join(dir, name, 'dist');
    if (!fs.existsSync(dist)) continue;
    for (const f of fs.readdirSync(dist, { recursive: true }).map(String).filter((f) => /\.(m?js|cjs)$/.test(f)).sort()) {
      problems.push(...checkDistFile(path.join(dist, f)));
    }
    checked.push(name);
  }
  return { checked, problems };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { repoRoot } = await import('../../packages/repo-root/index.mjs');
  const root = process.argv[2] ? path.resolve(process.argv[2]) : repoRoot();
  const { checked, problems } = checkConnectorDists(root);
  for (const p of problems) console.log(`FAIL ${path.relative(root, p.file)}: ${p.problem}`);
  console.log(problems.length ? `${problems.length} problem(s)` : `connector dists clean: ${checked.join(', ')}`);
  process.exit(problems.length ? 1 : 0);
}

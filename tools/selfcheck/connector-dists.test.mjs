/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The built-connector rule: shared code imported, never inlined; no require shim call in ESM.
// Run: node --test tools/selfcheck/connector-dists.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CORE, checkConnectorDists } from './connector-dists.mjs';

const made = [];
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

const CLEAN = 'import { isOmnitrexId } from "../../../../packages/shared/vault-id.mjs";\nexport const x = isOmnitrexId;\n';

/** A tree whose core connectors are built clean; `analytics` replaces analytics-read's dist/index.js. */
function tree(analytics = CLEAN) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-dists-'));
  made.push(root);
  fs.mkdirSync(path.join(root, 'packages', 'shared'), { recursive: true });
  fs.writeFileSync(path.join(root, 'packages', 'shared', 'vault-id.mjs'), 'export const isOmnitrexId = () => true;\n');
  for (const name of CORE) {
    fs.mkdirSync(path.join(root, 'catalogue', 'connectors', name, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'catalogue', 'connectors', name, 'package.json'), '{}');
    fs.writeFileSync(path.join(root, 'catalogue', 'connectors', name, 'dist', 'index.js'), name === 'analytics-read' ? analytics : CLEAN);
  }
  return root;
}

test('built connectors that import packages/shared externally pass', () => {
  const r = checkConnectorDists(tree());
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.checked, [...CORE].sort());
});

test('an inlined shared module fails (the esbuild module marker of a bundled copy)', () => {
  const r = checkConnectorDists(tree('// ../../../packages/shared/analytics-read-catalogue.mjs\nvar ANALYTICS_READ_CORE_OPS = [];\n'));
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0].problem, /inlines \.\.\/\.\.\/\.\.\/packages\/shared\/analytics-read-catalogue\.mjs/);
});

test('an inlined CommonJS shared module fails twice: the copy and its require of a builtin', () => {
  const r = checkConnectorDists(tree('var require_module_verify = __commonJS({\n  "../../../packages/shared/module-verify.cjs"(exports, module) {\n    var crypto = __require("crypto");\n  }\n});\n'));
  const problems = r.problems.map((p) => p.problem).join('\n');
  assert.match(problems, /inlines \.\.\/\.\.\/\.\.\/packages\/shared\/module-verify\.cjs/);
  assert.match(problems, /calls __require\("crypto"\) \(the node builtin\)/);
});

test('an external specifier that does not resolve from dist/ fails', () => {
  const r = checkConnectorDists(tree('import { a } from "../../../packages/shared/vault-id.mjs";\n'));
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0].problem, /does not resolve from dist/);
});

test('a core connector that is not built fails: the check cannot run on it', () => {
  const root = tree();
  fs.rmSync(path.join(root, 'catalogue', 'connectors', 'delegate', 'dist'), { recursive: true });
  const r = checkConnectorDists(root);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0].problem, /missing: build the connectors first/);
});

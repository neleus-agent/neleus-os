/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The header check of tools/selfcheck/licence-headers.mjs, with its plant.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import { HEADER_LINES } from '../../packages/shared/licence.mjs';
import { headerDrift, headerMissing } from './licence-headers.mjs';

test('every first-party header declares the licence in packages/shared/licence.mjs', () => {
  assert.deepEqual(headerDrift(repoRoot()), []);
});

test('plant: a header left on another identifier or holder turns the check red', () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'licence-headers-'));
  try {
    fs.mkdirSync(path.join(t, 'apps', 'x'), { recursive: true });
    fs.mkdirSync(path.join(t, 'apps', 'x', 'vendor'), { recursive: true });
    fs.writeFileSync(path.join(t, 'apps', 'x', 'ok.mjs'), `/**\n * ${HEADER_LINES.join('\n * ')}\n */\n`);
    fs.writeFileSync(path.join(t, 'apps', 'x', 'stale.mjs'), `/**\n * ${HEADER_LINES[0]}\n * SPDX-License-Identifier: PLANTED-1.0\n */\n`);
    fs.writeFileSync(path.join(t, 'apps', 'x', 'holder.ts'), `// Copyright (c) 2026 Planted Holder\n// ${HEADER_LINES[1]}\n`);
    fs.writeFileSync(path.join(t, 'apps', 'x', 'vendor', 'third.js'), '/* SPDX-License-Identifier: MIT */\n');
    assert.deepEqual(headerDrift(t).sort((a, b) => a.file.localeCompare(b.file)), [
      { file: path.posix.join('apps', 'x', 'holder.ts'), line: 'Copyright (c) 2026 Planted Holder' },
      { file: path.posix.join('apps', 'x', 'stale.mjs'), line: 'SPDX-License-Identifier: PLANTED-1.0' },
    ]);
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
});

// A shipped checkout carries no headerless first-party file. A development tree (its root carries the
// .neleus-dev-tree marker, which no shipped checkout does) holds files that never ship, so the test is skipped there.
const devTree = fs.existsSync(path.join(repoRoot(), '.neleus-dev-tree'));
test('every first-party file that can carry a comment carries the header', { skip: devTree && 'development tree: holds files that never ship' }, () => {
  assert.deepEqual(headerMissing(repoRoot()), []);
});

test('plant: a headerless file, and a stale header in ops/ and .github/, turn the check red', () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'licence-headers-'));
  try {
    for (const d of ['ops/db', '.github/workflows', 'runtime-gate', 'apps/x/node_modules/y']) fs.mkdirSync(path.join(t, d), { recursive: true });
    fs.writeFileSync(path.join(t, 'ops', 'db', 'roles.sql'), `-- ${HEADER_LINES.join('\n-- ')}\nSELECT 1;\n`);
    fs.writeFileSync(path.join(t, 'ops', 'db', 'bare.sql'), 'SELECT 1;\n');
    fs.writeFileSync(path.join(t, '.github', 'workflows', 'ci.yml'), `# Copyright (c) 2026 Planted Holder\n# ${HEADER_LINES[1]}\n`);
    fs.writeFileSync(path.join(t, 'runtime-gate', 'index.mjs'), 'export {};\n');
    fs.writeFileSync(path.join(t, 'apps', 'x', 'node_modules', 'y', 'dep.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(t, 'apps', 'x', 'pnpm-workspace.yaml'), 'packages: []\n');
    assert.deepEqual(headerMissing(t).sort(), [path.posix.join('ops', 'db', 'bare.sql'), 'runtime-gate/index.mjs']);
    assert.deepEqual(headerDrift(t), [{ file: '.github/workflows/ci.yml', line: 'Copyright (c) 2026 Planted Holder' }]);
  } finally { fs.rmSync(t, { recursive: true, force: true }); }
});

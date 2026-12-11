/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The header check packages/shared/licence.mjs describes: every first-party source file that declares a licence
 * header declares the one in that module (holder, SPDX identifier, licence name), so a change of licence or holder
 * made there turns every header that was not rewritten red; and every first-party file that can carry a comment
 * (licence.mjs commentStyle) carries a header at all. Third-party code (any `vendor/` folder, installed
 * dependencies, build output, minified bundles) keeps its own notices and is not read, and neither are the files
 * pnpm reads and rewrites (pnpm-lock.yaml, pnpm-workspace.yaml).
 *
 *   node --test tools/selfcheck/licence-headers.test.mjs      (also run by `npm run check`, the `tools` check)
 */
import fs from 'node:fs';
import path from 'node:path';
import { HEADER_LINES, commentStyle } from '../../packages/shared/licence.mjs';

/** The first-party top-level folders a checkout carries. */
export const FIRST_PARTY_DIRS = ['apps', 'packages', 'catalogue', 'tools', 'ops', 'runtime-gate', '.github'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', '.git', 'vendor', 'coverage']);
const SKIP_FILES = /(?:\.min\.js|^pnpm-lock\.yaml|^pnpm-workspace\.yaml)$/;
const DECLARES = /^\s*(?:\*|\/\/|#|--|REM)?\s*(Copyright \(c\) .+|SPDX-License-Identifier: .+)$/;

function* sources(dir) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.isDirectory()) { if (!SKIP_DIRS.has(d.name) && !d.name.startsWith('.')) yield* sources(path.join(dir, d.name)); }
    else if (!SKIP_FILES.test(d.name) && commentStyle(d.name)) yield path.join(dir, d.name);
  }
}

function* heads(root, dirs) {
  for (const top of dirs) {
    const base = path.join(root, top);
    if (!fs.existsSync(base)) continue;
    for (const abs of sources(base)) {
      yield { file: path.relative(root, abs).split(path.sep).join('/'), head: fs.readFileSync(abs, 'utf8').split(/\r?\n/, 8) };
    }
  }
}

/** Files under `root`/`dirs` whose header declares a licence other than licence.mjs's: [{ file, line }]. */
export function headerDrift(root, dirs = FIRST_PARTY_DIRS) {
  const want = new Set(HEADER_LINES.slice(0, 2));
  const out = [];
  for (const { file, head } of heads(root, dirs)) {
    for (const l of head) {
      const m = DECLARES.exec(l);
      if (m && !want.has(m[1].trim())) { out.push({ file, line: m[1].trim() }); break; }
    }
  }
  return out;
}

/** Files under `root`/`dirs` that can carry a comment and declare no licence at all: [file]. */
export function headerMissing(root, dirs = FIRST_PARTY_DIRS) {
  const out = [];
  for (const { file, head } of heads(root, dirs)) if (!head.some((l) => DECLARES.test(l))) out.push(file);
  return out;
}

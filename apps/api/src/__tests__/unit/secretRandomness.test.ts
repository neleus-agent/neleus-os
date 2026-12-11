/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Math.random() is not a CSPRNG: observing a few outputs recovers its state. No password, secret or
 * token in apps/api/src may come from it (crypto.randomBytes instead). Class-wide sweep of the source.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// apps/api (this test's own package root), then its src/.
const SRC = path.join(__dirname, '../../..', 'src');
const SECRET_WORDS = /password|passwd|secret|token|apikey|api_key|nonce|salt/i;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' || e.name === 'node_modules' ? [] : sourceFiles(p);
    return /\.(ts|mts|js|mjs)$/.test(e.name) ? [p] : [];
  });
}

describe('no secret is drawn from Math.random', () => {
  it('finds no Math.random() on a line that names a password, secret or token', () => {
    const hits: string[] = [];
    for (const file of sourceFiles(SRC)) {
      fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
        if (/^\s*(\/\/|\*)/.test(line)) return;
        if (line.includes('Math.random(') && SECRET_WORDS.test(line)) hits.push(`${path.relative(SRC, file)}:${i + 1}`);
      });
    }
    expect(hits).toEqual([]);
  });
});

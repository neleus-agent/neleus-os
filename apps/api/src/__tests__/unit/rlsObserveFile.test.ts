/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The observe file is the sidecar's evidence. A process that merely loads
// apps/api/.env (a test, a script) must not write it; only the server's enableObserveFile does.
import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { enableObserveFile, noteContextless } from '../../lib/rlsContext';

const file = path.join(tmpdir(), `rls-observe-unit-${process.pid}.jsonl`);

afterEach(() => {
  enableObserveFile(undefined);
  delete process.env.RLS_OBSERVE_FILE;
  rmSync(file, { force: true });
});

describe('RLS observe file', () => {
  it('RLS_OBSERVE_FILE in the environment alone writes nothing', () => {
    process.env.RLS_OBSERVE_FILE = file;
    noteContextless('SELECT 1 FROM "Node" WHERE id = $1 -- env only');
    expect(existsSync(file)).toBe(false);
  });

  it('the server enabling it writes the first sighting', () => {
    enableObserveFile(file);
    noteContextless('SELECT 1 FROM "Node" WHERE id = $1 -- enabled');
    expect(readFileSync(file, 'utf8')).toMatch(/"site":"\(outside a request\)"/);
  });
});

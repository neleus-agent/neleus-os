/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The nightly RLS posture re-check: the bypass set must be exact, and only an INSTALLED extension widens it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/prisma', () => ({ default: new Proxy({}, { get: () => { throw new Error('reached the DB'); } }) }));

import { bypassDrift, expectedBypassRoles, extensionBypassRoles, runRlsPostureCheck } from '../../cron/rlsPostureVerify';
import { scheduleBootSweeps } from '../../cron/bootSweeps';

describe('the sweeps also run once shortly after start', () => {
  it('nothing runs at once; then each sweep runs in order, and one that throws does not stop the rest', async () => {
    vi.useFakeTimers();
    try {
      const ran: string[] = [];
      const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
      scheduleBootSweeps([
        async () => { ran.push('a'); },
        async () => { ran.push('b'); throw new Error('no database'); },
        async () => { ran.push('c'); },
      ], { firstDelayMs: 1000, gapMs: 100 });
      expect(ran).toEqual([]);
      await vi.advanceTimersByTimeAsync(999);
      expect(ran).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(ran).toEqual(['a']);
      await vi.advanceTimersByTimeAsync(100);
      expect(ran).toEqual(['a', 'b']);
      await vi.advanceTimersByTimeAsync(100);
      expect(ran).toEqual(['a', 'b', 'c']);
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('no database'));
      errors.mockRestore();
    } finally { vi.useRealTimers(); }
  });

  it('the server schedules all four sweeps after start', () => {
    const server = fs.readFileSync(path.join(__dirname, '../../server.ts'), 'utf8');
    expect(server).toMatch(/scheduleBootSweeps\(\[auditChainVerifyPass, rlsPostureVerifyPass, tokenCleanupPass, usageAggregationPass\]\)/);
  });
});

/** An installation root with the given role files: { 'addons/x/db/roles/ext_verifier.sql': '...' }. */
function tree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rls-bypass-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

describe('RLS posture: the bypass set', () => {
  const core = ['neleus', 'neleus_system'];

  it('the exact set, in any order, is no drift', () => {
    expect(bypassDrift(['neleus_system', 'neleus'], core)).toBeNull();
  });

  it('an extra bypass role is drift', () => {
    expect(bypassDrift(['neleus', 'neleus_system', 'ext_reader'], core)).toMatch(/ext_reader/);
  });

  it('a missing one is drift too (the set must be EXACT, not a subset)', () => {
    expect(bypassDrift(['neleus'], core)).not.toBeNull();
  });

  it('with no extension installed, only the core may bypass', () => {
    const root = tree({});
    expect(expectedBypassRoles(root)).toEqual(core);
  });

  it('an installed extension whose role file grants BYPASSRLS adds that role, and only that one', () => {
    const root = tree({
      'addons/x/db/roles/ext_verifier.sql': '-- never ALTER ROLE ext_reader BYPASSRLS\nCREATE ROLE ext_verifier LOGIN;\nALTER ROLE ext_verifier BYPASSRLS;\n',
      'addons/x/db/roles/ext_verifier_drop.sql': 'ALTER ROLE ext_dropped BYPASSRLS;\n',
      'addons/y/db/roles/ext_reader.sql': 'CREATE ROLE ext_reader LOGIN;\n',
    });
    expect(extensionBypassRoles(root)).toEqual(['ext_verifier']);
    expect(bypassDrift(['neleus', 'neleus_system', 'ext_verifier'], expectedBypassRoles(root))).toBeNull();
    expect(bypassDrift(['neleus', 'neleus_system'], expectedBypassRoles(root))).not.toBeNull();
  });

  it('an extra bypass role reaches the nightly result alongside the posture check', async () => {
    const db = {
      async $queryRaw(sql: TemplateStringsArray) {
        expect(sql.join('')).toMatch(/rolbypassrls OR rolsuper/);
        return [...expectedBypassRoles().map((rolname) => ({ rolname })), { rolname: 'intruder' }];
      },
      async $queryRawUnsafe(sql: string) {
        if (/current_user$/.test(sql.trim())) return [{ rolname: 'neleus_app', rolsuper: false, rolbypassrls: false }];
        return [];
      },
    };
    const problems = await runRlsPostureCheck(db as any);
    expect(problems.some((p) => /intruder/.test(p))).toBe(true);
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Nightly RLS posture re-check. The boot check
 * (envGuard.assertRlsPosture) only looks once; a policy dropped, RLS disabled on a table, or a role
 * granted BYPASSRLS while the sidecar runs would otherwise go unseen until the next restart. This re-runs
 * the same check as the runtime role (neleus_app) and adds the exact bypass set. Drift is CRITICAL:
 * a loud, greppable `[Cron][SECURITY] RLS POSTURE DRIFT` line. It never stops the server — the boot check
 * does that on the next restart; this one exists to make the window between visible.
 */
import fs from 'node:fs';
import path from 'node:path';
import cron from 'node-cron';
import prisma from '../lib/prisma';
import { RLS_PROTECTED_TABLES } from '../lib/rlsContext';
import { checkRlsPosture } from '../config/envGuard';
import { extensionRoot, loadableExtensionDirs } from '../extensions';

/** The core's roles that may bypass RLS: the owner and neleus_system. */
export const CORE_BYPASS_ROLES = ['neleus', 'neleus_system'] as const;

/** The bypass roles an INSTALLED extension brings: a role that its own <kind>/<name>/db/roles/*.sql grants
 *  BYPASSRLS. The file that grants it is the declaration, so an extension that is absent adds none. */
export function extensionBypassRoles(root: string = extensionRoot()): string[] {
  const out = new Set<string>();
  for (const dir of loadableExtensionDirs(root)) {
    const roles = path.join(dir, 'db', 'roles');
    if (!fs.existsSync(roles) || !fs.statSync(roles).isDirectory()) continue;
    for (const f of fs.readdirSync(roles)) {
      if (!f.endsWith('.sql') || f.endsWith('_drop.sql')) continue;
      const sql = fs.readFileSync(path.join(roles, f), 'utf8');
      for (const m of sql.matchAll(/^\s*ALTER\s+ROLE\s+(\w+)\s+BYPASSRLS\b/gim)) out.add(m[1]);
    }
  }
  return [...out].sort();
}

/** The only roles that may bypass RLS; any other role with BYPASSRLS is drift. */
export function expectedBypassRoles(root?: string): string[] {
  return [...CORE_BYPASS_ROLES, ...extensionBypassRoles(root)];
}

export function bypassDrift(roles: string[], expected: readonly string[] = expectedBypassRoles()): string | null {
  const got = [...roles].sort().join(',');
  const want = [...expected].sort().join(',');
  return got === want ? null : `bypass-RLS roles are [${got}], expected exactly [${want}]`;
}

export async function runRlsPostureCheck(db = prisma): Promise<string[]> {
  const problems = await checkRlsPosture(db, RLS_PROTECTED_TABLES);
  const bypass = await db.$queryRaw<Array<{ rolname: string }>>`SELECT rolname::text FROM pg_roles WHERE rolbypassrls OR rolsuper`;
  const drift = bypassDrift(bypass.map((r) => r.rolname));
  if (drift) problems.push(drift);
  return problems;
}

/** One posture check with its log lines: the scheduled job, and the pass shortly after start. Never throws. */
export async function rlsPostureVerifyPass(): Promise<void> {
  try {
    const problems = await runRlsPostureCheck();
    if (problems.length) {
      console.error(`[Cron][SECURITY] RLS POSTURE DRIFT — ${problems.length} problem(s): ${JSON.stringify(problems)}`);
    } else {
      console.log(`[Cron] RLS posture OK — ${RLS_PROTECTED_TABLES.length} tables, policies match, bypass set exact`);
    }
  } catch (error) {
    // A check that cannot look is itself a finding: report it at the same severity as drift.
    console.error('[Cron][SECURITY] RLS POSTURE DRIFT — the check could not run:', error);
  }
}

export function startRlsPostureVerifyCron(): void {
  const schedule = process.env.RLS_POSTURE_VERIFY_CRON || '45 3 * * *';

  cron.schedule(schedule, rlsPostureVerifyPass);

  console.log(`[Cron] RLS posture verification scheduled (${schedule})`);
}

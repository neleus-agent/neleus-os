/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * verify-audit-chains.ts — the on-demand audit integrity sweep.
 *
 * Runs the SAME sweep the nightly cron runs (chain walk + signed tip anchors) once, prints a
 * human-readable report, and exits nonzero on any failure — so tamper-evidence is demonstrable on
 * demand and scriptable in ops.
 *
 *   cd apps/api && npx tsx scripts/verify-audit-chains.ts
 */
import 'dotenv/config';
import prisma from '../src/lib/prisma';
import { runAuditChainSweep } from '../src/cron/auditChainVerify';
import { loadExtensions } from '../src/extensions';

async function main() {
  // The same chains the server's cron walks: installed extensions register their chains and exceptions at load.
  loadExtensions();
  const { chains, anchors } = await runAuditChainSweep(prisma);
  console.log(`[verify-audit-chains] chains: ${chains.groupsChecked} group(s), ${Object.values(chains.extensionChecked).reduce((a, b) => a + b, 0)} extension chain(s), ${chains.agentsChecked} agent spec chain(s) walked`);
  console.log(`[verify-audit-chains] anchors: ${anchors.anchorsChecked} checked, ${anchors.advanced} advanced`);
  console.log(`[verify-audit-chains] excepted: ${chains.excepted} row(s) accepted through a pinned exception`);
  const broken = chains.failures.length + anchors.failures.length;
  if (broken > 0) {
    console.error(`[verify-audit-chains] TAMPER DETECTED — ${chains.failures.length} chain failure(s), ${anchors.failures.length} anchor failure(s):`);
    for (const f of chains.failures) {
      console.error(`  chain  ${f.chain}:${f.scope} → ${f.result.breaks.length} break(s), first ${f.result.brokenAt?.reason ?? 'broken'} at ${f.result.brokenAt?.id ?? '?'} (checked ${f.result.checked}, legacy ${f.result.skippedLegacy})`);
      for (const b of f.result.breaks.slice(1, 20)) console.error(`         also ${b.reason} at ${b.id}`);
    }
    for (const f of anchors.failures) console.error(`  anchor ${f.scope} → ${f.reason}`);
    process.exit(1);
  }
  console.log('[verify-audit-chains] OK — every chain intact, every anchor holds');
}

main()
  .catch((e) => { console.error('[verify-audit-chains] FAILED:', e?.message || e); process.exit(2); })
  .finally(() => prisma.$disconnect());

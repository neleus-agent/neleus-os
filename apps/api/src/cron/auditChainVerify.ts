/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import cron from 'node-cron';
import prisma from '../lib/prisma';
import { verifyAllAuditChains, type ChainVerifyReport } from '../services/auditChain';
import { checkAndAdvanceAnchors, type AnchorCheckReport } from '../services/auditChainAnchors';

/**
 * Scheduled audit-chain integrity sweep. The hash-chain makes in-chain
 * tampering *detectable*; this cron makes it *detected* — and the anchor pass catches what the chain
 * cannot: tail truncation and whole-chain deletion (a shorter or vanished chain re-verifies clean,
 * so only memory of the last verified tip, signed and held outside the DB, can notice).
 *
 * Schedule overridable via AUDIT_CHAIN_VERIFY_CRON (default: nightly, 03:30).
 */

/** One sweep: verify every chain, then check + advance the signed tip anchors. Exported for the drill. */
export async function runAuditChainSweep(db = prisma): Promise<{ chains: ChainVerifyReport; anchors: AnchorCheckReport }> {
  const chains = await verifyAllAuditChains(db);
  // A chain that failed verification must keep its LAST KNOWN-GOOD anchor as evidence — never
  // re-anchor onto a tampered tip. Scope naming mirrors auditChainAnchors.liveChains().
  const doNotAdvance = new Set(chains.failures.map((f) => `${f.chain}:${f.scope}`));
  const anchors = await checkAndAdvanceAnchors(db, doNotAdvance);
  return { chains, anchors };
}

/** One verification pass with its log lines: the scheduled job, and the pass shortly after start. Never throws. */
export async function auditChainVerifyPass(): Promise<void> {
  try {
    console.log('[Cron] Audit-chain integrity verification starting...');
    const { chains, anchors } = await runAuditChainSweep();
    const broken = chains.failures.length + anchors.failures.length;
    const extensionChains = Object.values(chains.extensionChecked).reduce((a, b) => a + b, 0);
    if (broken > 0) {
      // Loud, structured, and greppable for alerting — a confirmed tamper is a security event.
      console.error(
        `[Cron][SECURITY] AUDIT-CHAIN TAMPER DETECTED — ${chains.failures.length} broken chain(s) + ` +
          `${anchors.failures.length} anchor failure(s) across ${chains.groupsChecked} group(s) / ` +
          `${extensionChains} extension chain(s): ` +
          JSON.stringify({ chains: chains.failures, anchors: anchors.failures }),
      );
    } else {
      console.log(
        `[Cron] Audit-chain OK — ${chains.groupsChecked} group(s), ${extensionChains} extension chain(s), ${chains.agentsChecked} agent spec chain(s) intact; ` +
          `${anchors.anchorsChecked} anchor(s) checked, ${anchors.advanced} advanced; ` +
          `${chains.excepted} row(s) through a pinned exception`,
      );
    }
  } catch (error) {
    console.error('[Cron] Audit-chain verification failed:', error);
  }
}

export function startAuditChainVerifyCron(): void {
  const schedule = process.env.AUDIT_CHAIN_VERIFY_CRON || '30 3 * * *';

  cron.schedule(schedule, auditChainVerifyPass);

  console.log(`[Cron] Audit-chain verification scheduled (${schedule})`);
}

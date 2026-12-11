/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import cron from 'node-cron';
import { aggregateDaily, pruneOldLogs } from '../services/usageService';

/**
 * Start the daily usage aggregation cron job.
 * Runs at 02:00 every day — aggregates yesterday's logs into daily summaries
 * and prunes raw logs older than 30 days.
 */
/** One aggregation and prune pass with its log lines: the scheduled job, and the pass shortly after start. Never throws. */
export async function usageAggregationPass(): Promise<void> {
  try {
    console.log('[Cron] Starting daily usage aggregation...');
    const aggregated = await aggregateDaily();
    console.log(`[Cron] Aggregated ${aggregated} API key daily summaries`);

    const pruned = await pruneOldLogs();
    if (pruned > 0) {
      console.log(`[Cron] Pruned ${pruned} usage logs older than 30 days`);
    }
  } catch (error) {
    console.error('[Cron] Usage aggregation failed:', error);
  }
}

export function startUsageAggregationCron(): void {
  // Run daily at 2:00 AM
  cron.schedule('0 2 * * *', usageAggregationPass);

  console.log('[Cron] Usage aggregation scheduled (daily at 02:00)');
}

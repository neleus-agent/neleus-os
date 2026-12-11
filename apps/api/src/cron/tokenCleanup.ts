/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import cron from 'node-cron';
import {
  cleanupExpiredTokens,
  cleanupExpiredPasswordResetTokens,
  cleanupExpiredEmailVerificationTokens,
} from '../services/authService';

/**
 * Start the token cleanup cron job.
 * Runs daily at 04:00 AM to remove expired tokens.
 */
/** One cleanup pass with its log lines: the scheduled job, and the pass shortly after start. Never throws. */
export async function tokenCleanupPass(): Promise<void> {
  try {
    const refreshTokens = await cleanupExpiredTokens();
    const resetTokens = await cleanupExpiredPasswordResetTokens();
    const verificationTokens = await cleanupExpiredEmailVerificationTokens();

    const total = refreshTokens + resetTokens + verificationTokens;
    if (total > 0) {
      console.log(
        `[Cron] Token cleanup: ${refreshTokens} refresh, ${resetTokens} reset, ${verificationTokens} verification tokens removed`
      );
    }
  } catch (error) {
    console.error('[Cron] Token cleanup failed:', error);
  }
}

export function startTokenCleanupCron(): void {
  cron.schedule('0 4 * * *', tokenCleanupPass);

  console.log('[Cron] Token cleanup scheduled (daily at 04:00)');
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

/**
 * Run each sweep once shortly after start, one after another. The API runs only while Neleus runs, so a sweep
 * that is scheduled for the night is missed on a machine that is off at night; the pass after start is the one
 * such a machine gets. The pass runs each sweep as it is and widens none: a sweep that looks at one day (the usage
 * aggregation counts yesterday only) still misses a day that was followed by a day off. Nothing here holds up the boot: the first sweep starts after `firstDelayMs`, each next one
 * `gapMs` after the one before it has finished, and the timers do not keep the process alive. A sweep logs its
 * own failures; one that throws anyway is logged here and the rest still run.
 */
export function scheduleBootSweeps(
  sweeps: ReadonlyArray<() => Promise<unknown>>,
  { firstDelayMs = 30_000, gapMs = 15_000 }: { firstDelayMs?: number; gapMs?: number } = {},
): void {
  const run = (i: number): void => {
    if (i >= sweeps.length) return;
    sweeps[i]()
      .catch((e: Error) => console.error(`[Cron] sweep after start failed: ${e?.message ?? e}`))
      .finally(() => { setTimeout(() => run(i + 1), gapMs).unref(); });
  };
  setTimeout(() => run(0), firstDelayMs).unref();
}

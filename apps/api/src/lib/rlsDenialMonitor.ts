/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * RLS denial-spike detection: a burst of policy
 * refusals on one route is what probing for another tenant's rows looks like. Counted per route per hour:
 *   - Postgres 42501 (a WITH CHECK refusal surfaces as a DriverAdapterError whose cause.code is 42501),
 *   - Prisma P2025 (an update/delete whose target the policy hid: "record not found").
 * P2025 also happens on honest not-found paths, so the alert is RELATIVE: the current hour against an
 * exponentially weighted baseline of that route's earlier hours, `> 3x baseline` and at least MIN_SPIKE.
 * Before a route has a baseline the floor is 3 x MIN_SPIKE. One alert per route per hour.
 * In-memory: a restart drops the baselines (they rebuild within hours; the boot check covers the rest).
 */
import { currentRlsRoute } from './rlsContext';

const HOUR = 3_600_000;
const FACTOR = 3;
const MIN_SPIKE = 5;
const ALPHA = 0.3;

type RouteWindow = { hourStart: number; count: number; baseline: number | null; alerted: boolean };
const windows = new Map<string, RouteWindow>();

export type DenialCode = '42501' | 'P2025';

export function denialCode(err: unknown): DenialCode | null {
  const e = err as { code?: unknown; cause?: { code?: unknown }; meta?: { code?: unknown } } | null;
  if (!e || typeof e !== 'object') return null;
  if (e.code === 'P2025') return 'P2025';
  if (e.code === '42501' || e.cause?.code === '42501' || e.meta?.code === '42501') return '42501';
  return null;
}

/** Count one refusal; returns true when this call raised the route's alert. */
export function noteRlsDenial(code: DenialCode, route = currentRlsRoute(), now = Date.now()): boolean {
  let w = windows.get(route);
  if (!w) {
    w = { hourStart: now - (now % HOUR), count: 0, baseline: null, alerted: false };
    windows.set(route, w);
  }
  for (let i = 0; i < 48 && now >= w.hourStart + HOUR; i++) {
    w.baseline = w.baseline === null ? w.count : ALPHA * w.count + (1 - ALPHA) * w.baseline;
    w.count = 0;
    w.alerted = false;
    w.hourStart += HOUR;
  }
  if (now >= w.hourStart + HOUR) w.hourStart = now - (now % HOUR); // idle for days: just realign
  w.count++;
  const threshold = w.baseline === null ? FACTOR * MIN_SPIKE : Math.max(MIN_SPIKE, FACTOR * w.baseline);
  if (w.alerted || w.count < threshold) return false;
  w.alerted = true;
  console.error(
    `[SECURITY] RLS DENIAL SPIKE — route ${route}: ${w.count} refusal(s) this hour (latest ${code}), ` +
      `baseline ${w.baseline === null ? 'none yet' : w.baseline.toFixed(1)}/h, threshold ${threshold.toFixed(1)}`,
  );
  return true;
}

export function resetRlsDenialMonitor(): void {
  windows.clear();
}

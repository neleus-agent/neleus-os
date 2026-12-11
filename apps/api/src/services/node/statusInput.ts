/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The status a write body asks for, read ONCE.
 *
 * A body may name the status as `statusValue` or under the legacy name `clientStatus`. A route that reads
 * the two keys in two places can judge one value and store another: the guards see "no status change"
 * while the write stores a status. So a route reads the body through this function and uses the one
 * returned value both for every guard and for the write.
 *
 * Refused here, before any guard runs:
 *  - a status key that is present but null or empty (a status is set, never cleared);
 *  - a status that is not a string;
 *  - both keys present with different values.
 *
 * Pure: no database, no request object.
 */
export const STATUS_INPUT_KEYS = ['statusValue', 'clientStatus'] as const;

export type StatusInput = { status: string | undefined } | { error: string; message: string };

const LEAVE_OUT = 'Send a status of the layer, or leave the field out.';

export function readStatusInput(body: unknown): StatusInput {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const given: string[] = [];
  for (const k of STATUS_INPUT_KEYS) {
    if (!(k in b) || b[k] === undefined) continue;
    const v = b[k];
    if (v === null || v === '') return { error: `${k} cannot be cleared`, message: LEAVE_OUT };
    if (typeof v !== 'string') return { error: `${k} must be a string`, message: LEAVE_OUT };
    given.push(v);
  }
  if (given.length === 2 && given[0] !== given[1]) {
    return { error: 'statusValue and clientStatus differ', message: 'Send the status once, as statusValue.' };
  }
  return { status: given[0] };
}

/**
 * The scopes (layer configurations) in which `status` is not a status of the layer. `isValid` is the
 * vocabulary lookup (statusConfigService.validateStatusValue); each distinct scope is asked once.
 * A record without a scope has no vocabulary, so no status is valid for it.
 */
export async function scopesRejectingStatus(
  scopeKeys: Array<string | null | undefined>,
  status: string,
  isValid: (scopeKey: string, status: string) => Promise<boolean>,
): Promise<Array<string | null>> {
  const rejected: Array<string | null> = [];
  for (const scope of new Set(scopeKeys.map((s) => s ?? null))) {
    if (scope === null || !(await isValid(scope, status))) rejected.push(scope);
  }
  return rejected;
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// RLS denial-spike alert: per route, per hour, relative to the route's baseline.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { denialCode, noteRlsDenial, resetRlsDenialMonitor } from '../../lib/rlsDenialMonitor';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 17, 10, 0, 0);
const burst = (route: string, n: number, at: number) => {
  let alerts = 0;
  for (let i = 0; i < n; i++) if (noteRlsDenial('42501', route, at + i)) alerts++;
  return alerts;
};

beforeEach(() => {
  resetRlsDenialMonitor();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('denialCode', () => {
  it('reads both shapes the probe on scratch produced', () => {
    expect(denialCode({ name: 'DriverAdapterError', cause: { code: '42501', kind: 'postgres' } })).toBe('42501');
    expect(denialCode({ code: 'P2025' })).toBe('P2025');
    expect(denialCode({ code: 'P2002' })).toBeNull();
    expect(denialCode(new Error('boom'))).toBeNull();
    expect(denialCode(undefined)).toBeNull();
  });
});

describe('noteRlsDenial', () => {
  it('with no baseline yet, the floor is 3 x 5 = 15, and it alerts once per hour', () => {
    expect(burst('GET /api/nodes/:id', 14, T0)).toBe(0);
    expect(noteRlsDenial('P2025', 'GET /api/nodes/:id', T0 + 100)).toBe(true);
    expect(burst('GET /api/nodes/:id', 20, T0 + 200)).toBe(0);
  });

  it('after a quiet hour, 3x a baseline of 4 = 12 trips it', () => {
    burst('PATCH /api/nodes/:id', 4, T0);               // hour 0: baseline becomes 4
    expect(burst('PATCH /api/nodes/:id', 11, T0 + HOUR)).toBe(0);
    expect(noteRlsDenial('42501', 'PATCH /api/nodes/:id', T0 + HOUR + 50)).toBe(true);
  });

  it('a low baseline still needs at least 5 refusals', () => {
    burst('DELETE /api/x', 1, T0);                      // baseline 1 -> threshold max(5, 3) = 5
    expect(burst('DELETE /api/x', 4, T0 + HOUR)).toBe(0);
    expect(noteRlsDenial('42501', 'DELETE /api/x', T0 + HOUR + 10)).toBe(true);
  });

  it('routes are independent', () => {
    expect(burst('GET /a', 14, T0)).toBe(0);
    expect(burst('GET /b', 14, T0)).toBe(0);
  });
});

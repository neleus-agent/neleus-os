/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * installModeFloors.test.ts — the brain's install-mode roster filter over an agent's floor SET
 * (packages/shared/install-mode.mjs agentFloorsAllowed).
 *
 * The invariant: an agent the registry sends without a floor must not load into every install, the
 * private agents included. The filter fails closed on a missing, empty or unknown set in every mode
 * but `full`. Lives in the api unit lane
 * because that is where the CI runs a test runner; the module is imported, not copied.
 */
import { describe, it, expect, beforeAll } from 'vitest';

let im: typeof import('../../../../../packages/shared/install-mode.mjs');
beforeAll(async () => {
  im = await import('../../../../../packages/shared/install-mode.mjs');
});

describe('agentFloorsAllowed — the install split over the floor set', () => {
  it.each([
    // [floors, mode, loads]
    [['GRC'], 'business', true],
    [['GRC'], 'personal', false],
    [['PERSONAL'], 'personal', true],
    [['PERSONAL'], 'business', false],
    [['GRC', 'PERSONAL'], 'business', true],
    [['GRC', 'PERSONAL'], 'personal', true],
    [['GRC', 'PERSONAL'], 'spine', true],
    [['GRC'], 'spine', false],
    [['PERSONAL'], 'spine', false],
  ])('%j in %s → %s', (floors, mode, want) => {
    expect(im.agentFloorsAllowed(floors, mode)).toBe(want);
  });

  it.each(['business', 'personal', 'spine'])('FAILS CLOSED in %s on a missing, empty or unknown set', (mode) => {
    expect(im.agentFloorsAllowed(undefined, mode)).toBe(false);
    expect(im.agentFloorsAllowed(null, mode)).toBe(false);
    expect(im.agentFloorsAllowed([], mode)).toBe(false);
    expect(im.agentFloorsAllowed(['BOGUS'], mode)).toBe(false);
    expect(im.agentFloorsAllowed('business', mode)).toBe(false); // a scalar word is not a set
  });

  it('full loads everything', () => {
    expect(im.agentFloorsAllowed(undefined, 'full')).toBe(true);
  });
});

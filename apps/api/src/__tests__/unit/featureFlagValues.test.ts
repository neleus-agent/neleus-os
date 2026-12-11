/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * OMNIVAULT_TWO_LOCK and OMNIVAULT_DOMAIN_PRINCIPALS default ON,
 * and server.ts refuses to boot on any value other than 'true', 'false' or unset. The default
 * expression itself is checked from source elsewhere; this pins the boot refusal.
 */
import { describe, it, expect } from 'vitest';
import { assertFeatureFlagValues, STRICT_BOOLEAN_FLAGS } from '../../config/constants';

describe('assertFeatureFlagValues', () => {
  it('covers exactly the two default-ON flags', () => {
    expect([...STRICT_BOOLEAN_FLAGS]).toEqual(['OMNIVAULT_TWO_LOCK', 'OMNIVAULT_DOMAIN_PRINCIPALS']);
  });

  it.each([
    ['unset', {}],
    ['empty', { OMNIVAULT_TWO_LOCK: '', OMNIVAULT_DOMAIN_PRINCIPALS: '' }],
    ['true', { OMNIVAULT_TWO_LOCK: 'true', OMNIVAULT_DOMAIN_PRINCIPALS: 'true' }],
    ['false', { OMNIVAULT_TWO_LOCK: 'false', OMNIVAULT_DOMAIN_PRINCIPALS: 'false' }],
  ])('accepts %s', (_label, env) => {
    expect(assertFeatureFlagValues(env as NodeJS.ProcessEnv)).toEqual([]);
  });

  it.each(['1', '0', 'on', 'off', 'TRUE', 'False', ' true', 'yes'])('refuses %j on either flag', (v) => {
    expect(assertFeatureFlagValues({ OMNIVAULT_TWO_LOCK: v })).toHaveLength(1);
    expect(assertFeatureFlagValues({ OMNIVAULT_DOMAIN_PRINCIPALS: v })).toHaveLength(1);
    expect(assertFeatureFlagValues({ OMNIVAULT_TWO_LOCK: v, OMNIVAULT_DOMAIN_PRINCIPALS: v })).toHaveLength(2);
  });

  it('ignores flags outside the strict set', () => {
    expect(assertFeatureFlagValues({ OMNIVAULT_MAIN_AGENT_MIRROR: '1' })).toEqual([]);
  });
});

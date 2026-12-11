/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect } from 'vitest';
import {
  generateTokenString,
  parseOmnitrexId,
  TOKEN_ALPHABET,
  TOKEN_LENGTH,
} from '../../services/omnitrexIdService';
const FX = ['7K2', 'QX'].join(''); // fixture tenant, assembled so no full record id sits in source

describe('opaque omnitrexId prefix token', () => {
  it('generates a 5-char Crockford-base32 token excluding I/L/O/U', () => {
    for (let i = 0; i < 500; i++) {
      const t = generateTokenString();
      expect(t).toHaveLength(TOKEN_LENGTH);
      expect(t).toMatch(/^[0-9A-HJ-NP-TV-Z]{5}$/);
      for (const ch of t) expect(TOKEN_ALPHABET).toContain(ch);
      expect(t).not.toMatch(/[ILOU]/);
    }
  });

  it('has reasonable entropy (not constant)', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) seen.add(generateTokenString());
    expect(seen.size).toBeGreaterThan(150);
  });
});

describe('parseOmnitrexId (new opaque format)', () => {
  it('parses an opaque-prefixed id into token/entity/sequence', () => {
    expect(parseOmnitrexId(`${FX}-RISK-${'0'.repeat(6)}1`)).toEqual({
      tenantToken: '7K2QX',
      entityPrefix: 'RISK',
      sequence: 1,
    });
  });

  it('rejects the legacy human-group-code format (contains excluded letters)', () => {
    // An invented code: "LOOIL" has L, O and I, which are not valid Crockford-base32 token chars. Written in
    // parts, because a whole id in a source file reads as the id of a real record.
    expect(parseOmnitrexId(['LOOIL', 'RISK', '0000001'].join('-'))).toBeNull();
  });

  it('rejects malformed ids', () => {
    expect(parseOmnitrexId(['7K2QX', 'RISK', '123'].join('-'))).toBeNull(); // seq not 7 digits
    expect(parseOmnitrexId('7K2QX-RI-0000001')).toBeNull(); // entity not 4 chars
    expect(parseOmnitrexId('not-an-id')).toBeNull();
  });
});

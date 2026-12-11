/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * JWT helpers — token round-trips + the type-confusion guard (an access token must
 * not pass as a refresh token, and vice-versa). Pure crypto, no DB.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import jwt from 'jsonwebtoken';
import {
  generateAccessToken,
  generateRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  decodeToken,
  getRefreshTokenExpiry,
  jwtSecretProblems,
  JWT_SECRET_MIN_LENGTH,
} from '../../utils/jwt';

const ACCESS_SECRET = 'test-access-secret-please-ignore';
const REFRESH_SECRET = 'test-refresh-secret-please-ignore';

beforeAll(() => {
  process.env.JWT_SECRET = ACCESS_SECRET;
  process.env.JWT_REFRESH_SECRET = REFRESH_SECRET;
});

const accessPayload = {
  userId: 'u1', email: 'u1@example.test', role: 'ADMIN' as const, isPlatformStaff: false,
  groupId: 'g1', orgUnitScopeNodeId: null,
};

describe('access token', () => {
  it('round-trips and carries the claims + type', () => {
    const t = generateAccessToken(accessPayload);
    const p = verifyAccessToken(t);
    expect(p.userId).toBe('u1');
    expect(p.email).toBe('u1@example.test');
    expect(p.type).toBe('access');
  });

  it('rejects a refresh token presented as an access token (type guard)', () => {
    const t = generateRefreshToken('u1', 'tok1'); // signed with the REFRESH secret
    expect(() => verifyAccessToken(t)).toThrow();
  });

  it('rejects a same-secret token whose type claim is wrong', () => {
    // valid signature under the access secret, but type=refresh → the guard must reject
    const forged = jwt.sign({ userId: 'u1', type: 'refresh' }, ACCESS_SECRET);
    expect(() => verifyAccessToken(forged)).toThrow('Invalid token type');
  });

  it('signs with HS256 and refuses a token signed with any other algorithm under the same secret', () => {
    expect((jwt.decode(generateAccessToken(accessPayload), { complete: true }) as jwt.Jwt).header.alg).toBe('HS256');
    const hs512 = jwt.sign({ ...accessPayload, type: 'access' }, ACCESS_SECRET, { algorithm: 'HS512' });
    expect(() => verifyAccessToken(hs512)).toThrow(/invalid algorithm/);
    const none = jwt.sign({ ...accessPayload, type: 'access' }, '', { algorithm: 'none' });
    expect(() => verifyAccessToken(none)).toThrow();
    const refresh512 = jwt.sign({ userId: 'u1', tokenId: 't', type: 'refresh' }, REFRESH_SECRET, { algorithm: 'HS384' });
    expect(() => verifyRefreshToken(refresh512)).toThrow(/invalid algorithm/);
  });

  it('throws when JWT_SECRET is missing', () => {
    const saved = process.env.JWT_SECRET;
    delete process.env.JWT_SECRET;
    expect(() => generateAccessToken(accessPayload)).toThrow('JWT_SECRET is not defined');
    process.env.JWT_SECRET = saved;
  });
});

describe('refresh token', () => {
  it('round-trips with userId + tokenId', () => {
    const t = generateRefreshToken('u1', 'tok1');
    const p = verifyRefreshToken(t);
    expect(p).toMatchObject({ userId: 'u1', tokenId: 'tok1', type: 'refresh' });
  });

  it('rejects an access token presented as a refresh token', () => {
    const t = generateAccessToken(accessPayload);
    expect(() => verifyRefreshToken(t)).toThrow();
  });

  it('rejects a same-secret token whose type claim is wrong', () => {
    const forged = jwt.sign({ userId: 'u1', tokenId: 't', type: 'access' }, REFRESH_SECRET);
    expect(() => verifyRefreshToken(forged)).toThrow('Invalid token type');
  });
});

describe('decodeToken / getRefreshTokenExpiry', () => {
  it('decodes without verifying', () => {
    const t = generateAccessToken(accessPayload);
    const decoded = decodeToken(t) as Record<string, unknown>;
    expect(decoded.userId).toBe('u1');
  });

  it('returns a future expiry date', () => {
    const exp = getRefreshTokenExpiry();
    expect(exp).toBeInstanceOf(Date);
    expect(exp.getTime()).toBeGreaterThan(Date.now());
  });
});

describe('jwtSecretProblems: the boot refusal', () => {
  const generated = 'k'.repeat(16) + 'Qz3+/A9vL0pX7mR2sT5wY8bN1cE4fH6j'; // 48 chars, no placeholder text
  const fit = { JWT_SECRET: generated, JWT_REFRESH_SECRET: generated.split('').reverse().join('') };

  it('passes two generated secrets', () => {
    expect(jwtSecretProblems(fit)).toEqual([]);
  });

  it('passes a value of exactly the minimum length', () => {
    expect(jwtSecretProblems({ ...fit, JWT_SECRET: generated.slice(-JWT_SECRET_MIN_LENGTH) })).toEqual([]);
  });

  it.each([
    ['one repeated character', '0'.repeat(64)],
    ['a short pattern repeated', 'a1'.repeat(JWT_SECRET_MIN_LENGTH / 2)],
    ['a word repeated', 'abcdefg'.repeat(8)],
  ])('refuses a long secret that is %s', (_name, value) => {
    for (const name of ['JWT_SECRET', 'JWT_REFRESH_SECRET']) {
      const p = jwtSecretProblems({ ...fit, [name]: value });
      expect(p).toEqual([`${name} is a low-entropy pattern (too few distinct characters), not a generated secret`]);
      expect(p.join(' ')).not.toContain(value);
    }
  });

  it('passes generated hex and base64 of the minimum length', () => {
    // Built at run time from a counter, so no secret-shaped text sits in this file.
    const bytes = Buffer.from(Array.from({ length: 24 }, (_, i) => (i * 37 + 11) % 256));
    expect(jwtSecretProblems({ ...fit, JWT_SECRET: bytes.toString('hex').slice(0, JWT_SECRET_MIN_LENGTH) })).toEqual([]);
    expect(jwtSecretProblems({ ...fit, JWT_SECRET: bytes.toString('base64') })).toEqual([]);
  });

  it.each([
    'change-me-in-production', 'changeme', 'CHANGE_ME_PLEASE_0123456789abcdefghij', 'replace-me-with-a-long-random-value-xx',
    'your-secret-here-your-secret-here-xx', 'placeholder-placeholder-placeholder', 'secret', 'example-key-0123456789abcdef0123456789',
  ])('refuses the placeholder %s', (value) => {
    const p = jwtSecretProblems({ ...fit, JWT_SECRET: value });
    expect(p).toHaveLength(1);
    expect(p[0]).toMatch(/^JWT_SECRET is a placeholder/);
  });

  it('refuses a short secret and checks the refresh secret too', () => {
    const p = jwtSecretProblems({ ...fit, JWT_REFRESH_SECRET: 'a1'.repeat(JWT_SECRET_MIN_LENGTH / 2 - 1) + 'a' });
    expect(p).toEqual([`JWT_REFRESH_SECRET is shorter than ${JWT_SECRET_MIN_LENGTH} characters`]);
  });

  it('refuses a missing or blank secret', () => {
    expect(jwtSecretProblems({ JWT_REFRESH_SECRET: fit.JWT_REFRESH_SECRET })).toEqual(['JWT_SECRET is not set']);
    expect(jwtSecretProblems({ ...fit, JWT_SECRET: '   ' })).toEqual(['JWT_SECRET is not set']);
  });

  it('refuses the same value for both secrets', () => {
    expect(jwtSecretProblems({ JWT_SECRET: fit.JWT_SECRET, JWT_REFRESH_SECRET: ` ${fit.JWT_SECRET} ` }))
      .toEqual(['JWT_SECRET and JWT_REFRESH_SECRET are the same value']);
  });

  it('never echoes the value', () => {
    const value = 'change-me-in-production';
    expect(jwtSecretProblems({ JWT_SECRET: value, JWT_REFRESH_SECRET: 'x' }).join(' ')).not.toContain(value);
  });
});

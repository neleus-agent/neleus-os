/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Self-contained RFC 6238 TOTP (+ RFC 4648 base32) — no dependency. Used for the build-mode step-up factor.
// Verified against the RFC 6238 Appendix B SHA-1 test vector (see the inline test at the bottom: `node apps/brain/totp.mjs`).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32encode(buf) {
  let bits = 0, val = 0, out = '';
  for (const byte of buf) { val = (val << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
export function base32decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, val = 0; const out = [];
  for (const c of clean) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 0xff); bits -= 8; } }
  return Buffer.from(out);
}

function hotp(keyBuf, counter, digits = 6) {
  const buf = Buffer.alloc(8);
  // 53-bit safe big-endian counter
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const h = createHmac('sha1', keyBuf).update(buf).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

// Verify a code against the secret, tolerating ±`window` 30-s steps for clock drift. `nowMs` is injectable for tests.
export function verifyTotp(secretB32, code, { window = 1, step = 30, digits = 6, nowMs = Date.now() } = {}) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== digits) return false;
  const key = base32decode(secretB32);
  const counter = Math.floor(nowMs / 1000 / step);
  for (let w = -window; w <= window; w++) {
    const expected = hotp(key, counter + w, digits);
    try { if (timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return true; } catch { /* length mismatch */ }
  }
  return false;
}

export const generateSecret = (bytes = 20) => base32encode(randomBytes(bytes));
/** The current code for a secret. For test harnesses that need to ARM build mode, not to test the verifier
 *  (its test keeps its own independent RFC 6238 copy on purpose). */
export const totpNow = (secretB32, nowMs = Date.now(), step = 30, digits = 6) => hotp(base32decode(secretB32), Math.floor(nowMs / 1000 / step), digits);
export const otpauthURI = (secretB32, label = 'Neleus:build', issuer = 'Neleus') =>
  `otpauth://totp/${encodeURIComponent(label)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

// Self-test against RFC 6238 Appendix B (SHA-1, ASCII secret "12345678901234567890"): T=59s → 6-digit "287082".
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('totp.mjs')) {
  const secret = base32encode(Buffer.from('12345678901234567890'));
  const ok = verifyTotp(secret, '287082', { window: 0, nowMs: 59 * 1000 });
  const bad = verifyTotp(secret, '000000', { window: 0, nowMs: 59 * 1000 });
  console.log('RFC 6238 vector (T=59 → 287082):', ok === true && bad === false ? 'PASS' : 'FAIL', `(ok=${ok}, bad=${bad})`);
}

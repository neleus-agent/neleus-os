/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Two limits the broker keeps per member. Guessing the build-mode code is bounded: after five wrong codes in five
// minutes further attempts are refused, a right code included, until the window has passed, and each refusal is
// recorded. And the audit tail can be read for one member alone: only the rows that name them.
// Run: node --test apps/brain/broker-member-limits.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHmac } from 'node:crypto';

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'; // fixed, for this test only
process.env.NELEUS_AUDIT_KEY ||= Buffer.from([...Array(32).keys()]).toString('hex'); // a non-production key: this harness never signs a real chain
process.env.NELEUS_BUILD_TOTP_SECRET = SECRET;
const { createBroker } = await import('./broker.mjs');
const { base32decode } = await import('./totp.mjs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-member-limits-test-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
// Each broker gets a workspace of its own, so its audit log starts empty.
const broker = () => createBroker({ ROOT: fs.mkdtempSync(path.join(TMP, 'ws-')), sse: () => {}, allowedTools: [] });
const settled = () => new Promise((r) => setTimeout(r, 100)); // audit rows are appended on a queue

// The code for the current 30-second step, computed here from the standard rather than by the verifier under test.
function codeNow() {
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(Date.now() / 1000 / 30), 4);
  const h = createHmac('sha1', base32decode(SECRET)).update(buf).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** 6).padStart(6, '0');
}
const wrong = () => String((Number(codeNow()) + 500000) % 10 ** 6).padStart(6, '0'); // never within the accepted steps by chance alone

test('after five wrong codes a member is refused, a right code included, and each refusal is recorded', async () => {
  const b = broker();
  for (let i = 0; i < 5; i++) assert.equal(b.enterBuildSession('chat-a', wrong(), undefined, undefined, 'member-a').error, 'invalid-code', `wrong code ${i + 1}`);
  assert.equal(b.enterBuildSession('chat-a', wrong(), undefined, undefined, 'member-a').error, 'too-many-attempts');
  assert.equal(b.enterBuildSession('chat-a', codeNow(), undefined, undefined, 'member-a').error, 'too-many-attempts');
  assert.equal(b.status('chat-a').active, false);
  await settled();
  const refused = b.auditTail(50).filter((e) => e.decision === 'BUILD-DENIED' && e.note === 'too many bad MFA codes');
  assert.equal(refused.length, 2);
  for (const e of refused) assert.equal(e.userId, 'member-a');
});

test('the count is per member: another member, and a caller that names none, still arm with a right code', async () => {
  const b = broker();
  for (let i = 0; i < 6; i++) b.enterBuildSession('chat-a', wrong(), undefined, undefined, 'member-a');
  assert.equal(b.enterBuildSession('chat-b', codeNow(), undefined, undefined, 'member-b').error, undefined);
  assert.equal(b.status('chat-b').active, true);
  assert.equal(b.enterBuildSession('chat-c', codeNow()).error, undefined);
});

test('four wrong codes do not refuse, and a right code clears the count', () => {
  const b = broker();
  for (let i = 0; i < 4; i++) assert.equal(b.enterBuildSession('chat-a', wrong(), undefined, undefined, 'member-a').error, 'invalid-code');
  assert.equal(b.enterBuildSession('chat-a', codeNow(), undefined, undefined, 'member-a').error, undefined);
  for (let i = 0; i < 4; i++) assert.equal(b.enterBuildSession('chat-a', wrong(), undefined, undefined, 'member-a').error, 'invalid-code');
  assert.equal(b.enterBuildSession('chat-a', codeNow(), undefined, undefined, 'member-a').error, undefined);
});

test('the refusal ends when the window has passed', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const b = broker();
  for (let i = 0; i < 5; i++) b.enterBuildSession('chat-a', wrong(), undefined, undefined, 'member-a');
  t.mock.timers.tick(4 * 60 * 1000);
  assert.equal(b.enterBuildSession('chat-a', codeNow(), undefined, undefined, 'member-a').error, 'too-many-attempts');
  t.mock.timers.tick(61 * 1000);
  assert.equal(b.enterBuildSession('chat-a', codeNow(), undefined, undefined, 'member-a').error, undefined);
});

test('the audit tail for one member holds only the rows that name them', async () => {
  const b = broker();
  b.enterBuildSession('chat-a', wrong(), undefined, undefined, 'member-a');
  b.enterBuildSession('chat-b', wrong(), undefined, undefined, 'member-b');
  b.enterBuildSession('chat-b', codeNow(), undefined, undefined, 'member-b');
  b.enterBuildSession('chat-c', wrong()); // a row that names no member
  await settled();
  const all = b.auditTail(50);
  assert.ok(all.some((e) => e.userId === 'member-a') && all.some((e) => e.userId === 'member-b') && all.some((e) => !e.userId));
  const mine = b.auditTail(50, 'member-a');
  assert.equal(mine.length, 1);
  assert.deepEqual(mine.map((e) => [e.userId, e.decision]), [['member-a', 'BUILD-DENIED']]);
  assert.equal(b.auditTail(50, 'member-b').length, 2);
  assert.deepEqual(b.auditTail(50, 'member-nobody'), []);
  assert.deepEqual(b.auditTail(50, null), all); // an administrator and the machine lane read the whole tail
});

test('a signing key that is a hand-typed pattern of the right shape is refused at start', (t) => {
  const fit = process.env.NELEUS_AUDIT_KEY;
  t.after(() => { process.env.NELEUS_AUDIT_KEY = fit; });
  // 64 hex characters each: all zeros, one byte repeated, a two-byte and a four-byte pattern.
  for (const pattern of ['0'.repeat(64), 'ab'.repeat(32), 'a1b2'.repeat(16), 'deadbeef'.repeat(8)]) {
    process.env.NELEUS_AUDIT_KEY = pattern;
    assert.throws(() => broker(), /NELEUS_AUDIT_KEY is a low-entropy pattern/, pattern);
  }
  process.env.NELEUS_AUDIT_KEY = fit;
  assert.doesNotThrow(() => broker());
});

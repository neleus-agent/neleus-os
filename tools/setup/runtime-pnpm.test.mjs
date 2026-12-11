/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Without corepack (Node 25 and later ship none), setup runs pnpm through npx only when the registry's
// integrity for the pinned version is the pinned hash. Hermetic: probe and registry are stubbed.
// Run: node --test tools/setup/runtime-pnpm.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { pnpmCommand, integrityMatchesPin, pinnedPnpmSha512 } from './runtime.mjs';

const HEX = 'ab'.repeat(64);
const GOOD = `sha512-${Buffer.from(HEX, 'hex').toString('base64')}`;
const noCorepack = () => false;

test('the runtime pins a sha512 for its pnpm', () => {
  assert.match(pinnedPnpmSha512() || '', /^[0-9a-f]{128}$/);
});

test('corepack, when present, is used and the registry is not asked', () => {
  const p = pnpmCommand({ version: '1.2.3', sha512: HEX, probe: () => true, integrity: () => { throw new Error('asked'); } });
  assert.equal(p.cmd, 'corepack');
});

test('without corepack, a matching registry integrity runs npx with the exact version', () => {
  const p = pnpmCommand({ version: '1.2.3', sha512: HEX, probe: noCorepack, integrity: () => GOOD });
  assert.deepEqual([p.cmd, ...p.pre], ['npx', '--yes', 'pnpm@1.2.3']);
});

test('without corepack, a different registry integrity refuses', () => {
  const other = `sha512-${Buffer.from('cd'.repeat(64), 'hex').toString('base64')}`;
  assert.throws(() => pnpmCommand({ version: '1.2.3', sha512: HEX, probe: noCorepack, integrity: () => other }), /does not match the hash the runtime pins/);
});

test('without corepack, an unreadable integrity or no pin refuses', () => {
  assert.throws(() => pnpmCommand({ version: '1.2.3', sha512: HEX, probe: noCorepack, integrity: () => null }), /no integrity could be read/);
  assert.throws(() => pnpmCommand({ version: '1.2.3', sha512: null, probe: noCorepack, integrity: () => GOOD }), /does not match/);
  assert.equal(integrityMatchesPin(GOOD, HEX), true);
});

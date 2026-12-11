/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Re-running setup on an install that has more than one user is safe (INSTALL.md, SECURITY.md key
// rotation). Run: node --test tools/setup/install-counts.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { installCountsProblem } from './install-counts.mjs';

test('a first install with one tenant, one user who is the owner passes', () => {
  assert.equal(installCountsProblem({ groups: 1, users: 1, owners: 1 }, { firstInstall: true }), null);
});

test('a re-run on an install with two users passes', () => {
  assert.equal(installCountsProblem({ groups: 1, users: 2, owners: 1 }, { firstInstall: false }), null);
});

test('a first install that somehow holds two users fails', () => {
  assert.match(installCountsProblem({ groups: 1, users: 2, owners: 1 }, { firstInstall: true }), /first install holds one user/);
});

test('no owner fails on every run', () => {
  assert.match(installCountsProblem({ groups: 1, users: 2, owners: 0 }, { firstInstall: false }), /at least one owner/);
});

test('a second tenant fails on every run', () => {
  assert.match(installCountsProblem({ groups: 2, users: 2, owners: 1 }, { firstInstall: false }), /one tenant/);
});

test('owner password: a fresh database beside a kept secrets/owner-password seeds the owner WITH the stored password', async () => {
  const { ownerPasswordPlan } = await import('./install-counts.mjs');
  assert.deepEqual(ownerPasswordPlan({ storedPassword: 'kept-password', ownerExists: false }), { pass: 'stored', write: false });
});

test('owner password: a re-run with the owner in place leaves the password alone (no silent reset)', async () => {
  const { ownerPasswordPlan } = await import('./install-counts.mjs');
  assert.deepEqual(ownerPasswordPlan({ storedPassword: 'kept-password', ownerExists: true }), { pass: 'none', write: false });
});

test('owner password: an owner in place whose first-password file is gone keeps the password (no silent reset)', async () => {
  const { ownerPasswordPlan } = await import('./install-counts.mjs');
  assert.deepEqual(ownerPasswordPlan({ storedPassword: undefined, ownerExists: true }), { pass: 'none', write: false });
  assert.deepEqual(ownerPasswordPlan({ storedPassword: '', ownerExists: true }), { pass: 'none', write: false });
});

test('owner password: a first install with no stored password generates one and writes it', async () => {
  const { ownerPasswordPlan } = await import('./install-counts.mjs');
  assert.deepEqual(ownerPasswordPlan({ storedPassword: undefined, ownerExists: false }), { pass: 'generate', write: true });
});

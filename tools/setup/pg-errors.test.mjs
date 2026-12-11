/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Setup's readiness probe says what actually failed: a running server without a database named
// after the role is not "no database". Run: node --test tools/setup/pg-errors.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { describePgError } from './pg-errors.mjs';

const where = { host: '127.0.0.1', port: 5499, database: 'postgres' };
const err = (code, message) => Object.assign(new Error(message), { code });

test('a refused TCP connection says nothing listens there', () => {
  assert.equal(describePgError(err('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:5499'), where), 'nothing listens on 127.0.0.1:5499');
});

test('a running server without the database names the database, not a missing server', () => {
  const m = describePgError(err('3D000', 'database "postgres" does not exist'), where);
  assert.match(m, /answers but has no database "postgres"/);
  assert.doesNotMatch(m, /nothing listens/);
});

test('a server still starting says so', () => {
  assert.match(describePgError(err('57P03', 'the database system is starting up'), where), /not ready yet/);
});

test('anything else carries the server message', () => {
  assert.match(describePgError(err('28000', 'no pg_hba.conf entry for host'), where), /refused the connection: no pg_hba\.conf entry/);
  assert.match(describePgError(null, where), /unknown error/);
});

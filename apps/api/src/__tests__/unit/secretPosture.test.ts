/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { auditChainKeyProblems, masterKeyProblems, AUDIT_CHAIN_KEY_MIN_LENGTH } from '../../config/secretPosture';

// Synthetic keys are built at runtime from a label, so no key-shaped literal sits in source for a secret
// scanner to flag. 48 characters of base64, distinct per label, valid nowhere.
const synthetic = (label: string) => Buffer.from(`synthetic-test-fixture-${label}`.padEnd(36, '.')).toString('base64');
const jwt = { JWT_SECRET: synthetic('jwt'), JWT_REFRESH_SECRET: synthetic('jwt-refresh') };
const audit = synthetic('audit-chain');
// 32 distinct bytes, built at runtime: a valid shape that passes the low-entropy refusal.
const master = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256)).toString('hex');

describe('auditChainKeyProblems: the boot refusal', () => {
  it('passes a generated key', () => {
    expect(auditChainKeyProblems({ ...jwt, AUDIT_CHAIN_KEY: audit })).toEqual([]);
  });
  it('refuses a missing or empty key', () => {
    expect(auditChainKeyProblems({ ...jwt })).toEqual(['AUDIT_CHAIN_KEY is not set']);
    expect(auditChainKeyProblems({ ...jwt, AUDIT_CHAIN_KEY: '  ' })).toEqual(['AUDIT_CHAIN_KEY is not set']);
  });
  it.each(['change-me-change-me-change-me-change-me', 'placeholder', 'secret'])('refuses the placeholder %s', (v) => {
    expect(auditChainKeyProblems({ ...jwt, AUDIT_CHAIN_KEY: v })[0]).toMatch(/placeholder/);
  });
  it('refuses a key shorter than the minimum', () => {
    expect(auditChainKeyProblems({ ...jwt, AUDIT_CHAIN_KEY: 'x7'.repeat(AUDIT_CHAIN_KEY_MIN_LENGTH / 2 - 1) })[0]).toMatch(/shorter/);
  });
  it.each(['0'.repeat(64), 'x7'.repeat(AUDIT_CHAIN_KEY_MIN_LENGTH), 'abcdefg'.repeat(8)])('refuses the long low-entropy pattern %s', (v) => {
    expect(auditChainKeyProblems({ ...jwt, AUDIT_CHAIN_KEY: v })).toEqual(['AUDIT_CHAIN_KEY is a low-entropy pattern (too few distinct characters), not a generated key']);
  });
  it.each(['JWT_SECRET', 'JWT_REFRESH_SECRET'] as const)('refuses a key equal to %s', (name) => {
    expect(auditChainKeyProblems({ ...jwt, AUDIT_CHAIN_KEY: jwt[name] })).toEqual([`AUDIT_CHAIN_KEY is the same value as ${name}`]);
  });
  it('never echoes the value', () => {
    expect(auditChainKeyProblems({ ...jwt, AUDIT_CHAIN_KEY: 'short-but-secret' }).join(' ')).not.toContain('short-but-secret');
  });
});

describe('masterKeyProblems: the boot refusal', () => {
  it('passes 64 hex characters', () => {
    expect(masterKeyProblems({ MASTER_ENCRYPTION_KEY: master })).toEqual([]);
  });
  it('refuses a missing key in every NODE_ENV', () => {
    for (const NODE_ENV of ['development', 'test', 'production', undefined]) {
      expect(masterKeyProblems({ NODE_ENV })[0]).toMatch(/not set/);
    }
  });
  it.each(['change-me-generate-a-real-key', 'a1'.repeat(31), 'a1'.repeat(33), 'zz'.repeat(32), Buffer.alloc(32, 7).toString('base64')])(
    'refuses %s', (v) => { expect(masterKeyProblems({ MASTER_ENCRYPTION_KEY: v })[0]).toMatch(/64 hex/); },
  );
});

describe('masterKeyProblems: the low-entropy refusal', () => {
  it.each(['0'.repeat(64), 'a1'.repeat(32), 'deadbeef'.repeat(8), '0123456789abcdef'.repeat(4)])('refuses the pattern %s', (v) => {
    expect(masterKeyProblems({ MASTER_ENCRYPTION_KEY: v })[0]).toMatch(/low-entropy/);
  });
  it('passes a freshly generated key', () => {
    expect(masterKeyProblems({ MASTER_ENCRYPTION_KEY: randomBytes(32).toString('hex') })).toEqual([]);
  });
});

describe('apps/api/.env.example ships no key the boot check would accept or that reads as one', () => {
  const example = fs.readFileSync(path.join(__dirname, '../../../.env.example'), 'utf8');
  const value = (name: string) => (example.match(new RegExp(`^${name}="?([^"\\n]*)"?`, 'm')) ?? [])[1];
  it.each(['JWT_SECRET', 'JWT_REFRESH_SECRET', 'AUDIT_CHAIN_KEY', 'MASTER_ENCRYPTION_KEY'])('%s is present and empty', (name) => {
    expect(value(name)).toBe('');
  });
});

describe('server.ts runs both checks before it binds', () => {
  const server = fs.readFileSync(path.join(__dirname, '../../server.ts'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  it.each(['jwtSecretProblems()', 'auditChainKeyProblems()', 'masterKeyProblems()'])('calls %s', (call) => {
    expect(server).toContain(call);
  });
});

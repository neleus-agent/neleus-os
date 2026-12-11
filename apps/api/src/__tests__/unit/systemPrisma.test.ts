/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * RLS — the system client takes its URL only from its secret file, and only for
 * neleus_system. The server-side half, that nothing served imports it, is
 * checked outside this file.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { systemDatabaseUrl } from '../../lib/systemPrisma';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'system-url-'));
const file = (name: string, body: string) => { const p = path.join(dir, name); fs.writeFileSync(p, body); return p; };

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('systemDatabaseUrl', () => {
  it('returns the URL of a neleus_system secret, trimmed', () => {
    const url = 'postgresql://neleus_system:pw@127.0.0.1:5433/neleus_grc?schema=public';
    expect(systemDatabaseUrl(file('ok', `${url}\n`), null)).toBe(url);
  });

  it('refuses a URL for any other role, including the app role', () => {
    expect(() => systemDatabaseUrl(file('app', 'postgresql://neleus_app:pw@127.0.0.1:5433/neleus_grc')))
      .toThrow(/names role "neleus_app", expected neleus_system/);
  });

  it('refuses a file that is not a URL', () => {
    expect(() => systemDatabaseUrl(file('junk', 'not a url'))).toThrow(/does not hold a postgres URL/);
  });

  it('refuses a missing secret and names the ceremony', () => {
    expect(() => systemDatabaseUrl(path.join(dir, 'absent'))).toThrow(/npm run setup writes it/);
  });

  it('follows the process database, so a scratch run never writes live', () => {
    const secret = file('db', 'postgresql://neleus_system:pw@127.0.0.1:5433/neleus_grc?schema=public');
    expect(systemDatabaseUrl(secret, 'postgresql://neleus_app:x@127.0.0.1:5433/app_two_scratch?schema=public'))
      .toBe('postgresql://neleus_system:pw@127.0.0.1:5433/app_two_scratch?schema=public');
    expect(systemDatabaseUrl(secret, 'postgresql://neleus_app:x@127.0.0.1:5433/neleus_grc')).toBe(
      'postgresql://neleus_system:pw@127.0.0.1:5433/neleus_grc?schema=public',
    );
  });

  it('refuses a DATABASE_URL on another host or port rather than following it', () => {
    const secret = file('host', 'postgresql://neleus_system:pw@127.0.0.1:5433/neleus_grc');
    expect(() => systemDatabaseUrl(secret, 'postgresql://neleus_app:x@db.example:5433/neleus_grc')).toThrow(/targets db\.example:5433/);
    expect(() => systemDatabaseUrl(secret, 'postgresql://neleus_app:x@127.0.0.1:5434/neleus_grc')).toThrow(/targets 127\.0\.0\.1:5434/);
    expect(() => systemDatabaseUrl(secret, 'not a url')).toThrow(/refusing to guess/);
  });

  it('never reads the environment', () => {
    process.env.SYSTEM_DATABASE_URL = 'postgresql://neleus_system:env@127.0.0.1:5433/neleus_grc';
    try {
      expect(() => systemDatabaseUrl(path.join(dir, 'absent'))).toThrow(/missing/);
    } finally {
      delete process.env.SYSTEM_DATABASE_URL;
    }
  });
});

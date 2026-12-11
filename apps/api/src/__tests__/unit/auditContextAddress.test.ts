/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The address an audit row records comes from the connection (req.ip, which follows the forwarded header only
 * when the installation switched on `trust proxy`). A header the caller wrote is never read directly: with no
 * connection address the row carries none.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import { extractAuditContext } from '../../services/auditService';
import { extensionRoot } from '../../extensions';

const request = (ip: string | undefined, forwarded?: string) => ({
  ip, headers: { ...(forwarded ? { 'x-forwarded-for': forwarded } : {}), 'user-agent': 'test' }, user: { userId: 'u1', groupId: 'g1' },
  get: () => undefined, header: () => undefined,
}) as unknown as Request;

describe('the audit context takes the client address from the connection', () => {
  it('REFUSAL: with no connection address, a forwarded header the caller wrote is not recorded', () => {
    expect(extractAuditContext(request(undefined, '203.0.113.9')).ipAddress).toBeUndefined();
    expect(extractAuditContext(request('', '203.0.113.9, 10.0.0.1')).ipAddress).toBeUndefined();
  });

  it('CONTROL: the connection address is recorded, whatever the header says', () => {
    expect(extractAuditContext(request('127.0.0.1', '203.0.113.9')).ipAddress).toBe('127.0.0.1');
    expect(extractAuditContext(request('127.0.0.1')).ipAddress).toBe('127.0.0.1');
  });

  it('no route or service of the API, a module or an add-on reads the forwarded header itself', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === '__tests__' || e.name === 'dist') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.name.endsWith('.ts') && /headers\[['"]x-forwarded-for['"]\]|get\(['"]x-forwarded-for['"]\)/i.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(extensionRoot(), p));
      }
    };
    for (const top of ['apps/api/src', 'modules', 'addons']) {
      const dir = path.join(extensionRoot(), top);
      if (fs.existsSync(dir)) walk(dir);
    }
    expect(offenders).toEqual([]);
  });
});

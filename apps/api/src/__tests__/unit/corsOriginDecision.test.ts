/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The API's CORS origins come from configuration only. A caller with no Origin (the desktop app's own process)
 * is always allowed; a browser origin only when FRONTEND_URL or CORS_ALLOWED_ORIGINS names it. There is no
 * default front end, so an unconfigured install allows no localhost port to whoever happens to bind it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { configuredCorsOrigin } from '../../extensions/corsOrigins';

describe('configured CORS origins', () => {
  it('allows a caller that sends no Origin, configured or not', () => {
    expect(configuredCorsOrigin(undefined, {})).toBe(true);
    expect(configuredCorsOrigin('', {})).toBe(true);
  });

  it('allows no browser origin when nothing is configured', () => {
    for (const o of ['http://localhost:3007', 'http://127.0.0.1:3007', 'http://localhost:3000', 'null', 'file://']) {
      expect(configuredCorsOrigin(o, {})).toBe(false);
    }
  });

  it('allows FRONTEND_URL exactly, and nothing near it', () => {
    const env = { FRONTEND_URL: 'https://neleus.example.test' };
    expect(configuredCorsOrigin('https://neleus.example.test', env)).toBe(true);
    expect(configuredCorsOrigin('https://neleus.example.test.evil', env)).toBe(false);
    expect(configuredCorsOrigin('http://localhost:3007', env)).toBe(false);
  });

  it('allows each CORS_ALLOWED_ORIGINS entry, trimmed, and an empty entry allows nothing', () => {
    const env = { CORS_ALLOWED_ORIGINS: ' https://a.example.test , ,https://b.example.test' };
    expect(configuredCorsOrigin('https://a.example.test', env)).toBe(true);
    expect(configuredCorsOrigin('https://b.example.test', env)).toBe(true);
    expect(configuredCorsOrigin('https://c.example.test', env)).toBe(false);
  });

  it('the server takes its origins from this decision and names no default front end', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', '..', 'server.ts'), 'utf8');
    expect(server).toMatch(/configuredCorsOrigin\(origin\)/);
    expect(server).not.toMatch(/localhost:3007/);
    expect(server).not.toMatch(/FRONTEND_URL\s*\|\|/);
  });
});

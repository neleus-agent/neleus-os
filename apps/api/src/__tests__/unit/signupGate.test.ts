/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Signup gate: every account-creating auth route is off unless
 * SELF_SERVICE_SIGNUP=true, and answers 404 while off.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { signupEnabled, installGlobalWrite } from '../../middleware/signupGate';

function run(value: string | undefined) {
  if (value === undefined) delete process.env.SELF_SERVICE_SIGNUP; else process.env.SELF_SERVICE_SIGNUP = value;
  const res: any = { status: vi.fn(() => res), json: vi.fn(() => res) };
  const next = vi.fn();
  signupEnabled({} as any, res, next);
  return { res, next };
}

const saved = process.env.SELF_SERVICE_SIGNUP;
afterEach(() => { if (saved === undefined) delete process.env.SELF_SERVICE_SIGNUP; else process.env.SELF_SERVICE_SIGNUP = saved; });

describe('signupEnabled', () => {
  it.each([undefined, '', 'false', '1', 'TRUE', 'yes'])('refuses with 404 when SELF_SERVICE_SIGNUP=%s', (v) => {
    const { res, next } = run(v);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(404);
  });
  it('passes through only on the exact value true', () => {
    const { res, next } = run('true');
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });
  it('sits first on every account-creating route in routes/auth.ts', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../routes/auth.ts'), 'utf8').replace(/\r\n/g, '\n');
    for (const route of ['/self-service-signup', '/oauth', '/oauth/signup']) {
      expect(src).toContain(`router.post(\n  '${route}',\n  signupEnabled,\n`);
    }
    expect(src).not.toContain(`'/oauth/login',\n  signupEnabled`);
  });
});

describe('installGlobalWrite', () => {
  const runWrite = (value: string | undefined) => {
    if (value === undefined) delete process.env.SELF_SERVICE_SIGNUP; else process.env.SELF_SERVICE_SIGNUP = value;
    const res: any = { status: vi.fn(() => res), json: vi.fn(() => res) };
    const next = vi.fn();
    installGlobalWrite({} as any, res, next);
    return { res, next };
  };
  it('refuses with 403 exactly when signup is on', () => {
    const { res, next } = runWrite('true');
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  });
  it.each([undefined, '', 'false', 'TRUE'])('passes through when SELF_SERVICE_SIGNUP=%s (signup off)', (v) => {
    const { res, next } = runWrite(v);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });
});

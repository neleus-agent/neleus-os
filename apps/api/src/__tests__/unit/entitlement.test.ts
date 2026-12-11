/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * entitlement.test.ts — licence expiry enforced in the API: the licence service, the module
 * service (isModuleEnabled, enabledGroupIds for crons) and the route gate requireModule, both paths each.
 *
 * The database is an in-memory InstallLicence row and a tenant switch that is ON, so every refusal below comes from
 * the licence, never from the switch. The licence key is made in memory for this run and trusted through the
 * module verifier's trust read; PAIDA and PAIDB are licence-gated codes (as a signed package would make them).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';

const DAY = 86400_000;
// The inst cache goes to a temp file, never into the checkout.
process.env.NELEUS_LICENCE_INST_CACHE = path.join(os.tmpdir(), `neleus-entitlement-test-${process.pid}`, 'licence-inst');
const T0 = Date.UTC(2027, 0, 1); // the term starts
const EXP = T0 + 365 * DAY; // and ends a year later

const h = vi.hoisted(() => {
  const state: { row: any; switchOn: boolean; expiresAt: Date | null; audit: any[]; onLock: (() => void) | null } = { row: null, switchOn: true, expiresAt: null, audit: [], onLock: null };
  const installLicence = {
    findUnique: vi.fn(async () => (state.row ? { ...state.row, tokens: [...state.row.tokens] } : null)),
    upsert: vi.fn(async ({ create }: any) => { state.row ??= { ...create, tokens: [] }; return { ...state.row }; }),
    update: vi.fn(async ({ data }: any) => {
      if (data.lastSeen) state.row.lastSeen = data.lastSeen;
      if (data.tokens) state.row.tokens = JSON.parse(JSON.stringify(data.tokens));
      return { ...state.row };
    }),
    updateMany: vi.fn(async ({ where, data }: any) => {
      if (state.row && state.row.lastSeen < where.lastSeen.lt) state.row.lastSeen = data.lastSeen;
      return { count: 1 };
    }),
  };
  const live = (now: Date) => state.switchOn && (state.expiresAt === null || state.expiresAt > now);
  const groupModuleConfig = {
    findFirst: vi.fn(async () => (live(new Date()) ? { id: 'cfg' } : null)),
    findMany: vi.fn(async (args: any) => (args?.include
      ? [{ id: 'cfg', groupId: 'g1', isEnabled: state.switchOn, expiresAt: state.expiresAt, module: { code: 'PAIDA' } }]
      : live(new Date()) ? [{ groupId: 'g1' }] : [])),
  };
  // $queryRaw is the import's row lock (SELECT ... FOR UPDATE); onLock lets a test play another writer that committed
  // just before the lock was granted.
  const prisma: any = { installLicence, groupModuleConfig, $transaction: vi.fn(async (fn: any) => fn(prisma)),
    $queryRaw: vi.fn(async () => { state.onLock?.(); state.onLock = null; return []; }) };
  return { state, prisma, keys: new Map<string, crypto.KeyObject>(), retired: new Map<string, crypto.KeyObject>(), gated: new Set(['PAIDA', 'PAIDB']), trust: { devTree: false, builtIn: new Set<string>() } };
});

vi.mock('../../lib/prisma', () => ({ prisma: h.prisma, default: h.prisma }));
vi.mock('../../services/auditService', () => ({ createSystemAuditLog: vi.fn(async (...a: any[]) => { h.state.audit.push(a); }) }));
vi.mock('../../extensions', async (orig) => {
  const real: any = await orig();
  return {
    ...real,
    licenceGatedCodes: () => h.gated,
    bootTrust: () => ({ licence: h.keys, licenceRetired: h.retired, release: new Map(), devTree: h.trust.devTree, error: null }),
    moduleVerifier: () => ({ ...real.moduleVerifier(), readTrust: () => ({ licence: h.keys, licenceRetired: h.retired, release: new Map(), devTree: h.trust.devTree, error: null }), isBuiltInCode: (c: string) => h.trust.builtIn.has(c) }),
  };
});

import { entitlement, listEntitlements, importLicenceToken, ensureInstallLicence, resetLicenceCache, instCacheFile, LicenceImportError, featureEntitled } from '../../services/licenceService';
import { isModuleEnabled, enabledGroupIds, listGroupModules } from '../../services/moduleService';
import { requireModule } from '../../middleware/moduleGateMiddleware';
import { extensionRoot } from '../../extensions';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const lib = require('../../../../../packages/shared/licence.cjs');

const key = crypto.generateKeyPairSync('ed25519').privateKey;
h.keys.set('lic-test', crypto.createPublicKey(key));
const s = (ms: number) => Math.floor(ms / 1000);
let inst = '';

function token(over: Partial<{ lic: string; inst: string; modules: { code: string }[]; iat: number; nbf: number; exp: number; grace: number }> = {}, k = key, kid = 'lic-test'): string {
  return lib.signLicenceToken({ lic: 'LIC-1', inst, org: { name: 'Test Org' }, modules: [{ code: 'PAIDA', versions: '^1' }], iat: s(T0), nbf: s(T0), exp: s(EXP), grace: 30, dist: 'direct', ...over }, { privateKey: k, kid });
}
const actor = { userId: 'u-admin', groupId: 'g1' };

/** Reset the install to a fresh row at `nowMs` with no tokens. */
async function freshInstall(nowMs = T0): Promise<void> {
  h.state.row = null; h.state.switchOn = true; h.state.expiresAt = null; h.state.audit = [];
  resetLicenceCache();
  inst = (await ensureInstallLicence(nowMs)).inst;
}

/** Call requireModule(code) with a user and a method; returns the status (200 when next() ran). */
async function gate(code: string, method: string, user: any = { userId: 'u1', groupId: 'g1', role: 'EDITOR' }, opts: { exportRoute?: boolean } = {}): Promise<{ status: number; body?: any }> {
  let status = 200; let body: any;
  const res = { status: (c: number) => { status = c; return res; }, json: (b: any) => { body = b; return res; } } as unknown as Response;
  let passed = false;
  await requireModule(code, opts)({ method, user } as unknown as Request, res, (err?: unknown) => { if (err) throw err; passed = true; });
  return passed ? { status: 200 } : { status, body };
}

/** Run `fn` with the wall clock at `ms`. */
async function at<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(ms);
  try { return await fn(); } finally { vi.useRealTimers(); }
}
beforeEach(() => { vi.useRealTimers(); });

describe('licence -> module state', () => {
  it('no licence: the module is absent (not enabled, route 403 MODULE_NOT_ENABLED, no cron tenants)', async () => {
    await at(T0 + DAY, async () => {
      await freshInstall(T0);
      expect((await entitlement('PAIDA')).state).toBe('none');
      expect(await isModuleEnabled('g1', 'PAIDA')).toBe(false);
      expect((await gate('PAIDA', 'GET')).body?.code).toBe('MODULE_NOT_ENABLED');
      expect((await enabledGroupIds('PAIDA')).size).toBe(0);
    });
  });

  it('valid licence: reads and writes 200, crons run; an ungated code is untouched by licences', async () => {
    await at(T0 + DAY, async () => {
      await freshInstall(T0);
      await importLicenceToken(token(), actor);
      expect((await entitlement('PAIDA')).state).toBe('active');
      expect((await gate('PAIDA', 'GET')).status).toBe(200);
      expect((await gate('PAIDA', 'POST')).status).toBe(200);
      expect([...(await enabledGroupIds('PAIDA'))]).toEqual(['g1']);
      expect((await entitlement('LOCALMOD')).licenceRequired).toBe(false);
      expect((await gate('LOCALMOD', 'POST')).status).toBe(200);
    });
  });

  it('after exp: grace, the banner flag (renewDue), still writable', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, () => importLicenceToken(token(), actor));
    const e = await at(EXP + DAY, () => entitlement('PAIDA'));
    expect(e.state).toBe('grace');
    expect(e.renewDue).toBe(true);
    expect((await at(EXP + DAY, () => gate('PAIDA', 'POST'))).status).toBe(200);
  });

  it('after exp + 30 d: readonly; a write 403, an export and a read 200, the module stays enabled, crons stop', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, () => importLicenceToken(token(), actor));
    await at(EXP + 31 * DAY, async () => {
      expect((await entitlement('PAIDA')).state).toBe('readonly');
      const w = await gate('PAIDA', 'POST');
      expect(w.status).toBe(403); expect(w.body.code).toBe('MODULE_READ_ONLY');
      expect((await gate('PAIDA', 'DELETE')).status).toBe(403); // the default: every write, delete included
      expect((await gate('PAIDA', 'GET')).status).toBe(200); // an export route that is a GET (e.g. example-module/export) reads
      expect(await isModuleEnabled('g1', 'PAIDA')).toBe(true); // page, nav and reads stay
      expect((await enabledGroupIds('PAIDA')).size).toBe(0); // crons do not run
    });
  });

  it('a token of a RETIRED licence key (planned rotation) still reads: readonly, never none and never more', async () => {
    const old = crypto.generateKeyPairSync('ed25519').privateKey;
    h.retired.set('lic-old', crypto.createPublicKey(old));
    try {
      await freshInstall(T0);
      await at(T0 + DAY, async () => {
        const r = await importLicenceToken(token({ lic: 'LIC-OLD' }, old, 'lic-old'), actor);
        expect(r.lic).toBe('LIC-OLD');
        expect((await entitlement('PAIDA')).state).toBe('readonly'); // inside its term, still at most readonly
        expect((await gate('PAIDA', 'GET')).status).toBe(200);
        expect((await gate('PAIDA', 'POST')).status).toBe(403);
        expect(await isModuleEnabled('g1', 'PAIDA')).toBe(true);
      });
      await at(EXP + 400 * DAY, async () => { expect((await entitlement('PAIDA')).state).toBe('readonly'); });
      h.retired.clear(); resetLicenceCache();
      await at(EXP + 400 * DAY, async () => { expect((await entitlement('PAIDA')).state).toBe('none'); }); // without the list: gone
    } finally { h.retired.clear(); }
  });

  it('platform staff without a licence: 403, the staff flag bypasses no entitlement (F8)', async () => {
    await at(T0 + DAY, async () => {
      await freshInstall(T0);
      const staff = { userId: 'u-staff', groupId: 'g1', role: 'ADMIN', isPlatformStaff: true };
      expect((await gate('PAIDA', 'GET', staff)).status).toBe(403);
      expect((await gate('PAIDA', 'POST', staff)).status).toBe(403);
    });
  });

  it('renewDue: false before exp - 30 d, true from exp - 30 d', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, () => importLicenceToken(token(), actor));
    expect((await at(EXP - 31 * DAY, () => entitlement('PAIDA'))).renewDue).toBe(false);
    expect((await at(EXP - 30 * DAY, () => entitlement('PAIDA'))).renewDue).toBe(true);
    const listed = await at(EXP - 30 * DAY, () => listEntitlements());
    expect(listed.find((x) => x.code === 'PAIDA')).toMatchObject({ state: 'active', renewDue: true, lic: 'LIC-1', exp: s(EXP) });
    expect(listed.find((x) => x.code === 'PAIDB')).toMatchObject({ state: 'none', renewDue: false });
  });

  it('two tokens with different exp give two independent module states', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, async () => {
      await importLicenceToken(token({ lic: 'LIC-A', modules: [{ code: 'PAIDA' }], exp: s(T0 + 30 * DAY) }), actor);
      await importLicenceToken(token({ lic: 'LIC-C', modules: [{ code: 'PAIDB' }], exp: s(EXP) }), actor);
    });
    await at(T0 + 90 * DAY, async () => {
      expect((await entitlement('PAIDA')).state).toBe('readonly');
      expect((await entitlement('PAIDB')).state).toBe('active');
      expect((await gate('PAIDA', 'POST')).status).toBe(403);
      expect((await gate('PAIDB', 'POST')).status).toBe(200);
    });
  });

  it('the best of several terms wins for one code (a renewal beside the lapsed term)', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, () => importLicenceToken(token({ lic: 'LIC-1', exp: s(T0 + 10 * DAY) }), actor));
    await at(T0 + 60 * DAY, () => importLicenceToken(token({ lic: 'LIC-2', iat: s(T0 + 59 * DAY), nbf: s(T0 + 59 * DAY), exp: s(EXP) }), actor));
    expect(await at(T0 + 61 * DAY, () => entitlement('PAIDA'))).toMatchObject({ state: 'active', lic: 'LIC-2' });
  });
});

describe('the clock', () => {
  it('a backwards clock does not extend a licence', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, () => importLicenceToken(token(), actor));
    expect((await at(EXP + 31 * DAY, () => entitlement('PAIDA'))).state).toBe('readonly');
    // the clock set back into the term: still readonly, judged at lastSeen
    expect((await at(T0 + 100 * DAY, () => entitlement('PAIDA'))).state).toBe('readonly');
    // also after a restart (the persisted lastSeen, not only the cache)
    resetLicenceCache();
    expect((await at(T0 + 100 * DAY, () => entitlement('PAIDA'))).state).toBe('readonly');
    // and re-importing the SAME old token does not launder the clock back
    await at(T0 + 100 * DAY, () => importLicenceToken(token(), actor));
    expect((await at(T0 + 100 * DAY, () => entitlement('PAIDA'))).state).toBe('readonly');
  });

  it('a forward clock spike is recoverable by importing a freshly signed token', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, () => importLicenceToken(token(), actor));
    // the clock jumps two years ahead, is seen, then is corrected
    expect((await at(EXP + 400 * DAY, () => entitlement('PAIDA'))).state).toBe('readonly');
    expect((await at(T0 + 40 * DAY, () => entitlement('PAIDA'))).state).toBe('readonly'); // stuck at lastSeen
    // the publisher issues a fresh token (iat now); importing it resets lastSeen to the real time
    await at(T0 + 40 * DAY, () => importLicenceToken(token({ lic: 'LIC-1R', iat: s(T0 + 40 * DAY) }), actor));
    expect((await at(T0 + 41 * DAY, () => entitlement('PAIDA'))).state).toBe('active');
  });
});

describe('import and the install identity', () => {
  it('refuses a token for another install, an unknown key, a forged signature and a non-token', async () => {
    await at(T0 + DAY, async () => {
      await freshInstall(T0);
      await expect(importLicenceToken(token({ inst: 'another-install' }), actor)).rejects.toThrow(/for install another-install/);
      const stranger = crypto.generateKeyPairSync('ed25519').privateKey;
      await expect(importLicenceToken(token({}, stranger, 'nobody'), actor)).rejects.toThrow(/unknown key "nobody"/);
      await expect(importLicenceToken(token({}, stranger, 'lic-test'), actor)).rejects.toThrow(/signature does not match/);
      await expect(importLicenceToken('not a licence', actor)).rejects.toBeInstanceOf(LicenceImportError);
      expect(h.state.row.tokens).toEqual([]);
    });
  });

  it('an import is audited; the same token twice is stored once', async () => {
    await at(T0 + DAY, async () => {
      await freshInstall(T0);
      const t = token();
      expect((await importLicenceToken(t, actor)).added).toBe(true);
      expect((await importLicenceToken(t, actor)).added).toBe(false);
      expect(h.state.row.tokens.map((x: any) => x.token)).toEqual([t]);
      expect(h.state.audit.map((a) => a[0])).toEqual(['LICENCE_IMPORTED', 'LICENCE_IMPORTED']);
      expect(h.state.audit[0][4]).toMatchObject({ lic: 'LIC-1', codes: ['PAIDA'], dist: 'direct' });
    });
  });

  it('a database restore on a new machine keeps inst; the existing licence file still verifies there', async () => {
    await freshInstall(T0);
    const t = token();
    await at(T0 + DAY, () => importLicenceToken(t, actor));
    const backup = JSON.parse(JSON.stringify({ ...h.state.row, lastSeen: h.state.row.lastSeen.toISOString() }));
    // a new machine: an empty process, no var/ cache of its own; the restored row is the truth
    h.state.row = { ...backup, lastSeen: new Date(backup.lastSeen), tokens: [] };
    fs.writeFileSync(instCacheFile(), 'a-stale-inst-from-another-machine\n');
    resetLicenceCache();
    const restored = await at(T0 + 2 * DAY, () => ensureInstallLicence());
    expect(restored.inst).toBe(inst);
    // the var/ cache is a copy, rewritten from the row (a stale cache from another install never wins)
    expect(fs.readFileSync(instCacheFile(), 'utf8').trim()).toBe(inst);
    // the customer re-imports the licence file they hold: it names this inst, so it is accepted
    await at(T0 + 2 * DAY, () => importLicenceToken(t, actor));
    expect((await at(T0 + 2 * DAY, () => entitlement('PAIDA'))).state).toBe('active');
  });
});

describe('the tenant switch', () => {
  it('a switch whose own expiresAt passed is off even with a licence (a trial end)', async () => {
    await at(T0 + DAY, async () => {
      await freshInstall(T0);
      await importLicenceToken(token(), actor);
      h.state.expiresAt = new Date(T0); // in the past
      expect(await isModuleEnabled('g1', 'PAIDA')).toBe(false);
      expect((await enabledGroupIds('PAIDA')).size).toBe(0);
      const where = (h.prisma.groupModuleConfig.findFirst.mock.calls.at(-1) as any[])[0].where;
      expect(where.OR).toEqual([{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }]);
    });
  });
});

describe('audited delete in readonly (proposed switch), default off', () => {
  it('off: delete 403; on: delete passes and is audited, create and update stay 403', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, () => importLicenceToken(token(), actor));
    await at(EXP + 31 * DAY, async () => {
      expect((await gate('PAIDA', 'DELETE')).status).toBe(403);
      process.env.NELEUS_LICENCE_READONLY_AUDITED_DELETE = '1';
      try {
        h.state.audit = [];
        expect((await gate('PAIDA', 'DELETE')).status).toBe(200);
        expect(h.state.audit.map((a) => a[0])).toEqual(['MODULE_READONLY_DELETE']);
        expect((await gate('PAIDA', 'POST')).status).toBe(403);
        expect((await gate('PAIDA', 'PATCH')).status).toBe(403);
      } finally { delete process.env.NELEUS_LICENCE_READONLY_AUDITED_DELETE; }
    });
  });
});

describe('review fixes', () => {
  it('a token hoarded and imported after a spike repair revives nothing: only the repair token runs on the reset clock', async () => {
    await freshInstall(T0);
    // PAIDA on a one-month term, held and lapsed; PAIDB token issued long ago and NOT imported (hoarded)
    await at(T0 + DAY, () => importLicenceToken(token({ lic: 'PAIDA-1', exp: s(T0 + 30 * DAY) }), actor));
    expect((await at(T0 + 200 * DAY, () => entitlement('PAIDA'))).state).toBe('readonly');
    // the clock is set back to just after the PAIDA term began, and the hoarded token imported: it is fresh (newest
    // iat) and the wall is past its iat, so the clock resets; the lapsed PAIDA token must stay readonly
    await at(T0 + 3 * DAY, () => importLicenceToken(token({ lic: 'PAIDB-1', modules: [{ code: 'PAIDB' }], iat: s(T0 + 2 * DAY), nbf: s(T0 + 2 * DAY), exp: s(EXP) }), actor));
    expect((await at(T0 + 3 * DAY, () => entitlement('PAIDA'))).state).toBe('readonly');
    expect((await at(T0 + 3 * DAY, () => entitlement('PAIDB'))).state).toBe('active');
    // and after a restart (the floors are persisted, not only cached)
    resetLicenceCache();
    expect((await at(T0 + 3 * DAY, () => entitlement('PAIDA'))).state).toBe('readonly');
  });

  it('GET /api/modules (listGroupModules) reports the effective switch: no licence, lapsed trial or none -> not enabled', async () => {
    await at(T0 + DAY, async () => {
      await freshInstall(T0);
      let [row] = await listGroupModules('g1');
      expect(row).toMatchObject({ switchedOn: true, isEnabled: false, entitlement: { state: 'none' } });
      await importLicenceToken(token(), actor);
      [row] = await listGroupModules('g1');
      expect(row).toMatchObject({ switchedOn: true, isEnabled: true, entitlement: { state: 'active' } });
      h.state.expiresAt = new Date(T0);
      [row] = await listGroupModules('g1');
      expect(row.isEnabled).toBe(false);
    });
    await at(EXP + 31 * DAY, async () => {
      h.state.expiresAt = null;
      const [row] = await listGroupModules('g1');
      expect(row).toMatchObject({ isEnabled: true, entitlement: { state: 'readonly', renewDue: true } }); // nav keeps it, banner data
    });
  });

  it('WebDAV and OPTIONS are reads: in readonly PROPFIND, REPORT and OPTIONS pass, PUT does not', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, () => importLicenceToken(token({ modules: [{ code: 'PAIDA' }, { code: 'PAIDB' }] }), actor));
    await at(EXP + 31 * DAY, async () => {
      for (const m of ['PROPFIND', 'REPORT', 'OPTIONS', 'propfind']) expect((await gate('PAIDB', m)).status, m).toBe(200);
      expect((await gate('PAIDB', 'PUT')).status).toBe(403);
    });
  });

  it('another process importing a token is seen after the reload interval, without a restart', async () => {
    await freshInstall(T0);
    expect((await at(T0 + DAY, () => entitlement('PAIDA'))).state).toBe('none');
    // another process writes the row directly
    h.state.row.tokens = [{ token: token(), floor: s(T0 + DAY) }];
    expect((await at(T0 + DAY, () => entitlement('PAIDA'))).state).toBe('none'); // cached
    expect((await at(T0 + DAY + 61_000, () => entitlement('PAIDA'))).state).toBe('active'); // reloaded
  });

  it('the same token spelt another way is held once', async () => {
    await at(T0 + DAY, async () => {
      await freshInstall(T0);
      const t = token();
      const [hh, p, sig] = t.split('.');
      const alt = `${hh}.${p}.${sig.slice(0, -1)}${sig.at(-1) === 'A' ? 'B' : 'A'}`;
      await importLicenceToken(t, actor);
      // a different last character may or may not decode to the same bytes; when it verifies, it must not be added
      const r = await importLicenceToken(alt, actor).catch(() => null);
      if (r) expect(r.added).toBe(false);
      expect(h.state.row.tokens.length).toBe(1);
    });
  });
});

describe('clock advance log, import lock, export routes in readonly', () => {
  it('A-S1: a forward jump of lastSeen by more than a day is logged; a normal day is not', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await freshInstall(T0);
      await at(T0 + DAY / 2, () => entitlement('PAIDA'));
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('LICENCE_CLOCK_ADVANCE'))).toHaveLength(0);
      await at(T0 + 400 * DAY, () => entitlement('PAIDA'));
      const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('LICENCE_CLOCK_ADVANCE'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/delta_seconds=\d+ from=2027-01-01T12:00:00\.000Z to=2028-02-05T00:00:00\.000Z/);
    } finally { warn.mockRestore(); }
  });

  it('A-S2: an import reads the tokens under the row lock, so a token another writer just committed is kept', async () => {
    await freshInstall(T0);
    const other = token({ lic: 'LIC-OTHER', modules: [{ code: 'PAIDB' }] });
    await at(T0 + DAY, async () => {
      await entitlement('PAIDA'); // this process has read the row (no tokens) before the other writer commits
      h.state.onLock = () => { h.state.row.tokens = [...h.state.row.tokens, { token: other, floor: s(T0 + DAY) }]; };
      await importLicenceToken(token(), actor);
    });
    expect(h.state.row.tokens.map((t: any) => t.token)).toEqual([other, token()]);
    expect(h.prisma.$queryRaw).toHaveBeenCalled();
    resetLicenceCache();
    await at(T0 + 2 * DAY, async () => {
      expect((await entitlement('PAIDA')).state).toBe('active');
      expect((await entitlement('PAIDB')).state).toBe('active');
    });
  });

  it('a non-fresh import never writes lastSeen below the row (milliseconds kept); a re-import neither', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, () => importLicenceToken(token({ lic: 'LIC-NEW', iat: s(T0 + DAY) }), actor));
    const ms = T0 + 2 * DAY + 789; // judgeTime stores milliseconds
    await at(ms, () => entitlement('PAIDA'));
    expect(h.state.row.lastSeen.getTime()).toBe(ms);
    await at(ms, () => importLicenceToken(token({ lic: 'LIC-OLDER', iat: s(T0) }), actor)); // signed before the held one
    expect(h.state.row.lastSeen.getTime()).toBe(ms);
    await at(ms, () => importLicenceToken(token({ lic: 'LIC-NEW', iat: s(T0 + DAY) }), actor)); // re-import
    expect(h.state.row.lastSeen.getTime()).toBe(ms);
  });

  it('A-S4: an export route that is a POST (e.g. a module report download) passes in readonly; a plain POST does not', async () => {
    await freshInstall(T0);
    await at(T0 + DAY, () => importLicenceToken(token(), actor));
    await at(EXP + 31 * DAY, async () => {
      expect((await entitlement('PAIDA')).state).toBe('readonly');
      expect((await gate('PAIDA', 'POST', undefined, { exportRoute: true })).status).toBe(200);
      expect((await gate('PAIDA', 'POST')).body?.code).toBe('MODULE_READ_ONLY');
    });
    // in state none the export route is refused like every other route (the module CLI export is the way out)
    await freshInstall(T0);
    await at(T0 + DAY, async () => { expect((await gate('PAIDA', 'POST', undefined, { exportRoute: true })).body?.code).toBe('MODULE_NOT_ENABLED'); });
  });
});

describe('no platform-staff bypass of a module or its licence (source fitness)', () => {
  // The behaviour of requireModule is tested above; this pins requireModule's source so a platform-staff
  // bypass cannot be added to it. An add-on's own read gates are pinned by that add-on's tests.
  const root = extensionRoot(); // the installation root, found by its marker
  const body = (file: string, start: RegExp) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const i = text.search(start);
    expect(i, `${file}: ${start}`).toBeGreaterThanOrEqual(0);
    const next = text.slice(i + 1).search(/\n(?:export )?(?:async )?function /);
    return text.slice(i, next < 0 ? undefined : i + 1 + next);
  };
  it('requireModule never reads isPlatformStaff', () => {
    expect(body('apps/api/src/middleware/moduleGateMiddleware.ts', /export function requireModule\(/)).not.toMatch(/isPlatformStaff/);
  });
});

describe('a licensed service add-on (featureEntitled)', () => {
  const restore = () => { h.gated = new Set(['PAIDA', 'PAIDB']); h.trust = { devTree: false, builtIn: new Set<string>() }; };
  const svc = (over: any = {}) => token({ modules: [{ code: 'XMOD' }], ...over });
  it('from a signed package: refuses without a licence, serves with one, stops when it lapses (readonly)', async () => {
    h.gated = new Set(['PAIDA', 'PAIDB', 'XMOD']);
    try {
      await at(T0 + DAY, async () => {
        await freshInstall(T0);
        expect(await featureEntitled('XMOD')).toBe(false);
        await importLicenceToken(svc(), actor);
        expect(await featureEntitled('XMOD')).toBe(true);
      });
      expect(await at(EXP + DAY, () => featureEntitled('XMOD'))).toBe(true); // grace
      expect(await at(EXP + 31 * DAY, () => featureEntitled('XMOD'))).toBe(false); // readonly: a service stops
    } finally { restore(); }
  });
  it('from source: serves in a development tree; an unsigned copy elsewhere serves only a built-in code (default deny)', async () => {
    try {
      h.trust = { devTree: true, builtIn: new Set<string>() };
      expect(await featureEntitled('XMOD')).toBe(true);
      h.trust = { devTree: false, builtIn: new Set<string>() };
      expect(await featureEntitled('XMOD')).toBe(false); // not on the allow-list: only a signed package serves it
      expect(await featureEntitled('MYOWN')).toBe(false); // a local extension's own code is not built in either
      h.trust = { devTree: false, builtIn: new Set(['FREE']) };
      expect(await featureEntitled('FREE')).toBe(true); // a code the core builds in
      expect(await featureEntitled('XMOD')).toBe(false);
    } finally { restore(); }
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * licenceNotice.test.ts: the expiry notice: the text for the banner and the admin
 * e-mail (packages/shared/licence.cjs licenceNotice), and the daily mail to the install's administrators
 * (cron/licenceNotice.ts). A fake transport only: nothing is ever sent.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  entitlements: [] as any[],
  audit: [] as any[],
  where: null as any,
  admins: [{ id: 'u1', email: 'admin1@example.test', groupId: 'g1' }, { id: 'u2', email: 'admin2@example.test', groupId: 'g1' }],
}));
vi.mock('../../lib/prisma', () => {
  const prisma = {
    user: { findMany: vi.fn(async ({ where }: any) => { h.where = where; return h.admins; }) },
    auditLog: { findFirst: vi.fn(async ({ where }: any) => h.audit.find((a) => a[0] === where.action && a[3] === where.entityId) ?? null) },
  };
  return { prisma, default: prisma };
});
vi.mock('../../services/licenceService', () => ({ listEntitlements: vi.fn(async () => h.entitlements), installId: vi.fn(async () => 'inst-1') }));
vi.mock('../../services/auditService', () => ({ createSystemAuditLog: vi.fn(async (...a: any[]) => { h.audit.push(a); }) }));
vi.mock('../../services/emailService', () => ({ sendExtensionEmail: vi.fn(async () => ({ success: false, skipped: true })) }));

import { runLicenceNotices } from '../../cron/licenceNotice';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const lib = require('../../../../../packages/shared/licence.cjs');

const DAY = 86400;
const EXP = Date.UTC(2027, 0, 1) / 1000; // the term's last day is the 31st of December
const ent = (state: string, renewDue: boolean, over: any = {}) => {
  const e = { code: 'PAIDA', licenceRequired: true, state, exp: EXP, lic: 'LIC-1', renewDue, ...over };
  return { ...e, notice: lib.licenceNotice(e.code, e) };
};
const fakeSend = () => {
  const sent: { to: string; subject: string; text: string; html: string }[] = [];
  const fn = vi.fn(async (to: string, subject: string, html: string, text: string) => { sent.push({ to, subject, text, html }); return { success: true }; });
  return { sent, fn };
};

describe('licenceNotice: the text', () => {
  it('says nothing for an active licence before exp - 30 days, or for none', () => {
    expect(lib.licenceNotice('PAIDA', { state: 'active', exp: EXP, lic: 'L', renewDue: false })).toBeNull();
    expect(lib.licenceNotice('PAIDA', { state: 'none', exp: null, lic: null, renewDue: false })).toBeNull();
  });
  it('renew from exp - 30 days, with the last day of the term', () => {
    const n = lib.licenceNotice('PAIDA', { state: 'active', exp: EXP, lic: 'L', renewDue: true });
    expect(n.level).toBe('renew');
    expect(n.text).toContain('ends on 2026-12-31');
    expect(n.text).toContain('Settings, Licences');
    expect(n.text).toContain("the module's publisher or your partner");
  });
  it('grace names the last grace day; readonly says view and export stay', () => {
    const g = lib.licenceNotice('PAIDA', { state: 'grace', exp: EXP, lic: 'L', renewDue: true });
    expect(g.level).toBe('grace');
    expect(g.graceEnd).toBe('2027-01-30');
    expect(g.text).toContain('keeps working until 2027-01-30');
    const r = lib.licenceNotice('PAIDA', { state: 'readonly', exp: EXP, lic: 'L', renewDue: true });
    expect(r.level).toBe('readonly');
    expect(r.text).toMatch(/read-only: you can view and export its data/);
    for (const n of [g, r]) expect(n.text).not.toMatch(/[–—]/); // client-facing style: no en or em dashes
  });
  it('follows the entitlement states of a real token through the term (renewDue from exp - 30 d)', () => {
    const states = [EXP - 31 * DAY, EXP - 30 * DAY, EXP, EXP + 29 * DAY, EXP + 30 * DAY].map((now) => {
      const claims = { lic: 'L', inst: 'i', modules: [{ code: 'PAIDA' }], iat: 0, nbf: 0, exp: EXP, grace: 30 };
      return lib.licenceNotice('PAIDA', lib.entitlementOf([{ claims, floor: 0 }], 'PAIDA', 'i', now))?.level ?? null;
    });
    expect(states).toEqual([null, 'renew', 'grace', 'grace', 'readonly']);
  });
  it("the grace end comes from the token's own grace, the number the state is judged by", () => {
    const claims = { lic: 'L', inst: 'i', modules: [{ code: 'PAIDA' }], iat: 0, nbf: 0, exp: EXP, grace: 14 };
    const e = lib.entitlementOf([{ claims, floor: 0 }], 'PAIDA', 'i', EXP + DAY);
    expect(e.grace).toBe(14);
    expect(lib.licenceNotice('PAIDA', e).graceEnd).toBe('2027-01-14');
    expect(lib.entitlementOf([{ claims, floor: 0 }], 'PAIDA', 'i', EXP + 14 * DAY).state).toBe('readonly');
  });
  it('a renewal imported in advance clears the renewal notice at once', () => {
    const one = { lic: 'L1', inst: 'i', modules: [{ code: 'PAIDA' }], iat: 0, nbf: 0, exp: EXP, grace: 30 };
    const two = { ...one, lic: 'L2', nbf: EXP, exp: EXP + 365 * DAY };
    const now = EXP - 20 * DAY;
    expect(lib.licenceNotice('PAIDA', lib.entitlementOf([{ claims: one, floor: 0 }], 'PAIDA', 'i', now))?.level).toBe('renew');
    const both = lib.entitlementOf([{ claims: one, floor: 0 }, { claims: two, floor: 0 }], 'PAIDA', 'i', now);
    expect(both.lic).toBe('L1');
    expect(lib.licenceNotice('PAIDA', both)).toBeNull();
    // a renewal for another install, or one that leaves a gap, does not count
    expect(lib.entitlementOf([{ claims: one, floor: 0 }, { claims: { ...two, inst: 'j' }, floor: 0 }], 'PAIDA', 'i', now).renewDue).toBe(true);
    expect(lib.entitlementOf([{ claims: one, floor: 0 }, { claims: { ...two, nbf: EXP + DAY }, floor: 0 }], 'PAIDA', 'i', now).renewDue).toBe(true);
  });
});

describe('runLicenceNotices: the admin e-mail', () => {
  beforeEach(() => { h.audit.length = 0; h.entitlements = []; });

  it('mails every admin once per (code, licence, level), with the banner text, and records it', async () => {
    h.entitlements = [ent('grace', true)];
    const t = fakeSend();
    const r = await runLicenceNotices(0, t.fn as any);
    expect(r).toEqual({ sent: 2, skipped: 0, already: 0 });
    expect(t.sent.map((m) => m.to)).toEqual(['admin1@example.test', 'admin2@example.test']);
    expect(t.sent[0].subject).toBe('Neleus: PAIDA licence ended, grace period');
    expect(t.sent[0].text).toContain(h.entitlements[0].notice.text);
    expect(t.sent[0].text).toContain("It sends nothing to the module's publisher");
    expect(h.audit).toHaveLength(1);
    expect(h.audit[0][0]).toBe('LICENCE_NOTICE_SENT');
    expect(h.audit[0][3]).toBe('PAIDA:LIC-1:grace');
    expect(h.audit[0][4].actor).toBe('system:licence-notice-cron');
    expect(h.where).toEqual({ role: 'ADMIN', isActive: true, groupId: { not: null } }); // active administrators only
    const again = await runLicenceNotices(0, t.fn as any);
    expect(again).toEqual({ sent: 0, skipped: 0, already: 1 });
    expect(t.sent).toHaveLength(2);
  });

  it('a new level (grace -> readonly) or a new licence is a new notice', async () => {
    h.entitlements = [ent('grace', true)];
    const t = fakeSend();
    await runLicenceNotices(0, t.fn as any);
    h.entitlements = [ent('readonly', true)];
    await runLicenceNotices(0, t.fn as any);
    h.entitlements = [ent('active', true, { lic: 'LIC-2' })];
    await runLicenceNotices(0, t.fn as any);
    expect(h.audit.map((a) => a[3])).toEqual(['PAIDA:LIC-1:grace', 'PAIDA:LIC-1:readonly', 'PAIDA:LIC-2:renew']);
  });

  it('a placeholder success (SMTP half configured) is not a send', async () => {
    h.entitlements = [ent('readonly', true)];
    const r = await runLicenceNotices(0, (async () => ({ success: true, messageId: 'smtp-not-configured' })) as any);
    expect(r).toEqual({ sent: 0, skipped: 2, already: 0 });
    expect(h.audit).toHaveLength(0);
  });

  it('one module failing does not stop the others', async () => {
    h.entitlements = [ent('grace', true, { code: 'BAD', lic: 'X' }), ent('grace', true, { code: 'XMOD', lic: 'LIC-9' })];
    const flaky = (async (_to: string, subject: string) => { if (subject.includes('BAD')) throw new Error('boom'); return { success: true }; }) as any;
    const r = await runLicenceNotices(0, flaky);
    expect(r.sent).toBe(2);
    expect(h.audit.map((a) => a[3])).toEqual(['XMOD:LIC-9:grace']);
  });

  it('records nothing when no mail could be sent (SMTP not configured), so a later SMTP set-up still delivers', async () => {
    h.entitlements = [ent('readonly', true)];
    const r = await runLicenceNotices(0); // the real sendExtensionEmail is mocked to answer skipped
    expect(r).toEqual({ sent: 0, skipped: 2, already: 0 });
    expect(h.audit).toHaveLength(0);
  });

  it('says nothing for an active licence without renewDue, an ungated code, or html in a value', async () => {
    h.entitlements = [ent('active', false), { ...ent('grace', true), licenceRequired: false }];
    const t = fakeSend();
    expect(await runLicenceNotices(0, t.fn as any)).toEqual({ sent: 0, skipped: 0, already: 0 });
    h.entitlements = [ent('grace', true, { lic: '<b>x</b>' })];
    await runLicenceNotices(0, t.fn as any);
    expect(t.sent[0].html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(t.sent[0].html).not.toContain('<b>x</b>');
  });
});

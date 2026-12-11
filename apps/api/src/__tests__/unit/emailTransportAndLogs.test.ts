/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Two properties of outgoing mail. The SMTP session is encrypted before the credentials or a mail travel: TLS from
 * the start on port 465, a required STARTTLS upgrade on any other port unless the installation opts out. And the
 * console log, which may be collected and read by others, names a member by id and never by e-mail address; a
 * request for an address that belongs to no account leaves no line at all.
 * No network and no database: the SMTP transport and the database client are fakes.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const ADDRESS = 'member.address@example.test';
const UNKNOWN = 'nobody.here@example.test';

const { sendMail, createTransport, db } = vi.hoisted(() => {
  process.env.SMTP_HOST = 'smtp.invalid';
  process.env.SMTP_USER = 'u';
  process.env.SMTP_PASS = 'p';
  process.env.SMTP_FROM_EMAIL = 'from@example.test';
  process.env.PLATFORM_FRONTEND_URL = 'https://neleus.example.test';
  delete process.env.SMTP_PORT;
  delete process.env.SMTP_REQUIRE_TLS;
  const sendMail = vi.fn(async () => ({ messageId: 'm1' }));
  return {
    sendMail,
    createTransport: vi.fn(() => ({ sendMail, verify: () => undefined })),
    db: { user: null as null | Record<string, unknown> },
  };
});
vi.mock('nodemailer', () => ({ default: { createTransport } }));
vi.mock('../../lib/prisma', () => {
  const token = { id: 't1', userId: 'user-id-1', expiresAt: new Date(Date.now() + 60_000), usedAt: null };
  const prisma: Record<string, unknown> = {
    user: { findUnique: vi.fn(async () => db.user), findMany: vi.fn(async () => (db.user ? [db.user] : [])), update: vi.fn(async () => ({})) },
    passwordResetToken: { deleteMany: vi.fn(async () => ({})), create: vi.fn(async () => ({})), findUnique: vi.fn(async () => ({ ...token, user: db.user })), update: vi.fn(async () => ({})) },
    emailVerificationToken: {
      deleteMany: vi.fn(async () => ({})), create: vi.fn(async () => ({})), update: vi.fn(async () => ({})),
      findUnique: vi.fn(async () => ({ ...token, user: db.user })),
    },
    refreshToken: { deleteMany: vi.fn(async () => ({})) },
    webAuthnCredential: { updateMany: vi.fn(async () => ({})) },
  };
  prisma.$transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma));
  return { prisma, default: prisma };
});

import { smtpTransportSecurity, sendPasswordChangedEmail, describeMailFailure } from '../../services/emailService';
import { requestPasswordReset, resetPasswordWithToken, RESET_BY_MAIL_NOT_SET_UP } from '../../services/auth/passwordResetService';
import { sendEmailVerification, verifyEmailWithToken } from '../../services/auth/emailVerificationService';

describe('the SMTP session is encrypted before credentials or mail are sent', () => {
  it('REFUSAL: the default port requires the STARTTLS upgrade', () => {
    expect(smtpTransportSecurity({})).toEqual({ port: 587, secure: false, requireTLS: true });
    expect(smtpTransportSecurity({ SMTP_PORT: '25' })).toEqual({ port: 25, secure: false, requireTLS: true });
    expect(smtpTransportSecurity({ SMTP_PORT: '587', SMTP_REQUIRE_TLS: 'true' }).requireTLS).toBe(true);
  });

  it('port 465 is TLS from the first byte', () => {
    expect(smtpTransportSecurity({ SMTP_PORT: '465' })).toEqual({ port: 465, secure: true, requireTLS: false });
    expect(smtpTransportSecurity({ SMTP_PORT: '465', SMTP_REQUIRE_TLS: 'false' }).secure).toBe(true);
  });

  it('CONTROL: only an explicit SMTP_REQUIRE_TLS=false allows a plain session', () => {
    expect(smtpTransportSecurity({ SMTP_REQUIRE_TLS: 'false' })).toEqual({ port: 587, secure: false, requireTLS: false });
    expect(smtpTransportSecurity({ SMTP_REQUIRE_TLS: '0' }).requireTLS).toBe(true);
  });

  it('the transport the service sends through is built with it', () => {
    expect(createTransport).toHaveBeenCalledTimes(1);
    expect((createTransport.mock.calls[0] as unknown as [Record<string, unknown>])[0]).toMatchObject({ port: 587, secure: false, requireTLS: true });
  });
});

describe('the console log never carries an e-mail address', () => {
  const spies = (['log', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  const logged = () => spies.flatMap((s) => s.mock.calls).map((c) => c.map(String).join(' ')).join('\n');
  const member = { id: 'user-id-1', email: ADDRESS, firstName: 'Al', isActive: true, emailVerified: false };
  const host = process.env.SMTP_HOST;

  beforeEach(() => { db.user = { ...member }; sendMail.mockClear(); spies.forEach((s) => s.mockClear()); });
  afterEach(() => { process.env.SMTP_HOST = host; sendMail.mockImplementation(async () => ({ messageId: 'm1' })); });

  it('a reset request for an address with no account logs nothing', async () => {
    db.user = null;
    expect((await requestPasswordReset(UNKNOWN)).success).toBe(true);
    expect(logged()).toBe('');
  });

  it('a reset request names the member by id: sent, failed and inactive', async () => {
    await requestPasswordReset(ADDRESS);
    expect(sendMail).toHaveBeenCalledTimes(1);
    sendMail.mockImplementation(async () => { throw new Error('connection refused'); });
    await requestPasswordReset(ADDRESS);
    db.user = { ...member, isActive: false };
    await requestPasswordReset(ADDRESS);
    expect(logged()).toContain('user-id-1');
    expect(logged()).not.toContain('@');
  });

  it('a completed reset and its confirmation mail name the member by id', async () => {
    expect(await resetPasswordWithToken('a'.repeat(64), 'Str0ng!Passw0rd-for-a-test')).toEqual({ success: true });
    await new Promise((r) => setImmediate(r)); // the confirmation mail is not awaited by the service
    expect(logged()).toContain('user-id-1');
    expect(logged()).not.toContain('@');
  });

  it('a verification mail, sent or failed, and a verified address name the member by id', async () => {
    expect((await sendEmailVerification('user-id-1')).success).toBe(true);
    sendMail.mockImplementation(async () => { throw new Error('connection refused'); });
    expect((await sendEmailVerification('user-id-1')).success).toBe(false);
    expect(await verifyEmailWithToken('b'.repeat(64))).toEqual({ success: true });
    expect(logged()).toContain('user-id-1');
    expect(logged()).not.toContain('@');
  });

  it('a rejection that repeats the recipient is logged by class and code, never by its text', async () => {
    const rejection = Object.assign(new Error(`Can't send mail - all recipients were rejected: 550 5.1.1 <${ADDRESS}>: Recipient address rejected`), { code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO' });
    sendMail.mockImplementation(async () => { throw rejection; });
    await requestPasswordReset(ADDRESS);
    expect((await sendEmailVerification('user-id-1')).success).toBe(false);
    const result = await sendPasswordChangedEmail(ADDRESS);
    expect(result).toEqual({ success: false, error: 'Error, code EENVELOPE, SMTP reply 550, at RCPT TO' });
    expect(logged()).toContain('code EENVELOPE');
    expect(logged()).toContain('user-id-1');
    expect(logged()).not.toContain('@');
    expect(logged()).not.toContain('rejected');
  });

  it('the description of a failure is bounded and carries nothing but plain characters', () => {
    expect(describeMailFailure(new Error(`no route to ${ADDRESS}`))).toBe('Error');
    expect(describeMailFailure({ name: 'X'.repeat(500), code: `E<${ADDRESS}>`, responseCode: 451, command: 'DATA\r\nforged line' }).length).toBeLessThanOrEqual(120);
    expect(describeMailFailure({ code: `E<${ADDRESS}>` })).not.toContain('@');
    expect(describeMailFailure({ command: 'DATA\r\nforged line' })).not.toMatch(/[\r\n]/);
    expect(describeMailFailure('a string')).toBe('Error');
    expect(describeMailFailure(null)).toBe('Error');
  });

  it('with no mail server, a reset request says so in the same words for a known and an unknown address', async () => {
    delete process.env.SMTP_HOST;
    const known = await requestPasswordReset(ADDRESS);
    db.user = null;
    const unknown = await requestPasswordReset(UNKNOWN);
    expect(known).toEqual({ success: false, message: RESET_BY_MAIL_NOT_SET_UP });
    expect(unknown).toEqual(known);
    expect(RESET_BY_MAIL_NOT_SET_UP).toMatch(/not set up on this installation/);
    expect(RESET_BY_MAIL_NOT_SET_UP).toMatch(/npm run set-password/);
    expect(sendMail).not.toHaveBeenCalled();
    expect(logged()).toBe('');
  });

  it('a mail skipped because SMTP is not configured is logged without the recipient', async () => {
    delete process.env.SMTP_HOST;
    expect((await sendPasswordChangedEmail(ADDRESS)).skipped).toBe(true);
    expect(logged()).toMatch(/not sent/);
    expect(logged()).not.toContain('@');
  });
});

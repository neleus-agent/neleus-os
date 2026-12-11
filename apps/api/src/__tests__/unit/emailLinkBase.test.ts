/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * A reset or verify mail carries a token in its link, so the link may only point at a web address the installation
 * configured. There is no default address: the desktop app serves no web page, and a guessed local address could be
 * served by any program, which would receive the token. With none configured those mails are not sent; with one,
 * the link is built on it. No network: the SMTP transport is a fake that records what would be sent.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { sendMail } = vi.hoisted(() => {
  process.env.SMTP_HOST = 'smtp.invalid';
  process.env.SMTP_USER = 'u';
  process.env.SMTP_PASS = 'p';
  process.env.SMTP_FROM_EMAIL = 'from@example.test';
  return { sendMail: vi.fn(async () => ({ messageId: 'm1' })) };
});
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail, verify: () => undefined }) } }));
vi.mock('../../lib/prisma', () => {
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ id: 'u1', email: 'a@example.test', firstName: 'Al', emailVerified: false })) },
    emailVerificationToken: { deleteMany: vi.fn(async () => ({})), create: vi.fn(async () => ({})) },
  };
  return { prisma, default: prisma };
});

import { emailLinkBase, sendPasswordResetEmail, sendEmailVerificationEmail, sendPasswordChangedEmail } from '../../services/emailService';
import { sendEmailVerification } from '../../services/auth/emailVerificationService';

const saved = { p: process.env.PLATFORM_FRONTEND_URL, f: process.env.FRONTEND_URL };
beforeEach(() => { delete process.env.PLATFORM_FRONTEND_URL; delete process.env.FRONTEND_URL; sendMail.mockClear(); });
afterEach(() => {
  if (saved.p === undefined) delete process.env.PLATFORM_FRONTEND_URL; else process.env.PLATFORM_FRONTEND_URL = saved.p;
  if (saved.f === undefined) delete process.env.FRONTEND_URL; else process.env.FRONTEND_URL = saved.f;
});
const sent = () => (sendMail.mock.calls[0] as unknown as [{ html: string; text: string }])[0];

describe('e-mail links point only at a configured web address', () => {
  it('REFUSAL: nothing configured, no address: no reset or verify mail is sent, and no token leaves', async () => {
    expect(emailLinkBase({})).toBeNull();
    expect((await sendPasswordResetEmail('a@example.test', 'TOKEN123')).success).toBe(false);
    expect((await sendEmailVerificationEmail('a@example.test', 'TOKEN456')).success).toBe(false);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('REFUSAL: a value that is not an http(s) address is no address', () => {
    expect(emailLinkBase({ PLATFORM_FRONTEND_URL: 'javascript:alert(1)' })).toBeNull();
    expect(emailLinkBase({ PLATFORM_FRONTEND_URL: 'not a url' })).toBeNull();
  });

  it('the password-changed notice still goes out, with no link, when nothing is configured', async () => {
    expect((await sendPasswordChangedEmail('a@example.test')).success).toBe(true);
    expect(sent().html).not.toMatch(/href="[^m]/); // only the optional mailto
    expect(sent().text).not.toMatch(/https?:\/\//);
  });

  it('CONTROL: a configured address builds the links on it', async () => {
    process.env.PLATFORM_FRONTEND_URL = 'https://neleus.example.test/app/';
    expect(emailLinkBase()).toBe('https://neleus.example.test/app');
    await sendPasswordResetEmail('a@example.test', 'TOKEN123');
    expect(sent().text).toContain('https://neleus.example.test/app/reset-password?token=TOKEN123');
    expect(sent().html).not.toContain('localhost');
  });

  it('CONTROL: FRONTEND_URL is used when PLATFORM_FRONTEND_URL is unset', async () => {
    process.env.FRONTEND_URL = 'http://127.0.0.1:8080';
    await sendEmailVerificationEmail('a@example.test', 'TOKEN456');
    expect(sent().text).toContain('http://127.0.0.1:8080/verify-email?token=TOKEN456');
  });
});

describe('a first name is text in the HTML copy, never markup', () => {
  const NAME = '<a href="https://evil.example.test">Al</a> & Co';
  const ESCAPED = '&lt;a href=&quot;https://evil.example.test&quot;&gt;Al&lt;/a&gt; &amp; Co';

  it('the reset, verify and password-changed mails escape it in HTML and keep it as-is in text', async () => {
    process.env.PLATFORM_FRONTEND_URL = 'https://neleus.example.test';
    await sendPasswordResetEmail('a@example.test', 'T1', NAME);
    await sendEmailVerificationEmail('a@example.test', 'T2', NAME);
    await sendPasswordChangedEmail('a@example.test', NAME);
    expect(sendMail).toHaveBeenCalledTimes(3);
    for (const [m] of sendMail.mock.calls as unknown as Array<[{ html: string; text: string }]>) {
      expect(m.html).not.toContain('evil.example.test">');
      expect(m.html).toContain(`Hi ${ESCAPED},`);
      expect(m.text).toContain(`Hi ${NAME},`);
    }
  });
});

describe('the footer is the installation\'s, with no country and no rights claim', () => {
  it('the reset, verify and password-changed mails end the same neutral way, in HTML and text', async () => {
    process.env.PLATFORM_FRONTEND_URL = 'https://neleus.example.test';
    await sendPasswordResetEmail('a@example.test', 'T1');
    await sendEmailVerificationEmail('a@example.test', 'T2');
    await sendPasswordChangedEmail('a@example.test');
    expect(sendMail).toHaveBeenCalledTimes(3);
    for (const [m] of sendMail.mock.calls as unknown as Array<[{ html: string; text: string }]>) {
      for (const body of [m.html, m.text]) {
        expect(body).not.toMatch(/Netherlands|, EU\b/);
        expect(body).not.toMatch(/rights reserved|&copy;|©/i);
        expect(body).toContain('Sent by your Neleus installation.');
        expect(body).not.toMatch(/\ban Neleus\b/);
      }
    }
  });
});

describe('without SMTP no mail goes out, and nothing says one did', () => {
  const host = process.env.SMTP_HOST;
  afterEach(() => { process.env.SMTP_HOST = host; });

  it('REFUSAL: the sender reports skipped, not success, and the member is not told a mail was sent', async () => {
    process.env.PLATFORM_FRONTEND_URL = 'https://neleus.example.test';
    delete process.env.SMTP_HOST;
    expect(await sendPasswordChangedEmail('a@example.test')).toEqual({ success: false, skipped: true, error: 'SMTP is not configured' });
    const r = await sendEmailVerification('u1');
    expect(r.success).toBe(false);
    expect(r.message).toMatch(/No verification email was sent/);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('CONTROL: with SMTP configured the verification mail goes out and is reported sent', async () => {
    process.env.PLATFORM_FRONTEND_URL = 'https://neleus.example.test';
    expect(await sendEmailVerification('u1')).toEqual({ success: true, message: 'Verification email sent' });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});

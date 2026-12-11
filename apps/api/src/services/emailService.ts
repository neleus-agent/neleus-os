/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import nodemailer from 'nodemailer';
import { APP_NAME } from '../config/constants';

// Email configuration
// Everything an email names comes from this installation's configuration. There is no built-in sender,
// mail server, web address or support contact: an installation that has not configured mail sends none.
const FROM_EMAIL = process.env.SMTP_FROM_EMAIL || '';
const COMPANY_NAME = APP_NAME;
/**
 * The web address e-mail links point at: the installation's configured frontend (PLATFORM_FRONTEND_URL, else
 * FRONTEND_URL), or none. There is no default address. The desktop app serves no web page, so an installation that
 * configured none sends no link: a reset or verify mail, whose link carries a token, is not sent at all (a guessed
 * address could be served by any local program, which would receive the token), and the password-changed notice
 * goes out without its sign-in button.
 */
export function emailLinkBase(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.PLATFORM_FRONTEND_URL || env.FRONTEND_URL || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}
const NO_LINK_BASE = 'no web address is configured for e-mail links (PLATFORM_FRONTEND_URL)';
// A name is user-supplied text: it goes into the HTML copy escaped, so it can never become markup.
const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const SUPPORT_EMAIL = (process.env.SUPPORT_EMAIL || '').trim();
const SUPPORT_CONTACT_TEXT = SUPPORT_EMAIL || 'your administrator';
const SUPPORT_CONTACT_HTML = SUPPORT_EMAIL ? `<a href="mailto:${SUPPORT_EMAIL}" style="color: #92400e;">${SUPPORT_EMAIL}</a>` : 'your administrator';

// Port 465 speaks TLS from the first byte. On any other port the session must upgrade with STARTTLS before the
// credentials or a mail are sent: without that requirement a server (or anyone in between) that does not offer
// STARTTLS would get them in clear text. SMTP_REQUIRE_TLS=false allows a plain session, for a local relay.
export function smtpTransportSecurity(env: NodeJS.ProcessEnv = process.env): { port: number; secure: boolean; requireTLS: boolean } {
  const port = parseInt(env.SMTP_PORT || '587', 10);
  const secure = port === 465;
  return { port, secure, requireTLS: !secure && (env.SMTP_REQUIRE_TLS || '').trim().toLowerCase() !== 'false' };
}

// SMTP transporter (any provider): host, port and credentials come from the environment.
/**
 * A mail failure as it may be logged: the error's class, its code, the SMTP reply code and the SMTP command it
 * failed at. Never the error text: a mail server's rejection normally repeats the recipient address, and the
 * console log may be collected and read by others. Each part is cut to plain characters and the whole is bounded.
 */
export function describeMailFailure(err: unknown): string {
  const e = (err && typeof err === 'object' ? err : {}) as { name?: unknown; code?: unknown; responseCode?: unknown; command?: unknown };
  const plain = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[^A-Za-z0-9_ -]/g, '').slice(0, 24) : '');
  const parts = [
    plain(e.name) || 'Error',
    plain(e.code) && `code ${plain(e.code)}`,
    plain(e.responseCode) && `SMTP reply ${plain(e.responseCode)}`,
    plain(e.command) && `at ${plain(e.command)}`,
  ].filter(Boolean);
  return parts.join(', ').slice(0, 120);
}

/** Whether this installation has a mail server set up (host, sender, user and password). */
export function mailConfigured(): boolean {
  return !!(process.env.SMTP_HOST && FROM_EMAIL && process.env.SMTP_USER && process.env.SMTP_PASS);
}

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || '',
  ...smtpTransportSecurity(),
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

// Verify SMTP connection on startup (non-blocking)
if (process.env.SMTP_USER && process.env.SMTP_PASS) {
  transporter.verify((error) => {
    if (error) {
      console.error('SMTP connection failed:', describeMailFailure(error));
    } else {
      console.log('SMTP connection verified - ready to send emails');
    }
  });
} else {
  console.warn('SMTP credentials not configured - emails will not be sent');
}

interface EmailResult {
  success: boolean;
  messageId?: string;
  error?: string;
  skipped?: boolean; // true when SMTP is not configured: nothing was sent
}

/**
 * The generic sender an installed extension dispatches its mail through.
 * Exported deliberately, so an extension does not need its own SMTP path. Returns `skipped: true` — instead of pretending success — when SMTP is unconfigured,
 * so a delivery record can say SKIPPED honestly rather than SENT.
 */
export interface ExtensionEmailResult extends EmailResult {
  skipped?: boolean;
}

export async function sendExtensionEmail(
  to: string,
  subject: string,
  html: string,
  text: string,
): Promise<ExtensionEmailResult> {
  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.warn(`Email not sent (SMTP not configured): ${subject}`);
    return { success: false, skipped: true };
  }
  return sendEmail(to, subject, html, text);
}

/**
 * Send an email through the configured SMTP provider
 */
async function sendEmail(
  to: string,
  subject: string,
  html: string,
  text: string
): Promise<EmailResult> {
  // Check if SMTP is configured
  if (!mailConfigured()) {
    console.warn(`Email not sent (SMTP not configured): ${subject}`);
    return { success: false, skipped: true, error: 'SMTP is not configured' };
  }

  try {
    const info = await transporter.sendMail({
      from: `${COMPANY_NAME} <${FROM_EMAIL}>`,
      to,
      subject,
      html,
      text,
    });

    console.log(`Email sent, messageId: ${info.messageId}`);
    return { success: true, messageId: info.messageId };
  } catch (err) {
    const errorMessage = describeMailFailure(err);
    console.error('Failed to send email:', errorMessage);
    return { success: false, error: errorMessage };
  }
}

/**
 * Send a password reset email with a secure token link
 */
export async function sendPasswordResetEmail(
  email: string,
  resetToken: string,
  firstName?: string
): Promise<EmailResult> {
  const base = emailLinkBase();
  if (!base) {
    console.warn(`Password reset mail not sent: ${NO_LINK_BASE}`);
    return { success: false, error: NO_LINK_BASE };
  }
  const resetLink = `${base}/reset-password?token=${resetToken}`;
  const name = firstName || 'there';

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Reset Your Password</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #0f172a 0%, #1e3a5f 100%); padding: 30px; text-align: center; border-radius: 8px 8px 0 0;">
    <h1 style="color: #06b6d4; margin: 0; font-size: 28px;">${COMPANY_NAME}</h1>
  </div>

  <div style="background: #f8fafc; padding: 30px; border: 1px solid #e2e8f0; border-top: none; border-radius: 0 0 8px 8px;">
    <h2 style="color: #1e293b; margin-top: 0;">Reset Your Password</h2>

    <p>Hi ${escapeHtml(name)},</p>

    <p>We received a request to reset your password for your ${COMPANY_NAME} account. Click the button below to create a new password:</p>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${resetLink}" style="background: #06b6d4; color: white; padding: 14px 28px; text-decoration: none; border-radius: 6px; font-weight: 600; display: inline-block;">Reset Password</a>
    </div>

    <p style="color: #64748b; font-size: 14px;">This link will expire in <strong>15 minutes</strong> for security reasons.</p>

    <p style="color: #64748b; font-size: 14px;">If you didn't request a password reset, you can safely ignore this email. Your password will remain unchanged.</p>

    <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 25px 0;">

    <p style="color: #94a3b8; font-size: 12px; margin-bottom: 0;">
      If the button doesn't work, copy and paste this link into your browser:<br>
      <a href="${resetLink}" style="color: #06b6d4; word-break: break-all;">${resetLink}</a>
    </p>
  </div>

  <div style="text-align: center; padding: 20px; color: #94a3b8; font-size: 12px;">
    <p style="margin: 0;">Sent by your ${COMPANY_NAME} installation.</p>
  </div>
</body>
</html>
  `;

  const text = `
Hi ${name},

We received a request to reset your password for your ${COMPANY_NAME} account.

Click the link below to create a new password:
${resetLink}

This link will expire in 15 minutes for security reasons.

If you didn't request a password reset, you can safely ignore this email. Your password will remain unchanged.

---
Sent by your ${COMPANY_NAME} installation.
  `;

  return sendEmail(email, `Reset Your Password - ${COMPANY_NAME}`, html, text);
}

/**
 * Send a password changed confirmation email
 */
export async function sendPasswordChangedEmail(
  email: string,
  firstName?: string
): Promise<EmailResult> {
  const name = firstName || 'there';
  const base = emailLinkBase();
  const loginLink = base ? `${base}/login` : '';

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Password Changed</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #0f172a 0%, #1e3a5f 100%); padding: 30px; text-align: center; border-radius: 8px 8px 0 0;">
    <h1 style="color: #06b6d4; margin: 0; font-size: 28px;">${COMPANY_NAME}</h1>
  </div>

  <div style="background: #f8fafc; padding: 30px; border: 1px solid #e2e8f0; border-top: none; border-radius: 0 0 8px 8px;">
    <h2 style="color: #1e293b; margin-top: 0;">Password Changed Successfully</h2>

    <p>Hi ${escapeHtml(name)},</p>

    <p>Your ${COMPANY_NAME} account password has been successfully changed.</p>

    <p>If you made this change, no further action is needed. You can now log in with your new password.</p>

    ${loginLink ? `<div style="text-align: center; margin: 30px 0;">
      <a href="${loginLink}" style="background: #06b6d4; color: white; padding: 14px 28px; text-decoration: none; border-radius: 6px; font-weight: 600; display: inline-block;">Log In</a>
    </div>` : ''}

    <div style="background: #fef3c7; border: 1px solid #f59e0b; border-radius: 6px; padding: 15px; margin: 20px 0;">
      <p style="margin: 0; color: #92400e; font-size: 14px;">
        <strong>Didn't change your password?</strong><br>
        If you didn't make this change, please contact ${SUPPORT_CONTACT_HTML} immediately to secure your account.
      </p>
    </div>
  </div>

  <div style="text-align: center; padding: 20px; color: #94a3b8; font-size: 12px;">
    <p style="margin: 0;">Sent by your ${COMPANY_NAME} installation.</p>
  </div>
</body>
</html>
  `;

  const text = `
Hi ${name},

Your ${COMPANY_NAME} account password has been successfully changed.

If you made this change, no further action is needed. You can now log in with your new password${loginLink ? `:
${loginLink}` : '.'}

Didn't change your password?
If you didn't make this change, please contact ${SUPPORT_CONTACT_TEXT} immediately to secure your account.

---
Sent by your ${COMPANY_NAME} installation.
  `;

  return sendEmail(email, `Your Password Has Been Changed - ${COMPANY_NAME}`, html, text);
}

/**
 * Send an email verification email with a secure token link
 */
export async function sendEmailVerificationEmail(
  email: string,
  verifyToken: string,
  firstName?: string
): Promise<EmailResult> {
  const base = emailLinkBase();
  if (!base) {
    console.warn(`Verification mail not sent: ${NO_LINK_BASE}`);
    return { success: false, error: NO_LINK_BASE };
  }
  const verifyLink = `${base}/verify-email?token=${verifyToken}`;
  const name = firstName || 'there';

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Verify Your Email</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #0f172a 0%, #1e3a5f 100%); padding: 30px; text-align: center; border-radius: 8px 8px 0 0;">
    <h1 style="color: #06b6d4; margin: 0; font-size: 28px;">${COMPANY_NAME}</h1>
  </div>

  <div style="background: #f8fafc; padding: 30px; border: 1px solid #e2e8f0; border-top: none; border-radius: 0 0 8px 8px;">
    <h2 style="color: #1e293b; margin-top: 0;">Verify Your Email Address</h2>

    <p>Hi ${escapeHtml(name)},</p>

    <p>Welcome to ${COMPANY_NAME}! Please verify your email address by clicking the button below:</p>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${verifyLink}" style="background: #06b6d4; color: white; padding: 14px 28px; text-decoration: none; border-radius: 6px; font-weight: 600; display: inline-block;">Verify Email</a>
    </div>

    <p style="color: #64748b; font-size: 14px;">This link will expire in <strong>24 hours</strong>.</p>

    <p style="color: #64748b; font-size: 14px;">If you didn't create a ${COMPANY_NAME} account, you can safely ignore this email.</p>

    <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 25px 0;">

    <p style="color: #94a3b8; font-size: 12px; margin-bottom: 0;">
      If the button doesn't work, copy and paste this link into your browser:<br>
      <a href="${verifyLink}" style="color: #06b6d4; word-break: break-all;">${verifyLink}</a>
    </p>
  </div>

  <div style="text-align: center; padding: 20px; color: #94a3b8; font-size: 12px;">
    <p style="margin: 0;">Sent by your ${COMPANY_NAME} installation.</p>
  </div>
</body>
</html>
  `;

  const text = `
Hi ${name},

Welcome to ${COMPANY_NAME}! Please verify your email address by clicking the link below:

${verifyLink}

This link will expire in 24 hours.

If you didn't create a ${COMPANY_NAME} account, you can safely ignore this email.

---
Sent by your ${COMPANY_NAME} installation.
  `;

  return sendEmail(email, `Verify Your Email - ${COMPANY_NAME}`, html, text);
}

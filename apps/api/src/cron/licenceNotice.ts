/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Licence notices by e-mail to the administrators of this install.
 *
 * Once a day, for every licence-gated module whose entitlement has a notice (packages/shared/licence.cjs
 * licenceNotice: 'renew' from exp - 30 days, 'grace', 'readonly'), every active ADMIN user receives the same text the
 * in-app banner shows. Each (module code, licence id, level) is mailed once: the send is recorded as an audit row
 * LICENCE_NOTICE_SENT whose entityId is that key, and a key already recorded is skipped. Nothing is recorded when no
 * mail could be sent (SMTP not configured: sendExtensionEmail answers skipped), so configuring SMTP later still
 * delivers the current notice. A notice that reached at least one administrator counts as sent (the others see the
 * banner). The audit row names the first administrator as the row's user (the column needs a user) and marks the
 * actor as this cron in its details. An install serves one organisation, so "every ADMIN" is that
 * organisation's administrators. The mail goes through the install's own SMTP server: nothing is sent to the module's
 * publisher. One module failing never stops the others.
 */
import cron from 'node-cron';
import prisma from '../lib/prisma';
import { listEntitlements, installId } from '../services/licenceService';
import { sendExtensionEmail } from '../services/emailService';
import { createSystemAuditLog } from '../services/auditService';

const ACTION = 'LICENCE_NOTICE_SENT';
const SUBJECT = { renew: 'renewal due', grace: 'licence ended, grace period', readonly: 'licence ended, module read-only' } as const;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

export interface NoticeRun { sent: number; skipped: number; already: number }

/** One pass: mail every notice not yet mailed. `send` is the transport (tests pass a fake; nothing real is sent). */
export async function runLicenceNotices(wallMs = Date.now(), send: typeof sendExtensionEmail = sendExtensionEmail): Promise<NoticeRun> {
  const run: NoticeRun = { sent: 0, skipped: 0, already: 0 };
  const due = (await listEntitlements(wallMs)).filter((e) => e.licenceRequired && e.notice);
  if (!due.length) return run;
  const admins = await prisma.user.findMany({ where: { role: 'ADMIN', isActive: true, groupId: { not: null } }, select: { id: true, email: true, groupId: true }, orderBy: { createdAt: 'asc' } });
  if (!admins.length) return run;
  const inst = await installId();
  for (const e of due) {
    try { await noticeOne(e, admins, inst, send, run); } catch (err) { console.error(`[Cron] Licence notice for ${e.code} failed: ${(err as Error).message}`); }
  }
  return run;
}

async function noticeOne(e: Awaited<ReturnType<typeof listEntitlements>>[number], admins: { id: string; email: string; groupId: string | null }[], inst: string, send: typeof sendExtensionEmail, run: NoticeRun): Promise<void> {
  {
    const n = e.notice!;
    const key = `${e.code}:${e.lic}:${n.level}`;
    if (await prisma.auditLog.findFirst({ where: { action: ACTION, entityId: key }, select: { id: true } })) { run.already++; return; }
    const subject = `Neleus: ${e.code} ${SUBJECT[n.level]}`;
    const text = `${n.text}\n\nInstall ID: ${inst}\nLicence: ${e.lic}\n\nThis message was sent by your own Neleus installation to its administrators. It sends nothing to the module's publisher.`;
    const html = `<p>${esc(n.text)}</p><p>Install ID: ${esc(inst)}<br>Licence: ${esc(String(e.lic))}</p><p>This message was sent by your own Neleus installation to its administrators. It sends nothing to the module's publisher.</p>`;
    const to: string[] = [];
    for (const a of admins) {
      const r = await send(a.email, subject, html, text);
      // A result that is not a success, or that carries messageId 'smtp-not-configured', means nothing went out, so
      // it is not a send (a later complete SMTP set-up still delivers).
      if (r.success && (r as { messageId?: string }).messageId !== 'smtp-not-configured') to.push(a.email); else run.skipped++;
    }
    if (!to.length) return;
    run.sent += to.length;
    const actor = admins[0];
    await createSystemAuditLog(ACTION, { userId: actor.id, groupId: actor.groupId ?? undefined }, 'Module', key, { actor: 'system:licence-notice-cron', code: e.code, lic: e.lic, level: n.level, recipients: to.length, of: admins.length });
  }
}

/** Daily at 07:15, after the clock has moved past midnight UTC in Europe. */
export function startLicenceNoticeCron(): void {
  cron.schedule('15 7 * * *', async () => {
    try {
      const r = await runLicenceNotices();
      if (r.sent || r.skipped) console.log(`[Cron] Licence notices: ${r.sent} sent, ${r.skipped} not sent (SMTP), ${r.already} already sent`);
    } catch (err) {
      console.error('[Cron] Licence notices failed:', (err as Error).message);
    }
  });
  console.log('[Cron] Licence notices scheduled (daily at 07:15)');
}

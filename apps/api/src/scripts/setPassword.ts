/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Set a new password for an account on this installation, from a terminal on the machine that runs it.
 *
 *   npm run set-password
 *
 * The way back in when a password is forgotten: the desktop app sends no reset e-mail unless a web address is
 * configured. Asks for the account e-mail, then the new password twice, at a masked prompt: the password is
 * never a command-line argument, never shown and never stored anywhere but as its hash in the users table.
 * As a password reset does, the account is signed out everywhere and its passkeys are retired, and the change is
 * recorded in the system audit chain. Run it in a real terminal window, which the masked prompt needs.
 */
import { Writable } from 'node:stream';
import readline from 'node:readline';
import { systemPrisma } from '../lib/systemPrisma';
import { userWhereForEmail } from '../utils/email';
import { hashPassword, validatePasswordStrength } from '../utils/password';
import { createSystemAuditLog } from '../services/auditService';

type AccountWhere = { email: string } | { id: string };
type Users = Parameters<typeof userWhereForEmail>[0] & {
  findUnique(args: { where: AccountWhere; select: { id: true; groupId?: true } }): Promise<{ id: string; groupId?: string | null } | null>;
};
/** What the password change writes, in one transaction. */
type Tx = {
  user: { update(args: { where: { id: string }; data: { passwordHash: string } }): Promise<unknown> };
  refreshToken: { deleteMany(args: { where: { userId: string } }): Promise<unknown> };
  webAuthnCredential: { updateMany(args: { where: { userId: string; revokedAt: null }; data: { revokedAt: Date } }): Promise<unknown> };
};
export type Db = { user: Users; $transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> };
/** The system audit chain's writer (createSystemAuditLog), injectable so a test needs no database. */
export type AuditWrite = (action: string, context: { userId: string; groupId?: string }, entityType: string,
  entityId: string, details: Record<string, unknown>, tx: Tx) => Promise<unknown>;
const systemAudit: AuditWrite = (action, context, entityType, entityId, details, tx) =>
  createSystemAuditLog(action, context, entityType, entityId, details, tx as unknown as Parameters<typeof createSystemAuditLog>[5]);

/** The account an e-mail names, in any case, or null when there is none (or more than one). */
export async function findAccount(users: Users, email: string): Promise<AccountWhere | null> {
  const where = await userWhereForEmail(users, email);
  if ('id' in where) return where;
  if (!where.email) return null;
  return (await users.findUnique({ where, select: { id: true } })) ? where : null;
}

/**
 * Checks the new password with the app's own rules and writes its hash. As a password reset does, in the same
 * transaction: every refresh token of the account is deleted (it is signed out everywhere) and every passkey is
 * retired; and the change is a row in the system audit chain. Returns the problems; empty = written.
 */
export async function setPassword(db: Db, where: AccountWhere, password: string, audit: AuditWrite = systemAudit): Promise<string[]> {
  const { errors } = validatePasswordStrength(password);
  if (errors.length) return errors;
  const account = await db.user.findUnique({ where, select: { id: true, groupId: true } });
  if (!account) return ['the account is no longer there'];
  const passwordHash = await hashPassword(password);
  await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: account.id }, data: { passwordHash } });
    await tx.refreshToken.deleteMany({ where: { userId: account.id } });
    await tx.webAuthnCredential.updateMany({ where: { userId: account.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit('PASSWORD_SET_LOCAL', { userId: account.id, groupId: account.groupId ?? undefined }, 'User', account.id,
      { via: 'npm run set-password', sessionsRevoked: true, passkeysRetired: true }, tx);
  });
  return [];
}

async function main(): Promise<void> {
  // One readline interface for the whole session; `muted` keeps a password off the screen while it is typed.
  let muted = false;
  const out = new Writable({ write(chunk, _enc, cb) { if (!muted) process.stdout.write(chunk); cb(); } });
  const rl = readline.createInterface({ input: process.stdin, output: out, terminal: process.stdin.isTTY === true });
  const prompt = (query: string, hide = false) => new Promise<string>((resolve) => {
    process.stdout.write(query);
    muted = hide;
    rl.question('', (value) => {
      muted = false;
      if (hide) process.stdout.write('\n');
      resolve(hide ? value : value.trim());
    });
  });

  // A separate maintenance process with no request context: the system client, SCRAM-only like every pool.
  const prisma = systemPrisma();
  try {
    const email = await prompt('Account e-mail: ');
    const where = await findAccount(prisma.user, email);
    if (!where) {
      console.error(`\nNo account found for "${email}". Nothing changed.`);
      process.exitCode = 1;
      return;
    }
    const first = await prompt('New password: ', true);
    const second = await prompt('Type the new password again: ', true);
    if (first !== second) {
      console.error('\nThe two passwords do not match. Nothing changed.');
      process.exitCode = 1;
      return;
    }
    const problems = await setPassword(prisma as unknown as Db, where, first);
    if (problems.length) {
      console.error('\nThat password is too weak. Nothing changed:\n - ' + problems.join('\n - '));
      process.exitCode = 1;
      return;
    }
    console.log(`\nPassword updated for ${email}. It is signed out everywhere and its passkeys are retired. Sign in to Neleus with the new password now.`);
  } finally {
    rl.close();
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((e) => { console.error('\nFailed:', e instanceof Error ? e.message : e); process.exitCode = 1; });
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * `npm run set-password`, the local way back in: it finds the account whatever case the e-mail is typed in,
 * refuses a password the app's own rules refuse, and writes a hash the sign-in check accepts; as a password reset
 * does, it signs the account out everywhere, retires its passkeys and records the change in the system audit chain,
 * all in one transaction. No database: prisma is an in-memory User table whose unique email is case-sensitive, as
 * the real column is, with refresh tokens and passkeys beside it.
 */
import { describe, it, expect, vi } from 'vitest';
import { findAccount, setPassword, type AuditWrite, type Db } from '../../scripts/setPassword';
import { comparePassword } from '../../utils/password';

type Row = { id: string; email: string; passwordHash: string; groupId: string };

function database(rows: Row[]) {
  const byWhere = (w: { email?: string; id?: string }) => rows.find((r) => (w.id ? r.id === w.id : r.email === w.email));
  const refreshTokens = [{ userId: 'u1' }, { userId: 'u1' }, { userId: 'u2' }];
  const passkeys: { userId: string; revokedAt: Date | null }[] = [{ userId: 'u1', revokedAt: null }, { userId: 'u2', revokedAt: null }];
  const user = {
    rows,
    findUnique: vi.fn(async ({ where, select }: { where: { email?: string; id?: string }; select: { id: true; groupId?: true } }) => {
      const r = byWhere(where);
      return r ? { id: r.id, ...(select.groupId ? { groupId: r.groupId } : {}) } : null;
    }),
    findMany: vi.fn(async ({ where, take }: { where: { email: { equals: string } }; take: number }) =>
      rows.filter((r) => r.email.toLowerCase() === where.email.equals.toLowerCase()).slice(0, take).map((r) => ({ id: r.id }))),
    update: vi.fn(async ({ where, data }: { where: { id: string }; data: { passwordHash: string } }) => {
      const r = byWhere(where);
      if (!r) throw new Error('record not found');
      r.passwordHash = data.passwordHash;
      return r;
    }),
  };
  const tx = {
    user,
    refreshToken: { deleteMany: vi.fn(async ({ where }: { where: { userId: string } }) => {
      const before = refreshTokens.length;
      for (let i = refreshTokens.length - 1; i >= 0; i--) if (refreshTokens[i].userId === where.userId) refreshTokens.splice(i, 1);
      return { count: before - refreshTokens.length };
    }) },
    webAuthnCredential: { updateMany: vi.fn(async ({ where, data }: { where: { userId: string; revokedAt: null }; data: { revokedAt: Date } }) => {
      for (const p of passkeys) if (p.userId === where.userId && p.revokedAt === null) p.revokedAt = data.revokedAt;
    }) },
  };
  const $transaction = vi.fn(async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx));
  return { user, refreshTokens, passkeys, tx, $transaction, db: { user, $transaction } as unknown as Db };
}

const STRONG = 'Correct-Horse-9!';

describe('set-password', () => {
  it('finds an account stored with capitals from the address typed in another case', async () => {
    const db = database([{ id: 'u1', email: 'Ada.Lovelace@Company.com', passwordHash: 'old', groupId: 'g1' }]);
    expect(await findAccount(db.user, '  ada.LOVELACE@company.COM ')).toEqual({ id: 'u1' });
  });

  it('finds an account stored in the normal form by its address', async () => {
    const db = database([{ id: 'u1', email: 'ada@company.com', passwordHash: 'old', groupId: 'g1' }]);
    expect(await findAccount(db.user, 'Ada@Company.com')).toEqual({ email: 'ada@company.com' });
  });

  it('finds no account for an unknown or empty address', async () => {
    const db = database([{ id: 'u1', email: 'ada@company.com', passwordHash: 'old', groupId: 'g1' }]);
    expect(await findAccount(db.user, 'grace@company.com')).toBeNull();
    expect(await findAccount(db.user, '   ')).toBeNull();
  });

  it('refuses a weak password and writes nothing', async () => {
    const db = database([{ id: 'u1', email: 'ada@company.com', passwordHash: 'old', groupId: 'g1' }]);
    const audit = vi.fn<AuditWrite>(async () => undefined);
    const problems = await setPassword(db.db, { email: 'ada@company.com' }, 'password', audit);
    expect(problems.length).toBeGreaterThan(0);
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    expect(db.user.rows[0].passwordHash).toBe('old');
    expect(db.refreshTokens).toHaveLength(3);
  });

  it('writes a hash of the new password, never the password itself, that sign-in accepts', async () => {
    const db = database([{ id: 'u1', email: 'Ada@Company.com', passwordHash: 'old', groupId: 'g1' }]);
    const where = await findAccount(db.user, 'ada@company.com');
    expect(where).not.toBeNull();
    expect(await setPassword(db.db, where!, STRONG, vi.fn<AuditWrite>(async () => undefined))).toEqual([]);
    const stored = db.user.rows[0].passwordHash;
    expect(stored).not.toBe(STRONG);
    expect(stored).toMatch(/^\$2[aby]\$/);
    expect(await comparePassword(STRONG, stored)).toBe(true);
  });

  it('signs the account out everywhere, retires its passkeys and records the change, in one transaction', async () => {
    const db = database([{ id: 'u1', email: 'ada@company.com', passwordHash: 'old', groupId: 'g1' }, { id: 'u2', email: 'bob@company.com', passwordHash: 'old', groupId: 'g1' }]);
    const audit = vi.fn<AuditWrite>(async () => undefined);
    expect(await setPassword(db.db, { email: 'ada@company.com' }, STRONG, audit)).toEqual([]);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.refreshTokens).toEqual([{ userId: 'u2' }]);
    expect(db.passkeys.find((p) => p.userId === 'u1')?.revokedAt).toBeInstanceOf(Date);
    expect(db.passkeys.find((p) => p.userId === 'u2')?.revokedAt).toBeNull();
    expect(audit).toHaveBeenCalledTimes(1);
    const [action, context, entityType, entityId, , tx] = audit.mock.calls[0];
    expect(action).toBe('PASSWORD_SET_LOCAL');
    expect(context).toEqual({ userId: 'u1', groupId: 'g1' });
    expect([entityType, entityId]).toEqual(['User', 'u1']);
    expect(tx).toBe(db.tx);
  });
});

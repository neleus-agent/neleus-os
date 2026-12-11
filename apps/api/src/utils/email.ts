/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * A user's e-mail is stored and looked up in one form: trimmed and lower-cased. Every write of User.email and
 * every lookup by it goes through normaliseEmail, so an address typed as "Ada.Lovelace@Company.com" signs in
 * as itself in any case.
 *
 * The column is a plain case-sensitive unique string, and rows written before every write normalised may still
 * hold capitals. userWhereForEmail finds such a row case-insensitively, but only when exactly one row matches,
 * so an ambiguous address never resolves to an account it might not be.
 */

/** The one stored form of a user e-mail: trimmed, lower case. */
export function normaliseEmail(email: unknown): string {
  return String(email ?? '').trim().toLowerCase();
}

type UserLookup = {
  findUnique(args: { where: { email: string }; select: { id: true } }): Promise<{ id: string } | null>;
  findMany(args: { where: { email: { equals: string; mode: 'insensitive' } }; select: { id: true }; take: number }): Promise<{ id: string }[]>;
};

/** The unique `where` for the account an e-mail names: the normalised address, or the id of the one row that
 *  matches it case-insensitively. When nothing (or more than one row) matches, the normalised address, which
 *  finds nothing (or the exact row). */
export async function userWhereForEmail(users: UserLookup, email: unknown): Promise<{ email: string } | { id: string }> {
  const norm = normaliseEmail(email);
  if (!norm) return { email: norm };
  if (await users.findUnique({ where: { email: norm }, select: { id: true } })) return { email: norm };
  const loose = await users.findMany({ where: { email: { equals: norm, mode: 'insensitive' } }, select: { id: true }, take: 2 });
  return loose.length === 1 ? { id: loose[0].id } : { email: norm };
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * NULL-safe `{ not: value }` — the class, closed at one choke point.
 *
 * In SQL, `col <> 'X'` evaluates to NULL (not TRUE) when the column is NULL, and a WHERE clause
 * keeps only rows where the predicate is TRUE — so a bare Prisma `{ not: 'X' }` on a nullable
 * column silently drops every row where the value was never recorded. Nothing errors, nothing
 * logs; the empty result reads as "there is nobody", not "the filter is broken". The same shape
 * applies to GET /api/users, the floating-users list, My Team, the org-chart people overlay, and
 * the generic `neq` column filter.
 *
 * NULL ("never recorded") is not equal to the excluded value, so it must PASS the filter.
 * Use this for every not-equals filter on a nullable column; the OR arm is a no-op on columns
 * that cannot be NULL, so uniform use is safe.
 */
export function nullSafeNot(column: string, value: string): { OR: Record<string, unknown>[] } {
  return { OR: [{ [column]: null }, { [column]: { not: value } }] };
}

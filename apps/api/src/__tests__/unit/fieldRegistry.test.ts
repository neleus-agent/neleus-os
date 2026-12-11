/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * the node UPDATE field surface lives in one registry (fieldRegistry.ts), because hand-copied lists
 * drift silently and differently. This test is the REACHABILITY
 * guard: it fails the build if the one literal that must stay hand-written for
 * Prisma's type inference (NODE_UPDATE_SELECT) diverges from the derived arrays, or if a body-writable
 * field is ever left un-audited — the exact silent failure a drifting list produces. We assert the
 * INVARIANT, not just that today's lists happen to match.
 */
import { describe, it, expect } from 'vitest';
import {
  NODE_PLAIN_WRITABLE_FIELDS,
  NODE_GUARDED_WRITABLE_FIELDS,
  NODE_AUDIT_ONLY_FIELDS,
  NODE_AUDITED_FIELDS,
  NODE_BODY_WRITABLE_FIELDS,
  NODE_BULK_WRITABLE_FIELDS,
  NODE_HUMAN_ONLY_WRITABLE_FIELDS,
  NODE_UPDATE_CONTEXT_FIELDS,
  NODE_UPDATE_SELECT,
} from '../../services/node/fieldRegistry';

const sorted = (a: readonly string[]) => [...a].sort();
const hasDupes = (a: readonly string[]) => new Set(a).size !== a.length;

describe('node field registry — single source of truth', () => {
  it('the Prisma comparison-select keys are EXACTLY the audited fields plus the context fields', () => {
    // The one invariant that stops the drift: a field tracked but not selected
    // logs a false `null -> value`; a field selected+audited but dropped from the arrays is dead weight.
    const selectKeys = sorted(Object.keys(NODE_UPDATE_SELECT));
    const expected = sorted([...NODE_AUDITED_FIELDS, ...NODE_UPDATE_CONTEXT_FIELDS]);
    expect(selectKeys).toEqual(expected);
  });

  it('every body-writable field is audited — no silent unaudited write', () => {
    for (const field of NODE_BODY_WRITABLE_FIELDS) {
      expect(NODE_AUDITED_FIELDS).toContain(field);
    }
  });

  it('every audited field is also selected for its old value (no false null → newValue)', () => {
    const selectKeys = new Set(Object.keys(NODE_UPDATE_SELECT));
    for (const field of NODE_AUDITED_FIELDS) {
      expect(selectKeys.has(field)).toBe(true);
    }
  });

  it('the three writable/audit tiers are disjoint and duplicate-free', () => {
    expect(hasDupes(NODE_PLAIN_WRITABLE_FIELDS)).toBe(false);
    expect(hasDupes(NODE_GUARDED_WRITABLE_FIELDS)).toBe(false);
    expect(hasDupes(NODE_AUDIT_ONLY_FIELDS)).toBe(false);
    expect(hasDupes(NODE_AUDITED_FIELDS)).toBe(false);
    // No field is both plain-copied and guarded, nor both writable and audit-only.
    const plain = new Set(NODE_PLAIN_WRITABLE_FIELDS);
    for (const g of NODE_GUARDED_WRITABLE_FIELDS) expect(plain.has(g as any)).toBe(false);
    const writable = new Set(NODE_BODY_WRITABLE_FIELDS);
    for (const a of NODE_AUDIT_ONLY_FIELDS) expect(writable.has(a)).toBe(false);
  });

  it('audited = plain ∪ guarded ∪ audit-only (nothing tracked outside a declared tier)', () => {
    expect(sorted(NODE_AUDITED_FIELDS)).toEqual(
      sorted([
        ...NODE_PLAIN_WRITABLE_FIELDS,
        ...NODE_GUARDED_WRITABLE_FIELDS,
        ...NODE_AUDIT_ONLY_FIELDS,
      ])
    );
  });

  it('context fields are read-only: none overlaps the audited set', () => {
    const audited = new Set(NODE_AUDITED_FIELDS);
    for (const c of NODE_UPDATE_CONTEXT_FIELDS) expect(audited.has(c)).toBe(false);
  });

  it('the human-only subset is ⊆ guarded (never plain-copied, never bulk-writable)', () => {
    // A human-only field copied by the plain loop would be written with NO guard at all, and one in
    // the bulk subset would be reclassifiable twenty nodes at a time from a machine lane. Both are
    // the failure this list exists to make impossible, so both are asserted rather than remembered.
    const guarded = new Set<string>(NODE_GUARDED_WRITABLE_FIELDS);
    const plain = new Set<string>(NODE_PLAIN_WRITABLE_FIELDS);
    const bulk = new Set<string>(NODE_BULK_WRITABLE_FIELDS);
    expect(hasDupes(NODE_HUMAN_ONLY_WRITABLE_FIELDS)).toBe(false);
    for (const field of NODE_HUMAN_ONLY_WRITABLE_FIELDS) {
      expect(guarded.has(field)).toBe(true);
      expect(plain.has(field)).toBe(false);
      expect(bulk.has(field)).toBe(false);
    }
    // The trio named is actually there — a registry that silently lost one would keep
    // every invariant above and still leave that field unguarded.
    for (const field of ['recordClass', 'informationClassification', 'piiPresence', 'lawfulBasis']) {
      expect(NODE_HUMAN_ONLY_WRITABLE_FIELDS as readonly string[]).toContain(field);
    }
  });

  it('the bulk-writable subset is ⊆ body-writable AND ⊆ audited (no ungoverned/unaudited bulk write)', () => {
    // Bulk may only write fields the single-node path also permits (no drift), and every bulk-writable
    // field must be audited so the shared logNodeChanges emits a proper per-field row for it.
    const bodyWritable = new Set(NODE_BODY_WRITABLE_FIELDS);
    const audited = new Set(NODE_AUDITED_FIELDS);
    expect(hasDupes(NODE_BULK_WRITABLE_FIELDS)).toBe(false);
    for (const field of NODE_BULK_WRITABLE_FIELDS) {
      expect(bodyWritable.has(field)).toBe(true);
      expect(audited.has(field)).toBe(true);
    }
  });
});

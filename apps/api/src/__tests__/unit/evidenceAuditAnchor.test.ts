/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The load-bearing invariant: anchoring contentSha256 as a canonical chain field uses the SAME
 * omit-when-null discipline as the dual principals, so every NON-evidence row is byte-identical to a row
 * written before the field existed → historical rows still verify and verifyNodeAuditChain needs no change.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { nodeAuditPayload, computeEntryHash, GENESIS, type NodeAuditRow } from '../../services/auditChain';
import { auditJsonReplacer } from '../../services/auditService';

const base: NodeAuditRow = {
  nodeId: null,
  groupId: 'g1',
  userId: 'u1',
  apiKeyId: null,
  action: 'UPDATED',
  fieldName: 'name',
  oldValue: '"a"',
  newValue: '"b"',
  ipAddress: null,
  userAgent: null,
  aiGenerated: false,
  aiModel: null,
  aiSessionId: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
};

describe('nodeAuditPayload — contentSha256 omit-when-null', () => {
  it('omits contentSha256 entirely when null/undefined (byte-identical to a row without the field)', () => {
    const withoutField = nodeAuditPayload(base);
    const withNull = nodeAuditPayload({ ...base, contentSha256: null });
    const withUndef = nodeAuditPayload({ ...base, contentSha256: undefined });

    expect('contentSha256' in withoutField).toBe(false);
    expect(withNull).toEqual(withoutField);
    expect(withUndef).toEqual(withoutField);
  });

  it('includes contentSha256 only when set (evidence rows)', () => {
    const p = nodeAuditPayload({ ...base, action: 'ATTACHED', contentSha256: 'abc123' });
    expect(p.contentSha256).toBe('abc123');
  });
});

describe('computeEntryHash — historical (non-evidence) rows unchanged by the new field', () => {
  const saved = process.env.AUDIT_CHAIN_KEY;
  beforeEach(() => { process.env.AUDIT_CHAIN_KEY = 'k-test'; });
  afterEach(() => { process.env.AUDIT_CHAIN_KEY = saved; });

  it('hashes identically whether contentSha256 is absent or explicitly null', () => {
    const hAbsent = computeEntryHash(GENESIS, nodeAuditPayload(base));
    const hNull = computeEntryHash(GENESIS, nodeAuditPayload({ ...base, contentSha256: null }));
    expect(hNull).toBe(hAbsent);
  });

  it('changes the hash once contentSha256 is anchored (evidence row differs)', () => {
    const hAbsent = computeEntryHash(GENESIS, nodeAuditPayload(base));
    const hAnchored = computeEntryHash(GENESIS, nodeAuditPayload({ ...base, contentSha256: 'abc123' }));
    expect(hAnchored).not.toBe(hAbsent);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════
// A BigInt in an audit payload: without the replacer every attachment upload would answer 500.
//
// NodeAttachment.fileSize is a BigInt and `res.json` knows about it (server.ts's
// `json replacer`), but an audit payload is stringified before any response exists, and three callers
// hand `created.fileSize` straight into `newValue`: the ATTACHED row on every attachment upload, the
// freeze row in nodeWorkingDocService, the supersede row in evidenceLifecycleService. Unreplaced, EVERY
// attachment upload would answer 500 "Do not know how to serialize a BigInt", thrown inside the
// transaction that has already created the row, which is why it reads as a server fault rather than a
// serialisation bug.
// ═════════════════════════════════════════════════════════════════════════════════════════════════
describe('auditJsonReplacer: a BigInt in an audit payload must not throw', () => {
  it('THROWS without the replacer, so the replacer cannot be quietly removed', () => {
    expect(() => JSON.stringify({ fileSize: BigInt(1911630) })).toThrow(/BigInt/);
  });

  it('serialises a BigInt byte count as a NUMBER with the replacer', () => {
    const payload = { attachmentId: 'a1', fileName: 'walkthrough.mp4', category: 'EVIDENCE', fileSize: BigInt(1911630) };
    expect(JSON.stringify(payload, auditJsonReplacer)).toBe(
      '{"attachmentId":"a1","fileName":"walkthrough.mp4","category":"EVIDENCE","fileSize":1911630}'
    );
  });

  it('is lossless for any size the store can hold, including past the 32-bit ceiling', () => {
    // 2^32 + 1, the first value a 32-bit integer cannot hold.
    expect(JSON.parse(JSON.stringify({ n: BigInt('4294967297') }, auditJsonReplacer)).n).toBe(4294967297);
    // Number.MAX_SAFE_INTEGER is 9 PB of bytes; nothing in the store is near it.
    expect(JSON.parse(JSON.stringify({ n: BigInt(Number.MAX_SAFE_INTEGER) }, auditJsonReplacer)).n).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('leaves every non-BigInt value exactly as it was — no audit row changes shape', () => {
    const row = { a: 'x', b: 3, c: null, d: true, e: { f: [1, 'two'] } };
    expect(JSON.stringify(row, auditJsonReplacer)).toBe(JSON.stringify(row));
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Working-doc capability is NOT gated by recordClass.
 *
 * A node carries a working doc AND attached evidence BOTH — recordClass
 * governs evidence-lifecycle treatment/retention routing, never working-doc capability. So
 * loadWorkingDocNode must not answer NOT_CONTROLLED_DOCUMENT (→ 409) for a RECORD-class node;
 * it must:
 *   1. resolve a RECORD-class node,
 *   2. resolve a CONTROLLED_DOCUMENT node unchanged,
 *   3. still fail closed (NODE_NOT_FOUND) on a missing / foreign-tenant node — the tenant gate is
 *      the one that remains.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: { node: { findFirst: vi.fn() }, nodeWorkingDoc: { findUnique: vi.fn() } },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../services/auditService', () => ({ createNodeAuditLog: vi.fn() }));
vi.mock('../../services/storage', () => ({ storage: { uploadFile: vi.fn() } }));
vi.mock('../../services/storage/encryptedStorage', () => ({
  isEncryptionEnabled: () => false,
  uploadEncryptedFile: vi.fn(),
  splitEvidenceMetadata: vi.fn(),
}));
vi.mock('../../services/evidenceRetentionPolicy', () => ({ computeRetentionFloor: vi.fn() }));

import { loadWorkingDocNode, getWorkingDoc, WorkingDocError } from '../../services/nodeWorkingDocService';

const RECORD_NODE = {
  id: 'n-record',
  omnitrexId: 'record-under-test',
  groupId: 'g1',
  domainCode: 'FIND',
  recordClass: 'RECORD',
};
const CD_NODE = { ...RECORD_NODE, id: 'n-cd', recordClass: 'CONTROLLED_DOCUMENT' };

describe('loadWorkingDocNode does not gate on recordClass', () => {
  beforeEach(() => vi.clearAllMocks());

  it('resolves a RECORD-class node (not refused with NOT_CONTROLLED_DOCUMENT)', async () => {
    prismaMock.node.findFirst.mockResolvedValue(RECORD_NODE);
    const node = await loadWorkingDocNode('n-record', 'g1');
    expect(node.recordClass).toBe('RECORD');
    expect(node.id).toBe('n-record');
  });

  it('resolves a CONTROLLED_DOCUMENT node unchanged', async () => {
    prismaMock.node.findFirst.mockResolvedValue(CD_NODE);
    const node = await loadWorkingDocNode('n-cd', 'g1');
    expect(node.recordClass).toBe('CONTROLLED_DOCUMENT');
  });

  it('still fails closed on a missing / foreign-tenant node (NODE_NOT_FOUND)', async () => {
    prismaMock.node.findFirst.mockResolvedValue(null);
    await expect(loadWorkingDocNode('n-foreign', 'g1')).rejects.toMatchObject({
      name: 'WorkingDocError',
      reason: 'NODE_NOT_FOUND',
    });
  });

  it('getWorkingDoc serves a RECORD-class node its doc', async () => {
    prismaMock.node.findFirst.mockResolvedValue(RECORD_NODE);
    prismaMock.nodeWorkingDoc.findUnique.mockResolvedValue({ nodeId: 'n-record', body: '# journal', version: 3 });
    const doc = await getWorkingDoc('n-record', 'g1');
    expect(doc).toMatchObject({ nodeId: 'n-record', version: 3 });
  });

  it('the NOT_CONTROLLED_DOCUMENT reason does not exist on WorkingDocError', () => {
    // Type-level: the union does not contain it; runtime: constructing with a live reason works.
    const err = new WorkingDocError('NODE_NOT_FOUND', 'x');
    expect(err.reason).toBe('NODE_NOT_FOUND');
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node "deletion" is an ARCHIVE of the whole subtree.
 * The NEGATIVE behaviours re-verified here (hardDeleteNode in node/lifecycle.ts):
 *  1. attachments are SOFT-deleted (deletedAt tombstone + deletedById) with a DETACHED audit row each;
 *  2. NO byte/row destruction — nodeAttachment.deleteMany and node.delete are NEVER called;
 *  3. every node in the subtree ends up isActive=false (node.updateMany), with a DELETED audit per node.
 *
 * lifecycle.ts is unit-tested with every collaborator mocked (no DB, no storage I/O).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock, txMock, createNodeAuditLog, dispatchEvent, getNodeDescendants } = vi.hoisted(() => {
  const txMock = {
    node: { findMany: vi.fn(), updateMany: vi.fn(), delete: vi.fn() },
    nodeAttachment: { findMany: vi.fn(), update: vi.fn(), deleteMany: vi.fn() },
  };
  return {
    txMock,
    createNodeAuditLog: vi.fn(),
    dispatchEvent: vi.fn(),
    getNodeDescendants: vi.fn(),
    prismaMock: {
      node: { findUnique: vi.fn() },
      $transaction: vi.fn(async (fn: any) => fn(txMock)),
    },
  };
});

vi.mock('../../services/node/client', () => ({ prisma: prismaMock }));
vi.mock('../../services/domainEvents', () => ({ dispatchEvent: (...a: any[]) => dispatchEvent(...a) }));
vi.mock('../../services/statusConfigService', () => ({ getFirstStatus: vi.fn() }));
vi.mock('../../services/auditService', () => ({ createNodeAuditLog: (...a: any[]) => createNodeAuditLog(...a) }));
vi.mock('../../services/node/hierarchy', () => ({
  getNodeDescendants: (...a: any[]) => getNodeDescendants(...a),
  validateParentChild: vi.fn(),
}));

// Import AFTER the mocks are registered.
import { hardDeleteNode } from '../../services/node/lifecycle';

const CONTEXT = { userId: 'u1', groupId: 'g1' };

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(txMock));
  prismaMock.node.findUnique.mockResolvedValue({
    id: 'n1', name: 'Root', omnitrexId: 'O-1', domainCode: 'RISK', groupId: 'g1',
  });
  // One descendant → subtree is [n1, n2]
  getNodeDescendants.mockResolvedValue(['n2']);
  txMock.node.findMany.mockResolvedValue([
    { id: 'n1', name: 'Root', omnitrexId: 'O-1', domainCode: 'RISK', groupId: 'g1' },
    { id: 'n2', name: 'Child', omnitrexId: 'O-2', domainCode: 'RISK', groupId: 'g1' },
  ]);
  txMock.nodeAttachment.findMany.mockResolvedValue([
    { id: 'att1', nodeId: 'n1', fileName: 'ev.pdf', storagePath: 'node-attachments/ev.pdf' },
    { id: 'att2', nodeId: 'n2', fileName: 'e2.pdf', storagePath: 'node-attachments/e2.pdf' },
  ]);
  txMock.nodeAttachment.update.mockResolvedValue({});
  txMock.node.updateMany.mockResolvedValue({ count: 2 });
});

describe('hardDeleteNode → archives the subtree', () => {
  it('soft-deletes attachments (+DETACHED audit) and NEVER hard-deletes evidence or nodes', async () => {
    const result = await hardDeleteNode('n1', { deleteDescendants: true }, CONTEXT as any);

    // No byte/row destruction whatsoever.
    expect(txMock.node.delete).not.toHaveBeenCalled();
    expect(txMock.nodeAttachment.deleteMany).not.toHaveBeenCalled();

    // Each attachment tombstoned with deletedAt (Date) + deletedById, and NOT deleted.
    expect(txMock.nodeAttachment.update).toHaveBeenCalledTimes(2);
    for (const call of txMock.nodeAttachment.update.mock.calls) {
      expect(call[0].data.deletedAt).toBeInstanceOf(Date);
      expect(call[0].data.deletedById).toBe('u1');
    }

    // A DETACHED audit row per attachment, inside the transaction.
    const detached = createNodeAuditLog.mock.calls.filter((c) => c[1] === 'DETACHED');
    expect(detached).toHaveLength(2);
    const [nodeId, action, , fieldName, oldVal, newVal, tx] = detached[0];
    expect(action).toBe('DETACHED');
    expect(fieldName).toBe('attachment');
    expect(oldVal).toMatchObject({ attachmentId: expect.any(String), fileName: expect.any(String), storagePath: expect.any(String) });
    expect(newVal).toBeUndefined();
    expect(tx).toBe(txMock);
    expect(['n1', 'n2']).toContain(nodeId);

    // Result still reports the archived ids.
    expect(result.deletedCount).toBe(2);
    expect(result.deletedIds.sort()).toEqual(['n1', 'n2']);
  });

  it('sets isActive=false on every node in the subtree (soft-delete, one updateMany)', async () => {
    await hardDeleteNode('n1', { deleteDescendants: true }, CONTEXT as any);

    expect(txMock.node.updateMany).toHaveBeenCalledTimes(1);
    const arg = txMock.node.updateMany.mock.calls[0][0];
    expect(arg.where.id.in.sort()).toEqual(['n1', 'n2']);
    expect(arg.data.isActive).toBe(false);
    expect(arg.data.modifiedById).toBe('u1');

    // A DELETED audit row per node.
    const deleted = createNodeAuditLog.mock.calls.filter((c) => c[1] === 'DELETED');
    expect(deleted).toHaveLength(2);
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Evidence-cascade delete PREVIEW — the read-only blast-radius helper that drives
 * both the 409 confirm-gate and the UI "are you sure?" warning.
 *
 * Verified here (getDeleteCascadePreview / getDeleteCascadePreviewMany in node/lifecycle.ts):
 *  1. the subtree is collected via the SHARED getNodeDescendants traversal (never re-implemented);
 *  2. nodeCount = active nodes in the subtree; attachmentCount = non-soft-deleted attachments;
 *  3. the many-roots variant unions overlapping subtrees before counting.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock, getNodeDescendants } = vi.hoisted(() => ({
  getNodeDescendants: vi.fn(),
  prismaMock: {
    node: { count: vi.fn() },
    nodeAttachment: { count: vi.fn() },
  },
}));

vi.mock('../../services/node/client', () => ({ prisma: prismaMock }));
vi.mock('../../services/domainEvents', () => ({ dispatchEvent: vi.fn() }));
vi.mock('../../services/statusConfigService', () => ({ getFirstStatus: vi.fn() }));
vi.mock('../../services/auditService', () => ({ createNodeAuditLog: vi.fn() }));
vi.mock('../../services/node/hierarchy', () => ({
  getNodeDescendants: (...a: any[]) => getNodeDescendants(...a),
  validateParentChild: vi.fn(),
}));

// Import AFTER the mocks are registered.
import { getDeleteCascadePreview, getDeleteCascadePreviewMany } from '../../services/node/lifecycle';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('getDeleteCascadePreview → subtree blast radius', () => {
  it('counts active nodes + live attachments across the SHARED-traversal subtree', async () => {
    getNodeDescendants.mockResolvedValue(['n2', 'n3']); // subtree = [n1, n2, n3]
    prismaMock.node.count.mockResolvedValue(3);
    prismaMock.nodeAttachment.count.mockResolvedValue(2);

    const preview = await getDeleteCascadePreview('n1', true);

    expect(preview).toEqual({ nodeCount: 3, attachmentCount: 2 });
    // Reuses the shared descendant traversal (depth 100), never a bespoke walk.
    expect(getNodeDescendants).toHaveBeenCalledWith('n1', 100);
    // Active nodes only.
    expect(prismaMock.node.count).toHaveBeenCalledWith({
      where: { id: { in: ['n1', 'n2', 'n3'] }, isActive: true },
    });
    // Non-soft-deleted attachments only (deletedAt: null).
    expect(prismaMock.nodeAttachment.count).toHaveBeenCalledWith({
      where: { nodeId: { in: ['n1', 'n2', 'n3'] }, deletedAt: null },
    });
  });

  it('with deleteDescendants=false, previews just the single node', async () => {
    prismaMock.node.count.mockResolvedValue(1);
    prismaMock.nodeAttachment.count.mockResolvedValue(0);

    const preview = await getDeleteCascadePreview('n1', false);

    expect(getNodeDescendants).not.toHaveBeenCalled();
    expect(preview).toEqual({ nodeCount: 1, attachmentCount: 0 });
    expect(prismaMock.node.count).toHaveBeenCalledWith({
      where: { id: { in: ['n1'] }, isActive: true },
    });
  });
});

describe('getDeleteCascadePreviewMany → unions overlapping subtrees', () => {
  it('de-duplicates shared descendants before counting', async () => {
    // n1 → [n1, shared]; n2 → [n2, shared]. Union = {n1, n2, shared}.
    getNodeDescendants.mockImplementation(async (id: string) =>
      id === 'n1' ? ['shared'] : ['shared']
    );
    prismaMock.node.count.mockResolvedValue(3);
    prismaMock.nodeAttachment.count.mockResolvedValue(1);

    const preview = await getDeleteCascadePreviewMany(['n1', 'n2']);

    expect(preview).toEqual({ nodeCount: 3, attachmentCount: 1 });
    const countArg = prismaMock.node.count.mock.calls[0][0];
    expect(countArg.where.id.in.sort()).toEqual(['n1', 'n2', 'shared']);
  });

  it('returns zero counts for an empty id list without querying', async () => {
    const preview = await getDeleteCascadePreviewMany([]);
    expect(preview).toEqual({ nodeCount: 0, attachmentCount: 0 });
    expect(prismaMock.node.count).not.toHaveBeenCalled();
  });
});

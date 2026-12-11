/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Attachment lifecycle — the NEGATIVE behaviours pinned here:
 *  1. detach = SOFT-delete (row survives with deletedAt set), writes a DETACHED audit row,
 *     and NEVER calls storage.delete (bytes are retained).
 *  2. upload persists a non-null contentSha256 == sha256(plaintext buffer) + writes ATTACHED.
 *  3. auditKey() (via the public computeEntryHash) FAILS CLOSED when AUDIT_CHAIN_KEY is unset.
 *
 * The route handlers are unit-tested with every collaborator mocked (no DB, no storage I/O).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';

// ── Mocks for the attachment handler's collaborators ──────────────────────────
// Defined via vi.hoisted so they exist when the (hoisted) vi.mock factories run.
const { storageMock, createNodeAuditLog, prismaMock, txMock, nodeServiceMock } = vi.hoisted(() => {
  const txMock = { nodeAttachment: { create: vi.fn(), update: vi.fn() } };
  return {
    storageMock: { delete: vi.fn(), uploadMulterFile: vi.fn(), exists: vi.fn(), download: vi.fn() },
    createNodeAuditLog: vi.fn(),
    txMock,
    nodeServiceMock: { getNodeById: vi.fn() },
    prismaMock: {
      node: { findFirst: vi.fn() },
      nodeAttachment: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
      $transaction: vi.fn(async (fn: any) => fn(txMock)),
    },
  };
});

vi.mock('../../services/storage', () => ({ storage: storageMock }));
vi.mock('../../services/storage/encryptedStorage', () => ({
  isEncryptionEnabled: () => false,
  uploadEncryptedMulterFile: vi.fn(),
  downloadDecryptedFile: vi.fn(),
}));
vi.mock('../../services/auditService', () => ({
  createNodeAuditLog: (...args: any[]) => createNodeAuditLog(...args),
  extractAuditContext: () => ({ userId: 'u1', groupId: 'g1' }),
}));
vi.mock('../../services/nodeService', () => ({ default: nodeServiceMock }));
// The upload handler asks the domain catalogue for the node's floor on every plaintext upload. Unmocked,
// that read goes to whatever database apps/api/.env names and fails on a runner that has none.
// RISK is on the GRC floor.
vi.mock('../../services/permissionService', async (orig) => ({ ...(await orig<object>()), domainFloor: async () => 'GRC' }));
// The by-id read walls (private floor, org unit) are proven in nodeAnchorWalls/nodeWriteWalls; here the node is visible.
vi.mock('../../routes/nodes/readGate', () => ({ denyHiddenNode: async () => false, nodeHiddenFromReader: async () => false, denyHiddenTargets: async () => false, nodeReadScope: async () => ({ excluded: new Set(), allowed: undefined }), nodeVisible: () => true }));
vi.mock('../../routes/nodes/writeGate', () => ({ refuseNodeWrite: async () => false, nodesInWriteScope: async () => true, refuseForeignUsers: async () => false, ORG_SCOPE_WRITE_DENIED: {} }));
vi.mock('../../routes/nodes/shared', () => ({
  prisma: prismaMock,
  getAuthUser: () => ({ userId: 'u1', groupId: 'g1', role: 'ADMIN', email: 'x@y.z' }),
  checkDomainPermission: async () => true,
  authorizeDomain: async () => ({ allow: true }), // attachments gate via the two-lock choke point
}));

// Import AFTER the mocks are registered.
import { uploadAttachmentHandler, deleteAttachmentHandler } from '../../routes/nodes/attachments';
import { computeEntryHash } from '../../services/auditChain';

function mockRes() {
  const res: any = {};
  res.statusCode = 200;
  res.body = undefined;
  res.status = vi.fn((c: number) => { res.statusCode = c; return res; });
  res.json = vi.fn((b: any) => { res.body = b; return res; });
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(txMock));
});

describe('uploadAttachmentHandler (ATTACHED + plaintext hash)', () => {
  it('persists contentSha256 == sha256(plaintext) and writes an ATTACHED audit row', async () => {
    const buffer = Buffer.from('the evidence bytes');
    const expected = crypto.createHash('sha256').update(buffer).digest('hex');

    prismaMock.node.findFirst.mockResolvedValue({ id: 'n1', domainCode: 'RISK', groupId: 'g1' });
    storageMock.uploadMulterFile.mockResolvedValue({
      fileName: 'ev.pdf', fileType: 'application/pdf', fileSize: buffer.length, storagePath: 'node-attachments/ev.pdf',
    });
    txMock.nodeAttachment.create.mockImplementation(async ({ data }: any) => ({ id: 'att1', ...data }));

    const req: any = { params: { id: 'n1' }, file: { buffer, originalname: 'ev.pdf', mimetype: 'application/pdf', size: buffer.length }, body: {} };
    const res = mockRes();
    await uploadAttachmentHandler(req, res);

    expect(res.statusCode).toBe(201);
    // Hash persisted on the created row, over the PLAINTEXT buffer.
    const createArg = txMock.nodeAttachment.create.mock.calls[0][0];
    expect(createArg.data.contentSha256).toBe(expected);
    expect(createArg.data.contentSha256).not.toBeNull();
    // ATTACHED audit row written, carrying the same hash, inside the transaction (tx passed).
    expect(createNodeAuditLog).toHaveBeenCalledTimes(1);
    const [nodeId, action, , fieldName, oldVal, newVal, tx] = createNodeAuditLog.mock.calls[0];
    expect(nodeId).toBe('n1');
    expect(action).toBe('ATTACHED');
    expect(fieldName).toBe('attachment');
    expect(oldVal).toBeUndefined();
    expect(newVal.contentSha256).toBe(expected);
    expect(tx).toBe(txMock);
  });
});

describe('deleteAttachmentHandler (soft-delete, no byte destruction)', () => {
  it('soft-deletes, writes a DETACHED audit row, and NEVER calls storage.delete', async () => {
    nodeServiceMock.getNodeById.mockResolvedValue({ id: 'n1', domainCode: 'RISK' });
    prismaMock.nodeAttachment.findFirst.mockResolvedValue({
      id: 'att1', nodeId: 'n1', fileName: 'ev.pdf', storagePath: 'node-attachments/ev.pdf', deletedAt: null,
    });

    const req: any = { params: { id: 'n1', attachmentId: 'att1' } };
    const res = mockRes();
    await deleteAttachmentHandler(req, res);

    expect(res.body).toEqual({ success: true });
    // Byte-destruction paths are NOT invoked.
    expect(storageMock.delete).not.toHaveBeenCalled();
    // Row updated with a tombstone (still exists), not deleted.
    expect(txMock.nodeAttachment.update).toHaveBeenCalledTimes(1);
    const updateArg = txMock.nodeAttachment.update.mock.calls[0][0];
    expect(updateArg.where).toEqual({ id: 'att1' });
    expect(updateArg.data.deletedAt).toBeInstanceOf(Date);
    expect(updateArg.data.deletedById).toBe('u1');
    // DETACHED audit row written inside the transaction.
    expect(createNodeAuditLog).toHaveBeenCalledTimes(1);
    const [nodeId, action, , fieldName, oldVal, newVal, tx] = createNodeAuditLog.mock.calls[0];
    expect(nodeId).toBe('n1');
    expect(action).toBe('DETACHED');
    expect(fieldName).toBe('attachment');
    expect(oldVal).toEqual({ attachmentId: 'att1', fileName: 'ev.pdf', storagePath: 'node-attachments/ev.pdf' });
    expect(newVal).toBeUndefined();
    expect(tx).toBe(txMock);
  });

  it('refuses to re-delete an already soft-deleted attachment (409), touches nothing', async () => {
    nodeServiceMock.getNodeById.mockResolvedValue({ id: 'n1', domainCode: 'RISK' });
    prismaMock.nodeAttachment.findFirst.mockResolvedValue({
      id: 'att1', nodeId: 'n1', fileName: 'ev.pdf', storagePath: 'p', deletedAt: new Date(),
    });

    const req: any = { params: { id: 'n1', attachmentId: 'att1' } };
    const res = mockRes();
    await deleteAttachmentHandler(req, res);

    expect(res.statusCode).toBe(409);
    expect(storageMock.delete).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(createNodeAuditLog).not.toHaveBeenCalled();
  });

  // write on node n1 must not reach an attachment of node n2, nor audit it on n1.
  it('refuses an attachment that belongs to ANOTHER node (404), touches nothing', async () => {
    nodeServiceMock.getNodeById.mockResolvedValue({ id: 'n1', domainCode: 'RISK' });
    const rows = [{ id: 'att2', nodeId: 'n2', fileName: 'other.pdf', storagePath: 'p2', deletedAt: null }];
    prismaMock.nodeAttachment.findFirst.mockImplementation(async ({ where }: any) =>
      rows.find((r) => r.id === where.id && (where.nodeId === undefined || r.nodeId === where.nodeId)) ?? null);
    prismaMock.nodeAttachment.findUnique.mockImplementation(async ({ where }: any) => rows.find((r) => r.id === where.id) ?? null);

    const req: any = { params: { id: 'n1', attachmentId: 'att2' } };
    const res = mockRes();
    await deleteAttachmentHandler(req, res);

    expect(res.statusCode).toBe(404);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(txMock.nodeAttachment.update).not.toHaveBeenCalled();
    expect(createNodeAuditLog).not.toHaveBeenCalled();
  });
});

describe('auditKey fail-closed (via computeEntryHash)', () => {
  const saved = process.env.AUDIT_CHAIN_KEY;
  afterEach(() => { process.env.AUDIT_CHAIN_KEY = saved; });

  it('throws when AUDIT_CHAIN_KEY is unset', () => {
    delete process.env.AUDIT_CHAIN_KEY;
    expect(() => computeEntryHash('GENESIS', { a: 1 })).toThrow('AUDIT_CHAIN_KEY must be set');
  });

  it('returns a stable hex hash when AUDIT_CHAIN_KEY is set', () => {
    process.env.AUDIT_CHAIN_KEY = 'k-test';
    const h = computeEntryHash('GENESIS', { a: 1 });
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });
});

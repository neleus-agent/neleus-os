/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * ROUTE-LEVEL negative HTTP behaviours for the evidence engine. Complements the
 * service-level negatives in evidenceLifecycle.test.ts by asserting the actual HTTP status codes the route
 * handlers emit. All collaborators mocked (no DB, no storage I/O); handlers invoked directly with a mock
 * req/res, matching the repo's attachmentLifecycle.test.ts pattern.
 *
 * Coverage:
 *   • downloadAttachmentHandler → 409 (integrity/quarantine), 410 (crypto-shredded), 404 (not found).
 *   • uploadAttachmentHandler   → 403 (no write permission), 401 (unauthenticated), 503 ENCRYPTION_REQUIRED for a
 *     PERSONAL-floor upload with encryption unavailable.
 *   • downloadAttachmentHandler → 403 when the caller may not read the owning node's domain.
 *   • evidenceServeGate route decisions → /url 409, superseded 409, unowned-path 403
 *     (the exact ServeGate the generic storage routes translate straight into res.status(...)).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// ── Hoisted mocks ─────────────────────────────────────────────────────────────
const { prismaMock, storageMock, nodeServiceMock, createNodeAuditLog, readVerifiedMock, floorMock } = vi.hoisted(() => ({
  prismaMock: {
    node: { findFirst: vi.fn() },
    nodeAttachment: { findFirst: vi.fn(), findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
  storageMock: { uploadMulterFile: vi.fn(), download: vi.fn() },
  nodeServiceMock: { getNodeById: vi.fn() },
  createNodeAuditLog: vi.fn(),
  readVerifiedMock: vi.fn(),
  floorMock: vi.fn(),
}));

// Auth + tenant helpers. getAuthUser is overridden per-test via a mutable holder.
const authState: { user: any } = { user: { userId: 'u1', groupId: 'g1', role: 'ADMIN', email: 'x@y.z' } };
const permState: { allow: boolean } = { allow: true };
const readState: { readable: Set<string> | null; asked: string[] } = { readable: null, asked: [] };

vi.mock('../../routes/nodes/shared', () => ({
  prisma: prismaMock,
  getAuthUser: () => authState.user,
  checkDomainPermission: async () => permState.allow,
  authorizeDomain: async () => ({ allow: permState.allow }), // two-lock choke point (allow mirrors the legacy state)
  // the node-scoped READ gate; null = every domain readable. Sends the 403 itself, as the real one does.
  denyUnreadableDomain: async (_req: any, res: any, code: string) => {
    readState.asked.push(code);
    if (readState.readable === null || readState.readable.has(code)) return false;
    res.status(403).json({ error: 'Access denied' });
    return true;
  },
}));
// The by-id read walls (private floor, org unit) are proven in nodeAnchorWalls.test.ts; here the node is visible.
vi.mock('../../routes/nodes/readGate', () => ({ denyHiddenNode: async () => false, nodeHiddenFromReader: async () => false, denyHiddenTargets: async () => false, nodeReadScope: async () => ({ excluded: new Set(), allowed: undefined }), nodeVisible: () => true }));
vi.mock('../../routes/nodes/writeGate', () => ({ refuseNodeWrite: async () => false, nodesInWriteScope: async () => true, refuseForeignUsers: async () => false, ORG_SCOPE_WRITE_DENIED: {} }));
vi.mock('../../services/nodeService', () => ({ default: nodeServiceMock }));
vi.mock('../../services/storage', () => ({ storage: storageMock }));
vi.mock('../../services/storage/encryptedStorage', () => ({
  isEncryptionEnabled: () => false,
  uploadEvidenceMulterFile: vi.fn(),
}));
vi.mock('../../services/auditService', () => ({
  createNodeAuditLog: (...a: any[]) => createNodeAuditLog(...a),
  extractAuditContext: () => ({ userId: 'u1', groupId: 'g1' }),
}));
// Keep the REAL EvidenceLifecycleError class (the handler branches on `.reason`); override only the read.
vi.mock('../../services/evidenceLifecycleService', async (orig) => {
  const actual = await (orig() as Promise<any>);
  return { ...actual, readVerifiedAttachment: readVerifiedMock };
});

vi.mock('../../services/permissionService', async (orig) => {
  const actual = await (orig() as Promise<any>);
  return { ...actual, domainFloor: floorMock };
});

import { downloadAttachmentHandler, uploadAttachmentHandler } from '../../routes/nodes/attachments';
import { EvidenceLifecycleError } from '../../services/evidenceLifecycleService';
import { EvidenceIntegrityError, EvidenceShreddedError } from '../../services/evidenceErrors';
import { evidenceServeGate } from '../../routes/storageServeGate';

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = vi.fn((c: number) => { res.statusCode = c; return res; });
  res.json = vi.fn((b: any) => { res.body = b; return res; });
  res.setHeader = vi.fn();
  res.send = vi.fn((b: any) => { res.body = b; return res; });
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  authState.user = { userId: 'u1', groupId: 'g1', role: 'ADMIN', email: 'x@y.z' };
  permState.allow = true;
  readState.readable = null; readState.asked = [];
  // A found attachment (metadata for headers); the verified-read choke point decides the outcome.
  prismaMock.nodeAttachment.findFirst.mockResolvedValue({ fileName: 'ev.pdf', fileType: 'application/pdf', node: { domainCode: 'PDOC' } });
});

describe('downloadAttachmentHandler (verified-read HTTP mapping)', () => {
  it('409 when the choke point quarantines on integrity failure', async () => {
    readVerifiedMock.mockRejectedValue(new EvidenceIntegrityError('att1', 'expSha', 'gotSha'));
    const req: any = { params: { attachmentId: 'att1' } };
    const res = mockRes();
    await downloadAttachmentHandler(req, res);
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: 'EVIDENCE_INTEGRITY', attachmentId: 'att1' });
    expect(res.send).not.toHaveBeenCalled();
  });

  it('410 Gone when the per-record key was crypto-shredded', async () => {
    readVerifiedMock.mockRejectedValue(new EvidenceShreddedError('att1', new Date(), false));
    const req: any = { params: { attachmentId: 'att1' } };
    const res = mockRes();
    await downloadAttachmentHandler(req, res);
    expect(res.statusCode).toBe(410);
    expect(res.body).toMatchObject({ code: 'EVIDENCE_SHREDDED' });
  });

  it('404 when the attachment metadata row is absent (never reaches verify-on-read)', async () => {
    prismaMock.nodeAttachment.findFirst.mockResolvedValue(null);
    const req: any = { params: { attachmentId: 'missing' } };
    const res = mockRes();
    await downloadAttachmentHandler(req, res);
    expect(res.statusCode).toBe(404);
    expect(readVerifiedMock).not.toHaveBeenCalled();
  });

  it('403 when the caller may not read the owning domain: the bytes are never read', async () => {
    readState.readable = new Set(['RISK']);
    readVerifiedMock.mockResolvedValue({ buffer: Buffer.from('secret') });
    const req: any = { params: { attachmentId: 'att1' } };
    const res = mockRes();
    await downloadAttachmentHandler(req, res);
    expect(readState.asked).toEqual(['PDOC']);
    expect(res.statusCode).toBe(403);
    expect(readVerifiedMock).not.toHaveBeenCalled();
    expect(res.send).not.toHaveBeenCalled();
  });

  it('serves when the owning domain is readable (control)', async () => {
    readState.readable = new Set(['PDOC']);
    readVerifiedMock.mockResolvedValue({ buffer: Buffer.from('ok') });
    const req: any = { params: { attachmentId: 'att1' } };
    const res = mockRes();
    await downloadAttachmentHandler(req, res);
    expect(res.send).toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
  });

  it('404 when the choke point reports NOT_FOUND (row raced away after the metadata read)', async () => {
    readVerifiedMock.mockRejectedValue(new EvidenceLifecycleError('NOT_FOUND', 'gone'));
    const req: any = { params: { attachmentId: 'att1' } };
    const res = mockRes();
    await downloadAttachmentHandler(req, res);
    expect(res.statusCode).toBe(404);
  });
});

describe('uploadAttachmentHandler (authorization HTTP mapping)', () => {
  it('403 when the caller lacks write permission on the node domain', async () => {
    permState.allow = false;
    prismaMock.node.findFirst.mockResolvedValue({ id: 'n1', domainCode: 'RISK', groupId: 'g1' });
    const req: any = { params: { id: 'n1' }, file: { buffer: Buffer.from('x'), originalname: 'e.pdf' }, body: {} };
    const res = mockRes();
    await uploadAttachmentHandler(req, res);
    expect(res.statusCode).toBe(403);
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('503 ENCRYPTION_REQUIRED for a PERSONAL-floor upload when encryption is unavailable; nothing is stored', async () => {
    floorMock.mockResolvedValue('PERSONAL');
    prismaMock.node.findFirst.mockResolvedValue({ id: 'n1', domainCode: 'PDOC', groupId: 'g1' });
    const req: any = { params: { id: 'n1' }, file: { buffer: Buffer.from('cv'), originalname: 'cv.pdf', mimetype: 'application/pdf', size: 2 }, body: {} };
    const res = mockRes();
    await uploadAttachmentHandler(req, res);
    expect(floorMock).toHaveBeenCalledWith('PDOC');
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('ENCRYPTION_REQUIRED');
    expect(storageMock.uploadMulterFile).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('a GRC-floor upload with encryption unavailable is not refused by that rule (control)', async () => {
    floorMock.mockResolvedValue('GRC');
    prismaMock.node.findFirst.mockResolvedValue({ id: 'n1', domainCode: 'RISK', groupId: 'g1' });
    const req: any = { params: { id: 'n1' }, file: { buffer: Buffer.from('x'), originalname: 'e.pdf', mimetype: 'application/pdf', size: 1 }, body: {} };
    const res = mockRes();
    await uploadAttachmentHandler(req, res);
    expect(res.body?.code).not.toBe('ENCRYPTION_REQUIRED');
  });

  it('401 when unauthenticated', async () => {
    authState.user = null;
    const req: any = { params: { id: 'n1' }, file: { buffer: Buffer.from('x') }, body: {} };
    const res = mockRes();
    await uploadAttachmentHandler(req, res);
    expect(res.statusCode).toBe(401);
  });
});

describe('evidenceServeGate — generic storage-route HTTP decisions', () => {
  const att = { kind: 'attachment' as const, attachmentId: 'a1', fileName: 'f', fileType: 'application/pdf', superseded: false, quarantined: false };

  it('/url → 409 (a presigned URL bypasses verify-on-read)', () => {
    expect(evidenceServeGate(att, 'url')).toMatchObject({ ok: false, status: 409, code: 'USE_VERIFIED_DOWNLOAD' });
  });

  it('superseded on the PATH-addressed download → 409 (current-only; use the by-id route for history)', () => {
    expect(evidenceServeGate({ ...att, superseded: true }, 'download')).toMatchObject({ ok: false, status: 409, code: 'SUPERSEDED' });
  });

  it('unowned / unclassifiable path → 403', () => {
    expect(evidenceServeGate(null, 'download')).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
  });
});

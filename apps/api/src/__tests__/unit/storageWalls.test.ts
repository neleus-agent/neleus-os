/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The path-addressed storage routes apply the owning node's private-floor and org-unit walls to an
 * attachment, as the by-id download does: a file on a hidden node is "not found" and is never read.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  db: { nodeAttachment: { findFirst: vi.fn() }, groupDocument: { findFirst: vi.fn(async () => null) } },
  hiddenMock: vi.fn(),
  denyDomainMock: vi.fn(),
  readVerifiedMock: vi.fn(),
}));

vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: () => h.db }));
vi.mock('../../middleware/authMiddleware', () => ({ authenticate: (_q: unknown, _s: unknown, next: () => void) => next() }));
vi.mock('../../services/storage', () => ({ storage: { exists: vi.fn(async () => true), download: vi.fn(async () => ({ buffer: Buffer.from('stored bytes'), contentType: 'application/pdf' })), getMetadata: vi.fn(), getDownloadUrl: vi.fn(async () => 'https://storage.example.test/signed') } }));
vi.mock('../../services/auditService', () => ({ extractAuditContext: () => ({}) }));
vi.mock('../../services/evidenceLifecycleService', () => ({ readVerifiedAttachment: h.readVerifiedMock, EvidenceLifecycleError: class extends Error {} }));
vi.mock('../../routes/nodes/shared', () => ({ denyUnreadableDomain: h.denyDomainMock }));
vi.mock('../../routes/nodes/readGate', () => ({ nodeHiddenFromReader: h.hiddenMock }));

import storageRouter from '../../routes/storage';
import { storage } from '../../services/storage';

const handler = (path: string) => (storageRouter as any).stack
  .find((l: any) => l.route?.path === path && l.route.methods.get).route.stack.at(-1).handle;

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  res.setHeader = vi.fn();
  res.send = (b: unknown) => { res.body = b; return res; };
  return res;
}

const req = () => ({ user: { userId: 'u', groupId: 'g1', role: 'ADMIN' }, params: { path: 'g1/evidence/f.pdf' }, query: {}, headers: {} } as any);

beforeEach(() => {
  vi.clearAllMocks();
  h.db.nodeAttachment.findFirst.mockResolvedValue({
    id: 'a1', fileName: 'f.pdf', fileType: 'application/pdf', supersededById: null, quarantine: null,
    node: { id: 'personal-1', domainCode: 'ORG', orgUnitNodeId: null },
  });
  h.denyDomainMock.mockResolvedValue(false);
  h.readVerifiedMock.mockResolvedValue({ buffer: Buffer.from('x') });
});

describe.each([['/download/*path'], ['/metadata/*path'], ['/url/*path']])('GET /api/storage%s', (path) => {
  it('a file on a hidden node is not found, and neither the domain gate nor the bytes are reached', async () => {
    h.hiddenMock.mockResolvedValue(true);
    const res = mockRes();
    await handler(path)(req(), res);
    expect(res.statusCode).toBe(404);
    expect(h.hiddenMock.mock.calls[0][2]).toEqual({ id: 'personal-1', domainCode: 'ORG', orgUnitNodeId: null });
    expect(h.denyDomainMock).not.toHaveBeenCalled();
    expect(h.readVerifiedMock).not.toHaveBeenCalled();
  });

  it('a visible node goes on to the domain gate', async () => {
    h.hiddenMock.mockResolvedValue(false);
    const res = mockRes();
    await handler(path)(req(), res);
    expect(h.denyDomainMock).toHaveBeenCalled();
  });
});

// A group document's stored bytes are ciphertext when encryption is on; only the group documents route decrypts.
describe.each([['/download/*path'], ['/url/*path']])('GET /api/storage%s for a group document', (path) => {
  it('REFUSAL: answers 400 naming the group documents route, and reads no stored bytes and signs no URL', async () => {
    h.db.nodeAttachment.findFirst.mockResolvedValue(null);
    h.db.groupDocument.findFirst.mockResolvedValueOnce({ id: 'd1' } as never);
    const res = mockRes();
    await handler(path)(req(), res);
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ code: 'USE_DOCUMENT_DOWNLOAD' });
    expect(res.body.error).toContain('/api/groups/current/documents/:id/download');
    expect(storage.download).not.toHaveBeenCalled();
    expect(storage.getDownloadUrl).not.toHaveBeenCalled();
  });
});

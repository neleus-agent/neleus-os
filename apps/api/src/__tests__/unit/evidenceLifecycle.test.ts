/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Evidence-engine negative behaviours (unit, all collaborators mocked):
 *  — verify-on-read trusts the CHAIN anchor, not the mutable column (column-vs-chain drift = tamper).
 *  — an "independent verifier" must present a PROVEN attestation token bound to the operation.
 *  — a null/absent chain anchor on evidence FAILS CLOSED (409), never serves blind.
 *  plus: verify serves on match; mismatch quarantines; crypto-shred → 410; fail-fast on prior quarantine;
 *        supersede byte-diff (recomputed) + verifier independence.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'crypto';

const { prismaMock, txMock, createNodeAuditLog, canMock, verifyChainMock, storageMock, encStorageMock } =
  vi.hoisted(() => {
    const txMock = {
      evidenceQuarantine: { upsert: vi.fn() },
      nodeAttachment: { create: vi.fn(), update: vi.fn() },
      evidenceEncryptionKey: { create: vi.fn(), update: vi.fn() },
    };
    return {
      txMock,
      createNodeAuditLog: vi.fn(),
      canMock: vi.fn(async () => ({ allow: true })),
      verifyChainMock: vi.fn(async () => ({ ok: true, checked: 1 })),
      storageMock: { download: vi.fn() },
      encStorageMock: {
        downloadDecryptedFile: vi.fn(),
        mergeEvidenceMetadata: vi.fn(() => ({})),
      },
      prismaMock: {
        nodeAttachment: { findFirst: vi.fn() },
        nodeAuditLog: { findMany: vi.fn() },
        agent: { findUnique: vi.fn() },
        // updateMany backs the single-consume/replay rejection: the winner sees
        // count 1, the loser count 0. Without it the handshake dies on a TypeError.
        agentDelegation: { findUnique: vi.fn(), updateMany: vi.fn(async () => ({ count: 1 })) },
        $transaction: vi.fn(async (fn: any) => fn(txMock)),
      },
    };
  });

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../services/auditService', () => ({ createNodeAuditLog }));
vi.mock('../../services/permissionService', () => ({ can: canMock }));
// Keep the REAL computeEntryHash / nodeAuditPayload / GENESIS (verify-on-read authenticates the anchor row); mock only
// the whole-chain verifier.
vi.mock('../../services/auditChain', async (orig) => {
  const actual = await (orig() as Promise<any>);
  return { ...actual, verifyNodeAuditChain: verifyChainMock };
});
vi.mock('../../services/storage', () => ({ storage: storageMock }));
vi.mock('../../services/storage/encryptedStorage', () => encStorageMock);

import {
  readVerifiedAttachment,
  supersedeEvidence,
  verifierBinding,
} from '../../services/evidenceLifecycleService';
import { EvidenceIntegrityError, EvidenceShreddedError } from '../../services/evidenceErrors';
import { computeEntryHash, nodeAuditPayload, GENESIS } from '../../services/auditChain';
import { evidenceServeGate } from '../../routes/storageServeGate';

const ctx = { userId: 'reader', groupId: 'g1' };
const savedKey = process.env.AUDIT_CHAIN_KEY;

/** Build a valid, HMAC-authenticated ATTACHED/SUPERSEDE anchor row for an attachment. */
function makeAnchor(attachmentId: string, contentSha256: string, action: 'ATTACHED' | 'SUPERSEDE' = 'ATTACHED') {
  const newValue = action === 'SUPERSEDE'
    ? JSON.stringify({ newAttachmentId: attachmentId, newSha256: contentSha256 })
    : JSON.stringify({ attachmentId, contentSha256 });
  const row: any = {
    id: `audit-${attachmentId}`, nodeId: 'n1', groupId: 'g1', userId: 'u1', apiKeyId: null,
    action, fieldName: 'attachment', oldValue: null, newValue,
    ipAddress: null, userAgent: null, aiGenerated: false, aiModel: null, aiSessionId: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'), agentId: null, onBehalfOfUserId: null,
    contentSha256, prevHash: GENESIS, seq: 1,
  };
  row.entryHash = computeEntryHash(GENESIS, nodeAuditPayload(row));
  return row;
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AUDIT_CHAIN_KEY = 'k-test';
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(txMock));
  prismaMock.nodeAuditLog.findMany.mockResolvedValue([]);
  canMock.mockResolvedValue({ allow: true });
  verifyChainMock.mockResolvedValue({ ok: true, checked: 1 });
});
afterEach(() => { process.env.AUDIT_CHAIN_KEY = savedKey; });

describe('readVerifiedAttachment (verify-on-read, chain-anchored)', () => {
  it('serves the bytes when plaintext + column both match the CHAIN anchor', async () => {
    const bytes = Buffer.from('evidence');
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    prismaMock.nodeAttachment.findFirst.mockResolvedValue({
      id: 'att1', nodeId: 'n1', isEncrypted: false, contentSha256: sha, category: 'EVIDENCE',
      storagePath: 'p', encryptionMetadata: null, evidenceKey: null, quarantine: null,
      node: { groupId: 'g1', recordClass: 'RECORD' },
    });
    prismaMock.nodeAuditLog.findMany.mockResolvedValue([makeAnchor('att1', sha)]);
    storageMock.download.mockResolvedValue({ buffer: bytes });

    const out = await readVerifiedAttachment('att1', ctx);
    expect(out.buffer).toEqual(bytes);
    expect(txMock.evidenceQuarantine.upsert).not.toHaveBeenCalled();
  });

  it('a requester from ANOTHER tenant is refused (cross-tenant IDOR) → NOT_FOUND, bytes never read', async () => {
    const bytes = Buffer.from('evidence');
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    prismaMock.nodeAttachment.findFirst.mockResolvedValue({
      id: 'att1', nodeId: 'n1', isEncrypted: false, contentSha256: sha, category: 'EVIDENCE',
      storagePath: 'p', encryptionMetadata: null, evidenceKey: null, quarantine: null,
      node: { groupId: 'g1', recordClass: 'RECORD' },
    });
    prismaMock.nodeAuditLog.findMany.mockResolvedValue([makeAnchor('att1', sha)]);
    storageMock.download.mockResolvedValue({ buffer: bytes });

    // Attachment belongs to tenant g1; the requester's context is tenant g2. The record must be indistinguishable
    // from non-existent, and the byte read must never happen (existence-hiding + no cross-tenant integrity leak).
    const foreign = { userId: 'attacker', groupId: 'g2' };
    await expect(readVerifiedAttachment('att1', foreign)).rejects.toMatchObject({ reason: 'NOT_FOUND' });
    expect(storageMock.download).not.toHaveBeenCalled();
  });

  it('column-vs-chain drift (column tampered, chain intact) → quarantine + EvidenceIntegrityError', async () => {
    const bytes = Buffer.from('evidence');
    const realSha = crypto.createHash('sha256').update(bytes).digest('hex');
    prismaMock.nodeAttachment.findFirst.mockResolvedValue({
      id: 'att1', nodeId: 'n1', isEncrypted: false, contentSha256: 'TAMPERED_COLUMN', category: 'EVIDENCE',
      storagePath: 'p', encryptionMetadata: null, evidenceKey: null, quarantine: null,
      node: { groupId: 'g1', recordClass: 'RECORD' },
    });
    // The immutable chain still anchors the REAL hash.
    prismaMock.nodeAuditLog.findMany.mockResolvedValue([makeAnchor('att1', realSha)]);
    storageMock.download.mockResolvedValue({ buffer: bytes });

    await expect(readVerifiedAttachment('att1', ctx)).rejects.toBeInstanceOf(EvidenceIntegrityError);
    expect(txMock.evidenceQuarantine.upsert).toHaveBeenCalledTimes(1);
    expect(createNodeAuditLog.mock.calls[0][1]).toBe('QUARANTINE');
  });

  it('plaintext-byte mismatch (bytes swapped, column+chain agree) → quarantine + throw', async () => {
    const sha = crypto.createHash('sha256').update(Buffer.from('good')).digest('hex');
    prismaMock.nodeAttachment.findFirst.mockResolvedValue({
      id: 'att1', nodeId: 'n1', isEncrypted: false, contentSha256: sha, category: 'EVIDENCE',
      storagePath: 'p', encryptionMetadata: null, evidenceKey: null, quarantine: null,
      node: { groupId: 'g1', recordClass: 'RECORD' },
    });
    prismaMock.nodeAuditLog.findMany.mockResolvedValue([makeAnchor('att1', sha)]);
    storageMock.download.mockResolvedValue({ buffer: Buffer.from('tampered') });

    await expect(readVerifiedAttachment('att1', ctx)).rejects.toBeInstanceOf(EvidenceIntegrityError);
    expect(txMock.evidenceQuarantine.upsert).toHaveBeenCalledTimes(1);
  });

  it('EVIDENCE attachment with NO chain anchor fails CLOSED (never serves blind)', async () => {
    prismaMock.nodeAttachment.findFirst.mockResolvedValue({
      id: 'att1', nodeId: 'n1', isEncrypted: false, contentSha256: null, category: 'EVIDENCE',
      storagePath: 'p', encryptionMetadata: null, evidenceKey: null, quarantine: null,
      node: { groupId: 'g1', recordClass: 'RECORD' },
    });
    prismaMock.nodeAuditLog.findMany.mockResolvedValue([]); // no anchor

    await expect(readVerifiedAttachment('att1', ctx)).rejects.toBeInstanceOf(EvidenceIntegrityError);
    expect(storageMock.download).not.toHaveBeenCalled();
    expect(txMock.evidenceQuarantine.upsert).toHaveBeenCalledTimes(1);
  });

  it('throws EvidenceShreddedError (no quarantine) when the per-record key is destroyed', async () => {
    const sha = 'x';
    prismaMock.nodeAttachment.findFirst.mockResolvedValue({
      id: 'att1', nodeId: 'n1', isEncrypted: true, contentSha256: sha, category: 'EVIDENCE',
      storagePath: 'p', encryptionMetadata: { iv: 'i', authTag: 't', version: 1 },
      evidenceKey: { id: 'k1', wrappedDek: '', dekIv: '', dekAuthTag: '', provider: 'omnitrex',
        keyVersion: null, destroyedAt: new Date(), copyDestructionAttestedAt: null },
      quarantine: null, node: { groupId: 'g1', recordClass: 'RECORD' },
    });
    prismaMock.nodeAuditLog.findMany.mockResolvedValue([makeAnchor('att1', sha)]);

    await expect(readVerifiedAttachment('att1', ctx)).rejects.toBeInstanceOf(EvidenceShreddedError);
    expect(txMock.evidenceQuarantine.upsert).not.toHaveBeenCalled();
    expect(storageMock.download).not.toHaveBeenCalled();
  });

  it('fails fast on an already-quarantined record without touching storage', async () => {
    prismaMock.nodeAttachment.findFirst.mockResolvedValue({
      id: 'att1', nodeId: 'n1', isEncrypted: false, contentSha256: 'x', category: 'EVIDENCE', storagePath: 'p',
      encryptionMetadata: null, evidenceKey: null,
      quarantine: { expectedSha256: 'x', actualSha256: 'y' }, node: { groupId: 'g1', recordClass: 'RECORD' },
    });

    await expect(readVerifiedAttachment('att1', ctx)).rejects.toBeInstanceOf(EvidenceIntegrityError);
    expect(storageMock.download).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });
});

describe('supersedeEvidence (anti-burial two-lock: bound attestation + recomputed byte-diff)', () => {
  const bytesGood = Buffer.from('the current record bytes');
  const shaGood = crypto.createHash('sha256').update(bytesGood).digest('hex');
  const bytesB = Buffer.from('the new version bytes');
  const shaB = crypto.createHash('sha256').update(bytesB).digest('hex');

  const prior = {
    id: 'A', nodeId: 'n1', contentSha256: shaGood, supersededById: null, version: 1, category: 'EVIDENCE',
    deletedAt: null, isEncrypted: false, encryptionMetadata: null, evidenceKey: null, quarantine: null,
    storagePath: 'pA', node: { groupId: 'g1', domainCode: 'RISK', recordClass: 'RECORD', legalHold: false },
  };
  const principals = {
    human: { userId: 'u1', groupId: 'g1', role: 'ADMIN', isPlatformStaff: false } as any,
    agent: { id: 'agentPropose', groupId: 'g1', enabled: true } as any,
    verifierAgentId: 'agentVerify',
    verifierAttestationToken: 'tok-verify',
    context: { userId: 'u1', groupId: 'g1' },
  };
  const newRecord = { storagePath: 'pB', fileName: 'b', fileType: 'application/pdf', fileSize: 3 };

  function wireValidAttestation(action: 'SUPERSEDE' | 'PRUNE' | 'SHRED', attachmentId: string) {
    prismaMock.agent.findUnique.mockResolvedValue({ id: 'agentVerify', enabled: true, groupId: 'g1' });
    prismaMock.agentDelegation.findUnique.mockResolvedValue({
      agentId: 'agentVerify', groupId: 'g1', expiresAt: new Date(Date.now() + 60000), revokedAt: null,
      reason: verifierBinding(action, attachmentId),
    });
  }
  function wireDownloads() {
    storageMock.download.mockImplementation(async (path: string) =>
      path === 'pB' ? { buffer: bytesB } : { buffer: bytesGood });
    prismaMock.nodeAuditLog.findMany.mockResolvedValue([makeAnchor('A', shaGood)]);
  }

  it('rejects a verifier that is the proposer (independence — before any DB work)', async () => {
    prismaMock.nodeAttachment.findFirst.mockResolvedValue(prior);
    const notIndependent = { ...principals, verifierAgentId: 'agentPropose' };
    await expect(supersedeEvidence('A', { ...newRecord }, notIndependent))
      .rejects.toMatchObject({ reason: 'VERIFIER_IS_PROPOSER' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('rejects an attestation token NOT bound to this operation (unbound verifier)', async () => {
    prismaMock.nodeAttachment.findFirst.mockResolvedValue(prior);
    prismaMock.agent.findUnique.mockResolvedValue({ id: 'agentVerify', enabled: true, groupId: 'g1' });
    prismaMock.agentDelegation.findUnique.mockResolvedValue({
      agentId: 'agentVerify', groupId: 'g1', expiresAt: new Date(Date.now() + 60000), revokedAt: null,
      reason: 'evidence-verify:SUPERSEDE:SOME_OTHER_ID', // wrong binding
    });
    await expect(supersedeEvidence('A', { ...newRecord }, principals))
      .rejects.toMatchObject({ reason: 'VERIFIER_ATTESTATION_UNBOUND' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('rejects a forged/unknown attestation token', async () => {
    prismaMock.nodeAttachment.findFirst.mockResolvedValue(prior);
    prismaMock.agent.findUnique.mockResolvedValue({ id: 'agentVerify', enabled: true, groupId: 'g1' });
    prismaMock.agentDelegation.findUnique.mockResolvedValue(null);
    await expect(supersedeEvidence('A', { ...newRecord }, principals))
      .rejects.toMatchObject({ reason: 'VERIFIER_ATTESTATION_INVALID' });
  });

  it('rejects a byte-identical new version (hash RECOMPUTED from B bytes, not trusted)', async () => {
    // Make B's bytes hash to the SAME as the prior → silent-burial guard fires on the recomputed hash.
    prismaMock.nodeAttachment.findFirst.mockResolvedValue({ ...prior, contentSha256: shaB });
    wireValidAttestation('SUPERSEDE', 'A');
    storageMock.download.mockImplementation(async () => ({ buffer: bytesB }));
    prismaMock.nodeAuditLog.findMany.mockResolvedValue([makeAnchor('A', shaB)]);

    await expect(supersedeEvidence('A', { ...newRecord }, principals))
      .rejects.toMatchObject({ reason: 'BYTE_IDENTICAL' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('executes when independent+attested verify PASSES and the write lock grants', async () => {
    prismaMock.nodeAttachment.findFirst.mockResolvedValue(prior);
    wireValidAttestation('SUPERSEDE', 'A');
    wireDownloads();
    txMock.nodeAttachment.create.mockResolvedValue({ id: 'B' });

    const res = await supersedeEvidence('A', { ...newRecord }, principals);

    expect(res.action).toBe('SUPERSEDE');
    expect(res.newAttachmentId).toBe('B');
    expect(canMock).toHaveBeenCalledTimes(1);
    // The SUPERSEDE chain row anchors the RECOMPUTED hash of B, not a caller-supplied value.
    expect(createNodeAuditLog).toHaveBeenCalledWith(
      'n1', 'SUPERSEDE', expect.anything(), 'attachment', expect.anything(), expect.anything(),
      txMock, expect.objectContaining({ contentSha256: shaB })
    );
  });

  it('a REAL mint→verify→execute handshake — the delegation is keyed by sha256(minted token)', async () => {
    prismaMock.nodeAttachment.findFirst.mockResolvedValue(prior);
    prismaMock.agent.findUnique.mockResolvedValue({ id: 'agentVerify', enabled: true, groupId: 'g1' });
    // MINT: the independent verifier mints a short-lived attestation; only its sha256 is stored server-side.
    const mintedToken = 'minted-attestation-secret-xyz';
    const mintedHash = crypto.createHash('sha256').update(mintedToken).digest('hex');
    // VERIFY: the service looks the delegation up BY that hash — so the lookup only resolves for the exact
    // token the verifier minted (a forged/never-minted token hashes to a miss). This wires that real linkage.
    prismaMock.agentDelegation.findUnique.mockImplementation(async ({ where }: any) =>
      where.tokenHash === mintedHash
        ? { agentId: 'agentVerify', groupId: 'g1', expiresAt: new Date(Date.now() + 60000), revokedAt: null,
            reason: verifierBinding('SUPERSEDE', 'A') }
        : null
    );
    wireDownloads();
    txMock.nodeAttachment.create.mockResolvedValue({ id: 'B' });

    // EXECUTE: presenting the CORRECT minted token → hash hits → verify passes → the two-lock executes.
    const good = await supersedeEvidence('A', { ...newRecord }, { ...principals, verifierAttestationToken: mintedToken });
    expect(good.action).toBe('SUPERSEDE');
    expect(good.newAttachmentId).toBe('B');
    expect(prismaMock.agentDelegation.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash: mintedHash } })
    );

    // A DIFFERENT token (never minted) hashes to a miss → rejected as forged/unknown, never executes.
    await expect(
      supersedeEvidence('A', { ...newRecord }, { ...principals, verifierAttestationToken: 'a-token-nobody-minted' })
    ).rejects.toMatchObject({ reason: 'VERIFIER_ATTESTATION_INVALID' });
  });
});

describe('evidenceServeGate (generic storage routes cannot bypass the choke point)', () => {
  const att = { kind: 'attachment' as const, attachmentId: 'a1', fileName: 'f', fileType: 'application/pdf', superseded: false, quarantined: false };

  it('forces a NodeAttachment download through verify-on-read', () => {
    const g = evidenceServeGate(att, 'download');
    expect(g).toMatchObject({ ok: true, verify: { attachmentId: 'a1' } });
  });

  it('rejects a NodeAttachment on the presigned-URL route (bypasses verify-on-read)', () => {
    const g = evidenceServeGate(att, 'url');
    expect(g).toMatchObject({ ok: false, status: 409, code: 'USE_VERIFIED_DOWNLOAD' });
  });

  it('rejects a superseded record on the generic download route', () => {
    const g = evidenceServeGate({ ...att, superseded: true }, 'download');
    expect(g).toMatchObject({ ok: false, status: 409, code: 'SUPERSEDED' });
  });

  it('rejects a quarantined record on metadata; a GroupDocument is never served raw', () => {
    expect(evidenceServeGate({ ...att, quarantined: true }, 'metadata')).toMatchObject({ ok: false, code: 'QUARANTINED' });
    // its stored bytes may be ciphertext: both byte channels point at the route that decrypts them
    for (const channel of ['download', 'url'] as const) {
      const g = evidenceServeGate({ kind: 'document' }, channel);
      expect(g).toMatchObject({ ok: false, status: 400, code: 'USE_DOCUMENT_DOWNLOAD' });
      expect((g as { error: string }).error).toContain('/api/groups/current/documents/:id/download');
    }
    expect(evidenceServeGate({ kind: 'document' }, 'metadata')).toEqual({ ok: true });
    expect(evidenceServeGate(null, 'download')).toMatchObject({ ok: false, status: 403 });
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — attachment handlers
 * List / upload / download / delete node attachments (with optional encryption).
 */

import crypto from 'crypto';
import { readFileSync } from 'fs';
import { Request, Response } from 'express';
import { AttachmentCategory } from '@prisma/client';
import nodeService from '../../services/nodeService';
import { storage } from '../../services/storage';
import { uploadEvidenceMulterFile, isEncryptionEnabled } from '../../services/storage/encryptedStorage';
import { createNodeAuditLog, extractAuditContext } from '../../services/auditService';
import { readVerifiedAttachment, pruneEvidence, EvidenceLifecycleError } from '../../services/evidenceLifecycleService';
import { computeRetentionFloor } from '../../services/evidenceRetentionPolicy';
import { EvidenceIntegrityError, EvidenceShreddedError } from '../../services/evidenceErrors';
import { resolveActingAgent, domainFloor, type HumanPrincipal } from '../../services/permissionService';
import { checkDeclaredMime, SNIFF_BYTES } from '../../services/storage/mediaSniff';
import { prisma, getAuthUser, authorizeDomain, denyUnreadableDomain } from './shared';
import { denyHiddenNode, nodeHiddenFromReader } from './readGate';
import { refuseNodeWrite, nodesInWriteScope, ORG_SCOPE_WRITE_DENIED } from './writeGate';

export async function getAttachmentsHandler(req: Request, res: Response) {
  try {
    const { id } = req.params;

    // a bare node id must be owned by the caller's tenant — otherwise attachment
    // metadata (including uploader PII) leaks cross-tenant. 404 = existence-hiding on mismatch.
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const node = await nodeService.getNodeById(id, user.groupId);
    if (!node) {
      return res.status(404).json({ error: 'Node not found' });
    }
    if (await denyHiddenNode(req, res, user.groupId, node)) return;
    // the evidence list is domain data; the read is gated like its write twin.
    if (await denyUnreadableDomain(req, res, node.domainCode)) return;

    const attachments = await prisma.nodeAttachment.findMany({
      where: { nodeId: id, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: {
        uploadedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });

    res.json({ attachments });
  } catch (error) {
    console.error('Error fetching attachments:', error);
    res.status(500).json({ error: 'Failed to fetch attachments' });
  }
}

export async function uploadAttachmentHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;
    const file = req.file;

    if (!file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    // Verify node exists in the caller's tenant and get domain code
    const node = await prisma.node.findFirst({ where: { id, groupId: user.groupId } });
    if (!node) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    // Walls and org-unit write scope (./writeGate); no proposal action carries evidence, so no maker-checker.
    if (await refuseNodeWrite(req, res, user.groupId, [node], { makerChecker: false })) return;

    // Authorize through the two-lock choke point (the accountable-human gate fires for agent writes; flag-off equivalent).
    const authz = await authorizeDomain(req, 'write', node.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to upload attachments to ${node.domainCode} domain`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) { req.actingAgentId = authz.actingAgentId; req.onBehalfOfUserId = authz.onBehalfOfUserId; }

    // A PERSONAL-floor upload is never stored in plaintext. With
    // envelope encryption unavailable (no master key) it is refused, not silently written unencrypted. Other
    // floors keep the plaintext fallback, so a keyless Client install can still attach GRC evidence.
    if (!isEncryptionEnabled() && (await domainFloor(node.domainCode)) === 'PERSONAL') {
      return res.status(503).json({
        error: 'Encryption unavailable',
        code: 'ENCRYPTION_REQUIRED',
        message: `${node.domainCode} is on the personal floor; its attachments are stored only encrypted, and envelope encryption is not configured on this install`,
      });
    }

    // Capture the PLAINTEXT content hash at ingest, BEFORE any encryption path, so it
    // survives key-rotation (the ciphertext hash would not). Anchored into the audit row below.
    // The attachment route uses multer DISK storage (shared.ts), so file.buffer is undefined —
    // read the bytes from file.path; fall back to file.buffer for any memory-storage caller.
    const plaintextBytes = file.buffer ?? readFileSync(file.path);
    const contentSha256 = crypto.createHash('sha256').update(plaintextBytes).digest('hex');

    // READ THE BYTES BEFORE BELIEVING THE LABEL. `file.mimetype` is a string the
    // client sends; unchecked, a mislabelled MIME is stored as fact
    // (a .jpg recorded as image/png reads as PNG forever to
    // every consumer, including a preview that then renders nothing). A lane that takes 25 MB of
    // audio and video makes that worse: a 25 MB blob whose stated type is a guess is 25 MB nobody can
    // play. Refuse here, before any storage write, so a contradiction never becomes an immutable row.
    // The check is fail-open on formats it cannot identify — it is an honesty check on the label, not
    // a second allow-list (see services/storage/mediaSniff.ts).
    const mismatch = checkDeclaredMime(file.mimetype, plaintextBytes.subarray(0, SNIFF_BYTES));
    if (mismatch) {
      return res.status(400).json({
        error: mismatch.message,
        code: mismatch.code,
        declared: mismatch.declared,
        detected: mismatch.detected,
      });
    }

    // Upload file with encryption if enabled
    const { category = 'DOCUMENT', description } = req.body;

    // DERIVED RENDER. A PDF (etc.) render of an existing snapshot is itself an immutable
    // attachment tagged isDerivedRender=true + renderOfAttachmentId → its source. Multipart fields arrive
    // as strings, so coerce. When a source is named, it MUST be a live (non-deleted) attachment on THIS node.
    const isDerivedRender = req.body.isDerivedRender === 'true' || req.body.isDerivedRender === true;
    const renderOfAttachmentId: string | null = req.body.renderOfAttachmentId || null;
    if (renderOfAttachmentId) {
      const source = await prisma.nodeAttachment.findFirst({
        where: { id: renderOfAttachmentId, nodeId: id, deletedAt: null },
        select: { id: true },
      });
      if (!source) {
        return res.status(400).json({ error: 'renderOfAttachmentId must reference a live attachment on this node' });
      }
    }
    const derived = (isDerivedRender && renderOfAttachmentId) ? { isDerivedRender: true, renderOfAttachmentId } : {};

    // For encrypted evidence the wrapped DEK is written to the DEDICATED EvidenceEncryptionKey registry
    // (crypto-shred target), NOT inline on the append-only row — only {iv,authTag,version} stays in
    // encryptionMetadata. keyMaterial is carried into the transaction below.
    let attachmentData: any;
    let keyMaterial: { wrappedDek: string; dekIv: string; dekAuthTag: string; provider: string; keyVersion?: string } | null = null;

    if (isEncryptionEnabled()) {
      const encResult = await uploadEvidenceMulterFile(file, 'node-attachments', node.groupId);
      keyMaterial = encResult.keyMaterial;
      attachmentData = {
        nodeId: id,
        fileName: encResult.fileName,
        fileType: encResult.fileType,
        fileSize: encResult.fileSize,
        storagePath: encResult.storagePath,
        category: category as AttachmentCategory,
        description: description || null,
        uploadedById: user.userId,
        contentSha256,
        encryptionMetadata: encResult.dataMeta as any, // {iv, authTag, version} only — no secret material
        isEncrypted: true,
        ...derived,
      };
    } else {
      const uploadResult = await storage.uploadMulterFile(file, 'node-attachments');
      attachmentData = {
        nodeId: id,
        fileName: uploadResult.fileName,
        fileType: uploadResult.fileType,
        fileSize: uploadResult.fileSize,
        storagePath: uploadResult.storagePath,
        category: category as AttachmentCategory,
        description: description || null,
        uploadedById: user.userId,
        contentSha256,
        ...derived,
      };
    }

    // Compute the retention FLOOR at freeze from the owning node's recordClass (+ VNDR uplift), so
    // retentionMin is never NULL (the column is NOT NULL).
    const retention = computeRetentionFloor();
    attachmentData.retentionMin = retention.retentionMin;
    attachmentData.retentionBasis = retention.retentionBasis;

    // Populate the INDEXED content-address too. `sha256` exists for exactly one
    // question: "do we already hold these bytes?", asked before storing an upload
    // again. If the WRITE path left it unset, every
    // new row would carry a NULL in the indexed column and the index would be inert on
    // precisely the rows that matter. The two columns are the same digest and
    // stay that way at ingest; they are separate because contentSha256 is chain-anchored and must not
    // be reindexed or rewritten, while this one is a lookup key that may be.
    attachmentData.sha256 = contentSha256;

    // Create the row and its mandatory ATTACHED audit entry atomically. The audit write acquires a
    // per-chain advisory lock, so it must ride inside a transaction. When encrypted, the per-record key row
    // is created in the same transaction and its id stamped onto perRecordKeyId.
    const attachment = await prisma.$transaction(async (tx) => {
      const created = await tx.nodeAttachment.create({
        data: attachmentData,
        include: {
          uploadedBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
        },
      });
      if (keyMaterial) {
        const key = await tx.evidenceEncryptionKey.create({
          data: {
            attachmentId: created.id,
            wrappedDek: keyMaterial.wrappedDek,
            dekIv: keyMaterial.dekIv,
            dekAuthTag: keyMaterial.dekAuthTag,
            provider: keyMaterial.provider,
            keyVersion: keyMaterial.keyVersion ?? null,
          },
        });
        await tx.nodeAttachment.update({ where: { id: created.id }, data: { perRecordKeyId: key.id } });
      }
      await createNodeAuditLog(
        id,
        'ATTACHED',
        extractAuditContext(req),
        'attachment',
        undefined,
        { attachmentId: created.id, fileName: created.fileName, category: created.category, contentSha256, fileSize: created.fileSize },
        tx,
        { contentSha256 } // anchor the plaintext hash as a canonical chain field, not just the blob
      );
      return created;
    });

    res.status(201).json({ attachment });
  } catch (error: any) {
    console.error('Error uploading attachment:', error);
    res.status(500).json({ error: error.message || 'Failed to upload attachment' });
  }
}

export async function downloadAttachmentHandler(req: Request, res: Response) {
  try {
    const { attachmentId } = req.params;
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // Metadata for the response headers (the verified-read choke point below loads its own record + tenant
    // and is the authoritative cross-tenant gate). Defense-in-depth: scope this pre-read
    // to the caller's tenant via node.groupId too, so a cross-tenant id 404s here identically and fileName/
    // fileType can never leak even if header-setting were ever moved ahead of the choke point. The deliberate
    // historical-version access is preserved — filtered only on deletedAt, NOT supersededById.
    const attachment = await prisma.nodeAttachment.findFirst({
      where: { id: attachmentId, deletedAt: null, node: { groupId: user.groupId } },
      select: { fileName: true, fileType: true, node: { select: { id: true, domainCode: true, orgUnitNodeId: true } } },
    });
    if (!attachment) {
      return res.status(404).json({ error: 'Attachment not found' });
    }
    // The owning node's private-floor and org-unit walls: a hidden node's file is not found either.
    if (await nodeHiddenFromReader(req, user.groupId, attachment.node)) {
      return res.status(404).json({ error: 'Attachment not found' });
    }
    // the bytes are the owning node's domain data. The download is gated like the LIST route,
    // so the floor wall and both locks govern the file itself.
    if (await denyUnreadableDomain(req, res, attachment.node.domainCode)) return;

    // EVERY read funnels through the single verify-on-read choke point. It recomputes sha256(plaintext)
    // vs the hash anchored in the immutable chain, quarantines on mismatch (409), and enforces the
    // crypto-shred terminal state (410). A raw decrypt/download could serve tampered
    // or shredded bytes unchecked.
    //
    // DELIBERATE HISTORICAL-VERSION ACCESS. This dedicated by-attachment-id route
    // INTENTIONALLY serves SUPERSEDED (historical) versions: it filters only on `deletedAt: null`, NOT on
    // `supersededById`. That is by design — addressing a specific attachment id is an explicit request for
    // THAT immutable version (audit / provenance / "show me what the record looked like at revision N"), and
    // it is still fully integrity-verified against the chain. The GENERIC storage route
    // (GET /api/storage/download/:path, via evidenceServeGate) 409s superseded records instead, because a
    // storage PATH means "give me the current file" and must redirect callers to the live version. The
    // asymmetry is intentional: id-addressed = versioned history (served), path-addressed = current-only
    // (409 SUPERSEDED). See routes/storageServeGate.ts.
    const { buffer } = await readVerifiedAttachment(attachmentId, extractAuditContext(req));

    res.setHeader('Content-Type', attachment.fileType);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(attachment.fileName)}"`);
    res.send(buffer);
  } catch (error) {
    if (error instanceof EvidenceIntegrityError) {
      // Non-suppressible: the record has been quarantined by the choke point. Never serve the bytes.
      return res.status(409).json({
        error: 'Evidence integrity check failed — record quarantined',
        code: error.code,
        attachmentId: error.attachmentId,
      });
    }
    if (error instanceof EvidenceShreddedError) {
      return res.status(410).json({
        error: 'Evidence was crypto-shredded and is permanently unreadable',
        code: error.code,
        attachmentId: error.attachmentId,
      });
    }
    if (error instanceof EvidenceLifecycleError && error.reason === 'NOT_FOUND') {
      return res.status(404).json({ error: 'Attachment not found' });
    }
    console.error('Error downloading attachment:', error);
    res.status(500).json({ error: 'Failed to download attachment' });
  }
}

export async function deleteAttachmentHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id, attachmentId } = req.params;

    // Fetch node to get domain code for permission check
    const existingNode = await nodeService.getNodeById(id, user.groupId);
    if (!existingNode) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    // Walls and org-unit write scope (./writeGate); no proposal action carries evidence, so no maker-checker.
    if (await refuseNodeWrite(req, res, user.groupId, [existingNode], { makerChecker: false })) return;

    // Authorize through the two-lock choke point (the accountable-human gate fires for agent writes; flag-off equivalent).
    const authz = await authorizeDomain(req, 'write', existingNode.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to delete attachments in ${existingNode.domainCode} domain`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) { req.actingAgentId = authz.actingAgentId; req.onBehalfOfUserId = authz.onBehalfOfUserId; }

    // the attachment must belong to the node the caller was authorized on. By id alone, write
    // on any node would let a caller delete an attachment of another node it could only read, and the DETACHED
    // audit row would land on the wrong node. A mismatch answers the same 404 as a missing id.
    const attachment = await prisma.nodeAttachment.findFirst({
      where: { id: attachmentId, nodeId: id },
    });

    if (!attachment) {
      return res.status(404).json({ error: 'Attachment not found' });
    }

    if (attachment.deletedAt) {
      return res.status(409).json({ error: 'Attachment already deleted' });
    }

    // SOFT-delete only. Evidence bytes are NEVER destroyed (no storage.delete, no row delete) —
    // they are retained for audit/restore. Set the tombstone and write a mandatory DETACHED audit
    // row atomically (the audit write needs a transaction for its per-chain advisory lock).
    await prisma.$transaction(async (tx) => {
      await tx.nodeAttachment.update({
        where: { id: attachmentId },
        data: { deletedAt: new Date(), deletedById: user.userId },
      });
      await createNodeAuditLog(
        id,
        'DETACHED',
        extractAuditContext(req),
        'attachment',
        { attachmentId, fileName: attachment.fileName, storagePath: attachment.storagePath },
        undefined,
        tx
      );
    });

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error deleting attachment:', error);
    res.status(500).json({ error: error.message || 'Failed to delete attachment' });
  }
}

/** Header the brain sends to name the agent it is acting as (mirrors shared.ts ACTING_AGENT_HEADER). */
const ACTING_AGENT_HEADER = 'x-acting-agent-id';

/** Map an EvidenceLifecycleError.reason onto its HTTP status for the lifecycle-write routes. */
function pruneErrorStatus(reason: string): number {
  if (reason === 'NOT_FOUND') return 404;
  if (reason === 'LEGAL_HOLD' || reason === 'ALREADY_DISPOSED' || reason === 'RETENTION_NOT_ELAPSED' || reason === 'CHAIN_BROKEN') {
    return 409;
  }
  if (reason === 'VERIFIER_ATTESTATION_MISSING') return 400;
  // Every other VERIFIER_* independence/attestation failure + the human write-lock denial → 403.
  if (reason.startsWith('VERIFIER_') || reason === 'WRITE_DENIED') return 403;
  return 500;
}

/**
 * POST /api/nodes/:id/attachments/:attachmentId/prune — the HTTP surface for a lifecycle WRITE op.
 * Faithfully exposes evidenceLifecycleService.pruneEvidence: it does NOT relax any check.
 *
 * The two-lock the service enforces:
 *   Lock B (machine, independent) — the caller MUST supply an independent verifier agent AND that verifier's
 *     own short-lived attestation token, minted at POST /omnivault/agents/:agentId/attest-verification
 *     (bound to `evidence-verify:PRUNE:<attachmentId>`). This route deliberately does NOT mint that token —
 *     minting it here would let the proposer forge its own verifier and defeat independence.
 *   Lock A (human write-lock) — evaluated inside pruneEvidence via PermissionService.can() (role =
 *     MIN(human, agent)), which respects OMNIVAULT_TWO_LOCK.
 *
 * Verifier attestations are not caller-mintable.
 * The generic /delegate route rejects `evidence-verify:*` reasons (RESERVED_REASON); the token can only
 * be minted at the dedicated attest-verification route, which requires the acting agent to BE the verifier
 * (actingAgentId === verifierAgentId) with an active grant — so a proposer/owner cannot mint the verifier's
 * token. Tokens are single-use (consumed on the first successful attestation). Known
 * limit: the mint proves identity + independence + single-use, not that a
 * machine-verification ALGORITHM ran — so the platform must not claim cryptographically-proven verification.
 */
export async function pruneAttachmentHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { attachmentId } = req.params;
    const { verifierAgentId, verifierAttestationToken } = req.body ?? {};
    if (typeof verifierAgentId !== 'string' || !verifierAgentId.trim()) {
      return res.status(400).json({ error: 'verifierAgentId is required' });
    }
    if (typeof verifierAttestationToken !== 'string' || !verifierAttestationToken.trim()) {
      return res.status(400).json({ error: 'verifierAttestationToken is required' });
    }

    // The owning node's read walls first: evidence on a node the caller cannot read is not found.
    const owner = await prisma.nodeAttachment.findFirst({
      where: { id: attachmentId, node: { groupId: user.groupId } },
      select: { node: { select: { id: true, domainCode: true, orgUnitNodeId: true } } },
    });
    if (owner && (await nodeHiddenFromReader(req, user.groupId, owner.node))) {
      return res.status(404).json({ error: 'Attachment not found' });
    }
    if (owner && !(await nodesInWriteScope(req, [owner.node]))) {
      return res.status(403).json(ORG_SCOPE_WRITE_DENIED);
    }

    // Build the FULL HumanPrincipal the two-lock can() expects (same shape as shared.ts authorizeDomain).
    const reqUser = (req as any).user;
    const human: HumanPrincipal = {
      userId: user.userId,
      groupId: user.groupId,
      role: user.role,
      isPlatformStaff: !!reqUser?.isPlatformStaff,
      orgUnitScopeNodeId: reqUser?.orgUnitScopeNodeId ?? null,
    };

    // Proposer agent — resolved server-side from the acting-agent header (never trust the client for the
    // principal). Absent header → human-direct (agent = null). A named-but-invalid agent → 403.
    const resolved = await resolveActingAgent(req.headers[ACTING_AGENT_HEADER] as string | undefined, human);
    if (resolved.denyReason) {
      return res.status(403).json({ error: 'Access denied', reason: resolved.denyReason });
    }

    // this lane calls can() directly (via pruneEvidence →
    // assertWriteAllowed), NOT through authorizeDomain — so the MACHINE_UNATTRIBUTED deny there
    // cannot reach it. Same rule, same seam: an evidence-DESTROYING machine write must name its
    // proposer agent; omission must not collapse onto the key owner's ADMIN Lock A.
    if (!resolved.agent && (req as any).apiKey) {
      return res.status(403).json({ error: 'Access denied', reason: 'MACHINE_UNATTRIBUTED' });
    }

    const result = await pruneEvidence(attachmentId, {
      human,
      agent: resolved.agent,
      verifierAgentId: verifierAgentId.trim(),
      verifierAttestationToken: verifierAttestationToken.trim(),
      context: extractAuditContext(req),
    });

    return res.status(200).json({ result });
  } catch (error) {
    if (error instanceof EvidenceLifecycleError) {
      const status = pruneErrorStatus(error.reason);
      return res.status(status).json({ error: error.message, reason: error.reason });
    }
    console.error('Error pruning attachment:', error);
    return res.status(500).json({ error: 'Failed to prune attachment' });
  }
}

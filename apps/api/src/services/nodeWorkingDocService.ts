/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * NodeWorkingDocService — the MUTABLE living working document per node.
 *
 * The editable counterpart to the immutable evidence engine (NodeAttachment). ONE working doc per
 * node (1:1), on ANY node regardless of recordClass (working doc
 * AND evidence are BOTH per node — recordClass governs evidence-lifecycle treatment, not working-doc
 * capability). The lifecycle:
 *
 *   checkout → edit → check-in
 *
 * AUTHORIZATION: every WRITE handler (checkout / check-in / freeze) is authorized at the ROUTE
 * layer through the two-lock choke point `authorizeDomain(req,'write',domainCode,id)` — the same gate the
 * sibling attachment routes use — so the acting agent is minted server-side and the CHECKIN/ATTACHED audit
 * row carries dual-principal provenance. With OMNIVAULT_TWO_LOCK OFF that choke point short-circuits to the
 * ordinary human write-lock (checkDomainPermission), so behaviour is byte-identical; when the flag flips ON
 * it enforces the MIN(human, agent) intersection + the accountable-human rule, in lock-step with the attachment surface. This is the
 * ORDINARY write-lock, NOT the heavy independent-verifier two-lock (that governs freeze-that-supersedes /
 * prune on immutable records). The service therefore does not run its own human-only permission check —
 * it trusts the route's authorization and focuses on tenant scoping and the lock/versioning invariants. Check-in bumps `version`, recomputes contentSha256 = sha256(body plaintext), and in
 * the SAME transaction anchors a hash-chained CHECKIN audit row (verify-on-read treats CHECKIN as an
 * anchor). Promotion of a working doc to a frozen evidence record is a separate (later) concern and lives
 * on NodeAttachment; `frozenAttachmentId` points at the last promoted snapshot.
 */
import crypto from 'crypto';
import { AttachmentCategory, RetentionBasis, Role } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { createNodeAuditLog, type AuditLogContext } from './auditService';
import { storage } from './storage';
import {
  isEncryptionEnabled,
  uploadEncryptedFile,
  splitEvidenceMetadata,
} from './storage/encryptedStorage';
import { computeRetentionFloor } from './evidenceRetentionPolicy';

/**
 * The caller's identity for a working-doc mutation. `human` carries the accountable person the route already
 * authorized (via authorizeDomain); `agentId` is the acting agent (dual-principal provenance), minted
 * server-side by the two-lock gate, or null on a human-direct edit; `context` is the audit context for the
 * emitted CHECKIN chain row.
 */
export interface WorkingDocPrincipals {
  human: { userId: string; groupId: string; role: Role };
  agentId?: string | null;
  context: AuditLogContext;
}

/**
 * Typed working-doc error (mirrors EvidenceLifecycleError's reason+message shape). The route layer maps
 * each `reason` to an HTTP status.
 */
export class WorkingDocError extends Error {
  constructor(
    public readonly reason:
      | 'NODE_NOT_FOUND'
      | 'CHECKOUT_CONFLICT'
      | 'FORBIDDEN'
      | 'NOTHING_TO_FREEZE',
    message: string
  ) {
    super(message);
    this.name = 'WorkingDocError';
  }
}

const sha256 = (s: string): string => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

/**
 * Load the owning node for a working-doc operation. Scoped to the caller's tenant: a foreign-tenant
 * node resolves to NODE_NOT_FOUND (404, never 403 — a 403 would confirm the node exists), matching
 * how the node PATCH path scopes by groupId.
 *
 * There is deliberately NO recordClass check here (no CONTROLLED_DOCUMENT-only refusal):
 * a node carries a working doc AND attached evidence BOTH — recordClass routes
 * evidence-lifecycle treatment/retention, it does not gate working-doc capability.
 *
 * Exported so the route layer can resolve the node's domainCode (for authorizeDomain) BEFORE the service
 * runs — the tenant gate is applied once at that point and again defensively here.
 */
export async function loadWorkingDocNode(nodeId: string, callerGroupId: string) {
  const node = await prisma.node.findFirst({
    where: { id: nodeId, groupId: callerGroupId },
    select: { id: true, omnitrexId: true, groupId: true, domainCode: true, recordClass: true, orgUnitNodeId: true },
  });
  if (!node) {
    throw new WorkingDocError('NODE_NOT_FOUND', `Node ${nodeId} not found`);
  }
  return node;
}

/** Whether the current lock is held by THIS principal (same human + same acting agent). */
function heldBySamePrincipal(
  doc: { checkedOutById: string | null; checkedOutByAgentId: string | null },
  principals: WorkingDocPrincipals
): boolean {
  return (
    doc.checkedOutById === principals.human.userId &&
    (doc.checkedOutByAgentId ?? null) === (principals.agentId ?? null)
  );
}

/**
 * Read the node's working doc (or null if none exists yet). Gates on the node belonging to the
 * caller's tenant; any recordClass may carry a working doc.
 */
export async function getWorkingDoc(nodeId: string, callerGroupId: string) {
  await loadWorkingDocNode(nodeId, callerGroupId);
  return prisma.nodeWorkingDoc.findUnique({ where: { nodeId } });
}

/**
 * Acquire the checkout lock on the node's working doc. Authorization (the ordinary write-lock, two-lock
 * aware) is enforced at the route via authorizeDomain BEFORE this runs. Rejects if the doc is already
 * checked out by a DIFFERENT principal (re-checkout by the same principal is idempotent — it refreshes
 * checkedOutAt).
 */
export async function checkoutWorkingDoc(nodeId: string, principals: WorkingDocPrincipals) {
  await loadWorkingDocNode(nodeId, principals.human.groupId);

  const existing = await prisma.nodeWorkingDoc.findUnique({ where: { nodeId } });
  if (existing?.checkedOutById && !heldBySamePrincipal(existing, principals)) {
    throw new WorkingDocError(
      'CHECKOUT_CONFLICT',
      `Working document for node ${nodeId} is already checked out by another principal`
    );
  }

  const now = new Date();
  const lock = {
    checkedOutById: principals.human.userId,
    checkedOutByAgentId: principals.agentId ?? null,
    checkedOutAt: now,
  };

  // Create-on-first-checkout (empty body, version 1) so the lock is durable even before the first edit;
  // otherwise just stamp the lock onto the existing row.
  if (!existing) {
    return prisma.nodeWorkingDoc.create({
      data: {
        nodeId,
        body: '',
        version: 1,
        contentSha256: sha256(''),
        ...lock,
        createdById: principals.human.userId,
        modifiedById: principals.human.userId,
      },
    });
  }
  return prisma.nodeWorkingDoc.update({ where: { nodeId }, data: lock });
}

/**
 * Commit a new body under the checkout. Authorization (two-lock aware) is enforced at the route via
 * authorizeDomain BEFORE this runs; rejects if the doc is currently checked out by a DIFFERENT principal,
 * then (create-on-first-checkin | bump version), recomputes contentSha256, clears the checkout lock, and —
 * in the SAME transaction — anchors a hash-chained CHECKIN audit row carrying that contentSha256 (so
 * verify-on-read can trust the doc's state).
 */
export async function checkinWorkingDoc(
  nodeId: string,
  body: string,
  principals: WorkingDocPrincipals
) {
  await loadWorkingDocNode(nodeId, principals.human.groupId);

  const existing = await prisma.nodeWorkingDoc.findUnique({ where: { nodeId } });
  if (existing?.checkedOutById && !heldBySamePrincipal(existing, principals)) {
    throw new WorkingDocError(
      'CHECKOUT_CONFLICT',
      `Working document for node ${nodeId} is checked out by another principal; cannot check in`
    );
  }

  const contentSha256 = sha256(body);

  return prisma.$transaction(async (tx) => {
    let doc;
    if (!existing) {
      // First check-in with no prior checkout row — create at version 1.
      doc = await tx.nodeWorkingDoc.create({
        data: {
          nodeId,
          body,
          version: 1,
          contentSha256,
          checkedOutById: null,
          checkedOutByAgentId: null,
          checkedOutAt: null,
          createdById: principals.human.userId,
          modifiedById: principals.human.userId,
        },
      });
    } else {
      doc = await tx.nodeWorkingDoc.update({
        where: { nodeId },
        data: {
          body,
          version: { increment: 1 },
          contentSha256,
          // Clear the checkout lock on successful check-in.
          checkedOutById: null,
          checkedOutByAgentId: null,
          checkedOutAt: null,
          modifiedById: principals.human.userId,
        },
      });
    }

    // Anchor the plaintext content hash into the immutable hash-chain (CHECKIN is a verify-on-read
    // anchor). contentSha256 MUST be passed so the row anchors; the audit write rides on `tx` so the
    // per-chain advisory lock is held for the whole check-in.
    await createNodeAuditLog(
      nodeId,
      'CHECKIN',
      principals.context,
      'workingDoc',
      undefined,
      { workingDocId: doc.id, version: doc.version, contentSha256 },
      tx,
      { contentSha256 }
    );

    return doc;
  });
}

/**
 * FREEZE: snapshot the node's CURRENT working-doc body into a fresh IMMUTABLE evidence
 * NodeAttachment via the exact evidence attach pipeline, and repoint `NodeWorkingDoc.frozenAttachmentId` at it.
 * A freeze is a CHECKPOINT, not a lock — the living doc keeps evolving after it. Every freeze is the plain
 * ATTACHED path (a new immutable record); the frozen snapshots accumulate as history and `frozenAttachmentId`
 * tracks the NEWEST. It is NOT a supersede (no independent-verifier two-lock) — the ordinary write-lock
 * (authorizeDomain at the route, two-lock aware), same as check-in.
 *
 * Reuse of the evidence attach primitives (attachments.ts `uploadAttachmentHandler`), so the frozen record is
 * verify-on-read compatible:
 *   • contentSha256 = sha256(body plaintext) captured BEFORE encryption (same anchor as attach/check-in).
 *   • encryption: when enabled, `uploadEncryptedFile` + `splitEvidenceMetadata` — the buffer twin of the
 *     multer-only `uploadEvidenceMulterFile` (encryptFile → storage.uploadFile → split); {iv,authTag,version}
 *     lands on NodeAttachment.encryptionMetadata and the wrapped DEK in the EvidenceEncryptionKey registry.
 *     Plaintext path uses `storage.uploadFile` (buffer twin of `uploadMulterFile`).
 *   • `computeRetentionFloor()` for retentionMin/retentionBasis (the column is NOT NULL).
 *   • one `prisma.$transaction`: create NodeAttachment (+ EvidenceEncryptionKey + perRecordKeyId when
 *     encrypted) and a hash-chained `ATTACHED` audit row anchoring contentSha256 — exactly as attach does.
 */
export async function freezeWorkingDoc(nodeId: string, principals: WorkingDocPrincipals) {
  const node = await loadWorkingDocNode(nodeId, principals.human.groupId);

  const workingDoc = await prisma.nodeWorkingDoc.findUnique({ where: { nodeId } });
  if (!workingDoc || workingDoc.body.length === 0) {
    throw new WorkingDocError(
      'NOTHING_TO_FREEZE',
      `Node ${nodeId} has no working-document content to freeze`
    );
  }

  // Snapshot the CURRENT body. Hash the plaintext bytes BEFORE any encryption (survives key rotation) —
  // identical to the attach/check-in anchor, so verify-on-read binds the served bytes to this value.
  const bytes = Buffer.from(workingDoc.body, 'utf8');
  const contentSha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  // Content-type-aware snapshot: an HTML body freezes as
  // text/html; everything else stays the markdown default.
  const isHtml = /^\s*<(!doctype\s+html|html[\s>])/i.test(workingDoc.body);
  const fileName = `${node.omnitrexId}-workingdoc-v${workingDoc.version}.${isHtml ? 'html' : 'md'}`;
  const contentType = isHtml ? 'text/html' : 'text/markdown';

  // Store the bytes with the SAME encryption + storagePath conventions the attach path uses (bytes are
  // uploaded OUTSIDE the transaction, exactly as uploadAttachmentHandler does).
  let attachmentData: any = {
    nodeId,
    fileName,
    fileType: contentType,
    fileSize: bytes.length,
    category: AttachmentCategory.EVIDENCE,
    description: null,
    uploadedById: principals.human.userId,
    contentSha256,
    version: workingDoc.version,
  };
  let keyMaterial:
    | { wrappedDek: string; dekIv: string; dekAuthTag: string; provider: string; keyVersion?: string }
    | null = null;

  if (isEncryptionEnabled()) {
    const enc = await uploadEncryptedFile(bytes, { category: 'node-attachments', fileName, contentType }, node.groupId);
    const split = splitEvidenceMetadata(enc.encryptionMetadata);
    keyMaterial = split.keyMaterial;
    attachmentData = {
      ...attachmentData,
      fileType: enc.fileType,
      fileSize: enc.fileSize,
      storagePath: enc.storagePath,
      encryptionMetadata: split.dataMeta as any, // {iv, authTag, version} only — no secret material
      isEncrypted: true,
    };
  } else {
    const up = await storage.uploadFile(bytes, { category: 'node-attachments', fileName, contentType });
    attachmentData = {
      ...attachmentData,
      fileType: up.fileType,
      fileSize: up.fileSize,
      storagePath: up.storagePath,
    };
  }

  // Retention floor at freeze (never NULL). Every frozen snapshot is itself an A.5.33 record.
  const retention = computeRetentionFloor();
  attachmentData.retentionMin = retention.retentionMin;
  attachmentData.retentionBasis = retention.retentionBasis as RetentionBasis;

  // One transaction: create the immutable record (+ key row when encrypted), anchor its ATTACHED chain row,
  // and repoint the living doc's frozenAttachmentId at the newest snapshot (bump modifiedById).
  const { attachment, workingDoc: updatedDoc } = await prisma.$transaction(async (tx) => {
    const created = await tx.nodeAttachment.create({
      data: attachmentData,
      include: {
        uploadedBy: { select: { id: true, firstName: true, lastName: true, email: true } },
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
    // Anchor the plaintext hash as a canonical chain field (verify-on-read anchor), on `tx` so the
    // per-chain advisory lock is held for the whole freeze — identical to the attach handler.
    await createNodeAuditLog(
      nodeId,
      'ATTACHED',
      principals.context,
      'attachment',
      undefined,
      { attachmentId: created.id, fileName: created.fileName, category: created.category, contentSha256, fileSize: created.fileSize, frozenFromWorkingDocVersion: workingDoc.version },
      tx,
      { contentSha256 }
    );
    const doc = await tx.nodeWorkingDoc.update({
      where: { nodeId },
      data: { frozenAttachmentId: created.id, modifiedById: principals.human.userId },
    });
    return { attachment: created, workingDoc: doc };
  });

  return { attachment, workingDoc: updatedDoc };
}

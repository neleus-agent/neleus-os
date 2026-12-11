/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * EvidenceLifecycleService (the evidence engine) — the immutable-evidence core.
 *
 * Two responsibilities, both hanging off the append-only NodeAuditLog hash-chain (the root of trust):
 *
 *   READ SIDE  — `readVerifiedAttachment`: the SINGLE verified-read choke point. Recomputes sha256 of the
 *                served plaintext and compares it to the value anchored in the immutable chain
 *                (NodeAttachment.contentSha256 / the ATTACHED chain row). Match → serve. Mismatch →
 *                QUARANTINE (a non-suppressible chain row + a fail-fast cache row) and throw. Also enforces
 *                the crypto-shred terminal state (key destroyed → unreadable).
 *
 *   WRITE SIDE — `supersedeEvidence` / `pruneEvidence` / `shredEvidence`: anti-burial two-lock. A change to
 *                a frozen record is proposed, MACHINE-VERIFIED by an INDEPENDENT agent (≠ proposer, ≠ the
 *                agent that authored the replacement), and executed ONLY when both that verification PASSES
 *                and PermissionService.can() grants the human write lock (role = MIN(human, agent)). No
 *                record is ever overwritten: supersede stamps the prior row + INSERTs the new one; prune
 *                requires retention elapsed + no legal hold; shred destroys the per-record key, never bytes.
 *
 * DESIGN NOTE: there is deliberately NO durable propose/verify queue
 * table (the schema does not add one). propose → verify → execute run synchronously in one call with
 * the independent-verifier agent supplied by the caller; the DURABLE record is the SUPERSEDE/PRUNE/SHRED
 * chain row (which binds proposer, verifier, and both content hashes). A durable async maker-checker queue
 * (à la Proposal) is a possible richer design if the verifier must act in a separate session.
 */
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { can, type HumanPrincipal, type ActingAgent } from './permissionService';
import { createNodeAuditLog, auditAccessDenied, type AuditLogContext } from './auditService';
import { verifyNodeAuditChain, computeEntryHash, nodeAuditPayload, GENESIS, type NodeAuditRow } from './auditChain';
import { storage } from './storage';
import {
  downloadDecryptedFile,
  mergeEvidenceMetadata,
  type EvidenceDataMetadata,
  type EvidenceKeyMaterial,
} from './storage/encryptedStorage';
import type { EncryptedFileMetadata } from './encryptionService';
import { EvidenceIntegrityError, EvidenceShreddedError } from './evidenceErrors';
import { computeRetentionFloor } from './evidenceRetentionPolicy';

// The chain rows that ANCHOR an attachment's plaintext hash into the HMAC chain (the frozen source of truth).
const ANCHOR_ACTIONS = ['ATTACHED', 'CHECKIN', 'SUPERSEDE'] as const;

// ── Principals ────────────────────────────────────────────────────────────────
export interface LifecyclePrincipals {
  /** The accountable human whose write lock is evaluated by PermissionService.can(). */
  human: HumanPrincipal;
  /** The PROPOSING agent, or null for a human-direct proposal. */
  agent: ActingAgent | null;
  /** The INDEPENDENT machine-verifier agent (must differ from the proposer and the replacement's author). */
  verifierAgentId: string;
  /**
   * The short-lived, SINGLE-USE attestation token minted by the verifier agent's own context (an
   * AgentDelegation whose agentId = verifierAgentId, tenant-scoped, whose `reason` binds THIS operation —
   * `evidence-verify:<ACTION>:<id>`). The recorded verifierAgentId must be PROVEN, not asserted, and the
   * token cannot be forged: it can only come from delegationService.mintVerifierAttestation (the generic
   * mint refuses evidence-verify:* reasons), and assertVerifierAttestation consumes it so it cannot be
   * replayed.
   */
  verifierAttestationToken: string;
  /** Audit context for the emitted chain rows (carries dual-principal provenance). */
  context: AuditLogContext;
}

/** The exact `reason` a verifier attestation token must carry to be accepted for an operation. */
export function verifierBinding(action: 'SUPERSEDE' | 'PRUNE' | 'SHRED', attachmentId: string): string {
  return `evidence-verify:${action}:${attachmentId}`;
}

export class EvidenceLifecycleError extends Error {
  constructor(public readonly reason: string, message: string) {
    super(message);
    this.name = 'EvidenceLifecycleError';
  }
}

// ================================================================================
// READ SIDE — verify-on-read choke point
// ================================================================================

/**
 * The single verified-read path for evidence content. Every consumer (HTTP download, future agent
 * grounding read) MUST funnel through this — it is where integrity is proven against the immutable chain.
 *
 * NOTE (verify-on-read proves integrity, NOT safety-to-execute): a verified file is untampered vs. what
 * was attested; the prompt-injection / safe-to-ingest defence is a separate concern, not this function's.
 */
export async function readVerifiedAttachment(
  attachmentId: string,
  context: AuditLogContext
): Promise<{ buffer: Buffer; groupId: string; nodeId: string }> {
  const att = await prisma.nodeAttachment.findFirst({
    where: { id: attachmentId, deletedAt: null },
    include: { node: { select: { groupId: true, recordClass: true } }, evidenceKey: true, quarantine: true },
  });
  if (!att) throw new EvidenceLifecycleError('NOT_FOUND', `Attachment ${attachmentId} not found`);
  const groupId = att.node.groupId;

  // cross-tenant authorization (IDOR fix). This record is addressed by id ALONE, so the
  // requester's tenant MUST own it. context.groupId is the AUTHENTICATED requester's group; every real
  // caller — the two HTTP download routes (extractAuditContext(req)) and the internal supersede/prune/shred
  // restore-checks (the acting tenant's context) — supplies a group that EQUALS att.node.groupId for a
  // legitimate request. A mismatch is a cross-tenant reach → NOT_FOUND (existence-hiding: the caller cannot
  // distinguish "no such record" from "not yours"). This precedes the quarantine/shred checks below so a
  // cross-tenant caller learns nothing about the record's integrity state either. Fail-closed by design.
  if (context.groupId !== groupId) {
    throw new EvidenceLifecycleError('NOT_FOUND', `Attachment ${attachmentId} not found`);
  }

  // Fail-fast: a quarantine row means integrity already failed — never re-serve, don't even re-read bytes.
  // (Acknowledgement is triage metadata for the operator queue; it does NOT re-enable serving — integrity
  // cannot be "acknowledged away".)
  // REMEDIATION OF A QUARANTINED RECORD IS CRYPTO-SHRED ONLY, BY DESIGN. Supersede is
  // deliberately NOT available: supersedeEvidence runs an independent restore-check (assertRestorable) on the
  // PRIOR record, which funnels back through THIS choke point and throws on the quarantine row — so a
  // tampered record can never be silently "replaced" (that would bury the tamper without an intact before-
  // image to anchor the anti-burial diff against). The only forward paths for a quarantined record are:
  // crypto-shred (terminal erase of the key) or leave it quarantined pending forensic review. See
  // supersedeEvidence for the enforcing check.
  if (att.quarantine) {
    throw new EvidenceIntegrityError(att.id, att.quarantine.expectedSha256, att.quarantine.actualSha256);
  }

  try {
    // The FROZEN source of truth is the HMAC chain, not the mutable NodeAttachment.contentSha256
    // column. Resolve + authenticate the anchoring chain row and verify plaintext against THAT (and assert
    // the column equals it — column-vs-chain drift is tamper). Returns null only for a legacy, non-evidence
    // row with no anchor (back-compat serve); throws (fail-closed) for evidence with no verifiable anchor.
    const expected = await resolveChainAnchorHash(att);

    let buffer: Buffer;
    if (att.isEncrypted && (att.encryptionMetadata || att.evidenceKey)) {
      let fullMeta: EncryptedFileMetadata;
      if (att.evidenceKey) {
        // Split shape: secret key material in EvidenceEncryptionKey, {iv,authTag,version} on the row.
        if (att.evidenceKey.destroyedAt) {
          throw new EvidenceShreddedError(
            att.id,
            att.evidenceKey.destroyedAt,
            att.evidenceKey.copyDestructionAttestedAt == null
          );
        }
        const dataMeta = att.encryptionMetadata as unknown as EvidenceDataMetadata;
        const keyMaterial: EvidenceKeyMaterial = {
          wrappedDek: att.evidenceKey.wrappedDek,
          dekIv: att.evidenceKey.dekIv,
          dekAuthTag: att.evidenceKey.dekAuthTag,
          provider: att.evidenceKey.provider,
          keyVersion: att.evidenceKey.keyVersion ?? undefined,
        };
        fullMeta = mergeEvidenceMetadata(dataMeta, keyMaterial);
      } else {
        // Legacy inline shape (pre-split): the full wrapped key still lives in encryptionMetadata.
        fullMeta = att.encryptionMetadata as unknown as EncryptedFileMetadata;
      }
      // decryptFile recomputes sha256(plaintext) vs the CHAIN-anchored hash and throws on drift.
      buffer = await downloadDecryptedFile(att.storagePath, fullMeta, groupId, {
        expectedSha256: expected,
        attachmentId: att.id,
      });
    } else {
      // Plaintext evidence — verify here (there is no decrypt step to fold the check into).
      const result = await storage.download(att.storagePath);
      buffer = result.buffer;
      if (expected) {
        const actual = crypto.createHash('sha256').update(buffer).digest('hex');
        if (actual !== expected) {
          throw new EvidenceIntegrityError(att.id, expected, actual);
        }
      }
    }
    return { buffer, groupId, nodeId: att.nodeId };
  } catch (err) {
    if (err instanceof EvidenceIntegrityError) {
      await quarantineAttachment(att.id, att.nodeId, groupId, err, context);
    }
    throw err;
  }
}

/**
 * Resolve the plaintext hash ANCHORED in the immutable HMAC chain for this attachment, and prove it
 * is authentic. Steps:
 *   1. Find the latest ATTACHED/CHECKIN/SUPERSEDE NodeAuditLog row that names this attachment.
 *   2. Authenticate that row against the HMAC key (single-row entryHash recompute) — forging the anchored
 *      hash requires the secret AUDIT_CHAIN_KEY (fail-closed).
 *   3. The chain-bound hash = the dedicated contentSha256 field (current rows) or, for legacy rows where that
 *      column is null, the HMAC-bound `newValue.contentSha256` blob (which IS in the hashed payload).
 *   4. Assert the mutable NodeAttachment.contentSha256 column EQUALS the chain value — column-vs-chain drift
 *      means someone edited the column (tamper) → integrity failure.
 * Returns the chain-bound hash to verify plaintext against. Throws EvidenceIntegrityError on any tamper or
 * (fail-closed) when an EVIDENCE-category / RECORD-class attachment has no verifiable anchor. Returns null ONLY for a
 * genuinely legacy, non-evidence row with neither an anchor nor a column hash (served unverified for compat).
 */
async function resolveChainAnchorHash(att: {
  id: string;
  contentSha256: string | null;
  category: string;
  node: { groupId: string; recordClass: string };
}): Promise<string | null> {
  const isEvidence = att.category === 'EVIDENCE' || att.node.recordClass === 'RECORD';

  // Scope by tenant + bound the scan. The chain is per-groupId, so an attachment's
  // anchor is ALWAYS in its own tenant — a cross-tenant `newValue contains` would be an unbounded,
  // non-indexable full-table LIKE scan on the hot verify-on-read path. Filtering on `groupId` lets the query ride
  // the @@index([groupId, seq]) composite (equality on groupId + seq-desc ordering), and `take` caps the
  // worst case. ANCHOR_ACTIONS rows that name a specific attachment id within one tenant are few (one
  // ATTACHED + a handful of CHECKIN/SUPERSEDE), so the most-recent 50 always contain the real anchor while
  // the `newValue contains` LIKE is only a residual filter over an index-bounded row set, not a scan.
  const rows = await prisma.nodeAuditLog.findMany({
    where: {
      groupId: att.node.groupId,
      action: { in: [...ANCHOR_ACTIONS] as any },
      entryHash: { not: null },
      newValue: { contains: att.id },
    },
    orderBy: { seq: 'desc' },
    take: 50,
  });
  let anchor: (typeof rows)[number] | null = null;
  for (const r of rows) {
    let nv: any;
    try { nv = r.newValue ? JSON.parse(r.newValue) : null; } catch { nv = null; }
    if (nv && (nv.attachmentId === att.id || nv.newAttachmentId === att.id)) { anchor = r; break; }
  }

  if (!anchor) {
    // Fail-closed: evidence with no verifiable anchor — OR a populated column with NO backing chain row
    // (a column written without a chain anchor is itself a tamper signal) — must refuse, never serve blind.
    if (isEvidence || att.contentSha256) {
      throw new EvidenceIntegrityError(att.id, att.contentSha256 ?? 'NO_ANCHOR', 'NO_CHAIN_ANCHOR');
    }
    return null; // genuinely legacy + non-evidence + no column hash → unverifiable, serve for back-compat
  }

  // Authenticate the anchor row itself against the HMAC key (single-row proof; whole-chain walk not needed).
  const recomputed = computeEntryHash(anchor.prevHash ?? GENESIS, nodeAuditPayload(anchor as unknown as NodeAuditRow));
  if (recomputed !== anchor.entryHash) {
    throw new EvidenceIntegrityError(att.id, anchor.contentSha256 ?? 'CHAIN', 'CHAIN_TAMPER');
  }

  // The chain-bound hash: dedicated field (current rows) else the HMAC-bound newValue blob (legacy rows).
  let chainSha: string | null = anchor.contentSha256 ?? null;
  if (!chainSha) {
    try { chainSha = (JSON.parse(anchor.newValue as string).contentSha256 as string) ?? null; } catch { chainSha = null; }
  }
  if (!chainSha) {
    if (isEvidence) throw new EvidenceIntegrityError(att.id, 'NO_ANCHOR_HASH', 'NO_ANCHOR_HASH');
    return null;
  }

  // The mutable column must equal the frozen chain value.
  if (att.contentSha256 !== chainSha) {
    throw new EvidenceIntegrityError(att.id, chainSha, att.contentSha256 ?? 'NULL_COLUMN');
  }
  return chainSha;
}

/**
 * Record a quarantine: the NON-SUPPRESSIBLE immutable QUARANTINE chain row (expected vs actual) plus the
 * mutable fail-fast cache row, atomically. Scoped to the attachment's tenant regardless of the reader's.
 */
async function quarantineAttachment(
  attachmentId: string,
  nodeId: string,
  groupId: string,
  err: EvidenceIntegrityError,
  context: AuditLogContext
): Promise<void> {
  const auditContext: AuditLogContext = { ...context, groupId };
  await prisma.$transaction(async (tx) => {
    await tx.evidenceQuarantine.upsert({
      where: { attachmentId },
      create: {
        attachmentId,
        groupId,
        expectedSha256: err.expectedSha256,
        actualSha256: err.actualSha256,
      },
      update: { actualSha256: err.actualSha256, detectedAt: new Date() },
    });
    await createNodeAuditLog(
      nodeId,
      'QUARANTINE',
      auditContext,
      'attachment',
      undefined,
      { attachmentId, expectedSha256: err.expectedSha256, actualSha256: err.actualSha256 },
      tx,
      { contentSha256: err.expectedSha256 }
    );
  });
}

// ================================================================================
// WRITE SIDE — supersede / prune / shred two-lock
// ================================================================================

/**
 * Independence + AUTHENTICITY guard. The verifier must (a) differ from the proposer and the replacement
 * author (independence, enforced in code) AND (b) present a short-lived attestation token bound to THIS
 * operation (an AgentDelegation whose agentId = verifier, tenant-scoped, reason = `evidence-verify:<ACTION>:<id>`).
 * This proves IDENTITY binding, NOT that a machine-verification actually ran.
 *
 * The attestation is not forgeable via the generic mint path.
 *   (a) the GENERIC mintDelegation route REFUSES any `evidence-verify:*` reason (RESERVED_REASON), so an
 *       agent's own human owner cannot mint the verifier's token there;
 *   (b) attestation tokens are produced ONLY by the dedicated verifier-side act
 *       (delegationService.mintVerifierAttestation via POST /omnivault/agents/:agentId/attest-verification),
 *       which requires the caller to BE the verifier agent's context (acting-agent = verifier + an active
 *       grant to operate it) — a proposer/owner acting directly cannot mint it; and
 *   (c) the token is SINGLE-USE — assertVerifierAttestation consumes (revokes) it on success, so a replay is
 *       rejected the second time.
 * This is identity-bound, verifier-context, single-use attestation. It still proves IDENTITY + INDEPENDENCE
 * binding, NOT yet that a machine-verification algorithm actually ran (recording that result inside the
 * verifier-side mint remains future work); the platform must scope its claims accordingly.
 */
async function resolveIndependentVerifier(
  p: LifecyclePrincipals,
  action: 'SUPERSEDE' | 'PRUNE' | 'SHRED',
  attachmentId: string,
  replacementAuthorAgentId: string | null,
  groupId: string
): Promise<void> {
  const verifierAgentId = p.verifierAgentId;
  const proposerAgentId = p.agent?.id ?? null;
  if (proposerAgentId && verifierAgentId === proposerAgentId) {
    throw new EvidenceLifecycleError('VERIFIER_IS_PROPOSER', 'The verifier agent must differ from the proposer');
  }
  if (replacementAuthorAgentId && verifierAgentId === replacementAuthorAgentId) {
    throw new EvidenceLifecycleError('VERIFIER_IS_AUTHOR', 'The verifier agent must differ from the record author');
  }
  const verifier = await prisma.agent.findUnique({
    where: { id: verifierAgentId },
    select: { id: true, enabled: true, groupId: true },
  });
  if (!verifier || !verifier.enabled) {
    throw new EvidenceLifecycleError('VERIFIER_INVALID', 'The verifier agent is unknown or disabled');
  }
  if (verifier.groupId == null || verifier.groupId !== groupId) {
    throw new EvidenceLifecycleError('VERIFIER_TENANT', 'The verifier agent is not in this tenant');
  }
  await assertVerifierAttestation(p.verifierAttestationToken, verifierAgentId, groupId, action, attachmentId);
}

/**
 * Prove the recorded verifier actually attested THIS operation via its own short-lived minted token,
 * then CONSUME it. The attestation is SINGLE-USE — on success we atomically revoke the token
 * (guarded on revokedAt=null) so a replay of the same token is rejected the second time (as REVOKED). The
 * consume is a conditional updateMany: exactly one caller wins the race; a loser (count 0) is treated as an
 * already-consumed replay and rejected.
 */
async function assertVerifierAttestation(
  token: string,
  verifierAgentId: string,
  groupId: string,
  action: 'SUPERSEDE' | 'PRUNE' | 'SHRED',
  attachmentId: string
): Promise<void> {
  const raw = token?.trim();
  if (!raw) {
    throw new EvidenceLifecycleError('VERIFIER_ATTESTATION_MISSING', 'A verifier attestation token is required');
  }
  const tokenHash = crypto.createHash('sha256').update(raw).digest('hex');
  const row = await prisma.agentDelegation.findUnique({
    where: { tokenHash },
    select: { agentId: true, groupId: true, expiresAt: true, revokedAt: true, reason: true },
  });
  if (!row) throw new EvidenceLifecycleError('VERIFIER_ATTESTATION_INVALID', 'Attestation token is unknown or forged');
  if (row.revokedAt) throw new EvidenceLifecycleError('VERIFIER_ATTESTATION_REVOKED', 'Attestation token was already used or revoked');
  if (row.expiresAt.getTime() <= Date.now()) throw new EvidenceLifecycleError('VERIFIER_ATTESTATION_EXPIRED', 'Attestation token has expired');
  if (row.agentId !== verifierAgentId) {
    throw new EvidenceLifecycleError('VERIFIER_ATTESTATION_MISMATCH', 'Attestation token was not minted by the named verifier');
  }
  if (row.groupId !== groupId) {
    throw new EvidenceLifecycleError('VERIFIER_ATTESTATION_TENANT', 'Attestation token is cross-tenant');
  }
  if (row.reason !== verifierBinding(action, attachmentId)) {
    throw new EvidenceLifecycleError('VERIFIER_ATTESTATION_UNBOUND', 'Attestation token is not bound to this operation');
  }
  // Consume the token (single-use). Conditional on revokedAt=null so concurrent uses race for
  // the one consume; the loser sees count 0 → replay/double-spend rejected.
  const consumed = await prisma.agentDelegation.updateMany({
    where: { tokenHash, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (consumed.count !== 1) {
    throw new EvidenceLifecycleError('VERIFIER_ATTESTATION_REVOKED', 'Attestation token was already used or revoked');
  }
}

/** Chain-integrity machine check: the node-audit chain for this tenant must verify green. */
async function assertChainIntact(groupId: string): Promise<void> {
  const result = await verifyNodeAuditChain(prisma, groupId);
  if (!result.ok) {
    throw new EvidenceLifecycleError(
      'CHAIN_BROKEN',
      `Node audit chain for group ${groupId} is broken at ${result.brokenAt?.id ?? '?'} (${result.brokenAt?.reason ?? '?'})`
    );
  }
}

/** Restore-check machine check: the record still decrypts + verifies + is retrievable. */
async function assertRestorable(attachmentId: string, context: AuditLogContext): Promise<void> {
  // Any integrity/shred/not-found error propagates (verify-on-read already quarantines on integrity drift).
  await readVerifiedAttachment(attachmentId, context);
}

/**
 * The human write lock (Lock A ∩ Lock B via PermissionService.can). Deny → throw.
 * `nodeId` is threaded so the two-lock choke point can enforce the accountable-human rule — an agent-initiated write must
 * resolve to a live accountable human (node.headId) or be refused fail-closed; passing it is inert for
 * human-direct writes (can() applies that rule only when agent != null).
 */
async function assertWriteAllowed(p: LifecyclePrincipals, domainCode: string, nodeGroupId: string, nodeId: string): Promise<void> {
  const decision = await can({
    human: p.human,
    agent: p.agent,
    domainCode,
    action: 'write',
    nodeGroupId,
    targetNodeId: nodeId,
  });
  if (!decision.allow) {
    await auditAccessDenied(
      // The request provenance the principals already carry.
      { userId: p.human.userId, groupId: p.human.groupId, agentId: p.agent?.id, ipAddress: p.context?.ipAddress, userAgent: p.context?.userAgent, jti: p.context?.jti, apiKeyId: p.context?.apiKeyId },
      { action: 'write', domainCode, reason: decision.reason, targetNodeId: nodeId },
    );
    throw new EvidenceLifecycleError('WRITE_DENIED', `Write lock denied (${decision.reason ?? 'NO_GRANT'})`);
  }
}

/** Recompute the sha256 of the new record's ALREADY-UPLOADED bytes (decrypting if encrypted). */
async function recomputeUploadedHash(rec: NewEvidenceRecord, groupId: string): Promise<string> {
  let plaintext: Buffer;
  if (rec.encryption) {
    const meta = mergeEvidenceMetadata(rec.encryption.dataMeta, rec.encryption.keyMaterial);
    plaintext = await downloadDecryptedFile(rec.storagePath, meta, groupId); // fetch + decrypt (no anchor yet)
  } else {
    const result = await storage.download(rec.storagePath);
    plaintext = result.buffer;
  }
  return crypto.createHash('sha256').update(plaintext).digest('hex');
}

/** The new immutable record to insert when superseding (bytes ALREADY uploaded by the caller). */
export interface NewEvidenceRecord {
  storagePath: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  /** Optional caller-supplied hash; supersede RECOMPUTES from the uploaded bytes and rejects on mismatch. */
  contentSha256?: string;
  category?: string;
  description?: string | null;
  /** Set when the new record is encrypted (split shape); omit for plaintext. */
  encryption?: { dataMeta: EvidenceDataMetadata; keyMaterial: EvidenceKeyMaterial } | null;
  /** The agent that authored the new record's content (for the independence check); null if human-authored. */
  authorAgentId?: string | null;
}

export interface LifecycleResult {
  action: 'SUPERSEDE' | 'PRUNE' | 'SHRED';
  priorAttachmentId: string;
  newAttachmentId?: string;
  verifierAgentId: string;
}

/**
 * SUPERSEDE: replace current record A with a new immutable record B (anti-burial). B's bytes must already
 * be uploaded (caller). Machine-verify (independent): byte-diff (B ≠ A — the silent-burial guard),
 * restore-check (A still verifies), chain-integrity. Execute (two-lock): INSERT B, stamp A
 * (supersededById=B, validTo=now), emit a SUPERSEDE chain row binding both hashes + the verifier.
 */
export async function supersedeEvidence(
  priorAttachmentId: string,
  newRecord: NewEvidenceRecord,
  p: LifecyclePrincipals
): Promise<LifecycleResult> {
  const prior = await prisma.nodeAttachment.findFirst({
    where: { id: priorAttachmentId, deletedAt: null },
    include: { node: { select: { groupId: true, domainCode: true } } },
  });
  if (!prior) throw new EvidenceLifecycleError('NOT_FOUND', `Attachment ${priorAttachmentId} not found`);
  if (prior.supersededById) {
    throw new EvidenceLifecycleError('NOT_CURRENT', 'Attachment is already superseded');
  }
  const groupId = prior.node.groupId;
  const domainCode = prior.node.domainCode;

  // ── VERIFY (independent machine-verify) ──────────────────────────────────────
  await resolveIndependentVerifier(p, 'SUPERSEDE', priorAttachmentId, newRecord.authorAgentId ?? null, groupId);
  // Recompute B's hash from its UPLOADED bytes — never anchor a caller-supplied hash.
  const newSha = await recomputeUploadedHash(newRecord, groupId);
  if (newRecord.contentSha256 && newRecord.contentSha256 !== newSha) {
    throw new EvidenceLifecycleError('HASH_MISMATCH', 'Supplied contentSha256 does not match the uploaded bytes of the new record');
  }
  // byte-diff: a "new" version identical to the prior is silent burial — reject.
  if (newSha === prior.contentSha256) {
    throw new EvidenceLifecycleError('BYTE_IDENTICAL', 'The new record is byte-identical to the record it supersedes');
  }
  // restore-check — the PRIOR must still verify against the chain before we replace it.
  // This is ALSO what makes supersede-of-a-quarantined-record impossible by design — a quarantined prior
  // throws here (readVerifiedAttachment fails fast on the quarantine row), so remediation of a tampered
  // record is crypto-shred only, never a silent supersede that would bury the tamper.
  await assertRestorable(priorAttachmentId, p.context);
  await assertChainIntact(groupId); // chain-integrity

  // ── EXECUTE (only after PASS + human write lock) ─────────────────────────────
  await assertWriteAllowed(p, domainCode, groupId, prior.nodeId);

  const newAttachmentId = await prisma.$transaction(async (tx) => {
    const nextVersion = (prior.version ?? 1) + 1;
    const retention = computeRetentionFloor();
    const created = await tx.nodeAttachment.create({
      data: {
        nodeId: prior.nodeId,
        fileName: newRecord.fileName,
        fileType: newRecord.fileType,
        fileSize: newRecord.fileSize,
        storagePath: newRecord.storagePath,
        category: (newRecord.category as any) ?? prior.category,
        description: newRecord.description ?? null,
        contentSha256: newSha,
        isEncrypted: !!newRecord.encryption,
        encryptionMetadata: newRecord.encryption ? (newRecord.encryption.dataMeta as any) : undefined,
        uploadedById: p.context.userId,
        version: nextVersion,
        validFrom: new Date(),
        // The new version inherits the node's retention floor (never NULL — the column is NOT NULL).
        retentionMin: retention.retentionMin,
        retentionBasis: retention.retentionBasis,
      },
    });
    // Relocate the new record's wrapped DEK into the dedicated registry (crypto-shred ready).
    if (newRecord.encryption) {
      const key = await tx.evidenceEncryptionKey.create({
        data: {
          attachmentId: created.id,
          wrappedDek: newRecord.encryption.keyMaterial.wrappedDek,
          dekIv: newRecord.encryption.keyMaterial.dekIv,
          dekAuthTag: newRecord.encryption.keyMaterial.dekAuthTag,
          provider: newRecord.encryption.keyMaterial.provider,
          keyVersion: newRecord.encryption.keyMaterial.keyVersion ?? null,
        },
      });
      await tx.nodeAttachment.update({ where: { id: created.id }, data: { perRecordKeyId: key.id } });
    }
    // Stamp the prior row — lifecycle POINTERS only (supersededById, validTo); content untouched.
    await tx.nodeAttachment.update({
      where: { id: prior.id },
      data: { supersededById: created.id, validTo: new Date() },
    });
    // SUPERSEDE chain row binds BOTH hashes + the verifier + the proposer; anchor B's hash canonically.
    await createNodeAuditLog(
      prior.nodeId,
      'SUPERSEDE',
      p.context,
      'attachment',
      { attachmentId: prior.id, contentSha256: prior.contentSha256 },
      {
        priorAttachmentId: prior.id,
        newAttachmentId: created.id,
        priorSha256: prior.contentSha256,
        newSha256: newSha,
        verifierAgentId: p.verifierAgentId,
        proposedByUserId: p.context.userId,
        proposedByAgentId: p.agent?.id ?? null,
      },
      tx,
      { contentSha256: newSha }
    );
    return created.id;
  });

  return { action: 'SUPERSEDE', priorAttachmentId, newAttachmentId, verifierAgentId: p.verifierAgentId };
}

/**
 * PRUNE: remove a record from the active set under retention/disposition policy (bytes retained). Requires
 * retention elapsed + NO legal hold (attachment or node) + not already terminal. Machine-verify
 * (independent): restore-check + chain-integrity. Execute (two-lock): tombstone + ARCHIVED disposition,
 * emit a PRUNE chain row.
 */
export async function pruneEvidence(
  attachmentId: string,
  p: LifecyclePrincipals
): Promise<LifecycleResult> {
  const att = await prisma.nodeAttachment.findFirst({
    where: { id: attachmentId, deletedAt: null },
    include: { node: { select: { groupId: true, domainCode: true, legalHold: true } } },
  });
  if (!att) throw new EvidenceLifecycleError('NOT_FOUND', `Attachment ${attachmentId} not found`);
  const groupId = att.node.groupId;
  const domainCode = att.node.domainCode;

  // ── Retention / legal-hold precondition ──────────────────────────────────────
  if (att.legalHold || att.node.legalHold) {
    throw new EvidenceLifecycleError('LEGAL_HOLD', 'Record (or its node) is under legal hold — cannot prune');
  }
  if (att.dispositionState === 'CRYPTO_SHREDDED' || att.dispositionState === 'DESTROYED') {
    throw new EvidenceLifecycleError('ALREADY_DISPOSED', 'Record is already in a terminal disposition state');
  }
  if (!att.retentionUntil || att.retentionUntil.getTime() > Date.now()) {
    throw new EvidenceLifecycleError('RETENTION_NOT_ELAPSED', 'Retention period has not elapsed');
  }

  // ── VERIFY (independent machine-verify) ──────────────────────────────────────
  await resolveIndependentVerifier(p, 'PRUNE', attachmentId, null, groupId);
  await assertRestorable(attachmentId, p.context);
  await assertChainIntact(groupId);

  // ── EXECUTE ──────────────────────────────────────────────────────────────────
  await assertWriteAllowed(p, domainCode, groupId, att.nodeId);

  await prisma.$transaction(async (tx) => {
    await tx.nodeAttachment.update({
      where: { id: att.id },
      data: {
        deletedAt: new Date(),
        deletedById: p.context.userId,
        validTo: att.validTo ?? new Date(),
        dispositionState: 'ARCHIVED',
        disposedAt: new Date(),
        dispositionMethod: 'ARCHIVE',
      },
    });
    await createNodeAuditLog(
      att.nodeId,
      'PRUNE',
      p.context,
      'attachment',
      { attachmentId: att.id, contentSha256: att.contentSha256 },
      {
        attachmentId: att.id,
        contentSha256: att.contentSha256,
        verifierAgentId: p.verifierAgentId,
        proposedByUserId: p.context.userId,
        proposedByAgentId: p.agent?.id ?? null,
        retentionUntil: att.retentionUntil?.toISOString() ?? null,
      },
      tx,
      { contentSha256: att.contentSha256 }
    );
  });

  return { action: 'PRUNE', priorAttachmentId: attachmentId, verifierAgentId: p.verifierAgentId };
}

/**
 * SHRED (crypto-shred, GDPR Art.17): destroy the per-record wrapped-DEK MATERIAL so the WORM ciphertext is
 * permanently unreadable — the immutable attachment row + hash-chain are never touched. Same two-lock as
 * prune/supersede. Requires an EvidenceEncryptionKey (encrypted evidence); unencrypted evidence needs media
 * destruction, not crypto-shred. Stays PARTIAL until `attestCopyDestruction` records the off-drive bundle.
 */
/**
 * A documented, human-owned, attested override permitting shred of a record still under a legal-
 * obligation retention basis (STATUTORY / LEGAL_BASIS). NOT agent-automatable: an override is a human's
 * accountable decision (the two-lock/independent-verifier still runs; the agent may machine-verify, never
 * self-approve). The basis + reasoning are recorded in the chain (Art. 5(2) accountability).
 */
export interface LegalRetentionOverride {
  attestedByUserId: string;
  reason: string;
}

export async function shredEvidence(
  attachmentId: string,
  shredReason: string,
  p: LifecyclePrincipals,
  legalOverride?: LegalRetentionOverride
): Promise<LifecycleResult & { partial: true }> {
  const att = await prisma.nodeAttachment.findFirst({
    where: { id: attachmentId },
    include: { node: { select: { groupId: true, domainCode: true, legalHold: true } }, evidenceKey: true },
  });
  if (!att) throw new EvidenceLifecycleError('NOT_FOUND', `Attachment ${attachmentId} not found`);
  const groupId = att.node.groupId;
  const domainCode = att.node.domainCode;
  const basis = att.retentionBasis;
  const retentionElapsed = att.retentionUntil != null && att.retentionUntil.getTime() <= Date.now();

  // ── The shred decision table — BOTH gates (legalHold AND retentionBasis) must clear. Every REFUSE /
  //    ALLOW / override emits a non-suppressible hash-chained audit row capturing the basis (Art. 5(2)). ─

  // Gate 1 — legal hold.
  if (att.legalHold || att.node.legalHold) {
    await emitShredDecision(att, p, 'REFUSED', { gate: 'LEGAL_HOLD', basis, retentionElapsed });
    throw new EvidenceLifecycleError('LEGAL_HOLD', 'Record (or its node) is under legal hold — cannot shred');
  }
  if (!att.evidenceKey) {
    throw new EvidenceLifecycleError(
      'NOT_CRYPTO_SHREDDABLE',
      'Record has no per-record key (unencrypted or legacy inline) — crypto-shred requires the dedicated key; use media destruction instead'
    );
  }
  if (att.evidenceKey.destroyedAt) {
    throw new EvidenceLifecycleError('ALREADY_SHREDDED', 'Record has already been crypto-shredded');
  }

  // Gate 2 — retention basis. STATUTORY/LEGAL_BASIS not yet elapsed ⇒ REFUSE unless a human-owned attested
  // override is present (GDPR Art.17(3)(b)). GDPR_STORAGE_LIMITATION / BUSINESS_DEFAULT / null ⇒ ALLOW.
  let overrideUsed = false;
  if (basis === 'STATUTORY' || basis === 'LEGAL_BASIS') {
    if (!retentionElapsed) {
      if (!legalOverride) {
        await emitShredDecision(att, p, 'REFUSED', { gate: 'LEGAL_RETENTION', basis, retentionElapsed });
        throw new EvidenceLifecycleError(
          'LEGAL_RETENTION',
          `Record is under a legal-obligation retention (${basis}) that has not elapsed — shred refused (GDPR Art.17(3)(b)) without a human-owned attested override`
        );
      }
      overrideUsed = true;
    }
    // else: retention elapsed → ALLOW
  }

  // ── VERIFY (independent machine-verify) — chain integrity only (no restore: we are about to make it
  // unreadable, and it may be an erasure request on a still-valid record). An override still runs this. ──
  await resolveIndependentVerifier(p, 'SHRED', attachmentId, null, groupId);
  await assertChainIntact(groupId);

  // ── EXECUTE ──────────────────────────────────────────────────────────────────
  await assertWriteAllowed(p, domainCode, groupId, att.nodeId);

  await prisma.$transaction(async (tx) => {
    // Destroy the wrapped-key material irrecoverably (overwrite + stamp). Bytes on disk are left intact.
    await tx.evidenceEncryptionKey.update({
      where: { id: att.evidenceKey!.id },
      data: {
        wrappedDek: '',
        dekIv: '',
        dekAuthTag: '',
        destroyedAt: new Date(),
        destroyedById: p.context.userId,
        shredReason,
      },
    });
    // Mark the record's disposition terminal (lifecycle pointers only — content columns untouched).
    await tx.nodeAttachment.update({
      where: { id: att.id },
      data: {
        dispositionState: 'CRYPTO_SHREDDED',
        disposedAt: new Date(),
        dispositionMethod: 'CRYPTO_SHRED',
      },
    });
    await createNodeAuditLog(
      att.nodeId,
      'SHRED',
      p.context,
      'attachment',
      { attachmentId: att.id, contentSha256: att.contentSha256 },
      {
        decision: overrideUsed ? 'OVERRIDE' : 'ALLOWED',
        attachmentId: att.id,
        contentSha256: att.contentSha256,
        keyId: att.evidenceKey!.id,
        shredReason,
        // Art. 5(2) accountability — the retention basis relied on for the erasure decision.
        retentionBasis: basis ?? null,
        retentionUntil: att.retentionUntil?.toISOString() ?? null,
        retentionElapsed,
        legalOverride: overrideUsed
          ? { attestedByUserId: legalOverride!.attestedByUserId, reason: legalOverride!.reason }
          : null,
        verifierAgentId: p.verifierAgentId,
        proposedByUserId: p.context.userId,
        proposedByAgentId: p.agent?.id ?? null,
        // Off-drive copy destruction not yet attested → the shred is PARTIAL until attestCopyDestruction.
        copyDestructionAttested: false,
      },
      tx,
      { contentSha256: att.contentSha256 }
    );
  });

  return { action: 'SHRED', priorAttachmentId: attachmentId, verifierAgentId: p.verifierAgentId, partial: true };
}

/** Emit the non-suppressible accountability row for a shred decision (REFUSED path, its own transaction). */
async function emitShredDecision(
  att: { id: string; nodeId: string; contentSha256: string | null; node: { groupId: string } },
  p: LifecyclePrincipals,
  decision: 'REFUSED',
  detail: { gate: string; basis: string | null; retentionElapsed: boolean }
): Promise<void> {
  await createNodeAuditLog(
    att.nodeId,
    'SHRED',
    { ...p.context, groupId: att.node.groupId },
    'attachment',
    { attachmentId: att.id, contentSha256: att.contentSha256 },
    {
      decision,
      attachmentId: att.id,
      gate: detail.gate,
      retentionBasis: detail.basis ?? null,
      retentionElapsed: detail.retentionElapsed,
      proposedByUserId: p.context.userId,
      proposedByAgentId: p.agent?.id ?? null,
    },
    undefined,
    { contentSha256: att.contentSha256 }
  );
}

/**
 * Record the legal reviewer's SIGNED off-drive copy-destruction attestation — the crypto-shred is only COMPLETE once
 * every key copy (incl. the offline secrets/backup bundle) is destroyed. Until this is set the shred is
 * PARTIAL. Emits a SHRED chain row marking completion. The key must already be destroyed.
 */
export async function attestCopyDestruction(
  attachmentId: string,
  p: LifecyclePrincipals
): Promise<void> {
  const att = await prisma.nodeAttachment.findFirst({
    where: { id: attachmentId },
    include: { node: { select: { groupId: true, domainCode: true } }, evidenceKey: true },
  });
  if (!att || !att.evidenceKey) throw new EvidenceLifecycleError('NOT_FOUND', 'Attachment or key not found');
  if (!att.evidenceKey.destroyedAt) {
    throw new EvidenceLifecycleError('NOT_SHREDDED', 'Cannot attest copy destruction before the key is shredded');
  }
  if (att.evidenceKey.copyDestructionAttestedAt) return; // idempotent

  await assertWriteAllowed(p, att.node.domainCode, att.node.groupId, att.nodeId);

  await prisma.$transaction(async (tx) => {
    await tx.evidenceEncryptionKey.update({
      where: { id: att.evidenceKey!.id },
      data: { copyDestructionAttestedAt: new Date() },
    });
    await createNodeAuditLog(
      att.nodeId,
      'SHRED',
      p.context,
      'attachment',
      { attachmentId: att.id, keyId: att.evidenceKey!.id },
      {
        attachmentId: att.id,
        keyId: att.evidenceKey!.id,
        attestedByUserId: p.context.userId,
        copyDestructionAttested: true,
      },
      tx,
      { contentSha256: att.contentSha256 }
    );
  });
}

export const EvidenceLifecycleService = {
  readVerifiedAttachment,
  supersedeEvidence,
  pruneEvidence,
  shredEvidence,
  attestCopyDestruction,
};
export default EvidenceLifecycleService;

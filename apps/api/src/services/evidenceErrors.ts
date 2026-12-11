/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Evidence-engine typed errors. Kept in their own module (no imports) so the pure crypto layer
 * (encryptionService), the storage layer (encryptedStorage), the lifecycle service, and the HTTP routes
 * can all throw/catch them without an import cycle.
 */

/**
 * Verify-on-read integrity failure: the decrypted/plaintext bytes did NOT hash to the value anchored in
 * the immutable audit chain (NodeAuditLog.contentSha256). The record is tampered/corrupted → quarantine.
 * Maps to HTTP 409.
 */
export class EvidenceIntegrityError extends Error {
  readonly code = 'EVIDENCE_INTEGRITY';
  constructor(
    public readonly attachmentId: string,
    public readonly expectedSha256: string,
    public readonly actualSha256: string
  ) {
    super(
      `Evidence integrity check failed for attachment ${attachmentId}: expected sha256 ${expectedSha256}, got ${actualSha256}`
    );
    this.name = 'EvidenceIntegrityError';
  }
}

/**
 * The per-record DEK has been crypto-shredded (GDPR Art.17): the wrapped-key material was destroyed, so
 * the WORM ciphertext is intact but permanently unreadable. This is an EXPECTED terminal state, not
 * corruption. Maps to HTTP 410 Gone.
 */
export class EvidenceShreddedError extends Error {
  readonly code = 'EVIDENCE_SHREDDED';
  constructor(
    public readonly attachmentId: string,
    public readonly shreddedAt: Date | null,
    public readonly partial: boolean
  ) {
    super(
      `Attachment ${attachmentId} was crypto-shredded${shreddedAt ? ` at ${shreddedAt.toISOString()}` : ''} and is permanently unreadable`
    );
    this.name = 'EvidenceShreddedError';
  }
}

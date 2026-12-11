/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The PURE serve decision for a classified storage path. Kept dependency-free (no prisma,
 * no express) so the generic storage routes can be gated AND unit-tested without route side effects.
 *
 * The rule: any path resolving to a NodeAttachment must be forced through the verify-on-read choke point
 * (`download`) or rejected (`url` — a presigned URL bypasses verify-on-read entirely), with superseded /
 * quarantined records excluded. A GroupDocument's bytes are not served here either: with encryption on they are
 * stored as ciphertext, which only the group documents route decrypts, so the caller is pointed there.
 */
export type PathClass =
  | { kind: 'attachment'; attachmentId: string; fileName: string; fileType: string; superseded: boolean; quarantined: boolean; domainCode?: string; node?: { id: string; domainCode: string; orgUnitNodeId: string | null } }
  | { kind: 'document' }
  | null;

export type ServeGate =
  | { ok: true; verify?: { attachmentId: string; fileName: string; fileType: string } }
  | { ok: false; status: number; code: string; error: string };

export function evidenceServeGate(cls: PathClass, channel: 'download' | 'url' | 'metadata'): ServeGate {
  if (!cls) return { ok: false, status: 403, code: 'ACCESS_DENIED', error: 'Access denied' };
  if (cls.kind === 'document') {
    if (channel === 'metadata') return { ok: true };
    return { ok: false, status: 400, code: 'USE_DOCUMENT_DOWNLOAD', error: 'A group document is downloaded through GET /api/groups/current/documents/:id/download' };
  }

  // NodeAttachment — never served raw on the generic route.
  if (channel === 'url') {
    return { ok: false, status: 409, code: 'USE_VERIFIED_DOWNLOAD', error: 'Evidence must be fetched through the verified download endpoint, not a presigned URL' };
  }
  // DELIBERATE ASYMMETRY. The generic route is PATH-addressed ("give me the current
  // file at this path"), so a superseded record 409s and the caller is pointed at the live version. This is
  // intentionally NOT symmetric with the dedicated by-attachment-id route
  // (GET /api/nodes/:id/attachments/:attachmentId/download), which DOES serve superseded/historical versions
  // — because an explicit attachment id is a request for THAT immutable revision (audit/provenance), still
  // fully verify-on-read'd. id-addressed = versioned history; path-addressed = current-only. See
  // routes/nodes/attachments.ts (downloadAttachmentHandler).
  if (cls.superseded) {
    return { ok: false, status: 409, code: 'SUPERSEDED', error: 'This evidence record has been superseded; fetch the current version' };
  }
  if (channel === 'metadata') {
    if (cls.quarantined) return { ok: false, status: 409, code: 'QUARANTINED', error: 'This evidence record is quarantined' };
    return { ok: true };
  }
  // download → force the verified-read choke point.
  return { ok: true, verify: { attachmentId: cls.attachmentId, fileName: cls.fileName, fileType: cls.fileType } };
}

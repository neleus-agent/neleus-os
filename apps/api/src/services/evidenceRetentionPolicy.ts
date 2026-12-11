/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Evidence retention floor — computed at FREEZE (attach / supersede) so NodeAttachment.retentionMin
 * is never NULL. Runtime twin of the retention backfill migration; both encode the same retention
 * schedule.
 *
 * THE RULE: retention keys off the ATTACHMENT's own
 * record-nature, NEVER the parent node's governance class. Every evidence attachment is itself an
 * immutable A.5.33 RECORD the moment it is frozen — so the floor is a UNIFORM 2555 days (7yr),
 * retentionBasis=STATUTORY (NL Art. 52 AWR / Art. 2:10 BW + ISO 27001 A.5.33 + GDPR Art. 5(1)(e)),
 * regardless of whether the parent node is a CONTROLLED_DOCUMENT or a RECORD. (A shorter 1095-day
 * controlled-document floor is a node-governance concept and must not be applied to attachments — a
 * too-LOW floor is the dangerous direction. retentionMin is a floor: holding longer is harmless,
 * under-holding risks premature disposition eligibility.)
 *
 * AI-Act uplift (10yr / 3652d, EU AI Act Art. 18) applies where the owning node is AI-Act technical
 * documentation / conformity evidence. There is no clean machine signal for that on the attach path
 * today, so freeze applies the safe 2555 base and the AI-Act uplift is handled as a
 * PERIODIC SWEEP follow-up (raise-only, never lowers a floor). Documented, not silently dropped.
 *
 * NOTE: the schema enforces retentionMin NOT NULL — every attach/supersede path MUST call
 * this and persist the result, or the insert will fail the null constraint.
 */
import { RetentionBasis } from '@prisma/client';

export interface RetentionFloor {
  retentionMin: number;
  retentionBasis: RetentionBasis;
}

/**
 * Uniform attachment retention floor. Keyed on the attachment's own record-nature,
 * not the parent node — every frozen evidence attachment is a 7yr A.5.33 RECORD.
 */
export function computeRetentionFloor(): RetentionFloor {
  return { retentionMin: 2555, retentionBasis: RetentionBasis.STATUTORY };
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Maker-checker on direct node writes (four-eyes when the tenant has two or more humans).
 *
 * A tenant with 2+ active humans may not edit or archive a node directly: the
 * change goes through POST /api/proposals and a DIFFERENT human executes it (proposals.ts enforces
 * executor != proposer and re-authorizes every change at commit). A solo tenant writes directly, because
 * nobody else exists to approve, and the engine records the HUMAN as proposer even when an agent drafted
 * the change, so routing a solo tenant's agent writes through it would deadlock them. An install
 * with the direct-writes capability switched on is unaffected.
 *
 * Deliberately NOT inside authorizeDomain: the proposal execute path authorizes each change through it, so
 * a clamp there would refuse the approved commit itself.
 */
import { prisma } from '../lib/prisma';
import { hasCapability } from '../config/capabilities';

export const MAKER_CHECKER_REFUSAL = {
  error: 'Maker-checker: propose this change',
  reason: 'MAKER_CHECKER',
  message: 'A tenant with more than one person changes records by proposal: POST /api/proposals, then a different person approves and executes it.',
} as const;

/** True when a direct node write must be refused in favour of a proposal. */
export async function makerCheckerRequired(groupId: string | null | undefined): Promise<boolean> {
  if (hasCapability('direct-writes')) return false;
  if (!groupId) return true; // fail closed: an unattributable tenant cannot show it is solo
  const humans = await prisma.user.count({ where: { groupId, isActive: true, isPlatformStaff: false } });
  return humans >= 2;
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * floorStewardService.ts — floor stewards.
 *
 * The OWNER or an ADMIN delegates a human to edit SUBAGENT grants on one floor, in one tenant
 * (grantService.assertCanSetAgentGrant reads it). A stewardship confers no domain role: it is grant-edit
 * authority only, still bounded by the steward's own role in each domain (no amplification).
 * Assigning and revoking are human-only acts and land on the chained audit trail.
 */
import { Floor } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { createSystemAuditLog } from './auditService';
import { GrantError, type Requester } from './grantService';
import { HumanOnlyActError } from './humanOnlyAct';

function assertAdminOfTenant(requester: Requester): string {
  if (requester.agentSignal) throw new HumanOnlyActError('GRANT_OR_SEAT', requester.agentSignal);
  if (!requester.groupId) throw new GrantError('TENANT', 'a stewardship is set inside a tenant');
  if (requester.role !== 'ADMIN') throw new GrantError('FORBIDDEN', 'only the owner or an ADMIN may set floor stewards');
  return requester.groupId;
}

function parseFloor(floor: string): Floor {
  const f = String(floor ?? '').toUpperCase();
  if (!(Object.values(Floor) as string[]).includes(f)) throw new GrantError('BAD_INPUT', `unknown floor ${floor}`);
  return f as Floor;
}

export async function listStewards(requester: Requester) {
  const groupId = assertAdminOfTenant({ ...requester, agentSignal: null }); // reading is not a grant act
  return prisma.floorSteward.findMany({
    where: { groupId },
    select: { floor: true, userId: true, assignedById: true, createdAt: true, user: { select: { email: true, firstName: true, lastName: true } } },
    orderBy: [{ floor: 'asc' }, { createdAt: 'asc' }],
  });
}

export async function assignSteward(requester: Requester, floorParam: string, userId: string) {
  const groupId = assertAdminOfTenant(requester);
  const floor = parseFloor(floorParam);
  const target = await prisma.user.findUnique({ where: { id: String(userId ?? '') }, select: { id: true, groupId: true, isActive: true } });
  if (!target || target.groupId !== groupId) throw new GrantError('NOT_FOUND', 'user not found in this tenant');
  if (!target.isActive) throw new GrantError('BAD_INPUT', 'an inactive user cannot be a steward');
  return prisma.$transaction(async (tx) => {
    const row = await tx.floorSteward.upsert({
      where: { userId_floor_groupId: { userId: target.id, floor, groupId } },
      create: { userId: target.id, floor, groupId, assignedById: requester.userId },
      update: {},
    });
    await createSystemAuditLog('STEWARD_ASSIGN', { userId: requester.userId, groupId, ...requester.audit }, 'FloorSteward', row.id, { floor, stewardUserId: target.id }, tx);
    return row;
  });
}

export async function revokeSteward(requester: Requester, floorParam: string, userId: string) {
  const groupId = assertAdminOfTenant(requester);
  const floor = parseFloor(floorParam);
  return prisma.$transaction(async (tx) => {
    const r = await tx.floorSteward.deleteMany({ where: { userId: String(userId ?? ''), floor, groupId } });
    if (r.count) await createSystemAuditLog('STEWARD_REVOKE', { userId: requester.userId, groupId, ...requester.audit }, 'FloorSteward', undefined, { floor, stewardUserId: userId }, tx);
    return { revoked: r.count };
  });
}

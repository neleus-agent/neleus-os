/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * floorGrantService.ts — grantFloor / revokeFloor.
 *
 * A floor is ISSUED as permission rows, never resolved through ("a group may issue rows, never be
 * one"). grantFloor expands a floor into one row per domain on it, stamped viaFloor + viaFloorRole:
 *   - a cell with no row gets one;
 *   - a row this floor grant wrote and nobody changed since is moved to the new role;
 *   - any other row (an explicit grant, an explicit NONE, an edited floor row) is left alone and reported.
 * revokeFloor deletes only rows still stamped for that floor whose role is the role it wrote. Every
 * explicit writer clears the stamp, so an edited row survives. No auto-grant when the catalogue changes:
 * a domain added to a floor later is granted by the next grantFloor, never silently.
 *
 * Who: human-only. A human principal: an ADMIN of the tenant, never on the
 * owner unless the owner acts. A subagent: an ADMIN or the steward of that floor, only
 * on a floor the agent holds, never above the granter's own role on any domain (subset-only).
 * Provenance is single-valued: one domain sits on one floor, so a single-valued stamp is exact here.
 */
import { Floor, type DomainRole } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { createSystemAuditLog } from './auditService';
import { GrantError, loadAgent, type Requester } from './grantService';
import { humanDomainRole, roleAtLeast, agentAdmittedToFloor } from './permissionService';
import { ownerRefusal } from './authorityService';
import { FEATURES } from '../config/constants';
import { HumanOnlyActError } from './humanOnlyAct';
import { staffAccess } from '../config/capabilities';

export type FloorPrincipal = { kind: 'user' | 'agent'; id: string };
type Row = { id: string; domainCode: string; role: DomainRole; viaFloor: Floor | null; viaFloorRole: DomainRole | null };

function parseFloor(floor: string): Floor {
  const f = String(floor ?? '').toUpperCase();
  if (!(Object.values(Floor) as string[]).includes(f)) throw new GrantError('BAD_INPUT', `unknown floor ${floor}`);
  return f as Floor;
}

/** Unchanged since grantFloor wrote it: still stamped for this floor, at the role it wrote. */
const ownUnchanged = (r: Row, floor: Floor) => r.viaFloor === floor && r.role === r.viaFloorRole;

async function floorDomains(floor: Floor): Promise<string[]> {
  const rows = await prisma.domainDefinition.findMany({ where: { floor }, select: { code: true }, orderBy: { code: 'asc' } });
  // An empty read is a failed read, not a floor with nothing on it.
  if (!rows.length) throw new GrantError('BAD_INPUT', `the ${floor} floor has no domains in the catalogue — refusing`);
  return rows.map((r) => r.code);
}

/** Authorize, and return the tenant the rows are written in. Shared by grant and revoke. */
async function authorize(requester: Requester, principal: FloorPrincipal, floor: Floor): Promise<{ groupId: string; agentFloors?: Floor[] }> {
  if (requester.agentSignal) throw new HumanOnlyActError('GRANT_OR_SEAT', requester.agentSignal);
  const groupId = requester.groupId;
  if (!groupId) throw new GrantError('TENANT', 'a floor grant is set inside a tenant');
  const me = await prisma.user.findUnique({ where: { id: requester.userId }, select: { isActive: true, groupId: true } });
  if (!me?.isActive || me.groupId !== groupId) throw new GrantError('FORBIDDEN', 'requester is not an active member of this tenant');

  if (principal.kind === 'user') {
    if (requester.role !== 'ADMIN') throw new GrantError('FORBIDDEN', 'only the owner or an ADMIN may grant a floor to a person');
    const target = await prisma.user.findFirst({ where: { id: principal.id, groupId, isPlatformStaff: false }, select: { id: true, isActive: true } });
    if (!target) throw new GrantError('NOT_FOUND', 'user not found in this tenant');
    if (!target.isActive) throw new GrantError('BAD_INPUT', 'an inactive user is not granted a floor');
    const refusal = await ownerRefusal(requester.userId, { targetIds: [target.id] });
    if (refusal) throw new GrantError('FORBIDDEN', refusal.error);
    return { groupId };
  }

  const agent = await loadAgent(principal.id);
  if (agent.groupId !== groupId) throw new GrantError('TENANT', `an agent grant is set inside the agent's own tenant only`);
  if (agent.isMainAgent && FEATURES.OMNIVAULT_MAIN_AGENT_MIRROR) {
    throw new GrantError('FORBIDDEN', `MAIN_AGENT_MIRRORS_HUMAN: the main agent holds its human's role; it has no grants to set`);
  }
  if (requester.role !== 'ADMIN') {
    const steward = await prisma.floorSteward.findUnique({
      where: { userId_floor_groupId: { userId: requester.userId, floor, groupId } }, select: { id: true },
    });
    if (!steward) throw new GrantError('FORBIDDEN', `only an ADMIN or the steward of the ${floor} floor may set this grant`);
  }
  return { groupId, agentFloors: agent.floors };
}

async function existingRows(tx: any, principal: FloorPrincipal, groupId: string, codes: string[]): Promise<Row[]> {
  const select = { id: true, domainCode: true, role: true, viaFloor: true, viaFloorRole: true };
  return principal.kind === 'user'
    // userId_domainCode is not tenant-keyed; the target is already proven in this tenant.
    ? tx.userDomainPermission.findMany({ where: { userId: principal.id, domainCode: { in: codes } }, select })
    : tx.agentDomainPermission.findMany({ where: { agentId: principal.id, groupId, domainCode: { in: codes } }, select });
}

async function stampedRows(tx: any, principal: FloorPrincipal, groupId: string, floor: Floor): Promise<Row[]> {
  const select = { id: true, domainCode: true, role: true, viaFloor: true, viaFloorRole: true };
  return principal.kind === 'user'
    ? tx.userDomainPermission.findMany({ where: { userId: principal.id, viaFloor: floor }, select })
    : tx.agentDomainPermission.findMany({ where: { agentId: principal.id, groupId, viaFloor: floor }, select });
}

export async function grantFloor(requester: Requester, principal: FloorPrincipal, floorParam: string, roleParam: string) {
  const floor = parseFloor(floorParam);
  const role = String(roleParam ?? '').toUpperCase();
  // NONE is never floor-granted: a deny is a per-domain human decision, and floor rows are the ones revoke deletes.
  if (role !== 'VIEWER' && role !== 'EDITOR') throw new GrantError('BAD_INPUT', `a floor is granted at VIEWER or EDITOR, not ${roleParam}`);
  const { groupId, agentFloors } = await authorize(requester, principal, floor);
  const codes = await floorDomains(floor);

  if (principal.kind === 'agent') {
    if (!agentAdmittedToFloor(agentFloors, floor)) throw new GrantError('FORBIDDEN', `the agent is not on the ${floor} floor`);
    // SUBSET-ONLY across the whole floor: refuse the act rather than grant part of it.
    const human = { userId: requester.userId, groupId, role: requester.role, isPlatformStaff: staffAccess(requester.isPlatformStaff) };
    for (const code of codes) {
      const mine = await humanDomainRole(human, code);
      if (!roleAtLeast(mine, role as DomainRole)) throw new GrantError('AMPLIFY', `cannot grant ${role} on the ${floor} floor: you only hold ${mine} on ${code}`);
    }
  }

  return prisma.$transaction(async (tx) => {
    const have = new Map((await existingRows(tx, principal, groupId, codes)).map((r) => [r.domainCode, r]));
    const written: string[] = [], updated: string[] = [], kept: string[] = [], skipped: string[] = [];
    const stamp = { role: role as DomainRole, viaFloor: floor, viaFloorRole: role as DomainRole, grantedById: requester.userId };
    const table: any = principal.kind === 'user' ? tx.userDomainPermission : tx.agentDomainPermission; // two delegates, one row shape
    for (const code of codes) {
      const r = have.get(code);
      if (!r) {
        await table.create({ data: { ...stamp, domainCode: code, groupId, ...(principal.kind === 'user' ? { userId: principal.id } : { agentId: principal.id }) } });
        written.push(code);
      } else if (ownUnchanged(r, floor)) {
        if (r.role === role) { kept.push(code); continue; }
        await table.update({ where: { id: r.id }, data: stamp });
        updated.push(code);
      } else {
        skipped.push(code); // explicit or edited since: never overwritten (an explicit NONE wins)
      }
    }
    await createSystemAuditLog('FLOOR_GRANT', { userId: requester.userId, groupId, ...requester.audit },
      principal.kind === 'user' ? 'User' : 'Agent', principal.id, { floor, role, written, updated, kept, skipped }, tx);
    return { floor, role, written, updated, kept, skipped };
  });
}

export async function revokeFloor(requester: Requester, principal: FloorPrincipal, floorParam: string) {
  const floor = parseFloor(floorParam);
  const { groupId } = await authorize(requester, principal, floor);

  return prisma.$transaction(async (tx) => {
    // By the stamp, not by the floor's current domains: a domain re-seeded onto another floor keeps its
    // stamp, and only this revoke can reach it.
    const rows = await stampedRows(tx, principal, groupId, floor);
    const mine = rows.filter((r) => ownUnchanged(r, floor));
    const kept = rows.filter((r) => !ownUnchanged(r, floor)).map((r) => r.domainCode);
    const table: any = principal.kind === 'user' ? tx.userDomainPermission : tx.agentDomainPermission; // two delegates, one row shape
    if (mine.length) await table.deleteMany({ where: { id: { in: mine.map((r) => r.id) } } });
    const removed = mine.map((r) => r.domainCode);
    await createSystemAuditLog('FLOOR_REVOKE', { userId: requester.userId, groupId, ...requester.audit },
      principal.kind === 'user' ? 'User' : 'Agent', principal.id, { floor, removed, kept }, tx);
    return { floor, removed, kept };
  });
}

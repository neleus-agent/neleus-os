/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The "private floor" (Personal ORG/DEPT subtree) listing filter.
 *
 * Scope, stated plainly: this filter acts only in a tenant that has an organisation unit whose source key is
 * ('agents-as-principals', 'dept:personal'). Where no such unit exists (nothing in the core creates one),
 * getPrivateFloorNodeIds returns an empty list and every caller of this module filters nothing. It is a
 * listing filter for that one unit and its members, not an access control over the Personal document domain;
 * access to records is decided by roles and grants.
 *
 * Why it exists where the unit does: informationClassification only masks FIELDS, not a node's EXISTENCE, so
 * an unguarded enumeration of ORG/DEPT nodes would list that unit and, via departmentNodeId, its members.
 * The Node model has no node-level "floor" flag, so the unit is left out HERE at the query layer: callers
 * thread the excluded ids into their where-clause / result filter.
 *
 * The NELEUS_INSTALL_MODE=business lever deliberately MIRRORS the apps/brain/broker floor wall in
 * packages/shared/install-mode.mjs. We do NOT import that .mjs (the API compiles via tsc to dist and an
 * ESM .mjs import would break the build) — this is an intentional local mirror of the 'business'
 * semantics only.
 *
 * Authorization is secure-by-default: a requester sees the private floor iff the install admits
 * it AND they are a same-tenant ADMIN who is not cross-tenant vendor staff AND, when the call acts
 * as an agent, that agent holds the PERSONAL floor (an ADMIN's
 * business-floor agent must not enumerate the personal subtree).
 */
import { createHash } from 'crypto';
import type { Floor } from '@prisma/client';
import { prisma } from './client';
import { getOrgNodeAndDescendants } from './paths';

/**
 * True when this install permits a private floor at all. In a 'business' install no requester passes
 * canSeePrivateFloor, so the listing filters of this module apply to everyone; default/unset/full/personal
 * admit it (subject to the per-requester predicate). The mode changes those listings only.
 */
export function installAdmitsPrivateFloor(): boolean {
  return String(process.env.NELEUS_INSTALL_MODE || '').toLowerCase().trim() !== 'business';
}

export interface PrivateFloorRequester {
  /** The authenticated human, so a delegation for another human is refused. */
  userId?: string | null;
  role?: unknown;
  isPlatformStaff?: boolean;
  /** The agent the call acts as (id or name), when it acts as one. Absent or null = human-direct. */
  actingAgentRef?: string | null;
  /** A raw delegation token, when the call presents one and names no agent. */
  delegationToken?: string | null;
}

/**
 * The predicate: install admits the floor, the requester is an ADMIN, the requester is not cross-tenant
 * vendor staff (staff are denied the personal cell by default), and the acting agent, if any, holds
 * the PERSONAL floor. `agentFloors`: undefined = human-direct; null = an agent acts but could not be
 * resolved (refused, fail closed).
 */
export function canSeePrivateFloor(r: PrivateFloorRequester, agentFloors?: readonly Floor[] | null): boolean {
  if (!(installAdmitsPrivateFloor() && r.role === 'ADMIN' && !r.isPlatformStaff)) return false;
  if (agentFloors === undefined) return true;
  return !!agentFloors && agentFloors.includes('PERSONAL');
}

/** Marks a machine-key call that names no agent: it acts, unresolved, so the gate refuses. */
export const UNNAMED_MACHINE = '\u0000unnamed-machine';
/** Same rule as delegationService's SCOPE_BOUND_REASON_RE: an operation-bound token answers nothing else. */
const SCOPE_BOUND_REASON_RE = /^(evidence-verify|status-close):/i;

/** The requester for this gate from an Express request: the human from req.user; the acting agent from the
 *  resolved req.actingAgentId, else a delegation token (it wins over the header, as in authorizeDomain),
 *  else the raw X-Acting-Agent-Id header; a machine key naming none is an unresolved agent (fail closed). */
export function floorRequesterFrom(req: any): PrivateFloorRequester {
  const u = req?.user;
  const h = req?.headers ?? {};
  const resolved = req?.actingAgentId;
  const token = !resolved && h['x-delegation-token'] ? String(h['x-delegation-token']) : null;
  const header = h['x-acting-agent-id'];
  const machine = !!(h['x-api-key'] || String(h['authorization'] ?? '').toLowerCase().startsWith('apikey ') || req?.apiKey);
  const ref = resolved ?? (token ? null : header ?? (machine ? UNNAMED_MACHINE : null));
  return {
    userId: u?.userId,
    role: u?.role,
    isPlatformStaff: !!u?.isPlatformStaff,
    actingAgentRef: ref ? String(ref) : null,
    delegationToken: token,
  };
}

/** The acting agent's floors in this tenant: undefined when human-direct, null when an agent acts but cannot
 *  be resolved (unnamed machine key, unknown, disabled, another tenant, or a missing / revoked / expired /
 *  scope-bound / other-human delegation). Mirrors resolveActingAgent and resolveDelegation; read-only, no usage bump. */
async function actingAgentFloors(r: PrivateFloorRequester, groupId: string): Promise<Floor[] | null | undefined> {
  const ref = r.actingAgentRef?.trim();
  if (ref) {
    if (ref === UNNAMED_MACHINE) return null;
    const select = { floors: true, enabled: true, groupId: true } as const;
    const a = (await prisma.agent.findUnique({ where: { id: ref }, select }))
      ?? (await prisma.agent.findUnique({ where: { name: ref }, select }))
      ?? (await prisma.agent.findFirst({ where: { name: { equals: ref, mode: 'insensitive' } }, select }));
    return a?.enabled && a.groupId === groupId ? a.floors : null;
  }
  const token = r.delegationToken?.trim();
  if (!token) return undefined;
  const d = await prisma.agentDelegation.findUnique({
    where: { tokenHash: createHash('sha256').update(token).digest('hex') },
    select: { revokedAt: true, expiresAt: true, reason: true, userId: true, agent: { select: { floors: true, enabled: true, groupId: true } } },
  });
  if (!d || d.revokedAt || d.expiresAt.getTime() <= Date.now() || !d.agent?.enabled || d.agent.groupId !== groupId) return null;
  if (d.reason && SCOPE_BOUND_REASON_RE.test(d.reason.trim())) return null;
  if (r.userId && r.userId !== d.userId) return null;
  return d.agent.floors;
}

/**
 * The Personal node id plus its ORG descendants for a tenant, or [] when the tenant has no organisation unit
 * with the source key below, in which case nothing is filtered. One indexed lookup + a cheap subtree walk — no
 * caching.
 */
export async function getPrivateFloorNodeIds(groupId: string): Promise<string[]> {
  const personal = await prisma.node.findFirst({
    where: { groupId, domainCode: 'ORG', sourceSystem: 'agents-as-principals', sourceId: 'dept:personal' },
    select: { id: true },
  });
  if (!personal) return [];
  // getOrgNodeAndDescendants already includes the root id — do not double-add.
  return getOrgNodeAndDescendants(personal.id);
}

/**
 * The list of node ids a requester must NOT be able to enumerate: [] when they may see the
 * private floor, otherwise the Personal subtree ids.
 */
export async function privateFloorExclusion(r: PrivateFloorRequester, groupId: string): Promise<string[]> {
  if (!canSeePrivateFloor(r)) return getPrivateFloorNodeIds(groupId);
  return canSeePrivateFloor(r, await actingAgentFloors(r, groupId)) ? [] : getPrivateFloorNodeIds(groupId);
}

/** Drop private-floor (Personal-cell) members from a roster in-memory (keeps null-dept rows). Pass the
 *  same requester + the rows (each having a departmentNodeId). Returns the filtered array. */
export async function filterPrivateFloorMembers<T extends { departmentNodeId?: string | null }>(
  r: PrivateFloorRequester, groupId: string, rows: T[]): Promise<T[]> {
  const excl = new Set(await privateFloorExclusion(r, groupId));
  return excl.size ? rows.filter((x) => !x.departmentNodeId || !excl.has(x.departmentNodeId)) : rows;
}

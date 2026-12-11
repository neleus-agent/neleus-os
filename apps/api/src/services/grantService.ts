/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * grantService — the OmniVault grant workflow.
 *
 * Two administrable objects, both feeding PermissionService.can():
 *   - AgentDomainPermission (Lock B) — an agent's own per-domain scope.
 *   - UserAgentGrant (Lock 1)        — which humans may USE an agent (deny-by-default; soft-revoke).
 *
 * Guardrails (NIST AC-5/AC-6):
 *   - WHO may administer an agent: its humanOwner, or an ADMIN in the same tenant (vendor staff bypass).
 *   - SUBSET-ONLY: you can only give an agent a domain role that is ≤ your OWN role in that domain — no
 *     privilege amplification. (ADMIN is EDITOR-equivalent everywhere, so an ADMIN can grant anything in
 *     their tenant.)
 *   - TENANT: the agent, the target user, and the grant all share one tenant.
 *   - Revocation is a soft set of `revokedAt` — provenance is never deleted.
 *
 * Limitation: a high-tier grant has no maker/checker approval step (ISO A.5.3 SoD); one would need an
 * approval state on the grant row.
 */
import { Role, DomainRole, type Floor } from '@prisma/client';
import { createPrismaClient } from '../lib/prismaFactory';
import { humanDomainRole, agentDomainRole, roleAtLeast, isGrantActive, domainFloor, agentAdmittedToFloor, type DomainRoleName } from './permissionService';
import { privateFloorExclusion } from './node/privateFloor';
import { getEvalStatusForAgents, evalBadge } from './agentEvalStatusService';
import { createSystemAuditLog, type AuthorityAuditCtx } from './auditService';
import { FEATURES } from '../config/constants';
import { HumanOnlyActError } from './humanOnlyAct';
import { staffAccess } from '../config/capabilities';

const prisma = createPrismaClient();

/**
 * The grantable domain roster is the DATABASE's, not a declaration.
 *
 * A hardcoded array of codes would make every domain missing from it invisible to every route in
 * this service: grants that EXIST in the table could not be listed, changed or revoked through any
 * API, and setAgentDomainPermission would refuse them as "unknown domain". A list that must be
 * edited by hand every time a domain is added is a list that is wrong between the two edits.
 *
 * So the catalogue is read instead. Deliberately UNFILTERED by isActive: an inactive row is still a real
 * grant target (an extension may register a grant-target pseudo-domain with no Node layers, kept out of
 * the tenant layer wizard with isActive:false), and a domain being retired from the wizard must never
 * silently strip the grants already written against it. Grantability follows existence, not activity.
 *
 * Cached briefly: effectivePermissions loops every code, and the roster changes about as often as the
 * schema does. The TTL bounds staleness to seconds without making a per-domain query storm.
 */
const DOMAIN_CACHE_MS = 30_000;
let domainCache: { at: number; codes: string[] } | null = null;

export async function grantableDomainCodes(): Promise<string[]> {
  const now = Date.now();
  if (domainCache && now - domainCache.at < DOMAIN_CACHE_MS) return domainCache.codes;
  const rows = await prisma.domainDefinition.findMany({
    select: { code: true },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
  });
  const codes = rows.map((r) => r.code);
  // An empty read is a FAILED read, not an estate with no domains. Serving [] would make every domain
  // "unknown" (refusing writes that should pass) and render an empty authority matrix as if it were
  // the truth — the shape. Keep the last good roster instead, and say so.
  if (!codes.length) {
    if (domainCache) {
      console.warn('[grantService] domain roster read returned 0 rows — keeping the last good roster');
      return domainCache.codes;
    }
    throw new GrantError('BAD_INPUT', 'the domain catalogue is empty or unreadable — refusing to answer with an empty roster');
  }
  domainCache = { at: now, codes };
  return codes;
}
async function isGrantableDomain(code: string): Promise<boolean> {
  return (await grantableDomainCodes()).includes(code);
}

export interface Requester {
  userId: string;
  role: Role;
  groupId: string | null;
  isPlatformStaff: boolean;
  /** Request provenance for the chained audit row every grant write lands. */
  audit?: AuthorityAuditCtx;
  /** agentSignal(req): non-null when the caller is an agent. REQUIRED so every builder states it; the
   *  write seams refuse on it (a grant is a human-only act), so the rule holds below the route as well. */
  agentSignal: string | null;
  /** The acting agent / delegation for the private-floor gate; see floorRequesterFrom. */
  actingAgentRef?: string | null;
  delegationToken?: string | null;
}

function assertHuman(requester: Requester): void {
  if (requester.agentSignal) throw new HumanOnlyActError('GRANT_OR_SEAT', requester.agentSignal);
}

/** Every grant change lands on the hash-chained system audit trail, in the same transaction. */
function auditGrant(tx: any, requester: Requester, groupId: string | null, action: string, entityType: string, entityId: string, details: Record<string, unknown>) {
  return createSystemAuditLog(action, { userId: requester.userId, groupId: groupId ?? undefined, ...requester.audit }, entityType, entityId, details, tx);
}

/** A typed authorization failure the routes map to an HTTP status. */
export class GrantError extends Error {
  constructor(public code: 'NOT_FOUND' | 'FORBIDDEN' | 'TENANT' | 'AMPLIFY' | 'BAD_INPUT', message: string) {
    super(message);
    this.name = 'GrantError';
  }
}

type AgentRow = { id: string; groupId: string | null; humanOwnerId: string | null; enabled: boolean; visibility: string; maxClearanceTier: string; isMainAgent: boolean; floors: Floor[] };

export async function loadAgent(agentId: string): Promise<AgentRow> {
  const agent = await prisma.agent.findUnique({
    where: { id: agentId },
    select: { id: true, groupId: true, humanOwnerId: true, enabled: true, visibility: true, maxClearanceTier: true, isMainAgent: true, floors: true },
  });
  if (!agent) throw new GrantError('NOT_FOUND', `agent ${agentId} not found`);
  return agent as AgentRow;
}

/** WHO may share this agent with a user (Lock 1): an ADMIN or vendor staff in the same tenant. The
 * agent's humanOwner is deliberately not on this list: agent authority is set at company level. */
function assertCanAdminister(requester: Requester, agent: AgentRow): void {
  if (requester.isPlatformStaff) return;
  // Same-tenant predicate first (the "another department" wall applies to admins too).
  if (agent.groupId && requester.groupId && agent.groupId !== requester.groupId) {
    throw new GrantError('TENANT', 'agent belongs to another tenant');
  }
  if (requester.role === 'ADMIN') return; // a tenant admin
  throw new GrantError('FORBIDDEN', 'only an ADMIN may share this agent');
}

/**
 * WHO may set a subagent's company-level grant on a domain (Lock B): an ADMIN of the agent's own
 * tenant, or a floor steward of THAT domain's floor in that tenant. Fails closed
 * throughout: both tenants must be set and equal, the requester must be an active member of
 * it, a domain with no floor is refused, and there is no staff short-circuit.
 */
async function assertCanSetAgentGrant(requester: Requester, agent: AgentRow, code: string): Promise<Floor> {
  if (!agent.groupId || !requester.groupId || agent.groupId !== requester.groupId) {
    throw new GrantError('TENANT', `an agent grant is set inside the agent's own tenant only`);
  }
  const me = await prisma.user.findUnique({ where: { id: requester.userId }, select: { isActive: true, groupId: true } });
  if (!me?.isActive || me.groupId !== agent.groupId) throw new GrantError('FORBIDDEN', 'requester is not an active member of this tenant');
  const floor = await domainFloor(code);
  if (!floor) throw new GrantError('FORBIDDEN', `domain ${code} has no floor; nobody can grant on it`);
  if (requester.role === 'ADMIN') return floor;
  const steward = await prisma.floorSteward.findUnique({
    where: { userId_floor_groupId: { userId: requester.userId, floor, groupId: agent.groupId } }, select: { id: true },
  });
  if (steward) return floor;
  throw new GrantError('FORBIDDEN', `only an ADMIN or the steward of the ${floor} floor may set this grant`);
}

/**
 * Read floor: the per-axis grant reads name
 * people (grant rows carry emails) and map an agent's authority, so they sit ABOVE a bare read.
 * Staff bypass; same tenant required (the "another department" wall applies to reads too); then
 * the agent's owner or a tenant ADMIN/EDITOR. A bare VIEWER (or lower/absent role) is refused —
 * mirrors canReadDomainPrincipals (routes/omnivault.ts) plus the tenant predicate loadAgent
 * makes cheap here. Exported for the refusal-shaped unit test.
 */
export function assertCanReadAgentAxes(requester: Requester, agent: AgentRow): void {
  if (requester.isPlatformStaff) return;
  if (agent.groupId && requester.groupId && agent.groupId !== requester.groupId) {
    throw new GrantError('TENANT', 'agent belongs to another tenant');
  }
  if (agent.humanOwnerId === requester.userId) return; // the owner may read what they administer
  if (requester.role === 'ADMIN' || requester.role === 'EDITOR') return;
  throw new GrantError('FORBIDDEN', "viewing an agent's grants or domain scope requires the EDITOR or ADMIN role");
}

// ── Lock B — the agent's per-domain scope ──────────────────────────────────────

export async function listAgentDomainPermissions(requester: Requester, agentId: string) {
  const agent = await loadAgent(agentId);
  assertCanReadAgentAxes(requester, agent);
  const rows = await prisma.agentDomainPermission.findMany({
    where: { agentId }, select: { domainCode: true, role: true, groupId: true, grantedById: true, updatedAt: true },
    orderBy: { domainCode: 'asc' },
  });
  return rows;
}

/**
 * Set (upsert) an agent's role in one domain. Subset-only: the requester must themselves hold ≥ the role
 * they are assigning in that domain. Setting NONE clears the lock (still an explicit, audited row).
 */
export async function setAgentDomainPermission(
  requester: Requester,
  agentId: string,
  domainCode: string,
  role: DomainRoleName
) {
  const code = domainCode?.toUpperCase();
  // An agent is refused before any DB read, so the refusal never depends on a reachable database.
  assertHuman(requester);
  if (!(await isGrantableDomain(code))) throw new GrantError('BAD_INPUT', `unknown domain ${domainCode}`);
  if (!['NONE', 'VIEWER', 'EDITOR'].includes(role)) throw new GrantError('BAD_INPUT', `invalid role ${role}`);
  const agent = await loadAgent(agentId);
  // The main agent's authority IS its human's; there is nothing to grant it once the mirror is on.
  if (agent.isMainAgent && FEATURES.OMNIVAULT_MAIN_AGENT_MIRROR) {
    throw new GrantError('FORBIDDEN', `MAIN_AGENT_MIRRORS_HUMAN: the main agent holds its human's role; it has no grants to set`);
  }
  const floor = await assertCanSetAgentGrant(requester, agent, code);
  // No grant on a floor the agent does not hold. The wall would clamp it at runtime anyway,
  // but a staged grant would go live the day someone added the floor.
  if (role !== 'NONE' && !agentAdmittedToFloor(agent.floors, floor)) {
    throw new GrantError('FORBIDDEN', `the agent is not on the ${floor} floor`);
  }

  // SUBSET-ONLY (no privilege amplification): the granter's OWN role in this domain must dominate.
  const granterRole = await humanDomainRole(
    { userId: requester.userId, groupId: requester.groupId, role: requester.role, isPlatformStaff: staffAccess(requester.isPlatformStaff) },
    code
  );
  if (role !== 'NONE' && !roleAtLeast(granterRole, role)) {
    throw new GrantError('AMPLIFY', `cannot grant ${role} on ${code}: you only hold ${granterRole}`);
  }

  // The grant key carries the tenant. This admin surface administers the agent's HOME-tenant
  // grant; per-tenant granting is a separate surface.
  if (!agent.groupId) throw new GrantError('TENANT', 'agent has no tenant — cannot key a grant');
  const groupId = agent.groupId;
  return prisma.$transaction(async (tx) => {
    const key = { agentId_domainCode_groupId: { agentId, domainCode: code, groupId } };
    const before = await tx.agentDomainPermission.findUnique({ where: key, select: { role: true } });
    const row = await tx.agentDomainPermission.upsert({
      where: key,
      create: { agentId, domainCode: code, role: role as DomainRole, groupId, grantedById: requester.userId },
      update: { role: role as DomainRole, grantedById: requester.userId, viaFloor: null, viaFloorRole: null }, // an explicit grant: clears any floor-issued provenance
    });
    await auditGrant(tx, requester, groupId, 'AGENT_DOMAIN_PERMISSION_SET', 'Agent', agentId,
      { domainCode: code, from: before?.role ?? null, to: role });
    return row;
  });
}

// ── Lock 1 — sharing (UserAgentGrant) ──────────────────────────────────────────

export async function listAgentGrants(requester: Requester, agentId: string) {
  const agent = await loadAgent(agentId);
  assertCanReadAgentAxes(requester, agent);
  const rows = await prisma.userAgentGrant.findMany({
    where: { agentId },
    select: { userId: true, canReshare: true, grantedById: true, createdAt: true, revokedAt: true,
      approvalRequired: true, approvedById: true, approvedAt: true,
      user: { select: { email: true, firstName: true, lastName: true } } },
    orderBy: { createdAt: 'desc' },
  });
  // Surface the maker/checker state explicitly for the admin screen.
  return rows.map((r) => ({
    ...r,
    status: r.revokedAt ? 'REVOKED' : isGrantActive(r) ? 'ACTIVE' : 'PENDING_APPROVAL',
  }));
}

/** A grant is "high-tier" (needs maker/checker) when it hands a HIGH-clearance agent to a human. */
function isHighTier(agent: AgentRow): boolean {
  return agent.maxClearanceTier === 'HIGH';
}

/**
 * Grant (or re-activate) an agent to a user. Owner/ADMIN only; same tenant; deny-by-default until granted.
 * High-tier grants (HIGH-clearance agent) are created PENDING (approvalRequired, no approvedAt) and must be
 * signed off by a DIFFERENT admin before the gate treats them as active (SoD — ISO A.5.3).
 */
export async function grantAgentToUser(requester: Requester, agentId: string, targetUserId: string, canReshare = false) {
  assertHuman(requester);
  const agent = await loadAgent(agentId);
  assertCanAdminister(requester, agent);
  const target = await prisma.user.findUnique({ where: { id: targetUserId }, select: { id: true, groupId: true } });
  if (!target) throw new GrantError('NOT_FOUND', `user ${targetUserId} not found`);
  if (agent.groupId && target.groupId && agent.groupId !== target.groupId) {
    throw new GrantError('TENANT', 'cannot grant an agent to a user in another tenant');
  }
  const approvalRequired = isHighTier(agent);
  return prisma.$transaction(async (tx) => {
    const row = await tx.userAgentGrant.upsert({
      where: { userId_agentId: { userId: targetUserId, agentId } },
      create: { userId: targetUserId, agentId, groupId: agent.groupId, grantedById: requester.userId, canReshare, approvalRequired },
      // Re-activation clears the revoke; a high-tier re-grant re-enters PENDING (approval must be re-earned).
      update: { revokedAt: null, canReshare, grantedById: requester.userId, approvalRequired,
        ...(approvalRequired ? { approvedById: null, approvedAt: null } : {}) },
    });
    await auditGrant(tx, requester, agent.groupId, 'AGENT_GRANT_GRANT', 'Agent', agentId,
      { targetUserId, canReshare, approvalRequired });
    return row;
  });
}

/**
 * Approve a pending high-tier grant (the CHECKER half of maker/checker). ADMIN only, and the approver
 * MUST differ from the maker (grantedById) — you cannot approve your own grant (SoD). No-op-safe on an
 * already-active low-tier grant.
 */
export async function approveGrant(requester: Requester, agentId: string, targetUserId: string) {
  assertHuman(requester);
  const agent = await loadAgent(agentId);
  assertCanAdminister(requester, agent);
  if (requester.role !== 'ADMIN' && !requester.isPlatformStaff) {
    throw new GrantError('FORBIDDEN', 'only an ADMIN may approve a grant');
  }
  const grant = await prisma.userAgentGrant.findUnique({
    where: { userId_agentId: { userId: targetUserId, agentId } },
    select: { grantedById: true, approvalRequired: true, approvedAt: true, revokedAt: true },
  });
  if (!grant) throw new GrantError('NOT_FOUND', 'grant not found');
  if (grant.revokedAt) throw new GrantError('BAD_INPUT', 'cannot approve a revoked grant');
  if (!grant.approvalRequired) return { approved: true, note: 'grant did not require approval' };
  if (grant.grantedById === requester.userId) {
    throw new GrantError('FORBIDDEN', 'separation of duties: the maker of a grant cannot approve it');
  }
  await prisma.$transaction(async (tx) => {
    await tx.userAgentGrant.update({
      where: { userId_agentId: { userId: targetUserId, agentId } },
      data: { approvedById: requester.userId, approvedAt: new Date() },
    });
    await auditGrant(tx, requester, agent.groupId, 'AGENT_GRANT_APPROVE', 'Agent', agentId,
      { targetUserId, makerId: grant.grantedById });
  });
  return { approved: true };
}

/** Soft-revoke a grant (sets revokedAt; provenance kept). Idempotent. Owner/ADMIN only. */
export async function revokeAgentGrant(requester: Requester, agentId: string, targetUserId: string) {
  assertHuman(requester);
  const agent = await loadAgent(agentId);
  assertCanAdminister(requester, agent);
  const res = await prisma.$transaction(async (tx) => {
    const r = await tx.userAgentGrant.updateMany({
      where: { userId: targetUserId, agentId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    // An idempotent no-op revoke changed nothing, so it writes no row.
    if (r.count) await auditGrant(tx, requester, agent.groupId, 'AGENT_GRANT_REVOKE', 'Agent', agentId, { targetUserId });
    return r;
  });
  return { revoked: res.count };
}

/**
 * WHO may read a user's agent grants or effective authority: the user themself, vendor staff, or a tenant
 * ADMIN/EDITOR in the user's own tenant (the same floor as assertCanReadAgentAxes). Another tenant's user is
 * indistinguishable from a missing one (NOT_FOUND). Exported for the refusal-shaped unit test.
 */
export function assertCanReadUserAuthority(requester: Requester, target: { id: string; groupId: string | null }): void {
  if (requester.isPlatformStaff) return;
  if (requester.userId === target.id) return;
  if (!target.groupId || target.groupId !== requester.groupId) throw new GrantError('NOT_FOUND', `user ${target.id} not found`);
  if (requester.role === 'ADMIN' || requester.role === 'EDITOR') return;
  throw new GrantError('FORBIDDEN', "viewing another user's agent authority requires the EDITOR or ADMIN role");
}

/** Agents currently usable by a user (ACTIVE grants only — pending-approval grants excluded). */
export async function listUserAgents(requester: Requester, userId: string) {
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, groupId: true } });
  if (!target) throw new GrantError('NOT_FOUND', `user ${userId} not found`);
  assertCanReadUserAuthority(requester, target);
  const grants = await prisma.userAgentGrant.findMany({
    where: { userId, revokedAt: null },
    select: { canReshare: true, revokedAt: true, approvalRequired: true, approvedAt: true,
      agent: { select: { id: true, name: true, enabled: true, visibility: true, humanOwnerId: true } } },
  });
  return grants.filter(isGrantActive).map((g) => ({ ...g.agent, canReshare: g.canReshare }));
}

// ── Principals roster (read) — the picker source for the two-lock admin screen ──
// The registry/desktop contract is name-keyed and exposes no Agent.id; the grant workflow is
// entirely id-addressed. This tenant-scoped read gives the admin UI the {id, name} of every
// agent and user it can wire together. Read-only, deny-by-default via the tenant predicate.
export async function listPrincipals(requester: Requester) {
  const tenant = requester.isPlatformStaff ? {} : { groupId: requester.groupId ?? '__none__' };
  const [agentRows, userRows] = await Promise.all([
    prisma.agent.findMany({
      where: tenant,
      select: { id: true, name: true, title: true, councilSeat: true, enabled: true, visibility: true, maxClearanceTier: true, status: true, humanOwnerId: true, groupId: true, departmentNodeId: true, model: true },
      orderBy: { name: 'asc' },
    }),
    prisma.user.findMany({
      where: { ...tenant, isPlatformStaff: false },
      select: { id: true, email: true, firstName: true, lastName: true, role: true, departmentNodeId: true },
      orderBy: [{ firstName: 'asc' }, { email: 'asc' }],
    }),
  ]);
  // Hide private-floor (Personal dept) members from the roster unless authorized.
  const exclude = new Set(await privateFloorExclusion(requester, requester.groupId ?? '__none__'));
  const agents = exclude.size ? agentRows.filter((a) => !a.departmentNodeId || !exclude.has(a.departmentNodeId)) : agentRows;
  const users = exclude.size ? userRows.filter((usr) => !usr.departmentNodeId || !exclude.has(usr.departmentNodeId)) : userRows;

  // Enrich (2 batched queries, no N+1): departmentName for every principal + eval-status for agents.
  const deptIds = [...new Set([...agents, ...users].map((p) => p.departmentNodeId).filter((x): x is string => !!x))];
  const [deptRows, evalMap] = await Promise.all([
    deptIds.length ? prisma.node.findMany({ where: { id: { in: deptIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
    getEvalStatusForAgents(agents.map((a) => a.id)),
  ]);
  const deptName = new Map(deptRows.map((d) => [d.id, d.name]));

  return {
    agents: agents.map((a) => {
      const ev = evalMap.get(a.id);
      const status = ev?.status ?? 'unevaluated';
      return {
        ...a, kind: 'agent' as const,
        departmentName: a.departmentNodeId ? deptName.get(a.departmentNodeId) ?? null : null,
        evalStatus: { status, latestScore: ev?.latestScore ?? null, badge: evalBadge(status) },
      };
    }),
    users: users.map((usr) => ({
      ...usr, kind: 'human' as const,
      departmentName: usr.departmentNodeId ? deptName.get(usr.departmentNodeId) ?? null : null,
    })),
  };
}

// ── The effective intersection — the live two-lock admin/demo primitive ─────────

export interface EffectiveDomain {
  domainCode: string;
  humanRole: DomainRoleName;
  agentRole: DomainRoleName;
  effectiveRole: DomainRoleName; // MIN(human, agent)
  canRead: boolean;
  canWrite: boolean;
}

/**
 * Per-domain effective authority for a (human, agent) pair — role = MIN(human, agent) across all
 * grantable domains (every catalogue row, see grantableDomainCodes), plus whether an active grant exists. This is exactly what the two-lock admin screen renders
 * and what proves cross-department isolation to a buyer's CISO. Read-only.
 */
export async function effectivePermissions(requester: Requester, userId: string, agentId: string) {
  const human = await prisma.user.findUnique({
    where: { id: userId }, select: { id: true, role: true, groupId: true, isPlatformStaff: true },
  });
  if (!human) throw new GrantError('NOT_FOUND', `user ${userId} not found`);
  assertCanReadUserAuthority(requester, human);
  const agent = await loadAgent(agentId);
  // The agent must sit in the requester's tenant too; another tenant's agent reads as missing.
  if (!requester.isPlatformStaff && agent.groupId !== requester.groupId) throw new GrantError('NOT_FOUND', `agent ${agentId} not found`);
  const grant = await prisma.userAgentGrant.findUnique({
    where: { userId_agentId: { userId, agentId } },
    select: { revokedAt: true, approvalRequired: true, approvedAt: true },
  });
  const hasGrant = isGrantActive(grant);
  const sameTenant = staffAccess(human.isPlatformStaff) || (!!human.groupId && human.groupId === agent.groupId);

  const domains: EffectiveDomain[] = [];
  for (const domainCode of await grantableDomainCodes()) {
    const humanRole = await humanDomainRole(
      { userId: human.id, groupId: human.groupId, role: human.role, isPlatformStaff: staffAccess(human.isPlatformStaff) },
      domainCode
    );
    // The acting tenant for this pair is the human's tenant (staff viewers read the agent's home tenant,
    // mirroring the sameTenant collapse below) tenant-keyed Lock B.
    // The main agent mirrors its human, exactly as can() computes it.
    const agentRole = agent.isMainAgent && FEATURES.OMNIVAULT_MAIN_AGENT_MIRROR ? humanRole
      : await agentDomainRole(agentId, domainCode, staffAccess(human.isPlatformStaff) ? agent.groupId : human.groupId);
    // MIN(human, agent), but a missing grant or a tenant mismatch collapses everything to NONE — the
    // gate would deny regardless, so the admin view must reflect that truth.
    const gated = hasGrant && sameTenant && agent.enabled;
    const effectiveRole: DomainRoleName = !gated ? 'NONE' : (roleAtLeast(humanRole, agentRole) ? agentRole : humanRole);
    domains.push({
      domainCode, humanRole, agentRole, effectiveRole,
      canRead: roleAtLeast(effectiveRole, 'VIEWER'),
      canWrite: roleAtLeast(effectiveRole, 'EDITOR'),
    });
  }
  return { userId, agentId, hasActiveGrant: hasGrant, sameTenant, agentEnabled: agent.enabled, domains };
}

export const GrantService = {
  listAgentDomainPermissions, setAgentDomainPermission,
  listAgentGrants, grantAgentToUser, approveGrant, revokeAgentGrant, listUserAgents,
  listPrincipals, effectivePermissions, grantableDomainCodes,
};
export default GrantService;

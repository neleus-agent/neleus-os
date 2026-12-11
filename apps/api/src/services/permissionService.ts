/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * PermissionService — the OmniVault two-lock authorization gate.
 *
 * THE ONE CHOKE POINT. `can()` is the sole server-side decision for every domain action, uniform
 * across human-direct (agent = null), human-via-agent (agent = X), and autonomous runs
 * (human = agent.humanOwner). Deny-by-default. The load-bearing rule is:
 *
 *     effective role = MIN(humanRole, agentRole)          // order NONE < VIEWER < EDITOR
 *
 * so a Finance colleague whose agent tries to edit your Risk register hits hRole = NONE on RISK →
 * MIN(NONE, EDITOR) = NONE → denied, no matter how powerful the agent is. That single operator *is*
 * the make-or-break guarantee ("a person from another department can't destroy your work through the
 * agents"). Owners are always human; an agent may never be set as owner.
 *
 * The desktop broker is consent/UX, NEVER authority — authorization lives here, on the trusted
 * sidecar, minted from the authenticated session (never trust the client for identity).
 * Gated behind FEATURES.OMNIVAULT_TWO_LOCK; when off, callers keep today's single-lock behaviour.
 */
import { Role, Floor } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { FEATURES } from '../config/constants';
import { floorAvailable } from '../config/capabilities';

// ── Roles & ordering ──────────────────────────────────────────────────────────
// DomainRole in the schema is { EDITOR, VIEWER, NONE }; the SEMANTIC order is NONE < VIEWER < EDITOR.
export type DomainRoleName = 'NONE' | 'VIEWER' | 'EDITOR';
const RANK: Record<DomainRoleName, number> = { NONE: 0, VIEWER: 1, EDITOR: 2 };
const minRole = (a: DomainRoleName, b: DomainRoleName): DomainRoleName => (RANK[a] <= RANK[b] ? a : b);
/** true when `a` is at least as strong as `b` (order NONE < VIEWER < EDITOR). Basis for subset-only grants. */
export const roleAtLeast = (a: DomainRoleName, b: DomainRoleName): boolean => RANK[a] >= RANK[b];
export const domainRoleRank = (r: DomainRoleName): number => RANK[r];

// Sensitivity tiers — order LOW < MEDIUM < HIGH. The type stays (delegationService + fieldVisibility
// consume it); there is no field-level CLEARANCE GUARD in can() — see the note above OWNER
// INVARIANT below. `maxClearanceTier` still rides on the principals for field-visibility use.
export type SensitivityTier = 'LOW' | 'MEDIUM' | 'HIGH';

export type Action = 'see' | 'use' | 'read' | 'write';

export type DenyReason =
  | 'TENANT'
  | 'AGENT_DISABLED'
  | 'NO_GRANT'
  // There is no 'OUT_OF_SCOPE' reason: org-unit scoping is owned by services/node/where.ts.
  // See the registered assumption in can(), step 3.
  | 'HUMAN_LOCK'
  | 'AGENT_LOCK'
  | 'AGENT_AS_OWNER'
  | 'NO_ACCOUNTABLE_HUMAN'
  // a machine-key WRITE that names no acting agent. Raised by authorizeDomain, not
  // can() — the ambiguity is a property of the REQUEST (API key present, agent absent), which can()
  // never sees. Without this, omission collapses the two-lock onto the key owner's ADMIN Lock A.
  | 'MACHINE_UNATTRIBUTED'
  // a domain on a floor this installation does not have, or whose floor is not usable right now
  // (config/capabilities.ts floorAvailable): the renderer removes it, and can() refuses it, so the API
  // answers the same way.
  | 'EDITION';

export interface HumanPrincipal {
  userId: string;
  groupId: string | null;
  role: Role; // ADMIN | EDITOR | VIEWER (system role — ADMIN bypasses per-domain rows)
  isPlatformStaff: boolean;
  orgUnitScopeNodeId?: string | null;
  maxClearanceTier?: SensitivityTier;
}

export interface ActingAgent {
  id: string;
  groupId: string | null;
  enabled: boolean;
  /** Agent.isMainAgent — the main agent's Lock B IS its human's role (computed, never read from
   *  grant rows). Required so every builder is found by the compiler; it comes from the flag ONLY, never
   *  the name. */
  isMain: boolean;
  maxClearanceTier?: SensitivityTier;
  /** Agent.floors — the floor set. Required, so every builder is found by the compiler; an
   *  empty set is admitted to no floor (fail closed). */
  floors: readonly Floor[];
}

// ── Floor wall (fail-open closed; floor SETS) ─────────────────────────────────────────────────────────────────────
// Every domain sits on exactly one floor (DomainDefinition.floor: GRC, PERSONAL, or a floor an extension adds). An acting
// agent must hold the domain's floor in its set (Agent.floors) or its lock clamps to NONE inside
// can(). The clamp runs AFTER agentDomainRole, so
// a mistaken grant or seat on a personal domain is inert rather than load-bearing: grants cannot
// cross the wall. Human-direct access is untouched (the wall is agent isolation; human authority is
// Lock A / canSeePrivateFloor's lane).
//
// THIS FAILS CLOSED. Three rules, none of them optional:
//
//   1. A FAILED CATALOGUE READ IS NEVER AN EMPTY CATALOGUE. An empty map would leave every domain
//      without a floor, so treating a failed read as empty would decide the wall on no data at all.
//      A failed read refuses instead. Test convenience never relaxes this production security
//      control: a sparse test mock must supply the catalogue rows it needs.
//   2. THE FAILURE PATH NEVER WRITES THE CACHE. Caching a failed read would keep serving it after the
//      database recovers. On failure we serve the last known good map if we hold one (a transient
//      blip should not 500 a tenant we can still answer for) and refuse outright if we do not.
//   3. A MAP MISS IS NO FLOOR, AND NO FLOOR ADMITS NO AGENT. An unknown domain code clamps every
//      acting agent rather than admitting any, which is this file's own deny-by-default doctrine
//      (see :12 and :217).
//
// The sibling to keep this consistent with is knownDomainCodes() in routes/nodes/shared.ts, which
// already refuses to cache an empty read for the same reason and says so.
//
// The cache stays, but its justifying premise — "the map only changes via seeders" — dies the moment
// floors are client-configurable. Hence clearFloorCache(), which ANY in-process write that changes a
// domain's floor must call. A SEEDER runs in its own process and cannot reach a running API's cache:
// after a re-seed the API picks the change up when FLOOR_CACHE_TTL_MS expires (or on restart).
// A standing review recommendation is to delete the cache outright; that is a separate decision and
// deliberately not taken here.
const FLOOR_CACHE_TTL_MS = 5 * 60_000;
let floorCache: { at: number; map: Map<string, Floor> } | null = null;

/** Raised when the domain catalogue cannot be read and no good map is held. Refusing is the point:
 *  an unevaluable wall must stop the request, never wave it through. */
export class DomainFloorUnavailableError extends Error {
  constructor(detail: string) {
    super(`DOMAIN_FLOOR_UNAVAILABLE: the domain catalogue could not be read, so the agent floor wall cannot be evaluated (${detail})`);
    this.name = 'DomainFloorUnavailableError';
  }
}

/** Drop the memoised domain→floor map. Call from any write that changes a domain's floor, and
 *  from any test that has changed the catalogue underneath a warmed cache. */
export function clearFloorCache(): void {
  floorCache = null;
}

/** The domain's floor, or null for a code the catalogue does not hold (no agent is admitted). */
export async function domainFloor(domainCode: string): Promise<Floor | null> {
  if (!floorCache || Date.now() - floorCache.at > FLOOR_CACHE_TTL_MS) {
    let rows: Array<{ code: string; floor: Floor }>;
    try {
      rows = (await prisma.domainDefinition.findMany({ select: { code: true, floor: true } })) ?? [];
    } catch (err) {
      return floorFallback(domainCode, err instanceof Error ? err.message : String(err));
    }
    // An EMPTY catalogue is indistinguishable from a broken one and is never a real state — the
    // seeders guarantee rows. Treat it as a failure rather than as "no domain has a floor".
    if (!rows.length) return floorFallback(domainCode, 'the catalogue returned zero rows');
    floorCache = { at: Date.now(), map: new Map(rows.map((r) => [r.code, r.floor])) };
  }
  return floorCache.map.get(domainCode.toUpperCase()) ?? null;
}

/** The read failed. Serve the last good map if we hold one, otherwise refuse. Never caches. */
function floorFallback(domainCode: string, detail: string): Floor | null {
  if (floorCache) return floorCache.map.get(domainCode.toUpperCase()) ?? null;
  throw new DomainFloorUnavailableError(detail);
}

/** Pure floor-admission predicate: set membership. An unknown domain (null) or an empty set admits
 *  nothing (fail closed). */
export function agentAdmittedToFloor(agentFloors: readonly Floor[] | null | undefined, floor: Floor | null): boolean {
  return floor != null && (agentFloors ?? []).includes(floor);
}

export interface CanInput {
  human: HumanPrincipal;
  agent: ActingAgent | null; // null = human-direct
  domainCode: string;
  action: Action;
  /** Tenant of the target node, when known (create → the human's own group). Enforces the group predicate. */
  nodeGroupId?: string | null;
  /** Set true when the action would set an AGENT as a node's owner/head — always denied. */
  setsAgentAsOwner?: boolean;
  targetNodeId?: string | null;
  /** Set true when the write CREATES a node (so no target node exists yet). Extends the accountable-human rule to the create
   *  side: an agent-context create must resolve a live accountable human — the
   *  proposedHeadId or the domain seat — or be refused, instead of minting a node every later agent
   *  write must refuse. */
  createsNode?: boolean;
  /** The headId the create intends to write, when the caller supplied one (only read with createsNode). */
  proposedHeadId?: string | null;
}

export interface CanResult {
  allow: boolean;
  reason?: DenyReason;
  /** The effective (intersected) role, for diagnostics/UX. */
  role?: DomainRoleName;
  humanRole?: DomainRoleName;
  agentRole?: DomainRoleName;
}

const deny = (reason: DenyReason, extra?: Partial<CanResult>): CanResult => ({ allow: false, reason, ...extra });
const allow = (extra?: Partial<CanResult>): CanResult => ({ allow: true, ...extra });

// ── Seat⇒VIEWER resolver — flag-gated, additive ────────────────────────
// Holding a DomainPrincipal seat (owner/secondary for a human; primary/secondary for an agent) implies
// VIEWER at check time (a seat confers accountability and READ, never write)
// — no grant rows written — but ONLY where no explicit row exists. See
// the PRECEDENCE block above resolveDomainRole() for why that qualifier is load-bearing.
/** True iff this human holds a domain seat (humanOwner or humanSecondary) in their tenant for `domainCode`. */
async function humanHoldsSeat(userId: string, groupId: string | null, domainCode: string): Promise<boolean> {
  if (!groupId) return false;
  const row = await prisma.domainPrincipal.findFirst({
    // Match the canonical (uppercase) domain code stored on DomainDefinition, mirroring the sibling
    // domainPrincipalService lookups — a lower/mixed-case domainCode must still resolve its seat.
    where: { groupId, domain: { code: domainCode.toUpperCase() }, OR: [{ humanOwnerId: userId }, { humanSecondaryId: userId }] },
    select: { id: true },
  });
  return !!row;
}
/** True iff this agent holds a domain seat (agenticPrimary or agenticSecondary) for `domainCode` in the
 *  ACTING tenant (Lock 2 tenant axis): a seat confers authority only inside the tenant the
 *  request acts in — an estate seat must not answer for a client tenant. */
async function agentHoldsSeat(agentId: string, domainCode: string, tenantGroupId: string | null): Promise<boolean> {
  if (!tenantGroupId) return false;
  const row = await prisma.domainPrincipal.findFirst({
    // Canonical (uppercase) domain code — same normalization as humanHoldsSeat / domainPrincipalService.
    where: { groupId: tenantGroupId, domain: { code: domainCode.toUpperCase() }, OR: [{ agenticPrimaryId: agentId }, { agenticSecondaryId: agentId }] },
    select: { id: true },
  });
  return !!row;
}

// ── AUTHORITY PRECEDENCE — the rule both locks resolve by ────────────────────────────
// TWO sources can answer "what role does this principal hold on this domain": an explicit grant row, and
// a DomainPrincipal seat. Their PRECEDENCE is the whole point. The seat is a DEFAULT (holding a seat
// implies a role at check time, no grant rows written), never an OVERRIDE. A guard written as
// `grantRole !== 'EDITOR'` is the trap to avoid: an explicit NONE satisfies it, so a row written
// specifically to DENY would return the seat's role, the admin surface's role control could not
// produce a refusal, and a control that cannot refuse is not a control at all. The rule, at both
// call sites:
//
//     AN EXPLICIT ROW WINS — INCLUDING 'NONE'. The seat answers ONLY where nothing is written.
//
// Two things this must NOT be "simplified" into:
//   1. Deleting the seat clause. A seat-holder that cannot read the domain it answers for is incoherent,
//      so the seat still answers, at VIEWER. Write comes only from a row somebody wrote and signed.
//   2. Row-precedence alone. It is INERT unless 'NONE' is storable. If the permissions route DELETED
//      the row on NONE, "explicitly denied" and "never granted" would be the same state, and denying
//      a seated human would silently re-grant them a role through the seat. So NONE is stored as a
//      row on both sides; the two rules only work as a pair.
export type RoleSource = 'row' | 'seat' | 'admin' | 'unset';
export interface ResolvedDomainRole {
  /** The role the gate will enforce. */
  role: DomainRoleName;
  /** The stored row's role, or null when no row exists — what an admin surface may edit. */
  grantedRole: DomainRoleName | null;
  /** Where `role` came from, so a surface can render the truth instead of re-deriving it. */
  source: RoleSource;
}

/** The human's domain role, with provenance. ADMIN is EDITOR-equivalent everywhere (bypasses rows). */
export async function humanDomainRoleResolved(human: HumanPrincipal, domainCode: string): Promise<ResolvedDomainRole> {
  if (human.role === 'ADMIN') return { role: 'EDITOR', grantedRole: null, source: 'admin' };
  const row = await prisma.userDomainPermission.findUnique({
    where: { userId_domainCode: { userId: human.userId, domainCode } },
    select: { role: true },
  });
  // An explicit row is authoritative — including NONE, which is a DENY and not an absence.
  if (row) {
    const r = row.role as DomainRoleName;
    return { role: r, grantedRole: r, source: 'row' };
  }
  if (FEATURES.OMNIVAULT_DOMAIN_PRINCIPALS && (await humanHoldsSeat(human.userId, human.groupId, domainCode))) {
    return { role: 'VIEWER', grantedRole: null, source: 'seat' }; // read, never write
  }
  return { role: 'NONE', grantedRole: null, source: 'unset' }; // deny-by-default
}

/** The agent's own domain role (Lock B) IN THE ACTING TENANT, with provenance. No row and no seat = NONE.
 *  the grant key carries the tenant — (agentId, domainCode, groupId) — so per-tenant agent
 *  authority is expressible and an estate grant can never answer for a client tenant. A null tenant is a
 *  tenant miss, not a wildcard: NONE. */
export async function agentDomainRoleResolved(
  agentId: string,
  domainCode: string,
  tenantGroupId: string | null
): Promise<ResolvedDomainRole> {
  if (!tenantGroupId) return { role: 'NONE', grantedRole: null, source: 'unset' };
  const row = await prisma.agentDomainPermission.findUnique({
    where: { agentId_domainCode_groupId: { agentId, domainCode, groupId: tenantGroupId } },
    select: { role: true },
  });
  if (row) {
    const r = row.role as DomainRoleName;
    return { role: r, grantedRole: r, source: 'row' };
  }
  if (FEATURES.OMNIVAULT_DOMAIN_PRINCIPALS && (await agentHoldsSeat(agentId, domainCode, tenantGroupId))) {
    return { role: 'VIEWER', grantedRole: null, source: 'seat' }; // read, never write
  }
  return { role: 'NONE', grantedRole: null, source: 'unset' };
}

/** The human's domain role. Thin projection of humanDomainRoleResolved — the gate's existing seam. */
export async function humanDomainRole(human: HumanPrincipal, domainCode: string): Promise<DomainRoleName> {
  return (await humanDomainRoleResolved(human, domainCode)).role;
}

/** The agent's own domain role (Lock B) in the acting tenant. Thin projection of the resolver above. */
export async function agentDomainRole(
  agentId: string,
  domainCode: string,
  tenantGroupId: string | null
): Promise<DomainRoleName> {
  return (await agentDomainRoleResolved(agentId, domainCode, tenantGroupId)).role;
}

/**
 * Is there an ACTIVE grant of this agent to this human? (Lock 1 — sharing.)
 * Active = not revoked AND (no approval required OR it has been approved). A high-tier grant awaiting
 * its second-admin approval (maker/checker) is NOT active — the gate denies until the checker signs off.
 */
export async function hasActiveGrant(userId: string, agentId: string): Promise<boolean> {
  const grant = await prisma.userAgentGrant.findUnique({
    where: { userId_agentId: { userId, agentId } },
    select: { revokedAt: true, approvalRequired: true, approvedAt: true },
  });
  return isGrantActive(grant);
}

/** The single definition of "an active grant" — shared by the gate, the admin view, and discovery. */
export function isGrantActive(
  grant: { revokedAt: Date | null; approvalRequired: boolean; approvedAt: Date | null } | null
): boolean {
  if (!grant || grant.revokedAt !== null) return false;
  return !grant.approvalRequired || grant.approvedAt !== null;
}

// ── Accountable-human rule — fail closed on a null accountable human ─────
/** A typed permission failure the throwing helper raises (mirrors AgentLifecycleError). */
export type PermissionErrorReason = 'NO_ACCOUNTABLE_HUMAN';
export class PermissionError extends Error {
  constructor(public readonly reason: PermissionErrorReason, message: string) {
    super(message);
    this.name = 'PermissionError';
  }
}

/**
 * Resolve a node's ACCOUNTABLE HUMAN — the sole accountable owner is `Node.headId`, which is ALWAYS a
 * human `User` (the owner invariant). Returns the live head `{ id }` when `headId` names a real, ACTIVE User;
 * returns `null` when headId is null OR the head User is missing / not active (the three fail-closed cases).
 * Read-only; two cheap indexed lookups (Node.headId, then User by id).
 */
export async function resolveAccountableHuman(nodeId: string): Promise<{ id: string } | null> {
  const node = await prisma.node.findUnique({
    where: { id: nodeId },
    select: { headId: true, domainCode: true, groupId: true },
  });
  if (!node) return null; // no node
  // 1) The node's own accountable owner — headId → a live, ACTIVE User.
  if (node.headId != null) {
    const head = await prisma.user.findUnique({ where: { id: node.headId }, select: { id: true, isActive: true } });
    if (head && head.isActive) return { id: head.id };
  }
  // 2) DOMAIN-OWNER FALLBACK (flag-gated) — a node with no live head inherits its domain's
  // DomainPrincipal.humanOwnerId as the accountable human, so every node still resolves to one. If that
  // too is missing/inactive, fall through to the fail-closed null (the caller refuses at runtime).
  const seatOwner = await resolveDefaultDomainHead(node.groupId, node.domainCode);
  if (seatOwner) return { id: seatOwner };
  return null; // no accountable human resolves ⇒ fail-closed
}

/**
 * The domain-seat default accountable human: DomainPrincipal.humanOwnerId for (groupId, domainCode),
 * when that user is ACTIVE. THE single implementation of the seat lookup — used by the read-path
 * fallback above, by the create-side accountable-human gate in can(), and by the mint-time backfill in
 * services/node/crud.ts — so the gate and the backfill CANNOT drift: whatever the backfill
 * would write is exactly what the gate accepts as resolvable. Flag-gated with the rest of the
 * DomainPrincipal read-path behaviour; null when no seat, dead owner, or flag off.
 */
export async function resolveDefaultDomainHead(
  groupId: string | null | undefined,
  domainCode: string | null | undefined
): Promise<string | null> {
  if (!FEATURES.OMNIVAULT_DOMAIN_PRINCIPALS || !groupId || !domainCode) return null;
  const seat = await prisma.domainPrincipal.findFirst({
    where: { groupId, domain: { code: domainCode } },
    select: { humanOwnerId: true },
  });
  if (!seat) return null;
  const owner = await prisma.user.findUnique({ where: { id: seat.humanOwnerId }, select: { id: true, isActive: true } });
  return owner && owner.isActive ? owner.id : null;
}

/**
 * The fail-closed assertion: a governed agent action MUST resolve to exactly one live accountable
 * human for its target node, or be REFUSED at runtime. Throws `PermissionError('NO_ACCOUNTABLE_HUMAN')`
 * when none resolves — never allow-then-flag. `can()` uses the non-throwing resolver above so the choke
 * point can return a clean deny; this throwing form is for direct service seams that catch typed errors.
 */
export async function assertLiveAccountableHuman(nodeId: string): Promise<{ id: string }> {
  const head = await resolveAccountableHuman(nodeId);
  if (!head) {
    throw new PermissionError(
      'NO_ACCOUNTABLE_HUMAN',
      `Node ${nodeId} has no live accountable human (headId null, or the head User is missing/inactive) — agent action refused (fail-closed)`
    );
  }
  return head;
}

/**
 * The single authorization decision. Deny-by-default: any missing/ambiguous predicate → deny.
 */
export async function can(input: CanInput): Promise<CanResult> {
  const { human, agent, domainCode, action } = input;

  // 0. TENANT — both locks and the node share a tenant. Vendor staff are cross-tenant operators.
  if (!human.isPlatformStaff) {
    if (!human.groupId) return deny('TENANT'); // a client human MUST have a tenant
    if (input.nodeGroupId != null && input.nodeGroupId !== human.groupId) return deny('TENANT');
    if (agent) {
      // The literal "another department" clause: the agent's tenant must match.
      if (agent.groupId == null || agent.groupId !== human.groupId) return deny('TENANT');
    }
  }

  if (agent) {
    if (!agent.enabled) return deny('AGENT_DISABLED');
    // Lock 1 (sharing): no active grant ⇒ the agent is invisible/unusable to this human.
    if (!(await hasActiveGrant(human.userId, agent.id))) return deny('NO_GRANT');
  }

  // 1/2. USE — "can this human use this agent at all?" — settled entirely by the grant above.
  if (action === 'use') {
    return agent ? allow() : deny('NO_GRANT'); // 'use' is meaningless without an agent
  }

  // 3a. FLOOR. A floor beyond the core's is usable only when an installed extension registers it and it is
  // usable now (config/capabilities.ts floorAvailable). The renderer removes the surface otherwise; this is the
  // server half, so a session cannot reach that floor's data by calling the API directly. No grant, seat or
  // row lifts it, human-direct included. Keyed on the
  // floor, which today changes only by seeder (no in-app write re-floors a domain; see clearFloorCache).
  if (!floorAvailable(await domainFloor(domainCode))) return deny('EDITION');

  // 3. ORG-UNIT SCOPE — deliberately NOT checked here (a guard that cannot fire is worse than
  // none: a branch keyed on an input no production caller supplies reads as an enforced control
  // while being unreachable). REGISTERED ASSUMPTION in
  // its place: org-unit scoping is owned by the QUERY layer — services/node/where.ts scopes reads and
  // routes/nodes/crud.ts applies the same subtree filter on writes — so a scoped user never RESOLVES an
  // out-of-subtree node in the first place. If a write path is ever added that bypasses where.ts, that
  // path must bring its own scope check; do not add a branch here without wiring a real caller.

  // 4. TWO-LOCK ROLE — the load-bearing line. role = MIN(humanRole, agentRole).
  // Lock B is evaluated IN THE ACTING TENANT (the human's group): an agent's authority is per-tenant
  // rows, so acting in a tenant where it holds nothing is NONE regardless of its estate grants.
  const hRole = await humanDomainRole(human, domainCode);
  // The main agent mirrors its human, so MIN(human, agent) = human. No agent row or
  // seat is consulted for it. Everything else still applies to it: tenant, enabled, Lock 1, the floor wall
  // just below (the wall is never bypassed), the accountable-human rule, and the human-only acts. Gated: see
  // FEATURES.OMNIVAULT_MAIN_AGENT_MIRROR for why.
  let aRole: DomainRoleName = agent == null ? hRole
    : agent.isMain && FEATURES.OMNIVAULT_MAIN_AGENT_MIRROR ? hRole
    : await agentDomainRole(agent.id, domainCode, human.groupId);
  // 4a. FLOOR WALL — an agent not admitted to the domain's floor clamps
  // to NONE regardless of grants or seats; the denial attributes to AGENT_LOCK below. Human-direct
  // (agent == null) is untouched.
  if (agent != null && aRole !== 'NONE' && !agentAdmittedToFloor(agent.floors, await domainFloor(domainCode))) {
    aRole = 'NONE';
  }
  const role = minRole(hRole, aRole);
  const roles = { role, humanRole: hRole, agentRole: aRole };

  const needsEditor = action === 'write';
  const required: DomainRoleName = needsEditor ? 'EDITOR' : 'VIEWER'; // see/read need VIEWER+
  if (RANK[role] < RANK[required]) {
    // Attribute the denial to whichever lock is the weaker one (drives HUMAN_LOCK vs AGENT_LOCK UX).
    const reason: DenyReason = role === hRole && RANK[hRole] <= RANK[aRole] ? 'HUMAN_LOCK' : 'AGENT_LOCK';
    return deny(reason, roles);
  }

  // 4b. ACCOUNTABILITY (fail-closed). An AGENT-initiated governed
  // WRITE against an EXISTING node must resolve to exactly one LIVE accountable human — the node's headId
  // → an ACTIVE User (the owner invariant). If headId is null, or the head User is missing/inactive, REFUSE here
  // at runtime (deny — never allow-then-flag). Scoped tightly: agent-initiated only (human-direct is
  // unchanged), writes only (reads carry no accountability exposure), and only when a target node is named
  // (creates have no node yet — the headId→User FK, see OWNER INVARIANT below, already blocks agent-owned creates).
  if (agent != null && needsEditor && input.targetNodeId) {
    const accountable = await resolveAccountableHuman(input.targetNodeId);
    if (!accountable) return deny('NO_ACCOUNTABLE_HUMAN', roles);
  }

  // 4c. ACCOUNTABILITY ON CREATE — the create-side twin of 4b. Without it the two rules compose
  // into a trap: an agent create succeeds headless, then 4b refuses every later agent write to the
  // node — a record frozen at birth. The rule is the SAME invariant applied at mint: the node the
  // create would produce must resolve a live accountable human — the supplied headId (if live) or the
  // domain seat resolveDefaultDomainHead names (which the mint-time backfill in services/node/crud.ts
  // then WRITES) — else refuse before anything exists. Human-direct creates are untouched (the rule gates
  // agents only), and 4b's existing-node path is untouched (createsNode and targetNodeId are disjoint).
  if (agent != null && needsEditor && input.createsNode) {
    let resolvable = false;
    if (input.proposedHeadId) {
      const head = await prisma.user.findUnique({
        where: { id: input.proposedHeadId },
        select: { id: true, isActive: true },
      });
      resolvable = !!(head && head.isActive);
    }
    if (!resolvable) resolvable = (await resolveDefaultDomainHead(human.groupId, domainCode)) != null;
    if (!resolvable) return deny('NO_ACCOUNTABLE_HUMAN', roles);
  }

  // There is deliberately NO field-level SENSITIVITY / OVER_CLEARANCE guard here. No field-tier write
  // path exists, so such a guard would read as an enforced control while being unreachable.
  // Introduce a real field-tier write path + the guard together IF a genuine requirement appears.

  // OWNER INVARIANT — an agent may never be a node's owner/head. The PRIMARY, reachable enforcement is
  // the `Node.headId → User` FOREIGN KEY: an Agent id is not a User id, so any attempt to set an agent as
  // head is rejected at the DB (FK Node_headId_fkey violation, node unchanged).
  // This check is defense-in-depth for any FUTURE, non-FK path that could set an agent as owner; it fires
  // only if a caller passes setsAgentAsOwner (none do today), so the invariant does NOT rest on it. Do not
  // report this line as "the" enforcement — the FK is (a control is proven by its refusal).
  if (input.setsAgentAsOwner) return deny('AGENT_AS_OWNER', roles);

  return allow(roles);
}

/**
 * Resolve the acting agent named by the request, server-side, against the registry (never trust the
 * client for the principal). The agent id/name is only ever able to NARROW authority via
 * MIN(), so a spoofed name can never escalate; but we still validate existence + tenant so an unknown
 * or cross-tenant claim denies rather than silently degrading to human-direct.
 *
 * Returns { agent } on a clean resolve, { agent: null } when no agent was named (human-direct), or
 * { denyReason } when a header WAS supplied but names an invalid/disabled/foreign agent.
 */
export async function resolveActingAgent(
  actingAgentRef: string | undefined,
  human: HumanPrincipal
): Promise<{ agent: ActingAgent | null; denyReason?: DenyReason }> {
  const ref = actingAgentRef?.trim();
  if (!ref) return { agent: null }; // human-direct

  // Accept an agent id (cuid) or its unique name. Name matching falls back to case-insensitive
  // (the brain's @-direct personas are lowercase frontmatter names, e.g. 'agent-x', while
  // the registry stores 'Agent-X'; a casing miss must resolve the agent, not silently deny as unknown).
  // Identity can only NARROW via MIN(), so a case-folded match can never escalate.
  const select = { id: true, groupId: true, enabled: true, maxClearanceTier: true, floors: true, isMainAgent: true } as const;
  const row =
    (await prisma.agent.findUnique({ where: { id: ref }, select })) ??
    (await prisma.agent.findUnique({ where: { name: ref }, select })) ??
    (await prisma.agent.findFirst({ where: { name: { equals: ref, mode: 'insensitive' } }, select }));

  if (!row) return { agent: null, denyReason: 'AGENT_DISABLED' }; // named-but-unknown ⇒ deny (not human-direct)
  if (!row.enabled) return { agent: null, denyReason: 'AGENT_DISABLED' };
  if (!human.isPlatformStaff && (row.groupId == null || row.groupId !== human.groupId)) {
    return { agent: null, denyReason: 'TENANT' };
  }
  return {
    agent: {
      id: row.id,
      groupId: row.groupId,
      enabled: row.enabled,
      maxClearanceTier: (row.maxClearanceTier as SensitivityTier) ?? 'MEDIUM',
      floors: row.floors,
      isMain: row.isMainAgent,
    },
  };
}

export const PermissionService = {
  can,
  resolveActingAgent,
  humanDomainRole,
  agentDomainRole,
  humanDomainRoleResolved,
  agentDomainRoleResolved,
  hasActiveGrant,
  resolveAccountableHuman,
  assertLiveAccountableHuman,
};
export default PermissionService;

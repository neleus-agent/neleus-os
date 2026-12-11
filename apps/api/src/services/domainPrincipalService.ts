/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * DomainPrincipalService — the SINGLE governed writer for `DomainPrincipal`.
 *
 * DomainPrincipal is the domain-scoped 2×2 governance seat: one row per (tenant, domain) holding the four
 * seats (humanOwner / agenticPrimary / humanSecondary / agenticSecondary). The owner invariant (owner ALWAYS human) is
 * enforced STRUCTURALLY (humanOwnerId is a NOT-NULL FK → User; agents are a separate table). The role/data
 * invariants that a CHECK can't express live here, fail-closed (mirroring permissionService / grantService):
 *
 *   1. PRIMARY (optional) ∈ THE COUNCIL CHIEFS when set — validated against CHIEF_AGENT_NAMES (Ava, Bob, Socrates,
 *      Themis, Cato, Ziggy, plus any chief an installed extension registers). Neleus is deliberately NOT eligible. An
 *      installed extension may also register a domain-scoped exception (registerPrimaryException, read by isPrimaryEligible).
 *   2. SECONDARY ∈ THE PRIMARY'S DIRECT REPORTS (so no primary ⇒ no agentic secondary) — validated against ORG_REPORTS, a hard-coded org-reports
 *      map (the reporting line is NOT in the DB yet — same interim pattern as sync's TOOLS_FOR()). The 3
 *      independents (Themis/Cato/Ziggy) map to ∅ → their domains can carry NO agentic-secondary.
 *   3. SEAT DISTINCTNESS — humanOwner ≠ humanSecondary, agenticPrimary ≠ agenticSecondary.
 *   4. TENANT — every seated principal (human owner/secondary AND primary/secondary agents) must belong
 *      to the same group as the seat.
 *
 * Any violation throws `DomainPrincipalError` BEFORE any write (fail-closed — never write-then-flag).
 *
 * pendingPrimary/governed are DERIVED at read time from the joined Agent.status — NEVER stored. A domain
 * reads `governed` iff the humanOwner is set (always true — NOT NULL) AND the primary's status = 'live';
 * `pendingPrimary` = no primary, or primary.status <> 'live'. It resolves drift-free the instant a chief flips to live
 * through the lifecycle two-lock — with zero extra write here.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { createSystemAuditLog, type AuthorityAuditCtx } from './auditService';
import { HumanOnlyActError } from './humanOnlyAct';
import { assertExtensionsLoaded } from '../extensions';

/**
 * The primary-eligible Council chief agents (by unique Agent.name — ids are per-environment cuids, names
 * are stable/@unique, mirroring sync's name-keyed maps). Cato IS eligible (he owns AUDT). Neleus is NOT.
 * An installed extension that brings its own chief adds it with registerChief while it loads.
 */
const chiefs: string[] = ['Ava', 'Bob', 'Socrates', 'Themis', 'Cato', 'Ziggy'];
export const CHIEF_AGENT_NAMES: readonly string[] = chiefs;
const CHIEF_SET = new Set<string>(CHIEF_AGENT_NAMES);

/**
 * Hard-coded org-reports map (the settled departments + leads chart).
 * A domain's agentic-secondary MUST be one of the primary chief's direct reports. Keyed by chief name →
 * the full set of that chief's direct reports (live-status is NOT required here — that's a seeding choice;
 * membership is the structural constraint). The 3 independents map to ∅ (no secondary allowed).
 */
const orgReports: Record<string, string[]> = {
  Ava: [],
  Bob: ['Hephaestus', 'Freya'],
  Socrates: ['Themis', 'Hector'],
  Themis: [], // independent — no reports
  Cato: [], // independent — no reports
  'Ziggy': [], // independent — no reports
};
export const ORG_REPORTS: Readonly<Record<string, readonly string[]>> = orgReports;

/** Add a primary-eligible chief (with its direct reports). Called by an extension while it loads. */
export function registerChief(name: string, reports: readonly string[] = []): void {
  if (CHIEF_SET.has(name)) throw new Error(`chief "${name}" is already registered`);
  chiefs.push(name);
  CHIEF_SET.add(name);
  orgReports[name] = [...reports];
}

/** Add a direct report to an existing chief. Called by an extension while it loads. */
export function registerReport(chief: string, report: string): void {
  if (!CHIEF_SET.has(chief)) throw new Error(`"${chief}" is not a registered chief`);
  if (!orgReports[chief].includes(report)) orgReports[chief].push(report);
}

// Consistency guard (fails loud at module load): every ORG_REPORTS key MUST be a primary-eligible chief.
// A chief added to one list but not the other would silently mis-validate secondaries — assert they agree.
for (const chief of Object.keys(ORG_REPORTS)) {
  if (!CHIEF_SET.has(chief)) {
    throw new Error(`ORG_REPORTS key "${chief}" is not in CHIEF_AGENT_NAMES — the two chief lists disagree`);
  }
}

/**
 * PRIMARY EXCEPTIONS. An installed extension may name specialists, not chiefs, who can hold the agentic-primary
 * seat in ITS OWN domains and nowhere else. Scoped to the domain rather than added to CHIEF_AGENT_NAMES,
 * because the chief rule is load-bearing for every core domain and is drift-checked against the councilSeat
 * board (seed-agents.ts). A specialist has no ORG_REPORTS entry, so such a seat carries no agentic-secondary,
 * the same shape as the independents. Core registers none.
 */
export interface PrimaryException {
  domainCodes: readonly string[];
  agentNames: readonly string[];
}
const primaryExceptions: PrimaryException[] = [];

/** Let the named agents hold the agentic-primary seat of the named domains. Called by an extension while it loads. */
export function registerPrimaryException({ domainCodes, agentNames }: PrimaryException): void {
  primaryExceptions.push({ domainCodes: domainCodes.map((c) => c.toUpperCase()), agentNames: [...agentNames] });
}

/** May this agent hold the agentic-primary seat of this domain? A chief anywhere; a registered exception in its domains only. */
export function isPrimaryEligible(agentName: string, domainCode: string): boolean {
  if (CHIEF_SET.has(agentName)) return true;
  assertExtensionsLoaded('primary exceptions');
  const code = domainCode.toUpperCase();
  return primaryExceptions.some((e) => e.agentNames.includes(agentName) && e.domainCodes.includes(code));
}

export type DomainPrincipalErrorReason =
  | 'DOMAIN_NOT_FOUND'
  | 'GROUP_NOT_FOUND'
  | 'OWNER_NOT_HUMAN'
  | 'PRIMARY_NOT_FOUND'
  | 'PRIMARY_NOT_CHIEF'
  | 'SECONDARY_NOT_FOUND'
  | 'SECONDARY_NOT_A_REPORT'
  | 'HUMAN_SECONDARY_NOT_FOUND'
  | 'TENANT'
  | 'DISTINCTNESS'
  // The seat write itself is permission-gated.
  | 'NOT_AUTHORIZED'
  // Only the owner moves the owner out of a seat.
  | 'OWNER_PROTECTED';

/** A typed validation failure the routes/callers map to an HTTP status. */
export class DomainPrincipalError extends Error {
  constructor(public readonly reason: DomainPrincipalErrorReason, message: string) {
    super(message);
    this.name = 'DomainPrincipalError';
  }
}

/**
 * Who is performing the seat write. A seat confers VIEWER in can() where no
 * row exists and names the domain's accountable human, so writing one is a GRANTING
 * act — it must carry a named human principal and be ADMIN-gated, not a bare data operation.
 */
export interface SeatRequester {
  userId: string;
  role: string; // ADMIN | EDITOR | VIEWER (system role)
  groupId: string | null;
  isPlatformStaff?: boolean;
  /** Request provenance for the chained audit row; absent for seeders. */
  audit?: AuthorityAuditCtx;
  /** agentSignal(req) when a route calls this; a seat write is human-only. Seeders pass none. */
  agentSignal?: string | null;
}

export interface UpsertSeatInput {
  /** REQUIRED: the human performing this write. ADMIN + same-tenant (or staff). */
  requester: SeatRequester;
  groupId: string;
  /** Domain code (e.g. "DATA"); resolved to domainId. */
  domainCode: string;
  /** HUMAN_OWNER — mandatory (the owner is always human). Must resolve to a real User. */
  humanOwnerId: string;
  /** AGENTIC_PRIMARY — optional. When set, must resolve to an Agent whose name ∈ the Council chiefs. */
  agenticPrimaryId?: string | null;
  /** HUMAN_SECONDARY — optional; must differ from the owner. */
  humanSecondaryId?: string | null;
  /** AGENTIC_SECONDARY — optional; must be one of the primary's direct reports and differ from the primary. */
  agenticSecondaryId?: string | null;
  /** Provenance — who seated it. */
  assignedById?: string | null;
  /**
   * WHY this seat holds these principals. OPTIONAL and ABSENT-≠-EMPTY: omitting it leaves any stored
   * rationale (and its timestamp) untouched, so a seat re-write that says nothing about the reason cannot
   * silently erase one. Pass an explicit value to set/replace it.
   */
  rationale?: string;
}

/** Derive the pending/governed state from the primary agent's lifecycle status. Never stored. */
export function deriveGovernance(primaryStatus: string | null | undefined): {
  governed: boolean;
  pendingPrimary: boolean;
} {
  const live = primaryStatus === 'live';
  return { governed: live, pendingPrimary: !live };
}

/**
 * The one governed seat write. Validates every role/data invariant fail-closed, then upserts the seat row
 * keyed by (groupId, domainId). Idempotent: re-running with the same seats is a no-op update. Throws
 * `DomainPrincipalError` before touching the DB on any violation.
 */
export async function upsertSeat(input: UpsertSeatInput) {
  const {
    requester, groupId, domainCode,
    humanOwnerId, agenticPrimaryId = null,
    humanSecondaryId = null, agenticSecondaryId = null, assignedById = null,
    rationale,
  } = input;

  // ── AUTHORIZATION FIRST — a seat write is a granting act. ADMIN + same tenant
  // (vendor staff cross-tenant). Checked before any data validation so an unauthorized caller
  // learns nothing about the seat's contents from the error sequence.
  if (!requester?.userId) {
    throw new DomainPrincipalError('NOT_AUTHORIZED', 'seat write requires a named requester');
  }
  if (requester.agentSignal) throw new HumanOnlyActError('GRANT_OR_SEAT', requester.agentSignal);
  if (requester.role !== 'ADMIN') {
    throw new DomainPrincipalError('NOT_AUTHORIZED', `seat write requires ADMIN (requester is ${requester.role})`);
  }
  if (!requester.isPlatformStaff && requester.groupId !== groupId) {
    throw new DomainPrincipalError('NOT_AUTHORIZED', 'seat write must be same-tenant');
  }

  // ── Resolve + validate the scope ──────────────────────────────────────────────────────────────
  const group = await prisma.group.findUnique({ where: { id: groupId }, select: { id: true } });
  if (!group) throw new DomainPrincipalError('GROUP_NOT_FOUND', `group ${groupId} not found`);

  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode.toUpperCase() },
    select: { id: true, code: true },
  });
  if (!domain) throw new DomainPrincipalError('DOMAIN_NOT_FOUND', `domain ${domainCode} not found`);

  // ── Owner invariant (assertion; the NOT-NULL FK is the structural guarantee) — the owner MUST be a real, active User, same tenant ──
  // A missing id and a foreign one get the SAME answer: a refusal never confirms that an id
  // exists in another tenant. An inactive owner would make the accountable-human fallback fail closed
  // for the whole domain, so it is refused here instead.
  const owner = await prisma.user.findUnique({ where: { id: humanOwnerId }, select: { id: true, groupId: true, isActive: true } });
  if (!owner || owner.groupId !== groupId) throw new DomainPrincipalError('OWNER_NOT_HUMAN', 'the human owner is not a user in this tenant');
  if (owner.isActive === false) throw new DomainPrincipalError('OWNER_NOT_HUMAN', 'the human owner is not an active user');

  // ── PRIMARY (optional) — when set: an Agent, in the Council chiefs (or a registered exception), same tenant ──
  let primary: { id: string; name: string; groupId: string | null } | null = null;
  if (agenticPrimaryId) {
    primary = await prisma.agent.findUnique({
      where: { id: agenticPrimaryId },
      select: { id: true, name: true, groupId: true },
    });
    if (!primary || primary.groupId !== groupId) throw new DomainPrincipalError('PRIMARY_NOT_FOUND', 'the agentic primary is not an agent in this tenant');
    if (!isPrimaryEligible(primary.name, domain.code)) {
      throw new DomainPrincipalError('PRIMARY_NOT_CHIEF', `agent ${primary.name} is not one of the Council chiefs (nor a registered exception for this domain)`);
    }
  }

  // ── HUMAN_SECONDARY (optional) — must be a User, distinct from the owner ─────────────────────────
  if (humanSecondaryId) {
    if (humanSecondaryId === humanOwnerId) {
      throw new DomainPrincipalError('DISTINCTNESS', 'humanSecondary must differ from humanOwner');
    }
    const hsec = await prisma.user.findUnique({ where: { id: humanSecondaryId }, select: { id: true, groupId: true } });
    if (!hsec || hsec.groupId !== groupId) throw new DomainPrincipalError('HUMAN_SECONDARY_NOT_FOUND', 'the human secondary is not a user in this tenant');
  }

  // ── AGENTIC_SECONDARY (optional) — Agent, ∈ primary's direct reports, distinct, same tenant ──────
  if (agenticSecondaryId) {
    if (agenticSecondaryId === agenticPrimaryId) {
      throw new DomainPrincipalError('DISTINCTNESS', 'agenticSecondary must differ from agenticPrimary');
    }
    const secondary = await prisma.agent.findUnique({
      where: { id: agenticSecondaryId },
      select: { id: true, name: true, groupId: true },
    });
    if (!secondary || secondary.groupId !== groupId) throw new DomainPrincipalError('SECONDARY_NOT_FOUND', 'the agentic secondary is not an agent in this tenant');
    const reports = primary ? ORG_REPORTS[primary.name] ?? [] : [];
    if (!reports.includes(secondary.name)) {
      throw new DomainPrincipalError(
        'SECONDARY_NOT_A_REPORT',
        primary
          ? `agent ${secondary.name} is not a direct report of ${primary.name} — no agentic-secondary allowed`
          : 'an agentic secondary needs an agentic primary to report to'
      );
    }
  }

  // ── Upsert (idempotent by the unique (groupId, domainId)) ───────────────────────────────────────
  const data: {
    humanOwnerId: string; agenticPrimaryId: string | null;
    humanSecondaryId: string | null; agenticSecondaryId: string | null; assignedById: string | null;
    rationale?: string; rationaleUpdatedAt?: Date;
  } = {
    humanOwnerId, agenticPrimaryId: agenticPrimaryId || null,
    humanSecondaryId: humanSecondaryId || null,
    agenticSecondaryId: agenticSecondaryId || null,
    assignedById: assignedById || null,
  };

  // ── Rationale (anti-rot) ────────────────────────────────────────────────────────────────────────
  // Two rules, and the whole point of the field depends on both:
  //   1. ABSENT ≠ EMPTY — `rationale` omitted means "this caller isn't speaking about the reason", so
  //      neither column enters `data` and an existing rationale survives a plain seat re-write untouched.
  //   2. STAMP ONLY ON CHANGE — re-supplying the SAME text is a no-op. If every write bumped
  //      rationaleUpdatedAt, re-running the seed would keep refreshing it and a rationale that has been
  //      stale for a year would read as written today — the exact rot this timestamp exists to expose.
  // Hence the read-before-write: we need the STORED text to know whether this is a real change.
  if (rationale !== undefined) {
    const existing = await prisma.domainPrincipal.findUnique({
      where: { groupId_domainId: { groupId, domainId: domain.id } },
      select: { rationale: true },
    });
    if (existing?.rationale !== rationale) {
      data.rationale = rationale;
      data.rationaleUpdatedAt = new Date();
    }
  }

  // A seat is a granting act, so the write and its chained audit row land together.
  return prisma.$transaction(async (tx) => {
    const key = { groupId_domainId: { groupId, domainId: domain.id } };
    const before = await tx.domainPrincipal.findUnique({ where: key,
      select: { humanOwnerId: true, humanSecondaryId: true, agenticPrimaryId: true, agenticSecondaryId: true } });
    // ADMIN has full rights except over the owner. Moving the OWNER out of a human seat
    // they hold is the owner's act alone; every other change to that seat stays open to an ADMIN.
    if (before) {
      const theOwner = await tx.user.findFirst({ where: { groupId, isOwner: true }, select: { id: true } });
      if (theOwner && theOwner.id !== requester.userId
        && ((before.humanOwnerId === theOwner.id && data.humanOwnerId !== theOwner.id)
          || (before.humanSecondaryId === theOwner.id && data.humanSecondaryId !== theOwner.id))) {
        throw new DomainPrincipalError('OWNER_PROTECTED', 'only the owner can move the owner out of a seat');
      }
    }
    const row = await tx.domainPrincipal.upsert({ where: key, create: { groupId, domainId: domain.id, ...data }, update: data });
    await createSystemAuditLog('SEAT_UPSERT', { userId: requester.userId, groupId, ...requester.audit }, 'DomainPrincipal', row.id, {
      domainCode, from: before ?? null,
      to: { humanOwnerId: row.humanOwnerId, humanSecondaryId: row.humanSecondaryId, agenticPrimaryId: row.agenticPrimaryId, agenticSecondaryId: row.agenticSecondaryId },
    }, tx);
    return row;
  });
}

// ── Discriminated-union read (the API read model) ─────────────────────────────────────────────────
export type SeatHuman = { kind: 'human'; id: string; name: string; email: string; role: string };
export type SeatAgent = { kind: 'agent'; id: string; name: string; status: string };

export interface DomainPrincipalView {
  domainCode: string;
  /** The domain's human-readable name + blurb (from DomainDefinition) — so a reader isn't left with a bare code. */
  domainName: string;
  domainDescription: string | null;
  domainId: string;
  groupId: string;
  humanOwner: SeatHuman;
  agenticPrimary: SeatAgent | null;
  humanSecondary: SeatHuman | null;
  agenticSecondary: SeatAgent | null;
  assignedById: string | null;
  /** WHY this seat holds these principals — null when nobody has recorded one (most domains). */
  rationale: string | null;
  /** When the rationale text last CHANGED (not when the seat last moved) — the staleness signal. */
  rationaleUpdatedAt: Date | null;
  governed: boolean;
  pendingPrimary: boolean;
  updatedAt: Date;
}

const personName = (u: { firstName: string | null; lastName: string | null; email: string }) =>
  [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email;

/**
 * Read the four seats for one (tenant, domain) as a discriminated union, with the DERIVED governed /
 * pendingPrimary flags. Returns null when no seat row exists for that domain in the tenant. Read-only.
 */
export async function getDomainPrincipals(
  groupId: string,
  domainCode: string
): Promise<DomainPrincipalView | null> {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode.toUpperCase() },
    select: { id: true, code: true, name: true, description: true },
  });
  if (!domain) throw new DomainPrincipalError('DOMAIN_NOT_FOUND', `domain ${domainCode} not found`);

  const row = await prisma.domainPrincipal.findUnique({
    where: { groupId_domainId: { groupId, domainId: domain.id } },
    include: SEAT_INCLUDE,
  });
  if (!row) return null;
  return toPrincipalView(domain, row, groupId);
}

/**
 * Every domain's seats for one tenant in two queries: Settings > Domains read them one
 * request per domain and tripped the API-key rate limit. Keyed by domain code over the WHOLE catalogue,
 * so a seatless domain is an explicit null, never a missing key. Read-only.
 */
export async function listDomainPrincipals(groupId: string): Promise<Record<string, DomainPrincipalView | null>> {
  const [domains, rows] = await Promise.all([
    prisma.domainDefinition.findMany({ select: { id: true, code: true, name: true, description: true }, orderBy: { code: 'asc' } }),
    prisma.domainPrincipal.findMany({ where: { groupId }, include: SEAT_INCLUDE }),
  ]);
  const byDomain = new Map(rows.map((r) => [r.domainId, r]));
  const out: Record<string, DomainPrincipalView | null> = {};
  for (const d of domains) {
    const row = byDomain.get(d.id);
    out[d.code] = row ? toPrincipalView(d, row, groupId) : null;
  }
  return out;
}

const SEAT_INCLUDE = {
  humanOwner: { select: { id: true, firstName: true, lastName: true, email: true, role: true } },
  agenticPrimary: { select: { id: true, name: true, status: true } },
  humanSecondary: { select: { id: true, firstName: true, lastName: true, email: true, role: true } },
  agenticSecondary: { select: { id: true, name: true, status: true } },
} as const;

type SeatRow = Prisma.DomainPrincipalGetPayload<{ include: typeof SEAT_INCLUDE }>;

function toPrincipalView(
  domain: { id: string; code: string; name: string; description: string | null },
  row: SeatRow,
  groupId: string
): DomainPrincipalView {
  const { governed, pendingPrimary } = deriveGovernance(row.agenticPrimary?.status);
  return {
    domainCode: domain.code,
    domainName: domain.name,
    domainDescription: domain.description,
    domainId: domain.id,
    groupId,
    humanOwner: { kind: 'human', id: row.humanOwner.id, name: personName(row.humanOwner), email: row.humanOwner.email, role: row.humanOwner.role },
    agenticPrimary: row.agenticPrimary
      ? { kind: 'agent', id: row.agenticPrimary.id, name: row.agenticPrimary.name, status: row.agenticPrimary.status }
      : null,
    humanSecondary: row.humanSecondary
      ? { kind: 'human', id: row.humanSecondary.id, name: personName(row.humanSecondary), email: row.humanSecondary.email, role: row.humanSecondary.role }
      : null,
    agenticSecondary: row.agenticSecondary
      ? { kind: 'agent', id: row.agenticSecondary.id, name: row.agenticSecondary.name, status: row.agenticSecondary.status }
      : null,
    assignedById: row.assignedById,
    rationale: row.rationale,
    rationaleUpdatedAt: row.rationaleUpdatedAt,
    governed,
    pendingPrimary,
    updatedAt: row.updatedAt,
  };
}

/**
 * First run: seat the OWNER as human owner of every domain that has no seat in this group.
 * Create-only: an existing seat is never moved. No agentic primary (it is optional): a human seats the chiefs later.
 * Called inside the transaction that creates the group and its owner, with one chained audit row.
 */
export async function seatOwnerOnEveryDomain(tx: Prisma.TransactionClient, groupId: string, ownerId: string): Promise<number> {
  const domains = await tx.domainDefinition.findMany({ select: { id: true, code: true } });
  const seated = new Set((await tx.domainPrincipal.findMany({ where: { groupId }, select: { domainId: true } })).map((r) => r.domainId));
  const todo = domains.filter((d) => !seated.has(d.id));
  if (!todo.length) return 0;
  const { count } = await tx.domainPrincipal.createMany({
    data: todo.map((d) => ({ groupId, domainId: d.id, humanOwnerId: ownerId, assignedById: ownerId })),
    skipDuplicates: true,
  });
  await createSystemAuditLog('SEAT_FIRST_RUN', { userId: ownerId, groupId }, 'Group', groupId,
    { seated: count, domains: todo.map((d) => d.code) }, tx);
  return count;
}

export const DomainPrincipalService = {
  CHIEF_AGENT_NAMES,
  ORG_REPORTS,
  upsertSeat,
  seatOwnerOnEveryDomain,
  deriveGovernance,
  getDomainPrincipals,
};
export default DomainPrincipalService;

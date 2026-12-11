/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * AgentLifecycleService — the SINGLE governed writer for `Agent.status`.
 *
 * The honest 7-state agent lifecycle (ops.prisma `enum AgentLifecycle`) is a state machine. This service
 * is the ONLY code that may move an agent between states after the initial baseline. The agent seeder
 * (prisma/seed-agents.ts) seeds the *initial* status ONCE — and only ever OUT of the default `planned`,
 * never downgrading — as a backfill; every SUBSEQUENT transition (needs_rework → in_progress, passed →
 * live, → retired, reinstatement …) MUST flow through `transitionAgentStatus` here so it is (a) validated
 * against the transition map, (b) two-locked where the schema requires it, and (c) atomically audit-logged.
 * No other module mutates `Agent.status` going forward.
 *
 * Three guarantees, mirroring the OmniVault services (permissionService / evidenceLifecycleService):
 *   1. HONEST STATE MACHINE — `TRANSITIONS` is the whole truth. Anything not in the map is rejected
 *      (`ILLEGAL_TRANSITION`); a same-state move is NOT in the map, so it too is rejected (documented:
 *      a status write must be a real transition — a no-op status write is a caller bug, not a silent pass).
 *   2. TWO-LOCK, STRUCTURAL, ON `→ live` AND `→ retired` ONLY — the two gated states. Both
 *      `recommendedBy` (lock 1) and `authorizedByUserId` (lock 2) must be present, DISTINCT identifiers
 *      (SoD, enforced in code), and lock 2 MUST resolve to a real, ACTIVE human User. A User row IS a human
 *      by construction (agents are Agent rows), so "≥1 human authorised" == "authorizedByUserId names a live
 *      User". No live human ⇒ REFUSE (fail-closed — aligns with the accountable-human rule). Non-gated
 *      transitions: `recommendedBy` optional, still logged.
 *   3. ATOMIC + LOGGED — the status update AND the append-only AgentLifecycleEvent are written in ONE
 *      `$transaction`; the current status is re-read INSIDE that transaction (race guard) and validated
 *      from→to there. Any illegal transition / failed lock throws BEFORE any write — no partial state, no
 *      orphan event.
 *
 * SCOPE: this service governs STATUS only. It deliberately does NOT flip the `enabled` / `reviewed`
 * booleans (enabled=true ⇒ live, reviewed=true ⇒ ≥passed) — those remain the seeder's/admin's
 * operational flip so this writer stays single-purpose and side-effect-free beyond the status + event.
 */
import { AgentLifecycle } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { chainLockKey } from './auditChain';

/**
 * Per-agent advisory-lock namespace. Under Prisma's default ReadCommitted, two
 * concurrent transitions on the SAME agent from the same state could both read the old status and both
 * commit — last-writer-wins on `status`, but BOTH append an AgentLifecycleEvent, leaving an audit row that
 * disagrees with the final status. A `pg_advisory_xact_lock(NS, hash(agentId))` acquired at the TOP of the
 * transaction (before the status re-read) serialises transitions per agent; the lock is held until the tx
 * commits/rolls back. The key is the same (1004, chainLockKey(agentId)) pair auditChain's agentSpec chain
 * locks (auditChain.ts LOCK_NS). That sharing is safe: an advisory xact lock is re-entrant within one
 * transaction, so a transition that also appends to the agent's spec chain does not block itself, and
 * across transactions it only serialises the two kinds of write for the same agent.
 */
const AGENT_LIFECYCLE_LOCK_NS = 1004;

/**
 * The transition map — the honest state machine (Freya-owned lifecycle).
 * A transition is legal iff `to ∈ TRANSITIONS[from]`. Same-state is intentionally absent (rejected).
 */
export const TRANSITIONS: Record<AgentLifecycle, AgentLifecycle[]> = {
  // on the roster; spec not built → begin work, or drop it.
  planned: [AgentLifecycle.in_progress, AgentLifecycle.retired],
  // authoring → hand to eval, bounce for rework, or drop it.
  in_progress: [AgentLifecycle.ready_for_eval, AgentLifecycle.needs_rework, AgentLifecycle.retired],
  // eval queued/run → passed, bounce for rework, or drop it.
  ready_for_eval: [AgentLifecycle.passed, AgentLifecycle.needs_rework, AgentLifecycle.retired],
  // a sub-threshold/failed run parks here → re-enter authoring, re-queue eval, or drop it.
  needs_rework: [AgentLifecycle.in_progress, AgentLifecycle.ready_for_eval, AgentLifecycle.retired],
  // recommended-for-enable → the human-authorised go-live (GATED), bounce for rework, or drop it.
  passed: [AgentLifecycle.live, AgentLifecycle.needs_rework, AgentLifecycle.retired],
  // in production → retire it (GATED), or pull it back for rework.
  live: [AgentLifecycle.retired, AgentLifecycle.needs_rework],
  // reinstatement only: a retired agent re-enters authoring; to be live again it MUST re-climb passed → live.
  retired: [AgentLifecycle.in_progress],
};

/** The GATED target states — reaching either requires the two-lock (both locks, distinct, ≥1 live human). */
export const GATED_TARGETS: ReadonlySet<AgentLifecycle> = new Set([
  AgentLifecycle.live,
  AgentLifecycle.retired,
]);

/** True iff `to` is a legal transition from `from` per the map above. */
export function canTransition(from: AgentLifecycle, to: AgentLifecycle): boolean {
  return TRANSITIONS[from]?.includes(to) ?? false;
}

/** True iff reaching `to` demands the two-lock (→ live | → retired). */
export function isGatedTransition(to: AgentLifecycle): boolean {
  return GATED_TARGETS.has(to);
}

export type AgentLifecycleErrorReason =
  | 'NOT_FOUND'
  | 'ILLEGAL_TRANSITION'
  | 'LOCK_MISSING'
  | 'SOD'
  | 'NO_LIVE_HUMAN';

/** A typed lifecycle failure the routes/callers map to an HTTP status. */
export class AgentLifecycleError extends Error {
  constructor(public readonly reason: AgentLifecycleErrorReason, message: string) {
    super(message);
    this.name = 'AgentLifecycleError';
  }
}

export interface TransitionInput {
  agentId: string;
  toStatus: AgentLifecycle;
  /** Lock 1 — who recommended the transition (e.g. "freya"). REQUIRED on gated targets; else optional. */
  recommendedBy?: string | null;
  /** Lock 2 — the human User id who authorised. REQUIRED on gated targets; must be a live User ≠ lock 1. */
  authorizedByUserId?: string | null;
  reason?: string | null;
}

/**
 * The one governed status transition. Validates the map + (for gated targets) the two-lock, then atomically
 * updates `Agent.status` and appends an immutable `AgentLifecycleEvent`. Throws `AgentLifecycleError` before
 * any write on any failure. Returns the updated agent and the event row.
 */
export async function transitionAgentStatus(
  input: TransitionInput
): Promise<{ agent: Awaited<ReturnType<typeof prisma.agent.update>>; event: Awaited<ReturnType<typeof prisma.agentLifecycleEvent.create>> }> {
  const { agentId, toStatus } = input;
  const recommendedBy = input.recommendedBy ?? null;
  const authorizedByUserId = input.authorizedByUserId ?? null;
  const reason = input.reason ?? null;

  // ── TWO-LOCK — structural, on the GATED targets only (independent of current status) ──────────────
  // These checks are read-only and throw BEFORE the write transaction, so a failed lock never mutates state.
  if (isGatedTransition(toStatus)) {
    if (!recommendedBy || !authorizedByUserId) {
      throw new AgentLifecycleError(
        'LOCK_MISSING',
        `Transition → ${toStatus} is gated: both recommendedBy (lock 1) and authorizedByUserId (lock 2) are required`
      );
    }
    // SoD — the recommender and the authoriser MUST be distinct principals (enforced in code, not convention).
    if (recommendedBy === authorizedByUserId) {
      throw new AgentLifecycleError(
        'SOD',
        `Separation of duties: the recommender (${recommendedBy}) cannot also be the authoriser`
      );
    }
    // ≥1 human guarantee (fail-closed): lock 2 MUST resolve to a real, ACTIVE User. A User row is a human by
    // construction (agents live in the Agent table); we still verify existence + isActive. No live human ⇒ refuse.
    const human = await prisma.user.findUnique({
      where: { id: authorizedByUserId },
      select: { id: true, isActive: true },
    });
    if (!human || !human.isActive) {
      throw new AgentLifecycleError(
        'NO_LIVE_HUMAN',
        `Transition → ${toStatus} refused: authorizedByUserId (${authorizedByUserId}) is not a live, active human User`
      );
    }
  }

  // ── ATOMIC + LOGGED — read current status inside the tx (race guard), validate, then write both rows ──
  return prisma.$transaction(async (tx) => {
    // Serialise transitions on THIS agent. Acquired first (before the status re-read) and held
    // until the tx ends, so two concurrent transitions from the same state can never both commit an event:
    // the second waits here, then re-reads the FIRST's committed status and is validated against it.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${AGENT_LIFECYCLE_LOCK_NS}, ${chainLockKey(agentId)})`;

    const current = await tx.agent.findUnique({ where: { id: agentId }, select: { status: true } });
    if (!current) throw new AgentLifecycleError('NOT_FOUND', `Agent ${agentId} not found`);
    const fromStatus = current.status;

    if (!canTransition(fromStatus, toStatus)) {
      throw new AgentLifecycleError(
        'ILLEGAL_TRANSITION',
        `Illegal transition ${fromStatus} → ${toStatus} (not in the lifecycle map)`
      );
    }

    const agent = await tx.agent.update({ where: { id: agentId }, data: { status: toStatus } });
    const event = await tx.agentLifecycleEvent.create({
      data: { agentId, fromStatus, toStatus, recommendedBy, authorizedByUserId, reason },
    });
    return { agent, event };
  });
}

export const AgentLifecycleService = {
  transitionAgentStatus,
  canTransition,
  isGatedTransition,
  TRANSITIONS,
  GATED_TARGETS,
};
export default AgentLifecycleService;

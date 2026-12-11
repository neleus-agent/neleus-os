/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * AgentEvalStatusService (read model) — a PURE, READ-ONLY deriver of an agent's
 * capability-eval status. It writes NOTHING; it owns no table.
 *
 * ── THE TWO-AXIS MODEL ────────────────────────────────────────────────────────────────────────────────
 * An agent carries TWO independent signals that must never be conflated:
 *
 *   Axis 1 — LIFECYCLE (`Agent.status`, ops.prisma `enum AgentLifecycle`): the OPERATIONAL / human-
 *            enablement track (planned → in_progress → ready_for_eval → passed → live → retired …). STORED,
 *            and governed by the single writer `agentLifecycleService`. This is "is the agent switched on?".
 *
 *   Axis 2 — EVAL-STATUS (`AgentEvalStatus`, THIS module): CAPABILITY ASSURANCE — "has this agent passed a
 *            capability eval?". DERIVED, read-only, computed from `AgentEvalRun`. This is "is the agent
 *            demonstrably good?".
 *
 * They are deliberately SEPARATE so that a `live` agent is never misread as "eval-assured", and an agent
 * that regressed on its latest eval reads as such even while it stays operationally live. The UI renders eval-
 * status as its OWN badge, next to (not fused with) the lifecycle status badge — see `evalBadge`.
 *
 * ── WHY DERIVED (and NOT a stored mirror) ─────────────────────────────────────────────────────────────
 * `AgentEvalRun` is the SINGLE SOURCE OF TRUTH for eval outcomes, written by whatever records eval runs
 * (supersede-don't-delete: the whole climb stays visible). A DERIVED projection over
 * those rows can therefore NEVER DRIFT from the eval data. A stored/materialized `evalStatus` column on
 * `Agent` would be a duplicate that must be kept in lock-step with every sync — a classic drift/staleness
 * bug (the exact reason Axis 1 and Axis 2 are split rather than one enum). We deliberately avoid that
 * mirror. Add a materialized column later ONLY if filtering agents by eval-status AT SCALE needs its own
 * index; until then, the batched `getEvalStatusForAgents` (one `findMany`, grouped in memory — no N+1) is
 * the intended access path for the /principals API.
 *
 * SCOPE: pure read model. No writes, no `$transaction`, no lifecycle coupling.
 */
import { prisma } from '../lib/prisma';

/** Axis 2. `unevaluated` = no runs yet; `passed`/`needs_rework` = the outcome of the LATEST (head) run. */
export type AgentEvalStatus = 'unevaluated' | 'passed' | 'needs_rework';

/**
 * The minimal shape of an `AgentEvalRun` the deriver needs. Structural (not `Prisma.AgentEvalRun`) so the
 * pure function is trivially unit-testable with plain objects and independent of the generated client.
 */
export interface AgentEvalRunLike {
  runId: string;
  ranAt: Date;
  createdAt: Date;
  totalScore: number;
  maxScore: number;
  passed: boolean;
  /** null ⇒ this run is the HEAD of the supersede chain (the current/latest run). */
  supersededById: string | null;
  gradedBy?: string | null;
  crossGradeAgreement?: string | null;
}

/** What the pure deriver returns for one agent's set of runs. */
export interface DerivedEvalStatus {
  status: AgentEvalStatus;
  /** The latest (head) run, or null when there are no runs. */
  latest: AgentEvalRunLike | null;
  latestRunId: string | null;
  /** Latest run's score, formatted `${totalScore}/${maxScore}` for the badge, or null. */
  latestScore: string | null;
  /** True if ANY run ever passed — the honest "regressed" signal when combined with status=needs_rework. */
  hasEverPassed: boolean;
}

/**
 * Pick the LATEST run = the head of the supersede chain (the one run with `supersededById === null`).
 *
 * The writer of eval runs keeps exactly one head per agent. But we do not TRUST that invariant blindly: if the
 * chain is malformed (no head, or — defensively — more than one), we fall back to ordering by `ranAt`
 * (newest wins), tie-broken by `createdAt` then `runId` for a total, deterministic order. This keeps the
 * read model honest even if the write side ever leaves the chain in a bad shape.
 */
function pickLatest(runs: AgentEvalRunLike[]): AgentEvalRunLike | null {
  if (runs.length === 0) return null;

  const heads = runs.filter((r) => r.supersededById === null);
  if (heads.length === 1) return heads[0];

  // Malformed/absent chain (0 or >1 heads) → deterministic recency fallback.
  const pool = heads.length > 1 ? heads : runs;
  return [...pool].sort(byRecencyDesc)[0];
}

/** Newest-first total order: ranAt, then createdAt, then runId (all descending). */
function byRecencyDesc(a: AgentEvalRunLike, b: AgentEvalRunLike): number {
  const dr = b.ranAt.getTime() - a.ranAt.getTime();
  if (dr !== 0) return dr;
  const dc = b.createdAt.getTime() - a.createdAt.getTime();
  if (dc !== 0) return dc;
  return b.runId.localeCompare(a.runId);
}

/**
 * PURE deriver over one agent's runs. No I/O.
 *   - no runs                → `unevaluated`
 *   - latest.passed === true → `passed`
 *   - latest.passed === false→ `needs_rework`
 * plus `hasEverPassed` (any run passed) and the latest run's score/runId for the badge.
 */
export function deriveEvalStatus(runs: AgentEvalRunLike[]): DerivedEvalStatus {
  const latest = pickLatest(runs);
  const hasEverPassed = runs.some((r) => r.passed);

  if (latest === null) {
    return { status: 'unevaluated', latest: null, latestRunId: null, latestScore: null, hasEverPassed: false };
  }

  return {
    status: latest.passed ? 'passed' : 'needs_rework',
    latest,
    latestRunId: latest.runId,
    latestScore: `${latest.totalScore}/${latest.maxScore}`,
    hasEverPassed,
  };
}

/** The per-agent read-model row returned by the batched query (what the /principals API consumes). */
export interface AgentEvalStatusRow {
  status: AgentEvalStatus;
  latestScore: string | null;
  latestRunId: string | null;
  ranAt: Date | null;
  gradedBy: string | null;
  crossGradeAgreement: string | null;
  hasEverPassed: boolean;
}

/**
 * Batched eval-status for many agents in ONE query (no N+1). Optionally scoped to `agentIds` — omit for the
 * whole roster. One `agentEvalRun.findMany`, grouped in memory by `agentId`, each group run through the
 * pure `deriveEvalStatus`. Agents with zero runs are simply absent from the map (callers treat "missing" as
 * `unevaluated`).
 */
export async function getEvalStatusForAgents(
  agentIds?: string[]
): Promise<Map<string, AgentEvalStatusRow>> {
  const rows = await prisma.agentEvalRun.findMany({
    where: agentIds && agentIds.length > 0 ? { agentId: { in: agentIds } } : undefined,
    select: {
      agentId: true,
      runId: true,
      ranAt: true,
      createdAt: true,
      totalScore: true,
      maxScore: true,
      passed: true,
      supersededById: true,
      gradedBy: true,
      crossGradeAgreement: true,
    },
  });

  // Group by agentId in memory.
  const byAgent = new Map<string, AgentEvalRunLike[]>();
  for (const r of rows) {
    const bucket = byAgent.get(r.agentId);
    if (bucket) bucket.push(r);
    else byAgent.set(r.agentId, [r]);
  }

  const out = new Map<string, AgentEvalStatusRow>();
  for (const [agentId, runs] of byAgent) {
    const d = deriveEvalStatus(runs);
    out.set(agentId, {
      status: d.status,
      latestScore: d.latestScore,
      latestRunId: d.latestRunId,
      ranAt: d.latest?.ranAt ?? null,
      gradedBy: d.latest?.gradedBy ?? null,
      crossGradeAgreement: d.latest?.crossGradeAgreement ?? null,
      hasEverPassed: d.hasEverPassed,
    });
  }
  return out;
}

/**
 * UI copy for the eval-status badge — lives WITH the logic so the UI renders eval-status as a SEPARATE badge
 * from the lifecycle status, with consistent wording.
 */
export function evalBadge(status: AgentEvalStatus): string {
  const labels: Record<AgentEvalStatus, string> = {
    unevaluated: "Not eval'd",
    passed: 'Eval passed',
    needs_rework: 'Eval failed',
  };
  return labels[status];
}

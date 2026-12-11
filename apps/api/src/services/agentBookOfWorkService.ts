/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * agentBookOfWorkService — the read model behind an agent's complete
 * "book of work" in the OmniVault Principals surface: identity, mandate, capability holdings, the
 * structure gate, EVERY capability-eval run (pass OR fail — the climb), the lifecycle timeline, and
 * provenance. Read-only; it owns no table and writes nothing.
 *
 * TWO ORTHOGONAL AXES (never conflated — see agentEvalStatusService):
 *   - Lifecycle status (`Agent.status`, the 7-state AgentLifecycle enum) — "is it switched on?".
 *   - Eval status (derived by getEvalStatusForAgents) — "is it demonstrably good?".
 * Both ride along as SEPARATE fields; the frontend renders two distinct badges.
 *
 * NO PERSONAL LEAK: enumeration is gated by privateFloorExclusion — if the agent's
 * department is in the requester's exclusion set (a non-authorized requester + a Personal-cell agent),
 * we throw NOT_FOUND and do NOT confirm existence (same wall as listPrincipals).
 */
import { createPrismaClient } from '../lib/prismaFactory';
import { GrantError, type Requester } from './grantService';
import { getEvalStatusForAgents, evalBadge, type AgentEvalStatus } from './agentEvalStatusService';
import { privateFloorExclusion } from './node/privateFloor';
import { agentDomainRoleResolved } from './permissionService';

const prisma = createPrismaClient();

/** The binding legal label, VERBATIM, never paraphrased. */
export const NON_HUMAN_PRINCIPAL_LABEL = 'Non-human principal (system actor)';

/** The two lifecycle states in which the S1–S9 structure gate has been recorded. */
const STRUCTURE_RECORDED_STATES = new Set(['ready_for_eval', 'needs_rework', 'passed', 'live', 'retired']);

/**
 * The complete book of work for one agent, authorization-gated. Throws GrantError('NOT_FOUND') for a
 * missing agent, a cross-tenant request, OR a private-floor (Personal-cell) agent seen by a
 * non-authorized requester — all indistinguishable to the caller (no existence confirmation).
 */
export async function getAgentBookOfWork(requester: Requester, agentId: string) {
  const agent = await prisma.agent.findUnique({
    where: { id: agentId },
    select: {
      id: true, name: true, title: true, nicknames: true, scope: true, boundary: true, floors: true,
      connectors: true, rbacRead: true, rbacWrite: true, rbacPrivate: true, model: true, enabled: true,
      reviewed: true, visibility: true, maxClearanceTier: true, status: true, groupId: true,
      humanOwnerId: true, departmentNodeId: true, createdAt: true,
    },
  });
  // Tenant gate — a cross-tenant agent is NOT_FOUND (never confirm existence), staff bypass.
  if (!agent) throw new GrantError('NOT_FOUND', `agent ${agentId} not found`);
  if (agent.groupId && requester.groupId && agent.groupId !== requester.groupId && !requester.isPlatformStaff) {
    throw new GrantError('NOT_FOUND', `agent ${agentId} not found`);
  }
  // A Personal-cell agent is NOT_FOUND to a non-authorized requester (reuse the same wall).
  const exclude = new Set(await privateFloorExclusion(requester, agent.groupId ?? '__none__'));
  if (agent.departmentNodeId && exclude.has(agent.departmentNodeId)) {
    throw new GrantError('NOT_FOUND', `agent ${agentId} not found`);
  }

  // The tenant this book of work is READ IN. Lock B is tenant-keyed, so the rows and the
  // seats must both be scoped to one tenant or the page answers for a tenant it is not describing.
  const bookTenantId = requester.isPlatformStaff ? agent.groupId : requester.groupId;

  const [department, humanOwner, evalMap, evalRunRows, lifecycleRows, knowledgeRows, permissionRows, seatRows] =
    await Promise.all([
      agent.departmentNodeId
        ? prisma.node.findUnique({ where: { id: agent.departmentNodeId }, select: { id: true, name: true, omnitrexId: true } })
        : Promise.resolve(null),
      agent.humanOwnerId
        ? prisma.user.findUnique({ where: { id: agent.humanOwnerId }, select: { id: true, firstName: true, lastName: true, email: true } })
        : Promise.resolve(null),
      getEvalStatusForAgents([agentId]),
      prisma.agentEvalRun.findMany({
        where: { agentId }, orderBy: { ranAt: 'desc' }, include: { results: { orderBy: { questionId: 'asc' } } },
      }),
      prisma.agentLifecycleEvent.findMany({ where: { agentId }, orderBy: { at: 'asc' } }),
      prisma.agentKnowledge.findMany({ where: { agentId }, orderBy: [{ kind: 'asc' }, { path: 'asc' }] }),
      // Lock B rows for THE ACTING TENANT only. The grant key is
      // (agentId, domainCode, groupId); an unfiltered read merges every tenant's rows into one
      // undifferentiated list while the admin PUT writes only the agent's home tenant — so the surface
      // would show rows the edit could never reach. Staff read the agent's home tenant, mirroring
      // grantService.effectivePermissions.
      prisma.agentDomainPermission.findMany({
        where: { agentId, groupId: bookTenantId ?? '__none__' },
        select: { domainCode: true, role: true },
      }),
      // Domain seats held in the same tenant. These confer authority (see the PRECEDENCE block in
      // permissionService) and must be visible on this page — the node-seat section renders NODE seats
      // (agentAssigneeId/agentSecondaryId), which are a different thing.
      prisma.domainPrincipal.findMany({
        where: {
          groupId: bookTenantId ?? '__none__',
          OR: [{ agenticPrimaryId: agentId }, { agenticSecondaryId: agentId }],
        },
        select: { domain: { select: { code: true } } },
      }),
    ]);

  // Axis 2 — eval status (absent from the map ⇒ unevaluated).
  const derived = evalMap.get(agentId) ?? {
    status: 'unevaluated' as AgentEvalStatus, latestScore: null, latestRunId: null,
    ranAt: null, gradedBy: null, crossGradeAgreement: null, hasEverPassed: false,
  };
  const evalStatus = { ...derived, badge: evalBadge(derived.status) };

  // Every run — pass OR fail (supersede-don't-delete: the whole climb stays visible).
  const evalRuns = evalRunRows.map((r) => ({
    runId: r.runId, ranAt: r.ranAt, totalScore: r.totalScore, maxScore: r.maxScore, passed: r.passed,
    verdict: r.verdict, gradedBy: r.gradedBy, crossGradeModel: r.crossGradeModel,
    crossGradeAgreement: r.crossGradeAgreement, crossGradeMeanDelta: r.crossGradeMeanDelta,
    artifactPath: r.artifactPath, scorecardSha: r.scorecardSha, supersededById: r.supersededById,
    isHead: r.supersededById == null,
    results: r.results.map((q) => ({ questionId: q.questionId, lens: q.lens, total: q.total, pass: q.pass, verdict: q.verdict })),
  }));

  const lifecycleTimeline = lifecycleRows.map((e) => ({
    fromStatus: e.fromStatus, toStatus: e.toStatus, recommendedBy: e.recommendedBy,
    authorizedByUserId: e.authorizedByUserId, reason: e.reason, at: e.at,
  }));

  // Provenance — the KB index (counts by kind; content stays on disk).
  const counts = { persona: 0, skill: 0, document: 0 };
  for (const k of knowledgeRows) counts[k.kind] = (counts[k.kind] ?? 0) + 1;
  const knowledge = {
    counts, total: knowledgeRows.length,
    items: knowledgeRows.map((k) => ({ kind: k.kind, path: k.path, sha256: k.sha256, bytes: k.bytes, syncedAt: k.syncedAt })),
  };

  // Capability holdings — connectors. Per-connector "gated" is NOT cleanly available to the API: the
  // gating lives in apps/brain/broker.mjs as PER-VERB tool rules (reads auto-allow; writes/sends/cost →
  // operator approval), not an importable per-connector set, and privateFloor.ts's rule forbids importing
  // a .mjs into the tsc→dist build. gated is therefore NULL — "not representable here" — never false:
  // a hardcoded false CLAIMED ungated, fabricating a safe-looking answer to a question this layer cannot
  // ask, so what this surfaces is never an over-claim.
  const connectors = (agent.connectors ?? []).map((name) => ({ name, gated: null as boolean | null }));

  // ③ Lock B — ASK THE GATE, never re-derive. Rendering the raw grant rows would be
  // a SECOND implementation of an answer permissionService already owns: it would show
  // VIEWER where the gate enforces EDITOR (seat-conferred), so an operator would edit against a number no
  // request ever uses. Every row carries what the gate will actually enforce, what is stored, and
  // WHERE the answer came from — so a seat-conferred EDITOR is visible as such instead of missing.
  const domainCodes = [...new Set([
    ...permissionRows.map((r) => r.domainCode),
    ...seatRows.map((s) => s.domain?.code).filter((c): c is string => !!c),
  ])].sort();
  const domainPermissions = await Promise.all(
    domainCodes.map(async (domainCode) => {
      const resolved = await agentDomainRoleResolved(agentId, domainCode, bookTenantId);
      return {
        domainCode,
        /** The role the write gate enforces — the only number that predicts a refusal. */
        role: resolved.role,
        /** The stored row, or null when nothing is written (the seat is answering). */
        grantedRole: resolved.grantedRole,
        /** 'row' | 'seat' | 'unset' — provenance, so the surface states it rather than implying it. */
        source: resolved.source,
      };
    })
  );

  return {
    identity: {
      id: agent.id, name: agent.name, title: agent.title, nicknames: agent.nicknames, kind: 'agent' as const,
      principalLabel: NON_HUMAN_PRINCIPAL_LABEL, model: agent.model, floors: agent.floors,
      visibility: agent.visibility, maxClearanceTier: agent.maxClearanceTier, status: agent.status,
      department, humanOwner, groupId: agent.groupId, createdAt: agent.createdAt,
    },
    mandate: {
      scope: agent.scope, boundary: agent.boundary,
      rbacRead: agent.rbacRead, rbacWrite: agent.rbacWrite, rbacPrivate: agent.rbacPrivate,
    },
    capabilityHoldings: { connectors, domainPermissions },
    structureGate: {
      recorded: STRUCTURE_RECORDED_STATES.has(agent.status),
      note: 'The structure steps pass implicitly by reaching ready_for_eval or beyond; the per-step detail lives in the run artifacts an installed eval harness writes.',
    },
    evalStatus,
    evalRuns,
    lifecycleTimeline,
    provenance: { humanOwner, groupId: agent.groupId, createdAt: agent.createdAt, knowledge },
  };
}

export const AgentBookOfWorkService = { getAgentBookOfWork };
export default AgentBookOfWorkService;

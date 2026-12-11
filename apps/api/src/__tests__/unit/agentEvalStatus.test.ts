/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * AgentEvalStatusService (read model) — unit, prisma mocked. Covers the PURE
 * deriver (Axis 2 eval-status derived from AgentEvalRun): no-runs → unevaluated; single pass → passed;
 * single fail → needs_rework; the honest "regressed" case (supersede-chain HEAD is a FAIL but an older run
 * passed → needs_rework AND hasEverPassed=true); malformed-chain recency fallback; plus the batched
 * getEvalStatusForAgents grouping over a mocked findMany.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    agentEvalRun: { findMany: vi.fn() },
  },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));

import {
  deriveEvalStatus,
  getEvalStatusForAgents,
  evalBadge,
  type AgentEvalRunLike,
} from '../../services/agentEvalStatusService';

/** Build a run with sane defaults; override per test. */
function run(over: Partial<AgentEvalRunLike> = {}): AgentEvalRunLike {
  return {
    runId: 'r1',
    ranAt: new Date('2026-07-01T00:00:00Z'),
    createdAt: new Date('2026-07-01T00:00:00Z'),
    totalScore: 28,
    maxScore: 30,
    passed: true,
    supersededById: null,
    gradedBy: 'cato',
    crossGradeAgreement: '5/5',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('deriveEvalStatus (pure)', () => {
  it('no runs → unevaluated', () => {
    const d = deriveEvalStatus([]);
    expect(d.status).toBe('unevaluated');
    expect(d.latest).toBeNull();
    expect(d.latestRunId).toBeNull();
    expect(d.latestScore).toBeNull();
    expect(d.hasEverPassed).toBe(false);
  });

  it('single passing run → passed (score + runId surfaced)', () => {
    const d = deriveEvalStatus([run({ runId: 'p', passed: true, totalScore: 29, maxScore: 30 })]);
    expect(d.status).toBe('passed');
    expect(d.latestRunId).toBe('p');
    expect(d.latestScore).toBe('29/30');
    expect(d.hasEverPassed).toBe(true);
  });

  it('single failing run → needs_rework, hasEverPassed=false', () => {
    const d = deriveEvalStatus([run({ runId: 'f', passed: false, totalScore: 18, maxScore: 30 })]);
    expect(d.status).toBe('needs_rework');
    expect(d.latestScore).toBe('18/30');
    expect(d.hasEverPassed).toBe(false);
  });

  it('supersede chain HEAD is a FAIL but an older run passed → needs_rework AND hasEverPassed=true (regressed)', () => {
    // older run passed, then was superseded by the head; head (supersededById=null) is a FAIL.
    const older = run({
      runId: 'old-pass',
      passed: true,
      totalScore: 28,
      maxScore: 30,
      ranAt: new Date('2026-07-01T00:00:00Z'),
      supersededById: 'head-fail', // superseded → not the head
    });
    const head = run({
      runId: 'head-fail',
      passed: false,
      totalScore: 19,
      maxScore: 30,
      ranAt: new Date('2026-07-05T00:00:00Z'),
      supersededById: null, // the head
    });
    const d = deriveEvalStatus([older, head]);
    expect(d.status).toBe('needs_rework');
    expect(d.latestRunId).toBe('head-fail');
    expect(d.latestScore).toBe('19/30');
    expect(d.hasEverPassed).toBe(true); // the honest "was good, regressed" signal
  });

  it('malformed chain (no head) → falls back to newest ranAt', () => {
    // Neither run has supersededById=null → chain is absent; recency fallback picks the newer ranAt.
    const a = run({
      runId: 'a-older',
      passed: false,
      ranAt: new Date('2026-07-01T00:00:00Z'),
      supersededById: 'something',
    });
    const b = run({
      runId: 'b-newer',
      passed: true,
      totalScore: 27,
      maxScore: 30,
      ranAt: new Date('2026-07-09T00:00:00Z'),
      supersededById: 'other',
    });
    const d = deriveEvalStatus([a, b]);
    expect(d.latestRunId).toBe('b-newer');
    expect(d.status).toBe('passed');
    expect(d.latestScore).toBe('27/30');
  });
});

describe('getEvalStatusForAgents (batched, mocked findMany)', () => {
  it('groups runs by agentId and derives each (one findMany, no N+1)', async () => {
    prismaMock.agentEvalRun.findMany.mockResolvedValue([
      // agent-1: passing head
      { agentId: 'agent-1', ...run({ runId: 'a1', passed: true, totalScore: 29, maxScore: 30 }) },
      // agent-2: older pass superseded by a failing head → regressed
      {
        agentId: 'agent-2',
        ...run({
          runId: 'a2-old',
          passed: true,
          ranAt: new Date('2026-07-01T00:00:00Z'),
          supersededById: 'a2-head',
        }),
      },
      {
        agentId: 'agent-2',
        ...run({
          runId: 'a2-head',
          passed: false,
          totalScore: 20,
          maxScore: 30,
          ranAt: new Date('2026-07-05T00:00:00Z'),
          supersededById: null,
        }),
      },
    ]);

    const map = await getEvalStatusForAgents(['agent-1', 'agent-2']);

    expect(prismaMock.agentEvalRun.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.agentEvalRun.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { agentId: { in: ['agent-1', 'agent-2'] } } })
    );

    expect(map.get('agent-1')).toMatchObject({
      status: 'passed',
      latestScore: '29/30',
      latestRunId: 'a1',
      hasEverPassed: true,
      gradedBy: 'cato',
      crossGradeAgreement: '5/5',
    });

    expect(map.get('agent-2')).toMatchObject({
      status: 'needs_rework',
      latestScore: '20/30',
      latestRunId: 'a2-head',
      hasEverPassed: true,
    });

    // an agent with zero runs is simply absent from the map
    expect(map.has('agent-3')).toBe(false);
  });

  it('omitting agentIds queries the whole roster (where undefined)', async () => {
    prismaMock.agentEvalRun.findMany.mockResolvedValue([]);
    await getEvalStatusForAgents();
    expect(prismaMock.agentEvalRun.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: undefined })
    );
  });
});

describe('evalBadge', () => {
  it('maps each status to its UI copy', () => {
    expect(evalBadge('unevaluated')).toBe("Not eval'd");
    expect(evalBadge('passed')).toBe('Eval passed');
    expect(evalBadge('needs_rework')).toBe('Eval failed');
  });
});

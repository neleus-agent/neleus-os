/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * AgentLifecycleService — the single governed Agent.status writer (unit, prisma
 * mocked). Covers the honest state machine, the two-lock on → live / → retired (both locks present,
 * DISTINCT [SoD], lock 2 = a live human), atomic-or-nothing (a rejected transition writes NO event and
 * updates NO status), and the illegal-transition guard.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AgentLifecycle } from '@prisma/client';

const { prismaMock, txMock } = vi.hoisted(() => {
  const txMock = {
    $executeRaw: vi.fn(async () => 1), // pg_advisory_xact_lock(...) — the per-agent serialisation lock
    agent: { findUnique: vi.fn(), update: vi.fn() },
    agentLifecycleEvent: { create: vi.fn() },
  };
  return {
    txMock,
    prismaMock: {
      user: { findUnique: vi.fn() },
      $transaction: vi.fn(async (fn: any) => fn(txMock)),
    },
  };
});

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));

import {
  transitionAgentStatus,
  canTransition,
  isGatedTransition,
  AgentLifecycleError,
  TRANSITIONS,
} from '../../services/agentLifecycleService';

/** Wire the in-transaction current status + happy-path update/create returns. */
function wireAgent(currentStatus: AgentLifecycle) {
  txMock.agent.findUnique.mockResolvedValue({ status: currentStatus });
  txMock.agent.update.mockImplementation(async ({ data }: any) => ({ id: 'agent1', status: data.status }));
  txMock.agentLifecycleEvent.create.mockImplementation(async ({ data }: any) => ({ id: 'evt1', ...data }));
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async (fn: any) => fn(txMock));
  txMock.$executeRaw.mockResolvedValue(1);
});

describe('canTransition (the honest state machine)', () => {
  it('accepts mapped transitions and rejects unmapped + same-state', () => {
    expect(canTransition(AgentLifecycle.planned, AgentLifecycle.in_progress)).toBe(true);
    expect(canTransition(AgentLifecycle.passed, AgentLifecycle.live)).toBe(true);
    expect(canTransition(AgentLifecycle.retired, AgentLifecycle.in_progress)).toBe(true);
    // unmapped: planned cannot jump to live
    expect(canTransition(AgentLifecycle.planned, AgentLifecycle.live)).toBe(false);
    // same-state is intentionally not in the map → rejected
    expect(canTransition(AgentLifecycle.live, AgentLifecycle.live)).toBe(false);
    // a retired agent cannot go straight back to live — it must re-climb
    expect(canTransition(AgentLifecycle.retired, AgentLifecycle.live)).toBe(false);
  });

  it('gates → live and → retired only', () => {
    expect(isGatedTransition(AgentLifecycle.live)).toBe(true);
    expect(isGatedTransition(AgentLifecycle.retired)).toBe(true);
    expect(isGatedTransition(AgentLifecycle.in_progress)).toBe(false);
    expect(isGatedTransition(AgentLifecycle.passed)).toBe(false);
  });
});

describe('transitionAgentStatus — non-gated transitions', () => {
  it('a legal non-gated transition updates status + writes exactly one event (correct from/to)', async () => {
    wireAgent(AgentLifecycle.planned);

    const { agent, event } = await transitionAgentStatus({
      agentId: 'agent1',
      toStatus: AgentLifecycle.in_progress,
      recommendedBy: 'freya',
      reason: 'kicking off authoring',
    });

    expect(agent.status).toBe(AgentLifecycle.in_progress);
    expect(txMock.agent.update).toHaveBeenCalledTimes(1);
    expect(txMock.agentLifecycleEvent.create).toHaveBeenCalledTimes(1);
    expect(event.fromStatus).toBe(AgentLifecycle.planned);
    expect(event.toStatus).toBe(AgentLifecycle.in_progress);
    expect(event.recommendedBy).toBe('freya');
    expect(event.authorizedByUserId).toBeNull();
    // no human resolution needed for a non-gated transition
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });
});

describe('transitionAgentStatus — two-lock on → live', () => {
  it('rejects with only one lock (no write)', async () => {
    wireAgent(AgentLifecycle.passed);
    await expect(
      transitionAgentStatus({ agentId: 'agent1', toStatus: AgentLifecycle.live, recommendedBy: 'freya' })
    ).rejects.toMatchObject({ reason: 'LOCK_MISSING' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(txMock.agent.update).not.toHaveBeenCalled();
    expect(txMock.agentLifecycleEvent.create).not.toHaveBeenCalled();
  });

  it('rejects when recommendedBy === authorizedByUserId (SoD)', async () => {
    wireAgent(AgentLifecycle.passed);
    await expect(
      transitionAgentStatus({
        agentId: 'agent1',
        toStatus: AgentLifecycle.live,
        recommendedBy: 'user-ada',
        authorizedByUserId: 'user-ada',
      })
    ).rejects.toMatchObject({ reason: 'SOD' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it('rejects when authorizedByUserId is not a real/active human (fail-closed)', async () => {
    wireAgent(AgentLifecycle.passed);
    prismaMock.user.findUnique.mockResolvedValue(null); // unknown user
    await expect(
      transitionAgentStatus({
        agentId: 'agent1',
        toStatus: AgentLifecycle.live,
        recommendedBy: 'freya',
        authorizedByUserId: 'ghost',
      })
    ).rejects.toMatchObject({ reason: 'NO_LIVE_HUMAN' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();

    // also fail-closed on an inactive human
    prismaMock.user.findUnique.mockResolvedValue({ id: 'u1', isActive: false });
    await expect(
      transitionAgentStatus({
        agentId: 'agent1',
        toStatus: AgentLifecycle.live,
        recommendedBy: 'freya',
        authorizedByUserId: 'u1',
      })
    ).rejects.toMatchObject({ reason: 'NO_LIVE_HUMAN' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('happy path: two distinct locks + a live human → status=live + event carries both locks', async () => {
    wireAgent(AgentLifecycle.passed);
    prismaMock.user.findUnique.mockResolvedValue({ id: 'user-ada', isActive: true });

    const { agent, event } = await transitionAgentStatus({
      agentId: 'agent1',
      toStatus: AgentLifecycle.live,
      recommendedBy: 'freya',
      authorizedByUserId: 'user-ada',
      reason: 'go-live authorised by the owner',
    });

    expect(agent.status).toBe(AgentLifecycle.live);
    expect(prismaMock.user.findUnique).toHaveBeenCalledTimes(1);
    expect(txMock.agent.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'agent1' }, data: { status: AgentLifecycle.live } })
    );
    expect(event.fromStatus).toBe(AgentLifecycle.passed);
    expect(event.toStatus).toBe(AgentLifecycle.live);
    expect(event.recommendedBy).toBe('freya');
    expect(event.authorizedByUserId).toBe('user-ada');
  });
});

describe('transitionAgentStatus — two-lock on → retired (same gating as → live)', () => {
  it('rejects a → retired with only one lock', async () => {
    wireAgent(AgentLifecycle.live);
    await expect(
      transitionAgentStatus({ agentId: 'agent1', toStatus: AgentLifecycle.retired, recommendedBy: 'freya' })
    ).rejects.toMatchObject({ reason: 'LOCK_MISSING' });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it('happy path: → retired with two distinct locks + a live human', async () => {
    wireAgent(AgentLifecycle.live);
    prismaMock.user.findUnique.mockResolvedValue({ id: 'user-ada', isActive: true });

    const { agent, event } = await transitionAgentStatus({
      agentId: 'agent1',
      toStatus: AgentLifecycle.retired,
      recommendedBy: 'freya',
      authorizedByUserId: 'user-ada',
      reason: 'superseded',
    });

    expect(agent.status).toBe(AgentLifecycle.retired);
    expect(event.fromStatus).toBe(AgentLifecycle.live);
    expect(event.toStatus).toBe(AgentLifecycle.retired);
    expect(event.authorizedByUserId).toBe('user-ada');
  });
});

describe('transitionAgentStatus — illegal transitions + atomicity', () => {
  it('rejects an illegal transition (planned → live) with ILLEGAL_TRANSITION, and writes nothing', async () => {
    // Fully locked so we get PAST the two-lock and fail on the map (proves the map is the gate here).
    wireAgent(AgentLifecycle.planned);
    prismaMock.user.findUnique.mockResolvedValue({ id: 'user-ada', isActive: true });

    await expect(
      transitionAgentStatus({
        agentId: 'agent1',
        toStatus: AgentLifecycle.live,
        recommendedBy: 'freya',
        authorizedByUserId: 'user-ada',
      })
    ).rejects.toMatchObject({ reason: 'ILLEGAL_TRANSITION' });

    // The transaction opened (map validation is inside it) but NO write happened.
    expect(txMock.agent.update).not.toHaveBeenCalled();
    expect(txMock.agentLifecycleEvent.create).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND for an unknown agent, writing nothing', async () => {
    txMock.agent.findUnique.mockResolvedValue(null);
    await expect(
      transitionAgentStatus({ agentId: 'nope', toStatus: AgentLifecycle.in_progress })
    ).rejects.toBeInstanceOf(AgentLifecycleError);
    expect(txMock.agent.update).not.toHaveBeenCalled();
    expect(txMock.agentLifecycleEvent.create).not.toHaveBeenCalled();
  });

  it('atomicity: a rejected (illegal) non-gated transition leaves status unchanged and writes no event', async () => {
    wireAgent(AgentLifecycle.live); // live → in_progress is NOT in the map
    await expect(
      transitionAgentStatus({ agentId: 'agent1', toStatus: AgentLifecycle.in_progress })
    ).rejects.toMatchObject({ reason: 'ILLEGAL_TRANSITION' });
    expect(txMock.agent.update).not.toHaveBeenCalled();
    expect(txMock.agentLifecycleEvent.create).not.toHaveBeenCalled();
  });

  it('map sanity: retired only reinstates to in_progress (never directly to a gated state)', () => {
    expect(TRANSITIONS[AgentLifecycle.retired]).toEqual([AgentLifecycle.in_progress]);
  });
});

describe('per-agent advisory lock serialises transitions (no inconsistent audit rows)', () => {
  it('acquires pg_advisory_xact_lock INSIDE the tx, BEFORE the status re-read', async () => {
    wireAgent(AgentLifecycle.planned);
    await transitionAgentStatus({ agentId: 'agent1', toStatus: AgentLifecycle.in_progress });

    // The advisory lock is issued via the tx client (serialisation is held until commit)...
    expect(txMock.$executeRaw).toHaveBeenCalledTimes(1);
    // ...and it fires before the current-status read (so the read always sees a committed status).
    const lockOrder = txMock.$executeRaw.mock.invocationCallOrder[0];
    const readOrder = txMock.agent.findUnique.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(readOrder);
  });

  it('the second concurrent transition observes the first\'s COMMITTED status — never logs an event that disagrees with the final status', async () => {
    // Simulate a serialised DB: findUnique returns the current committed status; update commits a new one.
    // With the advisory lock the second transition can only run AFTER the first commits, so it must re-read
    // the FIRST's status and be validated against it (legal edge from the new status, or ILLEGAL_TRANSITION).
    let committed = AgentLifecycle.passed;
    txMock.agent.findUnique.mockImplementation(async () => ({ status: committed }));
    txMock.agent.update.mockImplementation(async ({ data }: any) => { committed = data.status; return { id: 'agent1', status: data.status }; });
    txMock.agentLifecycleEvent.create.mockImplementation(async ({ data }: any) => ({ id: 'evt', ...data }));
    prismaMock.user.findUnique.mockResolvedValue({ id: 'user-ada', isActive: true });

    // First transition wins: passed → needs_rework. Its event is anchored to the real prior status.
    const first = await transitionAgentStatus({
      agentId: 'agent1', toStatus: AgentLifecycle.needs_rework, recommendedBy: 'freya',
    });
    expect(first.event.fromStatus).toBe(AgentLifecycle.passed);
    expect(first.event.toStatus).toBe(AgentLifecycle.needs_rework);
    expect(committed).toBe(AgentLifecycle.needs_rework);

    // Second transition (the loser of the race): a passed → live attempt. It now re-reads needs_rework (the
    // committed status), and needs_rework → live is NOT in the map → rejected. It can NEVER commit a `live`
    // event onto an agent the first transition already moved to needs_rework.
    await expect(
      transitionAgentStatus({
        agentId: 'agent1', toStatus: AgentLifecycle.live, recommendedBy: 'freya', authorizedByUserId: 'user-ada',
      })
    ).rejects.toMatchObject({ reason: 'ILLEGAL_TRANSITION' });

    // Final status is unchanged by the rejected second transition, and exactly ONE event was written.
    expect(committed).toBe(AgentLifecycle.needs_rework);
    expect(txMock.agentLifecycleEvent.create).toHaveBeenCalledTimes(1);
  });
});

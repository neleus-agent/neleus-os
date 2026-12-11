/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Server-side identity & choke-point enforcement, REFUSALS FIRST.
 *
 *   • a machine-key WRITE naming no acting agent is REFUSED (MACHINE_UNATTRIBUTED) —
 *     omission of one header may never collapse the two-lock onto the key owner's ADMIN Lock A.
 *   • machine provenance is DERIVED (effectiveAiContext) — an API-key request cannot
 *     record itself human-direct by omitting X-AI-*.
 *   • the delegation resolver owns its invariants — scope-bound tokens are refused on
 *     the generic path, and a token naming a different human than the authenticated one is refused.
 *
 * Per the estate's standing doctrine each control is proven by its refusal, with the adjacent allowed
 * case pinned so the guard cannot over-block.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock, resolveActingAgentMock, canMock } = vi.hoisted(() => ({
  prismaMock: {
    agentDelegation: { findUnique: vi.fn(), update: vi.fn(async () => ({})) },
    agent: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    node: { findUnique: vi.fn() },
  },
  resolveActingAgentMock: vi.fn(),
  canMock: vi.fn(async () => ({ allow: true })),
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../services/permissionService', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../services/permissionService')>();
  return { ...real, resolveActingAgent: resolveActingAgentMock, can: canMock };
});

import { requireDomainWrite, requireDomainRead } from '../../routes/nodes/shared';
import { effectiveAiContext } from '../../middleware/aiContextMiddleware';
import { resolveDelegation } from '../../services/delegationService';
import { FEATURES } from '../../config/constants';

const mockRes = () => {
  const res: any = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  return res;
};
const OWNER_USER = { userId: 'u1', groupId: 'g1', role: 'ADMIN', email: 'owner@example.test' };

function withTwoLock(fn: () => Promise<void>) {
  return async () => {
    const prev = FEATURES.OMNIVAULT_TWO_LOCK;
    (FEATURES as any).OMNIVAULT_TWO_LOCK = true;
    try { await fn(); } finally { (FEATURES as any).OMNIVAULT_TWO_LOCK = prev; }
  };
}

// ── MACHINE_UNATTRIBUTED ────────────────────────────────────────────────────────────
describe('authorizeDomain — machine-key writes must name their agent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canMock.mockResolvedValue({ allow: true });
  });

  it('REFUSAL: API-key WRITE with no agent header and no delegation → 403 MACHINE_UNATTRIBUTED, can() never reached', withTwoLock(async () => {
    resolveActingAgentMock.mockResolvedValue({ agent: null }); // the omitted header must not fall through
    const mw = requireDomainWrite(() => 'FINDING');
    const next = vi.fn();
    const res = mockRes();
    await mw({ method: 'PATCH', headers: {}, user: OWNER_USER, apiKey: { id: 'k1' } } as any, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ reason: 'MACHINE_UNATTRIBUTED' }));
    expect(next).not.toHaveBeenCalled();
    expect(canMock).not.toHaveBeenCalled(); // denied at the choke point, not by role arithmetic
  }));

  it('ALLOWED: the same machine-key WRITE naming a valid agent proceeds to can()', withTwoLock(async () => {
    resolveActingAgentMock.mockResolvedValue({ agent: { id: 'a1', groupId: 'g1', enabled: true } });
    const mw = requireDomainWrite(() => 'FINDING');
    const next = vi.fn();
    const res = mockRes();
    await mw({ method: 'PATCH', headers: { 'x-acting-agent-id': 'Neleus' }, user: OWNER_USER, apiKey: { id: 'k1' } } as any, res, next);
    expect(canMock).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
  }));

  it('ALLOWED: a JWT (human) WRITE with no agent stays human-direct — the solo owner unaffected', withTwoLock(async () => {
    resolveActingAgentMock.mockResolvedValue({ agent: null });
    const mw = requireDomainWrite(() => 'FINDING');
    const next = vi.fn();
    const res = mockRes();
    await mw({ method: 'PATCH', headers: {}, user: OWNER_USER } as any, res, next); // no apiKey → JWT lane
    expect(canMock).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
  }));

});

// ── Machine-key READS name their agent too ───────────────────────
// An unattributed machine READ gets no VIEWER floor: under RLS that floor would be the
// key owner's whole tenant. Same shape as above, one action over.
describe('authorizeDomain — machine-key reads must name their agent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canMock.mockResolvedValue({ allow: true });
  });

  it('REFUSAL: API-key READ with no agent header and no delegation → 403 MACHINE_UNATTRIBUTED, can() never reached', withTwoLock(async () => {
    resolveActingAgentMock.mockResolvedValue({ agent: null });
    const mw = requireDomainRead(() => 'FINDING');
    const next = vi.fn();
    const res = mockRes();
    await mw({ method: 'GET', headers: {}, user: OWNER_USER, apiKey: { id: 'k1' } } as any, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ reason: 'MACHINE_UNATTRIBUTED' }));
    expect(next).not.toHaveBeenCalled();
    expect(canMock).not.toHaveBeenCalled();
  }));

  it('ALLOWED: the same machine-key READ naming a valid agent proceeds to can()', withTwoLock(async () => {
    resolveActingAgentMock.mockResolvedValue({ agent: { id: 'a1', groupId: 'g1', enabled: true } });
    const mw = requireDomainRead(() => 'FINDING');
    const next = vi.fn();
    const res = mockRes();
    await mw({ method: 'GET', headers: { 'x-acting-agent-id': 'Neleus' }, user: OWNER_USER, apiKey: { id: 'k1' } } as any, res, next);
    expect(canMock).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
  }));

  it('ALLOWED: a JWT (human) READ with no agent stays human-direct — the GUI is unaffected', withTwoLock(async () => {
    resolveActingAgentMock.mockResolvedValue({ agent: null });
    const mw = requireDomainRead(() => 'FINDING');
    const next = vi.fn();
    const res = mockRes();
    await mw({ method: 'GET', headers: {}, user: OWNER_USER } as any, res, next); // no apiKey → JWT lane
    expect(canMock).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
  }));
});

// ── Derived machine provenance ──────────────────────────────────────────────────────
describe('effectiveAiContext — machine-ness is derived, headers only add detail', () => {
  it('REFUSAL-equivalent: an API-key request omitting X-AI-* is STILL machine (aiGenerated=true)', () => {
    expect(effectiveAiContext({ apiKey: { id: 'k1' } } as any).aiGenerated).toBe(true);
  });

  it('an acting agent stamped by the gate forces machine provenance', () => {
    expect(effectiveAiContext({ actingAgentId: 'a1' } as any).aiGenerated).toBe(true);
  });

  it('headers cannot REMOVE machine-ness, but their detail is preserved', () => {
    const ctx = effectiveAiContext({
      apiKey: { id: 'k1' },
      aiContext: { aiGenerated: true, aiModel: 'claude-fable-5', aiSessionId: 's1' },
    } as any);
    expect(ctx).toEqual({ aiGenerated: true, aiModel: 'claude-fable-5', aiSessionId: 's1' });
  });

  it('a plain human request (no key, no agent, no headers) is NOT machine', () => {
    expect(effectiveAiContext({} as any).aiGenerated).toBe(false);
  });

  it('a JWT request that DECLARES machine-ness keeps it (honest agent on the JWT lane)', () => {
    expect(effectiveAiContext({ aiContext: { aiGenerated: true } } as any).aiGenerated).toBe(true);
  });
});

// ── The resolver owns the delegation invariants ─────────────────────────────────────
describe('resolveDelegation — scope binding + identity', () => {
  const liveRow = (reason: string | null) => ({
    id: 'd1', agentId: 'a1', userId: 'u1', groupId: 'g1',
    expiresAt: new Date(Date.now() + 60_000), revokedAt: null, reason,
  });
  const liveAgent = { id: 'a1', groupId: 'g1', enabled: true, maxClearanceTier: 'MEDIUM' };
  const liveUser = { id: 'u1', groupId: 'g1', role: 'EDITOR', maxClearanceTier: 'MEDIUM', orgUnitScopeNodeId: null };

  beforeEach(() => {
    vi.clearAllMocks();
    prismaMock.agent.findUnique.mockResolvedValue(liveAgent);
    prismaMock.user.findUnique.mockResolvedValue(liveUser);
    prismaMock.agentDelegation.update.mockResolvedValue({});
  });

  it('REFUSAL: a status-close:* bound token on the generic path → SCOPE_BOUND', async () => {
    prismaMock.agentDelegation.findUnique.mockResolvedValue(liveRow('status-close:n1:CLOSED:SIGNED'));
    await expect(resolveDelegation('tok')).resolves.toEqual({ ok: false, deny: 'SCOPE_BOUND' });
  });

  it('REFUSAL: an evidence-verify:* attestation token on the generic path → SCOPE_BOUND', async () => {
    prismaMock.agentDelegation.findUnique.mockResolvedValue(liveRow('evidence-verify:PRUNE:att1'));
    await expect(resolveDelegation('tok')).resolves.toEqual({ ok: false, deny: 'SCOPE_BOUND' });
  });

  it('REFUSAL: a token naming a different responsible human than the authenticated user → HUMAN_MISMATCH', async () => {
    prismaMock.agentDelegation.findUnique.mockResolvedValue(liveRow(null));
    await expect(resolveDelegation('tok', 'someone-else')).resolves.toEqual({ ok: false, deny: 'HUMAN_MISMATCH' });
  });

  it('ALLOWED: a free-text reason resolves, and the matching authenticated human passes', async () => {
    prismaMock.agentDelegation.findUnique.mockResolvedValue(liveRow('autonomous window for the nightly run'));
    const r = await resolveDelegation('tok', 'u1');
    expect(r).toMatchObject({ ok: true, delegationId: 'd1' });
  });

  it('ALLOWED: no authenticated user passed (pure autonomous lane) still resolves', async () => {
    prismaMock.agentDelegation.findUnique.mockResolvedValue(liveRow(null));
    await expect(resolveDelegation('tok')).resolves.toMatchObject({ ok: true });
  });
});

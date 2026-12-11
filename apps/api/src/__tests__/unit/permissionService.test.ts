/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * PermissionService — fail-closed accountability, unit, prisma mocked.
 *
 * A null accountable human must FAIL CLOSED at runtime (refuse the action), not surface as a later
 * finding. Every AGENT-initiated governed WRITE must resolve to exactly one LIVE accountable human — the
 * target node's `headId` → an ACTIVE `User` (the owner invariant). These tests pin the four cases (live owner →
 * allowed; headId null / head inactive / head missing → refused), plus the tight scoping (human-direct and
 * agent READs are NOT refused, and no target node means no accountability check) and the throwing helper.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    userDomainPermission: { findUnique: vi.fn() },
    agentDomainPermission: { findUnique: vi.fn() },
    userAgentGrant: { findUnique: vi.fn() },
    agent: { findUnique: vi.fn() },
    node: { findUnique: vi.fn() },
    // The floor wall reads the catalogue and now FAILS CLOSED: a
    // missing or failing read refuses instead of quietly admitting, so a sparse mock has to be
    // fixed rather than absorbed. RISK and FINANCE are the only real codes this file exercises;
    // both are business-floor, which is what these tests assume when they say nothing about it.
    domainDefinition: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    // tenant-keyed Lock B: agentHoldsSeat now queries the seat table directly for the
    // ACTING tenant (no agent-home short-circuit), so the mock must answer (null = no seat).
    domainPrincipal: { findFirst: vi.fn() },
  },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));

import {
  can,
  resolveAccountableHuman,
  assertLiveAccountableHuman,
  PermissionError,
  type HumanPrincipal,
  type ActingAgent,
} from '../../services/permissionService';

const human: HumanPrincipal = { userId: 'u1', groupId: 'g1', role: 'EDITOR', isPlatformStaff: false };
const agent: ActingAgent = { id: 'a1', groupId: 'g1', enabled: true, isMain: false, floors: ['GRC'] };

/** Wire both locks to EDITOR + an active grant, so a write passes the two-lock role gate and reaches the accountable-human check. */
function wireTwoLockEditor() {
  prismaMock.userDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
  prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
  prismaMock.userAgentGrant.findUnique.mockResolvedValue({ revokedAt: null, approvalRequired: false, approvedAt: null });
}

/** A standard agent-initiated governed WRITE against node n1 in tenant g1. */
function agentWrite(extra?: Partial<Parameters<typeof can>[0]>) {
  return can({ human, agent, domainCode: 'RISK', action: 'write', nodeGroupId: 'g1', targetNodeId: 'n1', ...extra });
}

beforeEach(() => {
  // Business-floor catalogue — see the domainDefinition note above. Without this every domain
  // resolves to a map MISS, which is 'private' (the safe side), and every acting agent clamps.
  prismaMock.domainDefinition.findMany.mockResolvedValue([
    { code: 'RISK', floor: 'GRC' },
    { code: 'FINANCE', floor: 'GRC' },
  ]);
  vi.clearAllMocks();
  wireTwoLockEditor();
});

describe('can() — fail-closed on the accountable human (agent-initiated write)', () => {
  it('ALLOWS when the target node resolves to a live, active accountable human (headId → active User)', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValue({ id: 'h1', isActive: true });

    const res = await agentWrite();
    expect(res.allow).toBe(true);
    expect(prismaMock.node.findUnique).toHaveBeenCalledTimes(1);
    expect(prismaMock.user.findUnique).toHaveBeenCalledTimes(1);
  });

  it('REFUSES (fail-closed) when headId is null — no accountable owner', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: null });

    const res = await agentWrite();
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('NO_ACCOUNTABLE_HUMAN');
    // short-circuits before the User lookup — there is nothing to resolve
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it('REFUSES (fail-closed) when the accountable head User is INACTIVE (deactivated human)', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValue({ id: 'h1', isActive: false });

    const res = await agentWrite();
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('NO_ACCOUNTABLE_HUMAN');
  });

  it('REFUSES (fail-closed) when the accountable head User is MISSING (dangling headId)', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValue(null);

    const res = await agentWrite();
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('NO_ACCOUNTABLE_HUMAN');
  });
});

describe('can() — the accountable-human check is scoped TIGHTLY (no over-refusal, no regression to human/read flows)', () => {
  it('does NOT apply the accountable-human check to a HUMAN-DIRECT write (agent = null) even on an ownerless node', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: null });
    const res = await can({ human, agent: null, domainCode: 'RISK', action: 'write', nodeGroupId: 'g1', targetNodeId: 'n1' });
    expect(res.allow).toBe(true);
    // the accountability resolver is never consulted for human-direct actions
    expect(prismaMock.node.findUnique).not.toHaveBeenCalled();
  });

  it('does NOT apply the accountable-human check to an agent READ (reads carry no accountability exposure)', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: null });
    const res = await can({ human, agent, domainCode: 'RISK', action: 'read', nodeGroupId: 'g1', targetNodeId: 'n1' });
    expect(res.allow).toBe(true);
    expect(prismaMock.node.findUnique).not.toHaveBeenCalled();
  });

  it('does NOT apply the accountable-human check when no target node is named (e.g. a create — no node exists yet)', async () => {
    const res = await can({ human, agent, domainCode: 'RISK', action: 'write', nodeGroupId: 'g1' });
    expect(res.allow).toBe(true);
    expect(prismaMock.node.findUnique).not.toHaveBeenCalled();
  });

  it('does NOT reach the accountable-human check when the two-lock role gate already denies (deny attribution unchanged)', async () => {
    // Agent lock is NONE ⇒ MIN(EDITOR, NONE) = NONE ⇒ denied at the role gate, before any accountability lookup.
    prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'NONE' });
    prismaMock.node.findUnique.mockResolvedValue({ headId: null });

    const res = await agentWrite();
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('AGENT_LOCK');
    expect(prismaMock.node.findUnique).not.toHaveBeenCalled();
  });
});

describe('can() — OWNER INVARIANT (defense-in-depth guard)', () => {
  // NOTE: the PRIMARY, reachable enforcement of the owner invariant is the Node.headId → User FOREIGN KEY (an
  // agent id is not a user id, so the DB rejects setting an agent as head). This unit test pins the
  // setsAgentAsOwner defense-in-depth branch so it can't silently vanish: given both locks pass AND a live
  // accountable head (accountability satisfied), the guard STILL denies.
  it('REFUSES with AGENT_AS_OWNER when the action would set an agent as owner, even though both locks + the accountable-human check pass', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValue({ id: 'h1', isActive: true });

    const res = await agentWrite({ setsAgentAsOwner: true });
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('AGENT_AS_OWNER');
  });
});

describe('resolveAccountableHuman / assertLiveAccountableHuman (the reusable accountability primitive)', () => {
  it('resolveAccountableHuman returns the live head for a well-owned node', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValue({ id: 'h1', isActive: true });
    await expect(resolveAccountableHuman('n1')).resolves.toEqual({ id: 'h1' });
  });

  it('resolveAccountableHuman returns null for null headId / inactive head / missing head / missing node', async () => {
    prismaMock.node.findUnique.mockResolvedValueOnce({ headId: null });
    await expect(resolveAccountableHuman('n1')).resolves.toBeNull();

    prismaMock.node.findUnique.mockResolvedValueOnce({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValueOnce({ id: 'h1', isActive: false });
    await expect(resolveAccountableHuman('n1')).resolves.toBeNull();

    prismaMock.node.findUnique.mockResolvedValueOnce({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValueOnce(null);
    await expect(resolveAccountableHuman('n1')).resolves.toBeNull();

    prismaMock.node.findUnique.mockResolvedValueOnce(null);
    await expect(resolveAccountableHuman('nope')).resolves.toBeNull();
  });

  it('assertLiveAccountableHuman throws PermissionError(NO_ACCOUNTABLE_HUMAN) when none resolves', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: null });
    await expect(assertLiveAccountableHuman('n1')).rejects.toBeInstanceOf(PermissionError);
    await expect(assertLiveAccountableHuman('n1')).rejects.toMatchObject({ reason: 'NO_ACCOUNTABLE_HUMAN' });
  });

  it('assertLiveAccountableHuman returns the head id when a live human resolves', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValue({ id: 'h1', isActive: true });
    await expect(assertLiveAccountableHuman('n1')).resolves.toEqual({ id: 'h1' });
  });
});

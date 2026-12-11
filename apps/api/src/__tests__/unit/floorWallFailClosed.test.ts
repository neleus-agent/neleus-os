/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * floorWallFailClosed.test.ts — the floor wall refuses when its catalogue read fails.
 *
 * A failed catalogue read must never be treated as an empty catalogue: the wall would then decide on
 * no data. An agent holds a SET of floors and admission is set membership. A failed read refuses, a
 * failed read is never cached, and a warm cache serves its last good map through a blip.
 *
 * A test that only checks the allowed path cannot tell "wall works" from "wall absent". So these
 * tests assert the REFUSAL under failure, which is the only thing that distinguishes the two (a
 * control is proven by its refusal).
 *
 * All collaborators mocked (no DB). Harness mirrors authorityPrecedence.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Role } from '@prisma/client';

const { prismaMock, featuresMock } = vi.hoisted(() => ({
  prismaMock: {
    userDomainPermission: { findUnique: vi.fn() },
    agentDomainPermission: { findUnique: vi.fn() },
    userAgentGrant: { findUnique: vi.fn() },
    agent: { findUnique: vi.fn() },
    node: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    domainPrincipal: { findFirst: vi.fn() },
    domainDefinition: { findMany: vi.fn() },
  },
  featuresMock: { OMNIVAULT_TWO_LOCK: true, OMNIVAULT_RESOLVE_VIA_NODES: false, OMNIVAULT_DOMAIN_PRINCIPALS: true },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../config/constants', () => ({ FEATURES: featuresMock }));

import {
  can,
  domainFloor,
  agentAdmittedToFloor,
  clearFloorCache,
  DomainFloorUnavailableError,
  type HumanPrincipal,
  type ActingAgent,
} from '../../services/permissionService';

/** ADMIN so Lock A resolves to EDITOR without a row — the wall, not the human lock, is under test. */
const admin: HumanPrincipal = { userId: 'uA', groupId: 'g1', role: Role.ADMIN, isPlatformStaff: false };
/** A GRC-floor agent. On the PERSONAL floor it must ALWAYS clamp to NONE. */
const businessAgent: ActingAgent = { id: 'a1', groupId: 'g1', enabled: true, isMain: false, floors: ['GRC'] };
/** An agent on every floor. */
const allFloorsAgent: ActingAgent = { id: 'a2', groupId: 'g1', enabled: true, isMain: false, floors: ['GRC', 'PERSONAL'] };

/** The live shape: PDOC is on the PERSONAL floor, RISK on the GRC floor. */
const CATALOGUE = [{ code: 'PDOC', floor: 'PERSONAL' }, { code: 'RISK', floor: 'GRC' }];

beforeEach(() => {
  vi.clearAllMocks();
  clearFloorCache(); // module-level cache — it would otherwise leak between tests
  featuresMock.OMNIVAULT_TWO_LOCK = true;
  featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
  prismaMock.userDomainPermission.findUnique.mockResolvedValue(null);
  // The agent holds an EXPLICIT EDITOR grant on PDOC. That is the point: a grant must not be able to
  // cross the wall, so the clamp has to be what refuses, not the absence of a grant.
  prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
  prismaMock.userAgentGrant.findUnique.mockResolvedValue({ revokedAt: null, approvalRequired: false, approvedAt: null });
  prismaMock.agent.findUnique.mockResolvedValue({ groupId: 'g1' });
  prismaMock.user.findUnique.mockImplementation(async ({ where }: any) => ({ id: where.id, isActive: true }));
  prismaMock.node.findUnique.mockResolvedValue({ headId: 'uA', domainCode: 'PDOC', groupId: 'g1' });
  prismaMock.domainPrincipal.findFirst.mockResolvedValue(null);
  prismaMock.domainDefinition.findMany.mockResolvedValue(CATALOGUE);
});

afterEach(() => {
  vi.useRealTimers();
  clearFloorCache();
});

describe('the wall stands when the catalogue read WORKS (the baseline these tests measure against)', () => {
  it('a business agent with an EDITOR grant on PDOC is refused AGENT_LOCK', async () => {
    const res = await can({ human: admin, agent: businessAgent, domainCode: 'PDOC', action: 'read' });
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('AGENT_LOCK');
    expect(res.agentRole).toBe('NONE'); // clamped, despite the EDITOR row above
  });

  it('the same agent still passes on a business-floor domain — the wall is not a blanket deny', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: 'uA', domainCode: 'RISK', groupId: 'g1' });
    const res = await can({ human: admin, agent: businessAgent, domainCode: 'RISK', action: 'read' });
    expect(res.allow).toBe(true);
  });
});

describe('a FAILED catalogue read must never read as an empty catalogue', () => {
  it('cold cache + read throws → domainFloor REFUSES rather than answering business', async () => {
    prismaMock.domainDefinition.findMany.mockRejectedValue(new Error('connection terminated'));
    await expect(domainFloor('PDOC')).rejects.toBeInstanceOf(DomainFloorUnavailableError);
  });

  it('cold cache + EMPTY read refuses too — zero rows is a broken catalogue, not a permissive one', async () => {
    prismaMock.domainDefinition.findMany.mockResolvedValue([]);
    await expect(domainFloor('PDOC')).rejects.toBeInstanceOf(DomainFloorUnavailableError);
  });

  it('read fails, and can() refuses instead of allowing', async () => {
    prismaMock.domainDefinition.findMany.mockRejectedValue(new Error('connection terminated'));
    // Refusing by throwing is fail-closed: a route turns it into a 500, never into an admission. The
    // assertion that matters is the negative one: can() must never resolve to allow: true here.
    await expect(
      can({ human: admin, agent: businessAgent, domainCode: 'PDOC', action: 'read' })
    ).rejects.toBeInstanceOf(DomainFloorUnavailableError);
  });

  it('the failure path does NOT poison the cache — the next good read is used immediately', async () => {
    prismaMock.domainDefinition.findMany.mockRejectedValueOnce(new Error('blip'));
    await expect(domainFloor('PDOC')).rejects.toBeInstanceOf(DomainFloorUnavailableError);
    // The failure wrote nothing to the cache, so the next good read is served at once.
    prismaMock.domainDefinition.findMany.mockResolvedValue(CATALOGUE);
    expect(await domainFloor('PDOC')).toBe('PERSONAL');
    expect(prismaMock.domainDefinition.findMany).toHaveBeenCalledTimes(2);
  });
});

describe('a warm cache survives a blip — retain-last-good, not fail-to-permissive', () => {
  it('the wall keeps refusing while the catalogue is unreachable', async () => {
    vi.useFakeTimers();
    expect(await domainFloor('PDOC')).toBe('PERSONAL'); // warm it from a good read

    prismaMock.domainDefinition.findMany.mockRejectedValue(new Error('db down'));
    vi.advanceTimersByTime(6 * 60_000); // past the TTL, so a refresh is attempted and fails

    expect(await domainFloor('PDOC')).toBe('PERSONAL'); // served from the last good map
    const res = await can({ human: admin, agent: businessAgent, domainCode: 'PDOC', action: 'read' });
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('AGENT_LOCK');
  });
});

describe('a map miss resolves to the SAFE side', () => {
  it('an unknown domain code has no floor, and clamps even an agent holding every floor', async () => {
    expect(await domainFloor('NOSUCHDOMAIN')).toBeNull();
    prismaMock.node.findUnique.mockResolvedValue(null);
    const res = await can({ human: admin, agent: allFloorsAgent, domainCode: 'NOSUCHDOMAIN', action: 'read' });
    expect(res.allow).toBe(false);
    expect(res.agentRole).toBe('NONE');
  });

  it('clearFloorCache forces a re-read, so a floor change is not stale for five minutes', async () => {
    expect(await domainFloor('PDOC')).toBe('PERSONAL');
    expect(prismaMock.domainDefinition.findMany).toHaveBeenCalledTimes(1);
    await domainFloor('RISK');
    expect(prismaMock.domainDefinition.findMany).toHaveBeenCalledTimes(1); // cached

    clearFloorCache();
    prismaMock.domainDefinition.findMany.mockResolvedValue([{ code: 'PDOC', floor: 'GRC' }]);
    expect(await domainFloor('PDOC')).toBe('GRC'); // the change is visible at once
    expect(prismaMock.domainDefinition.findMany).toHaveBeenCalledTimes(2);
  });
});

describe('agentAdmittedToFloor is set membership', () => {
  it.each([
    [['GRC'], 'GRC', true],
    [['GRC'], 'PERSONAL', false],
    [['PERSONAL'], 'PERSONAL', true],
    [['PERSONAL'], 'GRC', false],
    [['GRC', 'PERSONAL'], 'PERSONAL', true],
    [[], 'GRC', false],
    [undefined, 'GRC', false],
    [['GRC', 'PERSONAL'], null, false],
  ] as const)('%j on %s → %s', (floors, floor, want) => {
    expect(agentAdmittedToFloor(floors as any, floor as any)).toBe(want);
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * mainAgentMirror.test.ts — the main agent IS its human.
 *
 * With OMNIVAULT_MAIN_AGENT_MIRROR on, the main agent's Lock B is the acting human's role, computed in
 * can() with no agent row or seat read: it equals a VIEWER human exactly (reads, cannot write) and an
 * ADMIN human exactly. A subagent stays at MIN(human, agent). The floor wall still clamps the main agent.
 * With the flag off, the main agent is judged on its own rows.
 *
 * All collaborators mocked (no DB). Harness mirrors floorWallFailClosed.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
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
  featuresMock: { OMNIVAULT_TWO_LOCK: true, OMNIVAULT_RESOLVE_VIA_NODES: false, OMNIVAULT_DOMAIN_PRINCIPALS: false, OMNIVAULT_MAIN_AGENT_MIRROR: true },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../config/constants', () => ({ FEATURES: featuresMock }));

import { can, clearFloorCache, type HumanPrincipal, type ActingAgent } from '../../services/permissionService';

const admin: HumanPrincipal = { userId: 'uA', groupId: 'g1', role: Role.ADMIN, isPlatformStaff: false };
const viewer: HumanPrincipal = { userId: 'uV', groupId: 'g1', role: Role.VIEWER, isPlatformStaff: false };
const main: ActingAgent = { id: 'neleus', groupId: 'g1', enabled: true, isMain: true, floors: ['GRC', 'PERSONAL'] };
const sub: ActingAgent = { id: 'sub', groupId: 'g1', enabled: true, isMain: false, floors: ['GRC', 'PERSONAL'] };

beforeEach(() => {
  vi.clearAllMocks();
  clearFloorCache();
  featuresMock.OMNIVAULT_MAIN_AGENT_MIRROR = true;
  // The VIEWER holds VIEWER on RISK; the ADMIN needs no row (EDITOR everywhere).
  prismaMock.userDomainPermission.findUnique.mockImplementation(async ({ where }: any) =>
    where.userId_domainCode?.userId === 'uV' || where.userId === 'uV' ? { role: 'VIEWER' } : null);
  // Every agent row says NONE: the mirror must not read it, a subagent must be held to it.
  prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'NONE' });
  prismaMock.userAgentGrant.findUnique.mockResolvedValue({ revokedAt: null, approvalRequired: false, approvedAt: null });
  prismaMock.agent.findUnique.mockResolvedValue({ groupId: 'g1' });
  prismaMock.user.findUnique.mockImplementation(async ({ where }: any) => ({ id: where.id, isActive: true }));
  prismaMock.node.findUnique.mockResolvedValue({ headId: 'uA', domainCode: 'RISK', groupId: 'g1' });
  prismaMock.domainPrincipal.findFirst.mockResolvedValue(null);
  prismaMock.domainDefinition.findMany.mockResolvedValue([{ code: 'RISK', floor: 'GRC' }, { code: 'PDOC', floor: 'PERSONAL' }]);
});

const check = (human: HumanPrincipal, agent: ActingAgent | null, action: 'read' | 'write', domainCode = 'RISK') =>
  can({ human, agent, domainCode, action });

describe('the main agent mirrors its human (flag on)', () => {
  it('equals a VIEWER human exactly: reads, cannot write', async () => {
    for (const action of ['read', 'write'] as const) {
      const mirrored = await check(viewer, main, action);
      const direct = await check(viewer, null, action);
      expect(mirrored.allow).toBe(direct.allow);
    }
    expect((await check(viewer, main, 'write')).allow).toBe(false);
  });

  it('equals an ADMIN human exactly: reads and writes, with no agent row consulted', async () => {
    expect((await check(admin, main, 'read')).allow).toBe(true);
    expect((await check(admin, main, 'write')).allow).toBe(true);
    expect(prismaMock.agentDomainPermission.findUnique).not.toHaveBeenCalled();
  });

  it('a subagent stays at MIN(human, agent): an ADMIN cannot lift it', async () => {
    const r = await check(admin, sub, 'read');
    expect(r.allow).toBe(false);
    expect(r.reason).toBe('AGENT_LOCK');
  });

  it('the floor wall still clamps the main agent', async () => {
    const grcOnly: ActingAgent = { ...main, floors: ['GRC'] };
    const r = await check(admin, grcOnly, 'read', 'PDOC');
    expect(r.allow).toBe(false);
    expect(r.reason).toBe('AGENT_LOCK');
  });
});

describe('flag off: today exactly', () => {
  it('the main agent is judged on its own rows', async () => {
    featuresMock.OMNIVAULT_MAIN_AGENT_MIRROR = false;
    const r = await check(admin, main, 'read');
    expect(r.allow).toBe(false);
    expect(r.reason).toBe('AGENT_LOCK');
    expect(prismaMock.agentDomainPermission.findUnique).toHaveBeenCalled();
  });
});

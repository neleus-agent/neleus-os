/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * authorityPrecedence.test.ts. The rule the two locks resolve by:
 *
 *     AN EXPLICIT ROW WINS — INCLUDING 'NONE'. The seat answers ONLY where nothing is written.
 *
 * A guard of `grantRole !== 'EDITOR'` would be satisfied by an explicit NONE, making the seat an
 * OVERRIDE rather than a default: a row written to DENY would return EDITOR. This file exists to catch
 * that specific inversion, so the load-bearing case is (b): NONE + seat must be NONE.
 *
 * The DEFAULT half is asserted just as hard: no row + seat lifts to VIEWER (a seat gives read, never
 * write), and only an explicit EDITOR row lets a seat-holder write. A "fix" that deletes the seat clause
 * instead of re-ordering it takes every seated principal without a row to zero. Both halves, or the
 * invariant is only half-pinned.
 *
 * All collaborators mocked (no DB). Style mirrors canDomainPrincipals.test.ts.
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
  featuresMock: { OMNIVAULT_TWO_LOCK: true, OMNIVAULT_RESOLVE_VIA_NODES: false, OMNIVAULT_DOMAIN_PRINCIPALS: true },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../config/constants', () => ({ FEATURES: featuresMock }));

import {
  can,
  humanDomainRoleResolved,
  agentDomainRoleResolved,
  type HumanPrincipal,
  type ActingAgent,
} from '../../services/permissionService';

const human: HumanPrincipal = { userId: 'u1', groupId: 'g1', role: Role.EDITOR, isPlatformStaff: false };
const admin: HumanPrincipal = { userId: 'uA', groupId: 'g1', role: Role.ADMIN, isPlatformStaff: false };
const agent: ActingAgent = { id: 'a1', groupId: 'g1', enabled: true, isMain: false, floors: ['GRC', 'PERSONAL'] };

/** u1 and a1 are both SEATED on RISK in g1. Nothing is seated on FINANCE. */
const seatHolder = () =>
  prismaMock.domainPrincipal.findFirst.mockImplementation(async ({ where }: any) => {
    const code = where?.domain?.code;
    if (where.groupId !== 'g1' || code !== 'RISK') return null;
    const or = where.OR ?? [];
    const seated = or.some(
      (o: any) => o.humanOwnerId === 'u1' || o.humanSecondaryId === 'u1' || o.agenticPrimaryId === 'a1' || o.agenticSecondaryId === 'a1'
    );
    return seated ? { id: 'seat-RISK' } : { humanOwnerId: 'u1' };
  });

beforeEach(() => {
  vi.clearAllMocks();
  featuresMock.OMNIVAULT_TWO_LOCK = true;
  featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
  prismaMock.userDomainPermission.findUnique.mockResolvedValue(null);
  prismaMock.agentDomainPermission.findUnique.mockResolvedValue(null);
  prismaMock.userAgentGrant.findUnique.mockResolvedValue({ revokedAt: null, approvalRequired: false, approvedAt: null });
  prismaMock.agent.findUnique.mockResolvedValue({ groupId: 'g1' });
  prismaMock.user.findUnique.mockImplementation(async ({ where }: any) => ({ id: where.id, isActive: true }));
  prismaMock.node.findUnique.mockResolvedValue({ headId: 'u1', domainCode: 'RISK', groupId: 'g1' });
  prismaMock.domainDefinition.findMany.mockResolvedValue([{ code: 'RISK', floor: 'GRC' }]);
  seatHolder();
});

// ── (a) THE DEFAULT — no row, seat answers. Must survive any precedence change. ─────────────────────
describe('(a) no explicit row + a held seat ⇒ VIEWER (the seat is the DEFAULT: read, never write)', () => {
  it('agent side: no Lock B row, seated on RISK → VIEWER, source seat', async () => {
    const r = await agentDomainRoleResolved('a1', 'RISK', 'g1');
    expect(r).toEqual({ role: 'VIEWER', grantedRole: null, source: 'seat' });
  });

  it('human side: no Lock A row, seated on RISK → VIEWER, source seat', async () => {
    const r = await humanDomainRoleResolved(human, 'RISK');
    expect(r).toEqual({ role: 'VIEWER', grantedRole: null, source: 'seat' });
  });

  it('an explicit EDITOR row is the only way a seat-holder writes', async () => {
    prismaMock.userDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
    prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
    const res = await can({ human, agent, domainCode: 'RISK', action: 'write', targetNodeId: 'n1' });
    expect(res.allow).toBe(true);
  });
});

// ── (b) THE REGRESSION — an explicit NONE must DENY a seat-holder, not escalate it. ─────────────────
describe('(b) an explicit NONE row BEATS a held seat (the inversion)', () => {
  it('agent side: NONE row + seat → NONE, source row (was: EDITOR)', async () => {
    prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'NONE' });
    const r = await agentDomainRoleResolved('a1', 'RISK', 'g1');
    expect(r).toEqual({ role: 'NONE', grantedRole: 'NONE', source: 'row' });
  });

  it('human side: NONE row + seat → NONE, source row (was: EDITOR)', async () => {
    prismaMock.userDomainPermission.findUnique.mockResolvedValue({ role: 'NONE' });
    const r = await humanDomainRoleResolved(human, 'RISK');
    expect(r).toEqual({ role: 'NONE', grantedRole: 'NONE', source: 'row' });
  });

  it('end-to-end through can(): a seated agent set to NONE is refused AGENT_LOCK', async () => {
    prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'NONE' });
    const res = await can({ human, agent, domainCode: 'RISK', action: 'write', targetNodeId: 'n1' });
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('AGENT_LOCK');
    expect(res.agentRole).toBe('NONE');
  });
});

// ── (c) A LOWER row is also honoured — the seat may not lift VIEWER to EDITOR. ──────────────────────
describe('(c) an explicit VIEWER row is not lifted by a seat', () => {
  it('agent side: VIEWER row + seat → VIEWER', async () => {
    prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'VIEWER' });
    const r = await agentDomainRoleResolved('a1', 'RISK', 'g1');
    expect(r).toEqual({ role: 'VIEWER', grantedRole: 'VIEWER', source: 'row' });
  });

  it('a VIEWER-capped agent cannot WRITE even while seated', async () => {
    prismaMock.userDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' }); // the human may write, so the agent lock is what refuses
    prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'VIEWER' });
    const write = await can({ human, agent, domainCode: 'RISK', action: 'write', targetNodeId: 'n1' });
    expect(write.allow).toBe(false);
    expect(write.reason).toBe('AGENT_LOCK');
    const read = await can({ human, agent, domainCode: 'RISK', action: 'read' });
    expect(read.allow).toBe(true);
  });
});

// ── (d) Deny-by-default and the ADMIN bypass keep their existing shapes. ────────────────────────────
describe('(d) the unchanged shapes', () => {
  it('no row and no seat → NONE, source unset', async () => {
    const r = await agentDomainRoleResolved('a1', 'FINANCE', 'g1');
    expect(r).toEqual({ role: 'NONE', grantedRole: null, source: 'unset' });
  });

  it('ADMIN is EDITOR everywhere and never reads a row', async () => {
    const r = await humanDomainRoleResolved(admin, 'FINANCE');
    expect(r).toEqual({ role: 'EDITOR', grantedRole: null, source: 'admin' });
    expect(prismaMock.userDomainPermission.findUnique).not.toHaveBeenCalled();
  });

  it('a null acting tenant is a miss, not a wildcard — NONE without consulting the seat', async () => {
    const r = await agentDomainRoleResolved('a1', 'RISK', null);
    expect(r).toEqual({ role: 'NONE', grantedRole: null, source: 'unset' });
    expect(prismaMock.domainPrincipal.findFirst).not.toHaveBeenCalled();
  });

  it('with OMNIVAULT_DOMAIN_PRINCIPALS off, a seat confers nothing', async () => {
    featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = false;
    const r = await agentDomainRoleResolved('a1', 'RISK', 'g1');
    expect(r).toEqual({ role: 'NONE', grantedRole: null, source: 'unset' });
  });
});

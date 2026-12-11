/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The FLAG-ON `can()` INTEGRATION test.
 *
 * The existing domainPrincipals.test.ts pins the isolated resolvers (humanDomainRole / agentDomainRole /
 * resolveAccountableHuman) with a fixed-seat mock. This file covers what that one cannot: it
 * forces OMNIVAULT_DOMAIN_PRINCIPALS = true (AND OMNIVAULT_TWO_LOCK = true) and drives the FULL `can()`
 * intersection end-to-end — the MIN(humanRole, agentRole) two-lock, the seat⇒VIEWER union, the
 * domain-owner fallback, and the step-0 tenant gate — asserting four scenarios:
 *
 *   (a) FALLBACK-ALLOW  — headless in-domain in-tenant node + human seat + agent seat → can() ALLOWS.
 *   (b) MIN-DENY        — agent seat (VIEWER) ∧ human NONE → MIN = NONE → DENY (and the mirror).
 *   (c) CROSS-TENANT    — acting principal in a different tenant than the node → step-0 TENANT deny,
 *                         WITH the flag ON (the flag must not reopen the tenant boundary).
 *   (d) OUT-OF-DOMAIN   — a seat held in domain RISK does NOT lift authority on a FINANCE node → DENY.
 *                         The domainPrincipal mock is DOMAIN-AWARE (varies on where.domain.code), so this
 *                         is a real assertion, not the fixed-seat tautology.
 *
 * All collaborators mocked (no DB). Style mirrors permissionService.test.ts / permissionRouteAccountableHuman.test.ts.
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
    // The floor wall reads the catalogue and now FAILS CLOSED: a
    // missing or failing read refuses instead of quietly admitting, so a sparse mock has to be
    // fixed rather than absorbed. RISK and FINANCE are the only real codes this file exercises;
    // both are business-floor, which is what these tests assume when they say nothing about it.
    domainDefinition: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
    domainPrincipal: { findFirst: vi.fn() },
  },
  // BOTH flags forced ON for the whole file (the flag-ON behaviour under test).
  featuresMock: { OMNIVAULT_TWO_LOCK: true, OMNIVAULT_RESOLVE_VIA_NODES: false, OMNIVAULT_DOMAIN_PRINCIPALS: true },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../config/constants', () => ({ FEATURES: featuresMock }));

import { can, type HumanPrincipal, type ActingAgent } from '../../services/permissionService';

// ── Seat seed — ONE (tenant, domain) seat: RISK in g1, owned by u1, primary agent a1 ─────────────────
// Domain codes are stored canonical UPPERCASE; the resolvers uppercase before querying, so the mock keys
// on the exact code it receives. Crucially there is NO seat for FINANCE and NO seat in g2 → (c)/(d) bite.
type Seat = { groupId: string; domain: string; humanOwnerId: string; humanSecondaryId?: string; agenticPrimaryId: string; agenticSecondaryId?: string };
const SEATS: Seat[] = [
  { groupId: 'g1', domain: 'RISK', humanOwnerId: 'u1', agenticPrimaryId: 'a1' },
];

/** Domain-AWARE DomainPrincipal.findFirst: serves seat lookups (OR present) + the domain-owner fallback (no OR). */
function wireDomainPrincipalMock() {
  prismaMock.domainPrincipal.findFirst.mockImplementation(async (args: any) => {
    const where = args?.where ?? {};
    const code = where.domain?.code;
    const seat = SEATS.find((s) => s.groupId === where.groupId && s.domain === code);
    if (!seat) return null; // no seat in that (tenant, domain) → deny-by-default everywhere
    if (Array.isArray(where.OR)) {
      // humanHoldsSeat / agentHoldsSeat — is the named principal actually seated here?
      const holder = where.OR.some((o: any) =>
        (o.humanOwnerId && o.humanOwnerId === seat.humanOwnerId) ||
        (o.humanSecondaryId && o.humanSecondaryId === seat.humanSecondaryId) ||
        (o.agenticPrimaryId && o.agenticPrimaryId === seat.agenticPrimaryId) ||
        (o.agenticSecondaryId && o.agenticSecondaryId === seat.agenticSecondaryId));
      return holder ? { id: `seat-${seat.domain}` } : null;
    }
    // Domain-owner fallback — the seat's accountable human owner.
    return { humanOwnerId: seat.humanOwnerId };
  });
}

const humanU1: HumanPrincipal = { userId: 'u1', groupId: 'g1', role: Role.EDITOR, isPlatformStaff: false };
const humanU2: HumanPrincipal = { userId: 'u2', groupId: 'g1', role: Role.EDITOR, isPlatformStaff: false };
const agentA1: ActingAgent = { id: 'a1', groupId: 'g1', enabled: true, isMain: false, floors: ['GRC'] };
const agentA2: ActingAgent = { id: 'a2', groupId: 'g1', enabled: true, isMain: false, floors: ['GRC'] };

beforeEach(() => {
  // Business-floor catalogue — see the domainDefinition note above. Without this every domain
  // resolves to a map MISS, which is no floor (the safe side), and every acting agent clamps.
  prismaMock.domainDefinition.findMany.mockResolvedValue([
    { code: 'RISK', floor: 'GRC' },
    { code: 'FINANCE', floor: 'GRC' },
  ]);
  vi.clearAllMocks();
  featuresMock.OMNIVAULT_TWO_LOCK = true;
  featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
  // Defaults: no explicit grant/permission rows (→ NONE, rely on seats), an ACTIVE agent grant, active users.
  prismaMock.userDomainPermission.findUnique.mockResolvedValue(null);
  prismaMock.agentDomainPermission.findUnique.mockResolvedValue(null);
  prismaMock.userAgentGrant.findUnique.mockResolvedValue({ revokedAt: null, approvalRequired: false, approvedAt: null });
  // agentHoldsSeat resolves the agent's own tenant first.
  prismaMock.agent.findUnique.mockImplementation(async ({ where }: any) => ({ groupId: where.id === 'a1' || where.id === 'a2' ? 'g1' : null }));
  // resolveAccountableHuman's user lookup — every seeded user is a live, ACTIVE User.
  prismaMock.user.findUnique.mockImplementation(async ({ where }: any) => ({ id: where.id, isActive: true }));
  wireDomainPrincipalMock();
});

// ── (a) FALLBACK-ALLOW ───────────────────────────────────────────────────────────────────────────
describe('(a) seat⇒VIEWER: a seat reads, never writes; a written row writes through the domain-owner fallback', () => {
  it('headless in-domain in-tenant node, human seat-holder + agent seat-holder → read allowed (role VIEWER)', async () => {
    // Headless node: null headId forces the fallback to the domain owner.
    prismaMock.node.findUnique.mockResolvedValue({ headId: null, domainCode: 'RISK', groupId: 'g1' });

    const res = await can({
      human: humanU1, agent: agentA1, domainCode: 'RISK', action: 'read',
      nodeGroupId: 'g1', targetNodeId: 'n1',
    });

    expect(res.allow).toBe(true);
    expect(res.role).toBe('VIEWER');       // both seats lifted NONE → VIEWER: read, never write
    expect(res.humanRole).toBe('VIEWER');
    expect(res.agentRole).toBe('VIEWER');
  });

  it('with explicit EDITOR rows, a write on a HEADLESS node is allowed via the seat-owner fallback (end to end, flag on)', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: null, domainCode: 'RISK', groupId: 'g1' });
    prismaMock.userDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
    prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
    const res = await can({
      human: humanU1, agent: agentA1, domainCode: 'RISK', action: 'write',
      nodeGroupId: 'g1', targetNodeId: 'n1',
    });
    expect(res.allow).toBe(true);
    expect(res.role).toBe('EDITOR');
    // Prove the fallback actually resolved the accountable human (no live headId was present).
    expect(prismaMock.node.findUnique).toHaveBeenCalled();
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'u1' } }));
  });

  it('the same two seat-holders are REFUSED a write: a seat alone never confers write', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: null, domainCode: 'RISK', groupId: 'g1' });
    const res = await can({
      human: humanU1, agent: agentA1, domainCode: 'RISK', action: 'write',
      nodeGroupId: 'g1', targetNodeId: 'n1',
    });
    expect(res.allow).toBe(false);
    expect(res.role).toBe('VIEWER');
    // The role gate refuses before the owner fallback is reached; the allow path is the test above.
  });
});

// ── (b) MIN-DENY ─────────────────────────────────────────────────────────────────────────────────
describe('(b) can() DENIES on MIN(humanRole, agentRole) = NONE despite one strong lock', () => {
  it('agent holds the seat (VIEWER) but the human resolves to NONE → HUMAN_LOCK deny', async () => {
    // u2 holds NO seat and has no domain grant → NONE; a1 holds the RISK seat → VIEWER.
    const res = await can({
      human: humanU2, agent: agentA1, domainCode: 'RISK', action: 'write',
      nodeGroupId: 'g1', targetNodeId: 'n1',
    });
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('HUMAN_LOCK');
    expect(res.role).toBe('NONE');
    expect(res.humanRole).toBe('NONE');
    expect(res.agentRole).toBe('VIEWER');
  });

  it('mirror: human holds the seat (VIEWER) but the agent resolves to NONE → AGENT_LOCK deny', async () => {
    // u1 holds the RISK seat → VIEWER; a2 holds NO seat and has no domain grant → NONE.
    const res = await can({
      human: humanU1, agent: agentA2, domainCode: 'RISK', action: 'write',
      nodeGroupId: 'g1', targetNodeId: 'n1',
    });
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('AGENT_LOCK');
    expect(res.role).toBe('NONE');
    expect(res.humanRole).toBe('VIEWER');
    expect(res.agentRole).toBe('NONE');
  });
});

// ── (c) CROSS-TENANT-DENY ──────────────────────────────────────────────────────────────────────────
describe('(c) can() DENIES at the step-0 tenant gate even with the flag ON', () => {
  it('acting principal (g1) against a node in another tenant (g2) → TENANT deny; seats never consulted', async () => {
    const res = await can({
      human: humanU1, agent: agentA1, domainCode: 'RISK', action: 'write',
      nodeGroupId: 'g2', targetNodeId: 'n1', // node lives in a DIFFERENT tenant
    });
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('TENANT');
    // The flag being ON must NOT reopen the boundary: we deny before any role/seat/accountability lookup.
    expect(prismaMock.domainPrincipal.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.node.findUnique).not.toHaveBeenCalled();
  });

  it('mirror: a cross-tenant ACTING AGENT (g2) with a same-tenant human → TENANT deny', async () => {
    const res = await can({
      human: humanU1, agent: { id: 'aX', groupId: 'g2', enabled: true, isMain: false, floors: ['GRC'] }, domainCode: 'RISK', action: 'write',
      nodeGroupId: 'g1', targetNodeId: 'n1',
    });
    expect(res.allow).toBe(false);
    expect(res.reason).toBe('TENANT');
  });
});

// ── (d) OUT-OF-DOMAIN-DENY ─────────────────────────────────────────────────────────────────────────
describe('(d) a seat in domain RISK does NOT lift authority on a FINANCE node', () => {
  it('human + agent hold the RISK seat, but the action targets FINANCE → both NONE → deny', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: null, domainCode: 'FINANCE', groupId: 'g1' });

    const res = await can({
      human: humanU1, agent: agentA1, domainCode: 'FINANCE', action: 'write',
      nodeGroupId: 'g1', targetNodeId: 'n1',
    });

    expect(res.allow).toBe(false);
    expect(res.role).toBe('NONE');       // no FINANCE seat exists → the RISK seat does not carry over
    expect(res.humanRole).toBe('NONE');
    expect(res.agentRole).toBe('NONE');
    // Prove the mock actually varied on domain: a FINANCE seat lookup WAS issued and returned nothing.
    expect(prismaMock.domainPrincipal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ domain: { code: 'FINANCE' } }) })
    );
  });

  it('control: the SAME principals DO read their RISK domain (proves it is domain-scoped, not blanket-deny)', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: null, domainCode: 'RISK', groupId: 'g1' });
    const res = await can({
      human: humanU1, agent: agentA1, domainCode: 'RISK', action: 'read',
      nodeGroupId: 'g1', targetNodeId: 'n1',
    });
    expect(res.allow).toBe(true);
    expect(res.role).toBe('VIEWER');
  });
});

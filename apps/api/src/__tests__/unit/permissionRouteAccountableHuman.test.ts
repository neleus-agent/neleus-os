/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Accountable-human fail-closed — ROUTE-LEVEL. Complements the service-level pins in
 * permissionService.test.ts by exercising the actual route-authorization seam `authorizeDomain`
 * (routes/nodes/shared.ts) that the two-lock write routes (a module's write route such as a fictional
 * example-module, and proposal-execute) delegate to. Drives the real acting-agent HEADER path end-to-end: header → resolveActingAgent →
 * can() → the accountable-human check → the DomainAuthz `reason` the route turns into `403 { reason: 'NO_ACCOUNTABLE_HUMAN' }`.
 *
 * All collaborators mocked (no DB, no pool). The OMNIVAULT_TWO_LOCK flag is forced ON (hoisted, before the
 * module graph loads) so `authorizeDomain` takes the two-lock choke-point branch rather than the legacy
 * single-lock fallback.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// Force the two-lock path ON before any import captures FEATURES from env.
vi.hoisted(() => {
  process.env.OMNIVAULT_TWO_LOCK = 'true';
});

const { prismaMock, sharedNodeMock } = vi.hoisted(() => ({
  prismaMock: {
    agent: { findUnique: vi.fn() },
    userAgentGrant: { findUnique: vi.fn() },
    userDomainPermission: { findUnique: vi.fn() },
    agentDomainPermission: { findUnique: vi.fn() },
    node: { findUnique: vi.fn() },
    // The floor wall reads the catalogue and now FAILS CLOSED: a
    // missing or failing read refuses instead of quietly admitting, so a sparse mock has to be
    // fixed rather than absorbed. RISK and FINANCE are the only real codes this file exercises;
    // both are business-floor, which is what these tests assume when they say nothing about it.
    domainDefinition: { findMany: vi.fn() },
    user: { findUnique: vi.fn() },
  },
  // shared.ts's OWN client — authorizeDomain's tenancy pre-fetch runs against this one,
  // not the lib/prisma singleton. Same-tenant ('g1') keeps these cases on the accountable-human branch.
  sharedNodeMock: { findUnique: vi.fn(async () => ({ groupId: 'g1' })) },
}));

// The permission choke point resolves to the mocked singleton.
vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../lib/pgAdapter', () => ({ pgAdapter: () => ({}) }));
// shared.ts (and its transitive nodeService import) each construct their own `new PrismaClient(...)` at
// module load. Stub ONLY the constructor (keep every real enum via importActual) so those clients don't
// validate a driver adapter. The can() decision resolves against the mocked lib/prisma singleton, but
// authorizeDomain's own tenancy pre-fetch (in shared.ts) runs against THIS instance — so it
// must expose node.findUnique, or every case dies on a TypeError before reaching the accountable-human branch.
vi.mock('@prisma/client', async (orig) => {
  const actual = await (orig() as Promise<any>);
  // $extends: the runtime client factory (lib/prismaFactory.ts) extends every client it builds.
  return { ...actual, PrismaClient: class { node = sharedNodeMock; $extends() { return this; } } };
});

import { authorizeDomain } from '../../routes/nodes/shared';

/** A request naming agent `a1` via the acting-agent header (server-resolved), acting human u1 in tenant g1. */
function agentReq() {
  return {
    user: { userId: 'u1', groupId: 'g1', role: 'EDITOR', isPlatformStaff: false, orgUnitScopeNodeId: null },
    headers: { 'x-acting-agent-id': 'a1' },
  } as any;
}
/** A human-direct request (no acting-agent header). */
function humanReq() {
  return {
    user: { userId: 'u1', groupId: 'g1', role: 'EDITOR', isPlatformStaff: false, orgUnitScopeNodeId: null },
    headers: {},
  } as any;
}

/** Wire agent resolution + both locks to EDITOR + an active grant so the write reaches the accountable-human gate. */
function wireLiveTwoLock() {
  prismaMock.agent.findUnique.mockResolvedValue({ id: 'a1', groupId: 'g1', enabled: true, maxClearanceTier: null, floors: ['GRC'] });
  prismaMock.userAgentGrant.findUnique.mockResolvedValue({ revokedAt: null, approvalRequired: false, approvedAt: null });
  prismaMock.userDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
  prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
}

/** The exact 403 mapping the two-lock routes apply to a denied DomainAuthz. */
function routeResponse(authz: { allow: boolean; reason?: string }) {
  if (authz.allow) return { status: 200 as const };
  return {
    status: 403 as const,
    body: {
      error: 'Access denied',
      ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
    },
  };
}

beforeEach(() => {
  // Business-floor catalogue — see the domainDefinition note above. Without this every domain
  // resolves to a map MISS, which is no floor (the safe side), and every acting agent clamps.
  prismaMock.domainDefinition.findMany.mockResolvedValue([
    { code: 'RISK', floor: 'GRC' },
    { code: 'FINANCE', floor: 'GRC' },
  ]);
  vi.clearAllMocks();
  wireLiveTwoLock();
});

describe('authorizeDomain — the accountable-human check on an AGENT write to an existing node (route-authorization seam)', () => {
  it('ALLOWS the agent write when the target node has a live accountable human', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValue({ id: 'h1', isActive: true });

    const authz = await authorizeDomain(agentReq(), 'write', 'RISK', 'node-1');
    expect(authz.allow).toBe(true);
    expect(authz.actingAgentId).toBe('a1'); // dual-principal provenance carried on allow
    expect(routeResponse(authz).status).toBe(200);
  });

  it('REFUSES with 403 NO_ACCOUNTABLE_HUMAN when the target node headId is null', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: null });

    const authz = await authorizeDomain(agentReq(), 'write', 'RISK', 'node-1');
    expect(authz.allow).toBe(false);
    expect(authz.reason).toBe('NO_ACCOUNTABLE_HUMAN');

    const resp = routeResponse(authz);
    expect(resp.status).toBe(403);
    expect(resp.body?.reason).toBe('NO_ACCOUNTABLE_HUMAN');
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled(); // short-circuit on null headId
  });

  it('REFUSES with 403 NO_ACCOUNTABLE_HUMAN when the accountable head is inactive', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValue({ id: 'h1', isActive: false });

    const authz = await authorizeDomain(agentReq(), 'write', 'RISK', 'node-1');
    expect(authz.allow).toBe(false);
    expect(authz.reason).toBe('NO_ACCOUNTABLE_HUMAN');
    expect(routeResponse(authz).status).toBe(403);
  });

  it('does NOT apply the accountable-human check to a HUMAN-DIRECT write (no acting-agent header) on the same ownerless node', async () => {
    prismaMock.node.findUnique.mockResolvedValue({ headId: null });

    const authz = await authorizeDomain(humanReq(), 'write', 'RISK', 'node-1');
    expect(authz.allow).toBe(true);
    expect(prismaMock.node.findUnique).not.toHaveBeenCalled(); // accountability never consulted for human-direct
  });
});

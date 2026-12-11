/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * floorWall.test.ts — the floor wall's HERMETIC fitness function.
 *
 * The live `floor-wall` check cannot run wherever secrets/ or the sidecar are absent, so on a bare
 * runner it alone would never prove the wall. This file is the half that always
 * runs: the same table the live check drives against a running estate, at the can() choke point,
 * with every collaborator mocked. Where the stack is available the live check adds an extra layer.
 *
 * It also carries the residue: the private-floor (Personal ORG subtree) enumeration wall
 * takes the ACTING AGENT, so an ADMIN's business-floor agent never sees the personal subtree.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Role } from '@prisma/client';

const { prismaMock, nodePrismaMock, featuresMock } = vi.hoisted(() => ({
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
  nodePrismaMock: {
    node: { findFirst: vi.fn() },
    agent: { findUnique: vi.fn(), findFirst: vi.fn() },
    agentDelegation: { findUnique: vi.fn() },
  },
  featuresMock: { OMNIVAULT_TWO_LOCK: true, OMNIVAULT_RESOLVE_VIA_NODES: false, OMNIVAULT_DOMAIN_PRINCIPALS: true },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../config/constants', () => ({ FEATURES: featuresMock }));
vi.mock('../../services/node/client', () => ({ prisma: nodePrismaMock }));
vi.mock('../../services/node/paths', () => ({ getOrgNodeAndDescendants: async (id: string) => [id, `${id}-child`] }));

import { can, agentAdmittedToFloor, clearFloorCache, type HumanPrincipal, type ActingAgent } from '../../services/permissionService';
import { privateFloorExclusion, floorRequesterFrom } from '../../services/node/privateFloor';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const admin: HumanPrincipal = { userId: 'uA', groupId: 'g1', role: Role.ADMIN, isPlatformStaff: false };
const agent = (id: string, floors: ActingAgent['floors']): ActingAgent => ({ id, groupId: 'g1', enabled: true, isMain: false, floors });
const hub = agent('hub', ['GRC', 'PERSONAL']);
const personalOnly = agent('private-seat', ['PERSONAL']);
const business = agent('business-seat', ['GRC']);

beforeEach(() => {
  vi.clearAllMocks();
  clearFloorCache();
  delete process.env.NELEUS_INSTALL_MODE;
  prismaMock.domainDefinition.findMany.mockResolvedValue([
    { code: 'PDOC', floor: 'PERSONAL' }, { code: 'RISK', floor: 'GRC' },
  ]);
  prismaMock.userDomainPermission.findUnique.mockResolvedValue(null);
  // Every agent holds an EXPLICIT EDITOR grant everywhere: the wall, not a missing grant, must refuse.
  prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
  prismaMock.userAgentGrant.findUnique.mockResolvedValue({ revokedAt: null, approvalRequired: false, approvedAt: null });
  prismaMock.agent.findUnique.mockResolvedValue({ groupId: 'g1' });
  prismaMock.user.findUnique.mockImplementation(async ({ where }: any) => ({ id: where.id, isActive: true }));
  prismaMock.node.findUnique.mockResolvedValue({ headId: 'uA', domainCode: 'PDOC', groupId: 'g1' });
  prismaMock.domainPrincipal.findFirst.mockResolvedValue(null);
  nodePrismaMock.node.findFirst.mockResolvedValue({ id: 'personal' });
});

describe('the floor predicate, as a table', () => {
  it.each([
    [['GRC', 'PERSONAL'], 'PERSONAL', true], [['GRC'], 'GRC', true], [['PERSONAL'], 'PERSONAL', true],
    [['PERSONAL'], 'GRC', false], [['GRC'], 'PERSONAL', false],
    [[], 'GRC', false], [['GRC', 'PERSONAL'], null, false],
  ] as const)('%j on %s → %s', (floors, floor, admitted) => {
    expect(agentAdmittedToFloor(floors as any, floor as any)).toBe(admitted);
  });
});

describe('the wall at can(): a grant cannot cross it', () => {
  it('human-direct ADMIN reads PDOC (the wall is for agents)', async () => {
    expect((await can({ human: admin, agent: null, domainCode: 'PDOC', action: 'read' })).allow).toBe(true);
  });
  it('the all-floors hub reads PDOC', async () => {
    expect((await can({ human: admin, agent: hub, domainCode: 'PDOC', action: 'read' })).allow).toBe(true);
  });
  it('a {PERSONAL} agent writes PDOC', async () => {
    expect((await can({ human: admin, agent: personalOnly, domainCode: 'PDOC', action: 'write', targetNodeId: 'n1' })).allow).toBe(true);
  });
  it('a {GRC} agent WITH an EDITOR grant on PDOC is refused AGENT_LOCK', async () => {
    const r = await can({ human: admin, agent: business, domainCode: 'PDOC', action: 'read' });
    expect(r).toMatchObject({ allow: false, reason: 'AGENT_LOCK' });
  });
});

describe('the private-floor enumeration wall takes the acting agent', () => {
  const asAgent = (floors: string[] | null, enabled = true, groupId = 'g1') => {
    nodePrismaMock.agent.findUnique.mockResolvedValue(floors ? { floors, enabled, groupId } : null);
    nodePrismaMock.agent.findFirst.mockResolvedValue(null);
  };
  const deleg = (over: Record<string, unknown> = {}) => ({
    revokedAt: null, expiresAt: new Date(Date.now() + 60_000), reason: null, userId: 'uA',
    agent: { floors: ['PERSONAL'], enabled: true, groupId: 'g1' }, ...over,
  });
  const HIDDEN = ['personal', 'personal-child'];

  it('an ADMIN human-direct sees the personal subtree', async () => {
    expect(await privateFloorExclusion({ role: 'ADMIN' }, 'g1')).toEqual([]);
  });
  it('the same ADMIN acting through a {GRC} agent does NOT', async () => {
    asAgent(['GRC']);
    expect(await privateFloorExclusion({ role: 'ADMIN', actingAgentRef: 'business-seat' }, 'g1')).toEqual(['personal', 'personal-child']);
  });
  it('acting through a PERSONAL-floor agent, it does', async () => {
    asAgent(['GRC', 'PERSONAL']);
    expect(await privateFloorExclusion({ role: 'ADMIN', actingAgentRef: 'Neleus' }, 'g1')).toEqual([]);
  });
  it('an unknown or disabled acting agent is refused (fail closed)', async () => {
    asAgent(null);
    expect(await privateFloorExclusion({ role: 'ADMIN', actingAgentRef: 'nobody' }, 'g1')).toEqual(['personal', 'personal-child']);
    asAgent(['PERSONAL'], false);
    expect(await privateFloorExclusion({ role: 'ADMIN', actingAgentRef: 'off' }, 'g1')).toEqual(['personal', 'personal-child']);
  });
  it('a delegation counts as its agent; revoked, expired, unknown, scope-bound or for another human is refused', async () => {
    const as = (d: unknown) => { nodePrismaMock.agentDelegation.findUnique.mockResolvedValue(d); return privateFloorExclusion({ userId: 'uA', role: 'ADMIN', delegationToken: 't' }, 'g1'); };
    expect(await as(deleg())).toEqual([]);
    expect(await as(deleg({ revokedAt: new Date() }))).toEqual(HIDDEN);
    expect(await as(deleg({ expiresAt: new Date(Date.now() - 1) }))).toEqual(HIDDEN);
    expect(await as(null)).toEqual(HIDDEN);
    expect(await as(deleg({ reason: 'status-close:n1:CLOSED' }))).toEqual(HIDDEN);
    expect(await as(deleg({ userId: 'someone-else' }))).toEqual(HIDDEN);
    expect(await as(deleg({ agent: { floors: ['PERSONAL'], enabled: true, groupId: 'g2' } }))).toEqual(HIDDEN);
  });
  it('the case-insensitive name fallback resolves the agent (and its floors decide)', async () => {
    nodePrismaMock.agent.findUnique.mockResolvedValue(null);
    nodePrismaMock.agent.findFirst.mockResolvedValue({ floors: ['GRC'], enabled: true, groupId: 'g1' });
    expect(await privateFloorExclusion({ role: 'ADMIN', actingAgentRef: 'business-seat' }, 'g1')).toEqual(HIDDEN);
    nodePrismaMock.agent.findFirst.mockResolvedValue({ floors: ['PERSONAL'], enabled: true, groupId: 'g1' });
    expect(await privateFloorExclusion({ role: 'ADMIN', actingAgentRef: 'private-seat' }, 'g1')).toEqual([]);
  });
  it('an agent of another tenant is refused, even on the PERSONAL floor', async () => {
    asAgent(['PERSONAL'], true, 'g2');
    expect(await privateFloorExclusion({ role: 'ADMIN', actingAgentRef: 'foreign' }, 'g1')).toEqual(HIDDEN);
  });
  it('a machine key that names no agent is refused', async () => {
    const r = floorRequesterFrom({ user: { role: 'ADMIN' }, headers: { 'x-api-key': 'k' } });
    expect(await privateFloorExclusion(r, 'g1')).toEqual(HIDDEN);
    expect(await privateFloorExclusion(floorRequesterFrom({ user: { role: 'ADMIN' }, headers: {} }), 'g1')).toEqual([]);
  });
});

describe('wiring: every route judges the requester it was sent', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(f) ? [p] : []; });
  it('no route calls the private-floor gate with a hand-built { role } requester', () => {
    const bad = walk(join(__dirname, '../../routes')).filter((f) =>
      /(privateFloorExclusion|filterPrivateFloorMembers)\(\s*\{\s*role/.test(readFileSync(f, 'utf8')));
    expect(bad).toEqual([]);
  });
  it('the scope-bound rule matches delegationService', () => {
    expect(readFileSync(join(__dirname, '../../services/delegationService.ts'), 'utf8')).toContain('/^(evidence-verify|status-close):/i');
  });
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Domain-Principals hardening — unit, prisma + FEATURES mocked.
 *
 * Pins the flag-gated read-path behaviour in PermissionService and the fail-closed writer in
 * DomainPrincipalService:
 *
 *   • FLAG-OFF: the seat⇒VIEWER union and the domain-owner fallback are
 *     never consulted (no DomainPrincipal query is issued at all).
 *   • FLAG-ON: holding a seat lifts the effective role to VIEWER (read, never write), but ONLY within the principal's own
 *     tenant (the lookup is groupId-scoped) and matching the CANONICAL (uppercase) domain code.
 *   • Domain-owner fallback: a headless node inherits its domain's humanOwner as accountable human — but only when
 *     that owner is a LIVE, ACTIVE User; otherwise it stays fail-closed (null / refuse).
 *   • upsertSeat rejects a foreign-tenant human owner / human secondary, with the same answer as a missing id.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock, featuresMock } = vi.hoisted(() => ({
  prismaMock: {
    userDomainPermission: { findUnique: vi.fn() },
    agentDomainPermission: { findUnique: vi.fn() },
    userAgentGrant: { findUnique: vi.fn() },
    agent: { findUnique: vi.fn() },
    node: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    group: { findUnique: vi.fn() },
    domainDefinition: { findUnique: vi.fn() },
    domainPrincipal: { findFirst: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
    // upsertSeat writes the seat and its chained audit row in one transaction.
    $transaction: vi.fn(async (fn: any) => fn(prismaMock)),
  },
  featuresMock: { OMNIVAULT_TWO_LOCK: false, OMNIVAULT_RESOLVE_VIA_NODES: false, OMNIVAULT_DOMAIN_PRINCIPALS: false },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../config/constants', () => ({ FEATURES: featuresMock }));
vi.mock('../../services/auditService', () => ({ createSystemAuditLog: vi.fn() }));

import {
  humanDomainRole,
  agentDomainRole,
  resolveAccountableHuman,
  type HumanPrincipal,
} from '../../services/permissionService';
import {
  upsertSeat,
  DomainPrincipalError,
  CHIEF_AGENT_NAMES,
  ORG_REPORTS,
} from '../../services/domainPrincipalService';

const human: HumanPrincipal = { userId: 'u1', groupId: 'g1', role: 'EDITOR', isPlatformStaff: false };

beforeEach(() => {
  vi.clearAllMocks();
  featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = false; // default OFF — each ON test opts in explicitly
});

// ── The two chief lists must agree ────────────────────────────────────────────────────
describe('chief-list consistency (ORG_REPORTS ⊆ CHIEF_AGENT_NAMES)', () => {
  it('every ORG_REPORTS key is a primary-eligible chief', () => {
    for (const chief of Object.keys(ORG_REPORTS)) {
      expect(CHIEF_AGENT_NAMES).toContain(chief);
    }
  });
});

// ── Seat⇒EDITOR resolver-union (flag-gated) ────────────────────────────────────────────────────────
describe('humanDomainRole — seat⇒VIEWER union', () => {
  it('FLAG OFF: a held seat does NOT lift the grant role — no DomainPrincipal lookup at all', async () => {
    prismaMock.userDomainPermission.findUnique.mockResolvedValue({ role: 'VIEWER' });
    const role = await humanDomainRole(human, 'RISK');
    expect(role).toBe('VIEWER');
    expect(prismaMock.domainPrincipal.findFirst).not.toHaveBeenCalled();
  });

  it('FLAG ON: holding a seat lifts NONE → VIEWER within the tenant (read, never write)', async () => {
    featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
    prismaMock.userDomainPermission.findUnique.mockResolvedValue(null); // no grant ⇒ NONE
    prismaMock.domainPrincipal.findFirst.mockResolvedValue({ id: 'seat1' });
    const role = await humanDomainRole(human, 'RISK');
    expect(role).toBe('VIEWER');
  });

  it('FLAG ON: no held seat leaves the deny-by-default NONE', async () => {
    featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
    prismaMock.userDomainPermission.findUnique.mockResolvedValue(null);
    prismaMock.domainPrincipal.findFirst.mockResolvedValue(null);
    const role = await humanDomainRole(human, 'RISK');
    expect(role).toBe('NONE');
  });

  it('FLAG ON: a tenant-less human never lifts (the seat lookup is groupId-scoped) — not even queried', async () => {
    featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
    prismaMock.userDomainPermission.findUnique.mockResolvedValue(null);
    const role = await humanDomainRole({ ...human, groupId: null }, 'RISK');
    expect(role).toBe('NONE');
    expect(prismaMock.domainPrincipal.findFirst).not.toHaveBeenCalled();
  });

  it('FLAG ON: the seat lookup normalizes the domain code to canonical UPPERCASE', async () => {
    featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
    prismaMock.userDomainPermission.findUnique.mockResolvedValue(null);
    prismaMock.domainPrincipal.findFirst.mockResolvedValue({ id: 'seat1' });
    await humanDomainRole(human, 'risk'); // lower-case in
    expect(prismaMock.domainPrincipal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ groupId: 'g1', domain: { code: 'RISK' } }) })
    );
  });
});

describe('agentDomainRole — seat⇒VIEWER union (tenant-keyed)', () => {
  it('FLAG ON: an agent holding a seat in the ACTING tenant lifts NONE → VIEWER', async () => {
    featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
    prismaMock.agentDomainPermission.findUnique.mockResolvedValue(null);
    prismaMock.domainPrincipal.findFirst.mockResolvedValue({ id: 'seat1' });
    const role = await agentDomainRole('a1', 'RISK', 'g1');
    expect(role).toBe('VIEWER');
    // The seat lookup is scoped to the ACTING tenant, never the agent's home group.
    expect(prismaMock.domainPrincipal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ groupId: 'g1' }) })
    );
  });

  it('FLAG OFF: never consults the seat table', async () => {
    prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'VIEWER' });
    const role = await agentDomainRole('a1', 'RISK', 'g1');
    expect(role).toBe('VIEWER');
    expect(prismaMock.domainPrincipal.findFirst).not.toHaveBeenCalled();
  });

  it('REFUSAL: a null acting tenant is a tenant miss — NONE, nothing queried', async () => {
    featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
    const role = await agentDomainRole('a1', 'RISK', null);
    expect(role).toBe('NONE');
    expect(prismaMock.agentDomainPermission.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.domainPrincipal.findFirst).not.toHaveBeenCalled();
  });

  it('REFUSAL: the grant lookup is keyed on (agentId, domainCode, groupId) — the acting tenant is in the key', async () => {
    prismaMock.agentDomainPermission.findUnique.mockResolvedValue(null);
    await agentDomainRole('a1', 'RISK', 'tenant-b');
    expect(prismaMock.agentDomainPermission.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { agentId_domainCode_groupId: { agentId: 'a1', domainCode: 'RISK', groupId: 'tenant-b' } },
      })
    );
  });
});

// ── Domain-owner fallback (flag-gated, fail-closed) ─────────────────────────────────────────────
describe('resolveAccountableHuman — domain-owner fallback', () => {
  const headlessNode = { headId: null, domainCode: 'RISK', groupId: 'g1' };

  it('FLAG ON: a headless node inherits its domain owner when that owner is a LIVE, ACTIVE User', async () => {
    featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
    prismaMock.node.findUnique.mockResolvedValue(headlessNode);
    prismaMock.domainPrincipal.findFirst.mockResolvedValue({ humanOwnerId: 'owner1' });
    prismaMock.user.findUnique.mockResolvedValue({ id: 'owner1', isActive: true });
    await expect(resolveAccountableHuman('n1')).resolves.toEqual({ id: 'owner1' });
  });

  it('FLAG ON: fail-closed when the inherited domain owner is INACTIVE', async () => {
    featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
    prismaMock.node.findUnique.mockResolvedValue(headlessNode);
    prismaMock.domainPrincipal.findFirst.mockResolvedValue({ humanOwnerId: 'owner1' });
    prismaMock.user.findUnique.mockResolvedValue({ id: 'owner1', isActive: false });
    await expect(resolveAccountableHuman('n1')).resolves.toBeNull();
  });

  it('FLAG ON: fail-closed when the domain has no seat row', async () => {
    featuresMock.OMNIVAULT_DOMAIN_PRINCIPALS = true;
    prismaMock.node.findUnique.mockResolvedValue(headlessNode);
    prismaMock.domainPrincipal.findFirst.mockResolvedValue(null);
    await expect(resolveAccountableHuman('n1')).resolves.toBeNull();
  });

  it('FLAG OFF: the fallback is never applied — a headless node stays fail-closed with no seat query', async () => {
    prismaMock.node.findUnique.mockResolvedValue(headlessNode);
    await expect(resolveAccountableHuman('n1')).resolves.toBeNull();
    expect(prismaMock.domainPrincipal.findFirst).not.toHaveBeenCalled();
  });
});

// ── upsertSeat — the human-seat TENANT check + tenant-scoped happy path ─────────────────
// every call names its requester — the seat write is a permission-gated granting act.
const ADMIN_G1 = { userId: 'admin1', role: 'ADMIN', groupId: 'g1' };

describe('upsertSeat — human-seat tenant fail-closed', () => {
  beforeEach(() => {
    prismaMock.group.findUnique.mockResolvedValue({ id: 'g1' });
    prismaMock.domainDefinition.findUnique.mockResolvedValue({ id: 'd1', code: 'RISK' });
  });

  it('REJECTS a foreign-tenant human owner (owner.groupId ≠ seat groupId) → not found, the same answer as a missing id, no write', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'owner1', groupId: 'g2' }); // foreign tenant
    await expect(
      upsertSeat({ requester: ADMIN_G1, groupId: 'g1', domainCode: 'RISK', humanOwnerId: 'owner1', agenticPrimaryId: 'a1' })
    ).rejects.toMatchObject({ reason: 'OWNER_NOT_HUMAN' });
    await expect(
      upsertSeat({ requester: ADMIN_G1, groupId: 'g1', domainCode: 'RISK', humanOwnerId: 'owner1', agenticPrimaryId: 'a1' })
    ).rejects.toBeInstanceOf(DomainPrincipalError);
    expect(prismaMock.domainPrincipal.upsert).not.toHaveBeenCalled();
  });

  it('REJECTS a foreign-tenant human secondary → not found, as for a missing id, no write', async () => {
    prismaMock.user.findUnique.mockImplementation(({ where }: { where: { id: string } }) => {
      if (where.id === 'owner1') return Promise.resolve({ id: 'owner1', groupId: 'g1' });
      if (where.id === 'hsecX') return Promise.resolve({ id: 'hsecX', groupId: 'g2' }); // foreign
      return Promise.resolve(null);
    });
    prismaMock.agent.findUnique.mockResolvedValue({ id: 'a1', name: 'Ava', groupId: 'g1' }); // chief, same tenant
    await expect(
      upsertSeat({ requester: ADMIN_G1, groupId: 'g1', domainCode: 'RISK', humanOwnerId: 'owner1', agenticPrimaryId: 'a1', humanSecondaryId: 'hsecX' })
    ).rejects.toMatchObject({ reason: 'HUMAN_SECONDARY_NOT_FOUND' });
    expect(prismaMock.domainPrincipal.upsert).not.toHaveBeenCalled();
  });

  it('WRITES when the human owner and chief primary share the seat tenant', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'owner1', groupId: 'g1' });
    prismaMock.agent.findUnique.mockResolvedValue({ id: 'a1', name: 'Ava', groupId: 'g1' });
    prismaMock.domainPrincipal.upsert.mockResolvedValue({ id: 'dp1' });
    const row = await upsertSeat({ requester: ADMIN_G1, groupId: 'g1', domainCode: 'RISK', humanOwnerId: 'owner1', agenticPrimaryId: 'a1' });
    expect(row).toEqual({ id: 'dp1' });
    expect(prismaMock.domainPrincipal.upsert).toHaveBeenCalledTimes(1);
  });
});

// ── upsertSeat — the write is itself permission-gated ─────────────────
describe('upsertSeat — requester authorization (refusals first)', () => {
  beforeEach(() => {
    prismaMock.group.findUnique.mockResolvedValue({ id: 'g1' });
    prismaMock.domainDefinition.findUnique.mockResolvedValue({ id: 'd1', code: 'RISK' });
  });

  it('REFUSES a non-ADMIN requester → NOT_AUTHORIZED, no reads, no write', async () => {
    await expect(
      upsertSeat({ requester: { userId: 'u1', role: 'EDITOR', groupId: 'g1' }, groupId: 'g1', domainCode: 'RISK', humanOwnerId: 'owner1', agenticPrimaryId: 'a1' })
    ).rejects.toMatchObject({ reason: 'NOT_AUTHORIZED' });
    expect(prismaMock.group.findUnique).not.toHaveBeenCalled(); // authz precedes all data access
    expect(prismaMock.domainPrincipal.upsert).not.toHaveBeenCalled();
  });

  it('REFUSES a cross-tenant ADMIN (non-staff) → NOT_AUTHORIZED, no write', async () => {
    await expect(
      upsertSeat({ requester: { userId: 'u1', role: 'ADMIN', groupId: 'g2' }, groupId: 'g1', domainCode: 'RISK', humanOwnerId: 'owner1', agenticPrimaryId: 'a1' })
    ).rejects.toMatchObject({ reason: 'NOT_AUTHORIZED' });
    expect(prismaMock.domainPrincipal.upsert).not.toHaveBeenCalled();
  });

  it('REFUSES a missing requester → NOT_AUTHORIZED', async () => {
    await expect(
      upsertSeat({ requester: undefined as any, groupId: 'g1', domainCode: 'RISK', humanOwnerId: 'owner1', agenticPrimaryId: 'a1' })
    ).rejects.toMatchObject({ reason: 'NOT_AUTHORIZED' });
  });

  it('ALLOWS a cross-tenant vendor-staff ADMIN (the operator lane)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'owner1', groupId: 'g1' });
    prismaMock.agent.findUnique.mockResolvedValue({ id: 'a1', name: 'Ava', groupId: 'g1' });
    prismaMock.domainPrincipal.upsert.mockResolvedValue({ id: 'dp1' });
    const row = await upsertSeat({
      requester: { userId: 'staff1', role: 'ADMIN', groupId: 'g9', isPlatformStaff: true },
      groupId: 'g1', domainCode: 'RISK', humanOwnerId: 'owner1', agenticPrimaryId: 'a1',
    });
    expect(row).toEqual({ id: 'dp1' });
  });
});

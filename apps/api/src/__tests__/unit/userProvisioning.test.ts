/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * userProvisioning.test.ts. A new human must land with usable, EXPLICIT Lock A rows.
 *
 * The failure guarded here is not a gate defect: `humanDomainRole` is deny-by-default and correct. It is
 * a user-creation site that never WRITES a row, so the only account that works is an
 * ADMIN (short-circuited before any row is read) and every other human resolves NONE on every domain.
 *
 * The two cases that carry the design are (c) and (d): ADMIN provisions NOTHING — rows for an admin
 * would be inert decoration reading like a control — and PDOC (the PERSONAL floor)
 * is never provisioned at any role.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Role } from '@prisma/client';
import {
  defaultDomainRoleForTenantRole,
  provisionDefaultDomainPermissions,
  DEFAULT_PROVISION_FLOOR,
} from '../../services/userProvisioningService';

const GRC = ['ASST', 'AUDT', 'CONSENT', 'CTRL', 'CUST', 'DATA', 'FINDING', 'INCD', 'INDICATOR',
             'ORG', 'PLCY', 'PROC', 'PROD', 'PRTF', 'RISK', 'RPTG', 'TRNG', 'VNDR'];

let client: any;
beforeEach(() => {
  client = {
    domainDefinition: { findMany: vi.fn().mockResolvedValue(GRC.map((code) => ({ code }))) },
    userDomainPermission: { createMany: vi.fn().mockImplementation(async ({ data }: any) => ({ count: data.length })) },
  };
});

describe('(a) the tenant role maps to a starting domain role', () => {
  it('EDITOR → EDITOR, VIEWER → VIEWER, ADMIN → null (bypassed)', () => {
    expect(defaultDomainRoleForTenantRole(Role.EDITOR)).toBe('EDITOR');
    expect(defaultDomainRoleForTenantRole(Role.VIEWER)).toBe('VIEWER');
    expect(defaultDomainRoleForTenantRole(Role.ADMIN)).toBeNull();
  });
});

describe('(b) a new client human lands with usable rows', () => {
  it('a VIEWER gets VIEWER on the whole GRC floor', async () => {
    const n = await provisionDefaultDomainPermissions(client, { userId: 'u1', groupId: 'g1', role: Role.VIEWER });
    expect(n).toBe(GRC.length);
    const rows = client.userDomainPermission.createMany.mock.calls[0][0].data;
    expect(rows.map((r: any) => r.domainCode).sort()).toEqual([...GRC].sort());
    expect(new Set(rows.map((r: any) => r.role))).toEqual(new Set(['VIEWER']));
    expect(new Set(rows.map((r: any) => r.groupId))).toEqual(new Set(['g1']));
  });

  it('an EDITOR gets EDITOR, and the granter is recorded', async () => {
    await provisionDefaultDomainPermissions(client, { userId: 'u1', groupId: 'g1', role: Role.EDITOR, grantedById: 'admin1' });
    const rows = client.userDomainPermission.createMany.mock.calls[0][0].data;
    expect(new Set(rows.map((r: any) => r.role))).toEqual(new Set(['EDITOR']));
    expect(new Set(rows.map((r: any) => r.grantedById))).toEqual(new Set(['admin1']));
  });

  it('is idempotent — skipDuplicates, so a re-run cannot double-write', async () => {
    await provisionDefaultDomainPermissions(client, { userId: 'u1', groupId: 'g1', role: Role.VIEWER });
    expect(client.userDomainPermission.createMany.mock.calls[0][0].skipDuplicates).toBe(true);
  });
});

describe('(c) ADMIN provisions NOTHING', () => {
  it('writes no rows — the gate short-circuits on ADMIN, so rows would be inert decoration', async () => {
    const n = await provisionDefaultDomainPermissions(client, { userId: 'uA', groupId: 'g1', role: Role.ADMIN });
    expect(n).toBe(0);
    expect(client.userDomainPermission.createMany).not.toHaveBeenCalled();
  });
});

describe('(d) the private floor is never provisioned', () => {
  it('only the GRC floor is queried — PERSONAL (PDOC) and any other floor are opt-in, never default', async () => {
    await provisionDefaultDomainPermissions(client, { userId: 'u1', groupId: 'g1', role: Role.VIEWER });
    const where = client.domainDefinition.findMany.mock.calls[0][0].where;
    expect(where).toEqual({ floor: DEFAULT_PROVISION_FLOOR, isActive: true });
    expect(DEFAULT_PROVISION_FLOOR).toBe('GRC');
  });
});

describe('(e) fail-quiet, never fail-open', () => {
  it('a tenant-less principal (vendor staff) provisions nothing', async () => {
    const n = await provisionDefaultDomainPermissions(client, { userId: 'staff', groupId: null, role: Role.VIEWER });
    expect(n).toBe(0);
    expect(client.userDomainPermission.createMany).not.toHaveBeenCalled();
  });

  it('an EMPTY domain catalogue provisions nothing — never read as "grant everything"', async () => {
    client.domainDefinition.findMany.mockResolvedValue([]);
    const n = await provisionDefaultDomainPermissions(client, { userId: 'u1', groupId: 'g1', role: Role.VIEWER });
    expect(n).toBe(0);
    expect(client.userDomainPermission.createMany).not.toHaveBeenCalled();
  });
});

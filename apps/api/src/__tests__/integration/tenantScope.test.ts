/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — Multi-tenant isolation (BOLA / cross-tenant IDOR regression net)
 *
 * This is the regression net for OWASP API1 (Broken Object-Level
 * Authorization) and specifically for cross-tenant IDOR:
 * `getNodeByOmnitrexId` / `getNodeById` MUST scope reads by the caller's tenant
 * (`groupId`) so one tenant can never read another tenant's node.
 *
 * Setup creates TWO independent tenants (group A + group B), each with its own ORG
 * node, and asserts every read path keeps them isolated. Node IDs are PER-TENANT
 * (the same id string can exist in both tenants) — which is the precise reason the
 * scoping matters — so the security assertion is "a cross-tenant lookup never returns
 * the OTHER tenant's node", not merely "returns null".
 *
 * Requires: DATABASE_URL set in env + seeded domains (ORG must exist).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../../lib/pgAdapter';
import { seedStatusConfigsForLayer } from '../../services/statusConfigService';
import * as nodeService from '../../services/nodeService';
import { generateTokenString } from '../../services/omnitrexIdService';
import { setTestKey, TEST_MASTER_KEY } from '../helpers/testKeys';
import { asRequest, asTenant } from '../helpers/rlsTest';
import type { Request, Response } from 'express';
import { ancestorsHandler, descendantsHandler } from '../../routes/nodes/hierarchy';
import { getLinksHandler } from '../../routes/nodes/links';
import { getAttachmentsHandler } from '../../routes/nodes/attachments';

let prisma: PrismaClient;

interface Tenant {
  groupId: string;
  userId: string;
  layerConfigId: string;
  domainCode: string;
  nodeId: string;
  omnitrexId: string;
}

const tenantA: Partial<Tenant> = {};
const tenantB: Partial<Tenant> = {};
const stamp = Date.now();

async function provisionTenant(label: string): Promise<Tenant> {
  const group = await prisma.group.create({
    data: {
      name: `Tenant ${label} (scope test)`,
      code: `TS-${label}-${stamp}`,
      omnitrexIdPrefix: generateTokenString(),
      contactEmail: `tenant-${label}-${stamp}@test.local`,
      // isActive:false — teardown cannot always hard-delete (audit rows are immutable);
      // an inactive group never surfaces in the tenant picker if it leaks past cleanup.
      isActive: false,
    },
  });

  const user = await prisma.user.create({
    data: {
      email: `scope-${label}-${stamp}@test.local`,
      passwordHash: 'test-hash',
      firstName: 'Scope',
      lastName: label,
      groupId: group.id,
      role: 'ADMIN',
    },
  });

  const domainDef = await prisma.domainDefinition.findFirst({ where: { code: 'ORG' } });
  if (!domainDef) throw new Error('ORG domain not found — run seed');

  const domainConfig = await prisma.groupDomainConfig.create({
    data: {
      groupId: group.id,
      domainId: domainDef.id,
      isEnabled: true,
      goldenSource: 'OMNITREX',
    },
  });

  const layer = await prisma.groupLayerConfig.create({
    data: {
      groupDomainConfigId: domainConfig.id,
      level: 1,
      code: `TS_${label}_L1`,
      singularLabel: `TS ${label} Layer 1`,
      pluralLabel: `TS ${label} Layer 1s`,
      headLabel: `TS ${label} Head`,
    },
  });

  await seedStatusConfigsForLayer(group.id, layer.id);

  // Node is RLS-protected: the seed writes as the tenant it seeds.
  const node = await asTenant(group.id, () => nodeService.createNode({
    name: `Tenant ${label} ORG node`,
    groupId: group.id,
    domainCode: domainDef.code,
    layerLevel: 1,
    groupLayerConfigId: layer.id,
    createdById: user.id,
  }));

  return {
    groupId: group.id,
    userId: user.id,
    layerConfigId: layer.id,
    domainCode: domainDef.code,
    nodeId: node.id,
    omnitrexId: node.omnitrexId,
  };
}

async function teardownTenant(t: Partial<Tenant>) {
  if (!t.groupId) return;
  // Best-effort: NodeAuditLog rows are immutable at the DB level, so this
  // delete chain can be blocked by design. The group is created isActive:false, so
  // anything that survives cleanup stays out of the tenant picker.
  try {
    // Both reach Node, which only the tenant's own context can see under RLS.
    await asTenant(t.groupId, async () => {
      await prisma.nodeAuditLog.deleteMany({ where: { node: { groupId: t.groupId } } });
      await prisma.node.deleteMany({ where: { groupId: t.groupId } });
    });
    await prisma.statusConfig.deleteMany({ where: { groupId: t.groupId } });
    await prisma.groupLayerConfig.deleteMany({ where: { groupDomainConfig: { groupId: t.groupId } } });
    await prisma.groupDomainConfig.deleteMany({ where: { groupId: t.groupId } });
    await prisma.user.deleteMany({ where: { groupId: t.groupId } });
    await prisma.group.deleteMany({ where: { id: t.groupId } });
  } catch {
    console.warn(`teardownTenant: best-effort cleanup blocked (immutable audit rows) — group ${t.groupId} left inactive`);
  }
}

beforeAll(async () => {
  setTestKey(TEST_MASTER_KEY);
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  Object.assign(tenantA, await provisionTenant('A'));
  Object.assign(tenantB, await provisionTenant('B'));
});

afterAll(async () => {
  await teardownTenant(tenantA);
  await teardownTenant(tenantB);
  await prisma.$disconnect();
});

describe('getNodeById — tenant isolation', () => {
  it('returns the node for its OWN tenant', async () => {
    const node = await asTenant(tenantA.groupId!, () => nodeService.getNodeById(tenantA.nodeId!, tenantA.groupId!));
    expect(node?.id).toBe(tenantA.nodeId);
  });

  it('returns null for a node owned by ANOTHER tenant (BOLA blocked)', async () => {
    const leaked = await asTenant(tenantB.groupId!, () => nodeService.getNodeById(tenantA.nodeId!, tenantB.groupId!));
    expect(leaked).toBeNull();
  });

  it('documents the contract: without a groupId the read is UNSCOPED — so routes MUST pass it', async () => {
    // The service is intentionally permissive (groupId optional); the tenant guard is
    // the caller passing groupId. If this ever returns null, a route that relied on the
    // unscoped form would silently break — this test pins the contract the route depends on.
    const unscoped = await asTenant(tenantA.groupId!, () => nodeService.getNodeById(tenantA.nodeId!));
    expect(unscoped?.id).toBe(tenantA.nodeId);
  });

  it('under RLS the database is the second lock: the unscoped read, made as ANOTHER tenant, finds nothing', async () => {
    const foreign = await asTenant(tenantB.groupId!, () => nodeService.getNodeById(tenantA.nodeId!));
    expect(foreign).toBeNull();
  });
});

describe('getNodeByOmnitrexId — cross-tenant IDOR regression', () => {
  it('returns the node for its OWN tenant', async () => {
    const node = await asTenant(tenantA.groupId!, () => nodeService.getNodeByOmnitrexId(tenantA.omnitrexId!, tenantA.groupId!));
    expect(node?.id).toBe(tenantA.nodeId);
  });

  it('never returns tenant A’s node when queried as tenant B', async () => {
    // Node IDs are per-tenant, so B may legitimately own a different node with the
    // same id string — but it must NEVER be able to resolve A's actual node.
    const leaked = await asTenant(tenantB.groupId!, () => nodeService.getNodeByOmnitrexId(tenantA.omnitrexId!, tenantB.groupId!));
    expect(leaked?.id).not.toBe(tenantA.nodeId);
  });
});

describe('listNodes — tenant isolation', () => {
  it('lists a tenant’s own node', async () => {
    const result = await asTenant(tenantA.groupId!, () => nodeService.listNodes({ groupId: tenantA.groupId! }));
    expect(result.nodes.some((n: { id: string }) => n.id === tenantA.nodeId)).toBe(true);
  });

  it('never leaks another tenant’s node into the list', async () => {
    const result = await asTenant(tenantB.groupId!, () => nodeService.listNodes({ groupId: tenantB.groupId! }));
    expect(result.nodes.some((n: { id: string }) => n.id === tenantA.nodeId)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// read-route handler cross-tenant IDOR refusal.
// The service-layer tests above prove getNodeById scopes. These prove the READ
// HANDLERS actually CALL it: test the refusal at the
// surface the attacker hits (the handler), not just the library it should use.
// The failure guarded against is ancestorsHandler/getLinksHandler/getAttachmentsHandler
// resolving by bare id with no group check, or descendants walking an unscoped root.
// A tenant-B caller addressing tenant-A's node by id must get 404, never the data.
// ─────────────────────────────────────────────────────────────────────────────
function mockReq(nodeId: string, t: Partial<Tenant>): Request {
  return {
    params: { id: nodeId },
    query: {},
    // `headers` must be present, not merely optional. These handlers also apply the domain
    // read gate, and authorizeDomain reads req.headers['x-delegation-token']
    // unconditionally — a double without it throws INSIDE the handler and surfaces as a 500 that
    // reads like a route defect rather than a harness gap. Same requirement, same reason, as
    // traverseDomainGate.test.ts. A real Express request always carries headers.
    headers: {},
    user: { userId: t.userId, groupId: t.groupId, role: 'ADMIN', email: 'scope@test.local' },
  } as unknown as Request;
}
function mockRes(): Response & { statusCode: number; body: any } {
  const r: any = { statusCode: 200, body: undefined };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  return r;
}

describe('read-route handlers — cross-tenant IDOR refusal', () => {
  const handlers: Array<[string, (req: Request, res: Response) => Promise<unknown>, string]> = [
    ['ancestorsHandler', ancestorsHandler, 'ancestors'],
    ['descendantsHandler', descendantsHandler, 'descendantIds'],
    ['getLinksHandler', getLinksHandler, 'links'],
    ['getAttachmentsHandler', getAttachmentsHandler, 'attachments'],
  ];

  for (const [name, handler, okKey] of handlers) {
    it(`${name} 404s a foreign tenant addressing another tenant's node by id`, async () => {
      const res = mockRes();
      const req = mockReq(tenantA.nodeId!, tenantB);
      await asRequest(req, () => handler(req, res));
      expect(res.statusCode).toBe(404);
      expect(res.body).not.toHaveProperty(okKey);
    });

    it(`${name} still serves the OWNING tenant`, async () => {
      const res = mockRes();
      const req = mockReq(tenantA.nodeId!, tenantA);
      await asRequest(req, () => handler(req, res));
      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty(okKey);
    });
  }
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The accountable-human check at the GENERIC node-WRITE REST routes. Complements permissionRouteAccountableHuman.test.ts (which
 * pins the authorizeDomain seam directly) by driving two migrated handlers end-to-end: updateNodeHandler
 * (single write) and bulkUpdateHandler (bulk write). Verifies the migration off the legacy single-lock
 * onto the two-lock choke point actually reaches the accountable-human check:
 *   - flag ON + agent header + ownerless target → 403 { reason: 'NO_ACCOUNTABLE_HUMAN' }, no write performed;
 *   - flag ON + agent header + live accountable head → the write proceeds;
 *   - flag ON + human-direct (no header) on the SAME ownerless node → unaffected (the check gates on agent != null).
 *
 * All collaborators mocked (no DB, no pool). Flag forced ON (hoisted) so authorizeDomain takes the two-lock
 * branch. Flag-OFF equivalence is covered by the broad unit suite + a live spot-check.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

// Force the two-lock path ON before any import captures FEATURES from env.
vi.hoisted(() => {
  process.env.OMNIVAULT_TWO_LOCK = 'true';
});

const { prismaMock, sharedNodeMock, nodeServiceMock } = vi.hoisted(() => ({
  // lib/prisma singleton — the permission choke point (can() and its accountable-human check) resolves against this.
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
    // The bulk route asks whether the status is a status of the target's layer, and whether it is a closure act.
    statusConfig: { count: vi.fn(), findUnique: vi.fn(async () => ({ requiresClosureAct: false })) },
  },
  // shared.ts's own `new PrismaClient(...)` — used by the bulk handler for node.findMany/updateMany,
  // and by authorizeDomain for the tenancy pre-fetch (node.findUnique → groupId).
  sharedNodeMock: { findMany: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn() },
  nodeServiceMock: { getNodeById: vi.fn(), updateNode: vi.fn(), updateNodeExtension: vi.fn() },
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../lib/pgAdapter', () => ({ pgAdapter: () => ({}) }));
// Stub the PrismaClient constructor (keep every real enum via importActual) so the inert clients built at
// module load in shared.ts / nodeService don't validate a driver adapter. Instances expose the shared node
// mock so the bulk handler's shared-prisma calls are observable.
vi.mock('@prisma/client', async (orig) => {
  const actual = await (orig() as Promise<any>);
  // $extends: the runtime client factory (lib/prismaFactory.ts) extends every client it builds.
  return { ...actual, PrismaClient: class { node = sharedNodeMock; statusConfig = prismaMock.statusConfig; groupLayerConfig = { findUnique: async () => null }; $extends() { return this; } } };
});
// The by-id read walls (private floor, org unit) are proven in nodeAnchorWalls/nodeWriteWalls; here the node is visible.
vi.mock('../../routes/nodes/readGate', () => ({ denyHiddenNode: async () => false, nodeHiddenFromReader: async () => false, denyHiddenTargets: async () => false, nodeReadScope: async () => ({ excluded: new Set(), allowed: undefined }), nodeVisible: () => true }));
vi.mock('../../services/nodeService', () => ({ default: nodeServiceMock }));
// The four-eyes rule (makerChecker.test.ts) depends on the installed extensions and the tenant's size; this file tests other
// walls at the same route, so it states the solo-tenant case instead of inheriting one from apps/api/.env.
vi.mock('../../services/makerChecker', async (orig) => ({ ...(await orig<object>()), makerCheckerRequired: async () => false }));
vi.mock('../../services/auditService', () => ({
  extractAuditContext: vi.fn(() => ({})),
  createNodeAuditLog: vi.fn(async () => {}),
  auditAccessDenied: vi.fn(async () => {}),
}));

import { updateNodeHandler } from '../../routes/nodes/crud';
import { bulkUpdateHandler } from '../../routes/nodes/bulk';
import { updateExtensionHandler } from '../../routes/nodes/extensions';

/** Minimal Express res double capturing status + json. */
function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}

/** EDITOR request; agent-acting when `agent` is true (x-acting-agent-id header). Unscoped org (the accountable-human check is the focus). */
function req(opts: { agent: boolean; params?: any; body?: any }) {
  return {
    user: { userId: 'u1', groupId: 'g1', role: 'EDITOR', isPlatformStaff: false, orgUnitScopeNodeId: null },
    headers: opts.agent ? { 'x-acting-agent-id': 'a1' } : {},
    params: opts.params ?? {},
    body: opts.body ?? {},
  } as any;
}

/** Wire agent resolution + both locks to EDITOR + an active grant so the write reaches the accountable-human gate. */
function wireLiveTwoLock() {
  // authorizeDomain pre-fetches the target node's groupId so can() self-enforces tenancy.
  // Same-tenant ('g1') keeps this test focused on accountability rather than the TENANT deny branch.
  sharedNodeMock.findUnique.mockResolvedValue({ groupId: 'g1' });
  prismaMock.agent.findUnique.mockResolvedValue({ id: 'a1', groupId: 'g1', enabled: true, maxClearanceTier: null, floors: ['GRC'] });
  prismaMock.userAgentGrant.findUnique.mockResolvedValue({ revokedAt: null, approvalRequired: false, approvedAt: null });
  prismaMock.userDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
  prismaMock.agentDomainPermission.findUnique.mockResolvedValue({ role: 'EDITOR' });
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

describe('updateNodeHandler — the accountable-human check at the generic single-node write route', () => {
  it('REFUSES an AGENT write to an OWNERLESS node with 403 NO_ACCOUNTABLE_HUMAN, and does NOT update', async () => {
    nodeServiceMock.getNodeById.mockResolvedValue({ id: 'node-1', domainCode: 'RISK' });
    prismaMock.node.findUnique.mockResolvedValue({ headId: null }); // no accountable human

    const res = mockRes();
    await updateNodeHandler(req({ agent: true, params: { id: 'node-1' }, body: { name: 'x' } }), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ reason: 'NO_ACCOUNTABLE_HUMAN' }));
    expect(nodeServiceMock.updateNode).not.toHaveBeenCalled();
  });

  it('ALLOWS an AGENT write when the node has a live accountable human, and carries the acting agent', async () => {
    nodeServiceMock.getNodeById.mockResolvedValue({ id: 'node-1', domainCode: 'RISK' });
    prismaMock.node.findUnique.mockResolvedValue({ headId: 'h1' });
    prismaMock.user.findUnique.mockResolvedValue({ id: 'h1', isActive: true });
    nodeServiceMock.updateNode.mockResolvedValue({ id: 'node-1' });

    const reqObj = req({ agent: true, params: { id: 'node-1' }, body: { name: 'x' } });
    const res = mockRes();
    await updateNodeHandler(reqObj, res);

    expect(res.status).not.toHaveBeenCalledWith(403);
    expect(nodeServiceMock.updateNode).toHaveBeenCalledOnce();
    // Dual-principal provenance threaded onto the update input.
    const updateInput = nodeServiceMock.updateNode.mock.calls[0][1];
    expect(updateInput.agentId).toBe('a1');
    expect(updateInput.onBehalfOfUserId).toBe('u1');
  });

  it('does NOT apply the accountable-human check to a HUMAN-DIRECT write (no agent header) on the SAME ownerless node', async () => {
    nodeServiceMock.getNodeById.mockResolvedValue({ id: 'node-1', domainCode: 'RISK' });
    nodeServiceMock.updateNode.mockResolvedValue({ id: 'node-1' });

    const res = mockRes();
    await updateNodeHandler(req({ agent: false, params: { id: 'node-1' }, body: { name: 'x' } }), res);

    expect(res.status).not.toHaveBeenCalledWith(403);
    expect(nodeServiceMock.updateNode).toHaveBeenCalledOnce();
    expect(prismaMock.node.findUnique).not.toHaveBeenCalled(); // accountability never consulted for human-direct
  });
});

describe('bulkUpdateHandler — the accountable-human check at the generic bulk-write route (header-gated per-node fan-out)', () => {
  it('REFUSES an AGENT bulk write when ANY target node is ownerless (403 NO_ACCOUNTABLE_HUMAN, no updateMany)', async () => {
    sharedNodeMock.findMany.mockResolvedValue([{ id: 'node-1', domainCode: 'RISK' }]);
    prismaMock.node.findUnique.mockResolvedValue({ headId: null }); // the (only) node has no accountable human

    const res = mockRes();
    await bulkUpdateHandler(req({ agent: true, body: { nodeIds: ['node-1'], updates: { statusValue: 'LIVE' } } }), res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ reason: 'NO_ACCOUNTABLE_HUMAN' }));
    expect(sharedNodeMock.updateMany).not.toHaveBeenCalled();
  });

  it('does NOT apply the accountable-human check to a HUMAN-DIRECT bulk write on ownerless nodes (per-domain path, check inert)', async () => {
    sharedNodeMock.findMany.mockResolvedValue([{ id: 'node-1', domainCode: 'RISK', groupLayerConfigId: 'layer-1' }]);
    sharedNodeMock.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.statusConfig.count.mockResolvedValue(1); // LIVE is a status of the layer

    const res = mockRes();
    await bulkUpdateHandler(req({ agent: false, body: { nodeIds: ['node-1'], updates: { statusValue: 'LIVE' } } }), res);

    expect(res.status).not.toHaveBeenCalledWith(403);
    expect(sharedNodeMock.updateMany).toHaveBeenCalledOnce();
    expect(prismaMock.node.findUnique).not.toHaveBeenCalled(); // accountability never consulted for human-direct
  });
});

describe('updateExtensionHandler — requires auth and reaches the two-lock and the accountable-human check', () => {
  it('401 when unauthenticated — the handler refuses before any write', async () => {
    const res = mockRes();
    // No req.user at all: an ungated handler would write the extension anyway.
    await updateExtensionHandler({ headers: {}, params: { id: 'node-1' }, body: { extensionType: 'RISK', data: { x: 1 } } } as any, res);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(nodeServiceMock.updateNodeExtension).not.toHaveBeenCalled();
  });

  it('REFUSES an AGENT extension write to an OWNERLESS node (403 NO_ACCOUNTABLE_HUMAN), no write', async () => {
    nodeServiceMock.getNodeById.mockResolvedValue({ id: 'node-1', domainCode: 'RISK' });
    prismaMock.node.findUnique.mockResolvedValue({ headId: null }); // no accountable human
    const res = mockRes();
    await updateExtensionHandler(req({ agent: true, params: { id: 'node-1' }, body: { extensionType: 'RISK', data: { x: 1 } } }), res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ reason: 'NO_ACCOUNTABLE_HUMAN' }));
    expect(nodeServiceMock.updateNodeExtension).not.toHaveBeenCalled();
  });
});

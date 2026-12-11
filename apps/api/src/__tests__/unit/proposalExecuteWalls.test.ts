/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Approving and executing a proposal hold the walls of the direct write routes.
 *  - update_node writes only the fields PATCH may write; any other key refuses the change.
 *  - Every node a proposal touches or names is a node of this tenant (else 404) and passes the read walls and
 *    the org-unit write scope (refuseNodeWrite, without maker-checker); every person it names is a tenant user.
 *  - An approval needs write on every target domain: it is the human decision the execution carries out.
 *  - bulk_update_nodes writes and audits this tenant's nodes only.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const m = vi.hoisted(() => ({
  prisma: {
    proposal: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    node: { findMany: vi.fn(), updateMany: vi.fn() },
    nodeLink: { findUnique: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
  },
  authorize: vi.fn(),
  refuseNodeWrite: vi.fn(),
  refuseForeignUsers: vi.fn(),
  nodeService: { updateNode: vi.fn(), createNode: vi.fn() },
  audit: vi.fn(),
}));

vi.mock('../../lib/prisma', () => ({ prisma: m.prisma }));
vi.mock('../../routes/nodes/shared', () => ({ authorizeDomain: m.authorize, resolveReadableDomainCodes: vi.fn(async () => undefined) }));
vi.mock('../../services/node/privateFloor', () => ({ privateFloorExclusion: vi.fn(async () => []), floorRequesterFrom: () => ({}) }));
vi.mock('../../routes/nodes/writeGate', () => ({ refuseNodeWrite: m.refuseNodeWrite, refuseForeignUsers: m.refuseForeignUsers }));
vi.mock('../../services/nodeService', () => ({ default: m.nodeService }));
// The layer vocabulary: every status is a status of the layer, except the one a test names as unknown.
vi.mock('../../services/statusConfigService', () => ({ validateStatusValue: vi.fn(async (_g: string, _scope: string, value: string) => value !== 'NOT_IN_VOCABULARY') }));
vi.mock('../../services/auditService', () => ({ createNodeAuditLog: m.audit, createSystemAuditLog: vi.fn(), authorityAuditCtx: vi.fn(() => ({})) }));

import proposalsRouter from '../../routes/proposals';

const handler = (method: string, path: string) =>
  (proposalsRouter as any).stack.find((l: any) => l.route?.path === path && l.route.methods[method]).route.stack.at(-1).handle;
const executeHandler = handler('post', '/:id/execute');
const reviewHandler = handler('patch', '/:id/review');

const res = () => {
  const r: any = { code: 200, body: null };
  r.status = (c: number) => { r.code = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  return r;
};
const EDITOR = { userId: 'editor', groupId: 'g1', role: 'EDITOR' };
const req = (body: Record<string, unknown> = {}) => ({ user: EDITOR, params: { id: 'p1' }, body, headers: { authorization: 'Bearer jwt' } } as any);
const NODES: Record<string, string> = { 'risk-1': 'RISK', 'risk-2': 'RISK' };
const proposal = (status: string, changes: any[]) => ({ id: 'p1', groupId: 'g1', status, createdById: 'someone', changes });

beforeEach(() => {
  vi.clearAllMocks();
  m.authorize.mockResolvedValue({ allow: true });
  m.refuseNodeWrite.mockResolvedValue(false);
  m.refuseForeignUsers.mockResolvedValue(false);
  m.prisma.node.findMany.mockImplementation(async ({ where }: any) =>
    (where.id.in as string[]).filter((id) => NODES[id]).map((id) => ({ id, domainCode: NODES[id], orgUnitNodeId: null, groupLayerConfigId: 'layer-1' })));
  m.prisma.node.updateMany.mockResolvedValue({ count: 1 });
  m.nodeService.updateNode.mockResolvedValue({ id: 'risk-1' });
});

describe('POST /api/proposals/:id/execute', () => {
  it('update_node may not set a field outside the PATCH registry', async () => {
    m.prisma.proposal.findFirst.mockResolvedValue(proposal('APPROVED', [{ action: 'update_node', order: 1, params: { nodeId: 'risk-1', groupId: 'other', name: 'x' } }]));
    const r = res();
    await executeHandler(req(), r);
    expect(m.nodeService.updateNode).not.toHaveBeenCalled();
    expect(JSON.stringify(r.body)).toMatch(/may not set: groupId/);
  });

  it('update_node passes the registry fields through, clientStatus as statusValue', async () => {
    m.prisma.proposal.findFirst.mockResolvedValue(proposal('APPROVED', [{ action: 'update_node', order: 1, params: { nodeId: 'risk-1', name: 'x', clientStatus: 'OPEN' } }]));
    await executeHandler(req(), res());
    expect(m.nodeService.updateNode).toHaveBeenCalledWith('risk-1', expect.objectContaining({ name: 'x', statusValue: 'OPEN' }));
  });

  it('a node outside the tenant is a 404 and nothing runs', async () => {
    m.prisma.proposal.findFirst.mockResolvedValue(proposal('APPROVED', [{ action: 'bulk_update_nodes', order: 1, params: { nodeIds: ['risk-1', 'foreign'], headId: 'u' } }]));
    const r = res();
    await executeHandler(req(), r);
    expect(r.code).toBe(404);
    expect(m.prisma.node.updateMany).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty status beside another field', { headId: 'u', statusValue: '' }, /statusValue cannot be cleared/],
    ['a null status under the legacy name', { headId: 'u', clientStatus: null }, /clientStatus cannot be cleared/],
    ['two different statuses', { statusValue: 'OPEN', clientStatus: 'ACCEPTED' }, /statusValue and clientStatus differ/],
    ['a status that is a list', { statusValue: ['OPEN'] }, /statusValue must be a string/],
    ['a status no target layer knows', { statusValue: 'NOT_IN_VOCABULARY' }, /not a status of every target's layer/],
  ])('bulk_update_nodes refuses %s and writes nothing', async (_name, params, why) => {
    m.prisma.proposal.findFirst.mockResolvedValue(proposal('APPROVED', [{ action: 'bulk_update_nodes', order: 1, params: { nodeIds: ['risk-1'], ...params } }]));
    const r = res();
    await executeHandler(req(), r);
    expect(JSON.stringify(r.body)).toMatch(why);
    expect(m.prisma.node.updateMany).not.toHaveBeenCalled();
  });

  it('bulk_update_nodes stores a status of the layer, read once', async () => {
    m.prisma.proposal.findFirst.mockResolvedValue(proposal('APPROVED', [{ action: 'bulk_update_nodes', order: 1, params: { nodeIds: ['risk-1'], clientStatus: 'OPEN' } }]));
    await executeHandler(req(), res());
    expect(m.prisma.node.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ statusValue: 'OPEN' }) }));
  });

  it('the walls of the write routes run on every named node, without maker-checker', async () => {
    m.prisma.proposal.findFirst.mockResolvedValue(proposal('APPROVED', [{ action: 'create_link', order: 1, params: { sourceNodeId: 'risk-1', targetNodeId: 'risk-2' } }]));
    m.refuseNodeWrite.mockImplementation(async (_q: any, r: any) => { r.status(404).json({ error: 'Node not found' }); return true; });
    const r = res();
    await executeHandler(req(), r);
    expect(r.code).toBe(404);
    const [, , , nodes, opts] = m.refuseNodeWrite.mock.calls[0];
    expect(nodes.map((n: any) => n.id).sort()).toEqual(['risk-1', 'risk-2']);
    expect(opts).toEqual({ makerChecker: false });
  });

  it('the people a change names are checked against the tenant', async () => {
    m.prisma.proposal.findFirst.mockResolvedValue(proposal('APPROVED', [{ action: 'update_node', order: 1, params: { nodeId: 'risk-1', headId: 'u9' } }]));
    m.refuseForeignUsers.mockImplementation(async (r: any) => { r.status(400).json({ error: 'Unknown user' }); return true; });
    const r = res();
    await executeHandler(req(), r);
    expect(r.code).toBe(400);
    expect(m.nodeService.updateNode).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/proposals/:id/review (APPROVED)', () => {
  it('refuses an approver without write on a target domain', async () => {
    m.prisma.proposal.findFirst.mockResolvedValue(proposal('PENDING', [{ action: 'update_node', order: 1, params: { nodeId: 'risk-1', name: 'x' } }]));
    m.authorize.mockResolvedValue({ allow: false });
    const r = res();
    await reviewHandler(req({ status: 'APPROVED' }), r);
    expect(r.code).toBe(403);
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('runs the node walls for the approver', async () => {
    m.prisma.proposal.findFirst.mockResolvedValue(proposal('PENDING', [{ action: 'update_node', order: 1, params: { nodeId: 'risk-1', name: 'x' } }]));
    m.refuseNodeWrite.mockImplementation(async (_q: any, r: any) => { r.status(403).json({ error: 'Access denied' }); return true; });
    const r = res();
    await reviewHandler(req({ status: 'APPROVED' }), r);
    expect(r.code).toBe(403);
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });
});

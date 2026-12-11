/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The proposal READ gate. A proposal carries the field values it proposes, so a caller reads it only
 * when every change targets a domain they may read and no node on the private floor. The list drops
 * the rest; the detail and the review answer 404 for them. An unrestricted ADMIN sees everything.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock, readableMock, exclusionMock } = vi.hoisted(() => ({
  prismaMock: {
    proposal: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    node: { findMany: vi.fn() },
    nodeLink: { findUnique: vi.fn(), findMany: vi.fn() },
  },
  readableMock: vi.fn(),
  exclusionMock: vi.fn(),
}));

vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('../../routes/nodes/shared', () => ({
  authorizeDomain: vi.fn(),
  resolveReadableDomainCodes: readableMock,
}));
vi.mock('../../services/node/privateFloor', () => ({
  privateFloorExclusion: exclusionMock,
  floorRequesterFrom: (req: any) => ({ userId: req?.user?.userId, role: req?.user?.role }),
}));

import proposalsRouter from '../../routes/proposals';

const handler = (method: string, path: string) =>
  (proposalsRouter as any).stack.find((l: any) => l.route?.path === path && l.route.methods[method]).route.stack.at(-1).handle;
const listHandler = handler('get', '/');
const detailHandler = handler('get', '/:id');
const reviewHandler = handler('patch', '/:id/review');
const executeHandler = handler('post', '/:id/execute');
const createHandler = handler('post', '/');

const res = () => {
  const r: any = { code: 200, body: null };
  r.status = (c: number) => { r.code = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  return r;
};

const VIEWER = { userId: 'viewer', groupId: 'g1', role: 'VIEWER' };
const EDITOR = { userId: 'editor', groupId: 'g1', role: 'EDITOR' };
const ADMIN = { userId: 'admin', groupId: 'g1', role: 'ADMIN' };
const HUMAN = { authorization: 'Bearer jwt' };

// Node id -> domain, as resolveChangeDomains looks them up.
const NODE_DOMAINS: Record<string, string> = { 'risk-1': 'RISK', 'pdoc-1': 'PDOC', 'personal-1': 'ORG', 'org-1': 'ORG' };

const P_RISK = { id: 'p-risk', groupId: 'g1', status: 'PENDING', createdById: 'someone', changes: [{ action: 'update_node', order: 1, params: { nodeId: 'risk-1', name: 'x' } }] };
const P_PDOC = { id: 'p-pdoc', groupId: 'g1', status: 'PENDING', createdById: 'someone', changes: [{ action: 'create_node', order: 1, params: { domainCode: 'pdoc', layerCode: 'L1', name: 'secret' } }] };
const P_FLOOR = { id: 'p-floor', groupId: 'g1', status: 'PENDING', createdById: 'someone', changes: [{ action: 'create_node', order: 1, params: { domainCode: 'ORG', layerCode: 'L1', name: 'n', parentId: 'personal-1' } }] };
const P_MIXED = { id: 'p-mixed', groupId: 'g1', status: 'PENDING', createdById: 'someone', changes: [
  { action: 'update_node', order: 1, params: { nodeId: 'risk-1' } },
  { action: 'create_link', order: 2, params: { sourceNodeId: 'risk-1', targetNodeId: 'pdoc-1' } },
] };
const P_UNRESOLVED = { id: 'p-unresolved', groupId: 'g1', status: 'PENDING', createdById: 'someone', changes: [{ action: 'update_node', order: 1, params: { nodeId: 'gone' } }] };
const ALL = [P_RISK, P_PDOC, P_FLOOR, P_MIXED, P_UNRESOLVED];

beforeEach(() => {
  vi.clearAllMocks();
  readableMock.mockResolvedValue(['RISK', 'ORG']);
  exclusionMock.mockResolvedValue(['personal-1']);
  prismaMock.proposal.findMany.mockResolvedValue(ALL);
  prismaMock.node.findMany.mockImplementation(async ({ where }: any) =>
    (where.id.in as string[]).filter((id) => NODE_DOMAINS[id]).map((id) => ({ id, domainCode: NODE_DOMAINS[id] })));
  prismaMock.nodeLink.findMany.mockImplementation(async ({ where }: any) =>
    (where.id.in as string[]).filter((id) => id === 'link-floor').map((id) => ({ id, sourceNodeId: 'risk-1', targetNodeId: 'personal-1' })));
});

describe('GET /api/proposals', () => {
  it('lists only the proposals whose every change is readable and off the private floor', async () => {
    const r = res();
    await listHandler({ user: VIEWER, query: {}, headers: HUMAN } as any, r);
    expect(r.code).toBe(200);
    expect(r.body.data.map((p: any) => p.id)).toEqual(['p-risk']);
  });

  it('a caller who may read no domain sees no proposal', async () => {
    readableMock.mockResolvedValue([]);
    const r = res();
    await listHandler({ user: VIEWER, query: {}, headers: HUMAN } as any, r);
    expect(r.body.data).toEqual([]);
  });

  it('an unrestricted ADMIN sees every proposal, with no per-change lookup', async () => {
    readableMock.mockResolvedValue(undefined);
    exclusionMock.mockResolvedValue([]);
    const r = res();
    await listHandler({ user: ADMIN, query: {}, headers: HUMAN } as any, r);
    expect(r.body.data.map((p: any) => p.id)).toEqual(ALL.map((p) => p.id));
    expect(prismaMock.node.findMany).not.toHaveBeenCalled();
  });
});

describe('GET /api/proposals/:id', () => {
  it.each([['p-pdoc', P_PDOC], ['p-floor', P_FLOOR], ['p-mixed', P_MIXED], ['p-unresolved', P_UNRESOLVED]])(
    'answers 404 for %s, which the caller may not read', async (_id, p) => {
      prismaMock.proposal.findFirst.mockResolvedValue(p);
      const r = res();
      await detailHandler({ user: VIEWER, params: { id: p.id }, headers: HUMAN } as any, r);
      expect(r.code).toBe(404);
      expect(JSON.stringify(r.body)).not.toContain('secret');
    });

  it('returns a readable proposal', async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(P_RISK);
    const r = res();
    await detailHandler({ user: VIEWER, params: { id: 'p-risk' }, headers: HUMAN } as any, r);
    expect(r.code).toBe(200);
    expect(r.body.data.id).toBe('p-risk');
  });

  it('a proposal with no changes: hidden from a domain-restricted caller, readable when unrestricted on domains', async () => {
    const empty = { ...P_RISK, id: 'p-empty', changes: [] };
    prismaMock.proposal.findFirst.mockResolvedValue(empty);
    const denied = res();
    await detailHandler({ user: VIEWER, params: { id: 'p-empty' }, headers: HUMAN } as any, denied);
    expect(denied.code).toBe(404);
    // An ADMIN on a business install: no domain restriction, but a floor exclusion applies.
    readableMock.mockResolvedValue(undefined);
    const allowed = res();
    await detailHandler({ user: ADMIN, params: { id: 'p-empty' }, headers: HUMAN } as any, allowed);
    expect(allowed.code).toBe(200);
  });

  it('an unrestricted ADMIN reads a proposal on any domain', async () => {
    readableMock.mockResolvedValue(undefined);
    exclusionMock.mockResolvedValue([]);
    prismaMock.proposal.findFirst.mockResolvedValue(P_PDOC);
    const r = res();
    await detailHandler({ user: ADMIN, params: { id: 'p-pdoc' }, headers: HUMAN } as any, r);
    expect(r.code).toBe(200);
  });
});

describe('PATCH /api/proposals/:id/review', () => {
  it('answers 404 to a reviewer who may not read the proposal, before any decision', async () => {
    prismaMock.proposal.findFirst.mockResolvedValue(P_PDOC);
    const r = res();
    await reviewHandler({ user: EDITOR, params: { id: 'p-pdoc' }, body: { status: 'APPROVED' }, headers: HUMAN } as any, r);
    expect(r.code).toBe(404);
  });

  it('lets a reviewer who may read it past the gate (on to the maker-checker rule)', async () => {
    prismaMock.proposal.findFirst.mockResolvedValue({ ...P_RISK, createdById: 'editor' });
    const r = res();
    await reviewHandler({ user: EDITOR, params: { id: 'p-risk' }, body: { status: 'APPROVED' }, headers: HUMAN } as any, r);
    expect(r.code).toBe(403);
    expect(JSON.stringify(r.body)).toMatch(/Maker-checker/);
  });
});

describe('the read gate batches its lookups and pages past hidden proposals', () => {
  it('resolves a whole page with one node query and one link query', async () => {
    const withLink = { ...P_RISK, id: 'p-link', changes: [{ action: 'remove_link', order: 1, params: { linkId: 'link-floor' } }] };
    prismaMock.proposal.findMany.mockResolvedValue([...ALL, withLink]);
    const r = res();
    await listHandler({ user: VIEWER, query: {}, headers: HUMAN } as any, r);
    expect(r.body.data.map((p: any) => p.id)).toEqual(['p-risk']); // p-link reaches personal-1 through the link
    expect(prismaMock.node.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.nodeLink.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.nodeLink.findUnique).not.toHaveBeenCalled();
  });

  it('reads further pages until 50 readable proposals are found, and only asks for ids it has not seen', async () => {
    const hidden: any[] = Array.from({ length: 50 }, (_, i) => ({ ...P_PDOC, id: `h${i}` }));
    const shown: any[] = Array.from({ length: 50 }, (_, i) => ({ ...P_RISK, id: `v${i}` }));
    prismaMock.proposal.findMany
      .mockResolvedValueOnce(hidden)
      .mockResolvedValueOnce(shown.slice(0, 30).concat(hidden.slice(0, 20)))
      .mockResolvedValueOnce(shown.slice(30))
      .mockResolvedValue([]);
    const r = res();
    await listHandler({ user: VIEWER, query: {}, headers: HUMAN } as any, r);
    expect(r.body.data).toHaveLength(50);
    expect(r.body.data.every((p: any) => p.id.startsWith('v'))).toBe(true);
    expect(prismaMock.proposal.findMany.mock.calls.map((c: any[]) => c[0].skip)).toEqual([0, 50, 100]);
    // risk-1 was resolved on page 2; page 3 needs no node query at all.
    expect(prismaMock.node.findMany).toHaveBeenCalledTimes(1);
  });

  it('stops after 10 pages even when nothing is readable', async () => {
    prismaMock.proposal.findMany.mockResolvedValue(Array.from({ length: 50 }, (_, i) => ({ ...P_PDOC, id: `h${i}` })));
    const r = res();
    await listHandler({ user: VIEWER, query: {}, headers: HUMAN } as any, r);
    expect(r.body.data).toEqual([]);
    expect(prismaMock.proposal.findMany).toHaveBeenCalledTimes(10);
  });

  it('an update_node that moves a node under a Personal organisation unit is hidden', async () => {
    prismaMock.proposal.findFirst.mockResolvedValue({ ...P_RISK, changes: [{ action: 'update_node', order: 1, params: { nodeId: 'risk-1', orgUnitNodeId: 'personal-1' } }] });
    const r = res();
    await detailHandler({ user: VIEWER, params: { id: 'p-risk' }, headers: HUMAN } as any, r);
    expect(r.code).toBe(404);
  });
});

describe('POST /api/proposals caps the changes', () => {
  it('refuses more than 500 changes with 400 and stores nothing', async () => {
    const changes = Array.from({ length: 501 }, (_, i) => ({ action: 'update_node', order: i, params: { nodeId: 'risk-1' } }));
    const r = res();
    await createHandler({ user: EDITOR, body: { title: 't', changes }, headers: HUMAN } as any, r);
    expect(r.code).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/at most 500 changes/);
    expect(prismaMock.proposal.create).not.toHaveBeenCalled();
  });

  it('accepts exactly 500', async () => {
    prismaMock.proposal.create.mockResolvedValue({ id: 'new' });
    const changes = Array.from({ length: 500 }, (_, i) => ({ action: 'update_node', order: i, params: { nodeId: 'risk-1' } }));
    const r = res();
    await createHandler({ user: EDITOR, body: { title: 't', changes }, headers: HUMAN } as any, r);
    expect(r.code).toBe(201);
  });
});

describe('POST /api/proposals/:id/execute', () => {
  it('answers 404 for a proposal the executor may not read, before its status is disclosed', async () => {
    prismaMock.proposal.findFirst.mockResolvedValue({ ...P_PDOC, status: 'PENDING' });
    const r = res();
    await executeHandler({ user: EDITOR, params: { id: 'p-pdoc' }, headers: HUMAN } as any, r);
    expect(r.code).toBe(404);
  });

  it('a readable proposal goes on to the status check', async () => {
    prismaMock.proposal.findFirst.mockResolvedValue({ ...P_RISK, status: 'PENDING' });
    const r = res();
    await executeHandler({ user: EDITOR, params: { id: 'p-risk' }, headers: HUMAN } as any, r);
    expect(r.code).toBe(400);
    expect(JSON.stringify(r.body)).toMatch(/must be APPROVED/);
  });
});

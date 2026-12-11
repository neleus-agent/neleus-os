/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * A status close is the authorizing human's own decision. The generic delegation mint names its responsible human
 * in the request body, so a member holding a re-shareable agent grant could mint a token whose reason reads
 * `status-close:<id>:<status>` for ANOTHER human, and close a node (a RISK accepted, say) recorded as that human's
 * decision. Two walls, each tested on its own:
 *  - the generic mint refuses the `status-close:` reason (only close-authorization mints it);
 *  - at execute, and in the closure guard, a token counts only when its minter IS its authorizing human
 *    (close-authorization stamps createdById === userId), so a row forged before the first wall still fails.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => {
  const NODES: Record<string, { id: string; domainCode: string; orgUnitNodeId: string | null; name: string; groupId: string; statusValue: string; omnitrexId: string }> = {
    'risk-1': { id: 'risk-1', domainCode: 'RISK', orgUnitNodeId: null, name: 'Risk', groupId: 'g1', statusValue: 'OPEN', omnitrexId: 'T-1' },
  };
  const db = {
    node: {
      findFirst: vi.fn(async ({ where }: any) => (NODES[where.id] ? { ...NODES[where.id] } : null)),
      findMany: vi.fn(async ({ where }: any) => (where.id.in as string[]).filter((id) => NODES[id]).map((id) => ({ ...NODES[id] }))),
    },
    agentDelegation: { findUnique: vi.fn(), updateMany: vi.fn(async () => ({ count: 1 })) },
  };
  return {
    db,
    exclusionMock: vi.fn(async () => []),
    client: () => new Proxy(db as Record<string, unknown>, {
      get: (t, p) => {
        if (p in t) return t[p as string];
        if (p === 'then') return undefined;
        if (p === '$extends') return function (this: unknown) { return this; };
        throw new Error(`no DB in this test (${String(p)})`);
      },
    }),
  };
});

vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: h.client }));
vi.mock('../../lib/prisma', () => ({ prisma: h.client() }));
vi.mock('../../services/node/privateFloor', () => ({
  privateFloorExclusion: h.exclusionMock,
  floorRequesterFrom: (req: any) => ({ userId: req?.user?.userId, role: req?.user?.role }),
}));
vi.mock('../../routes/nodes/shared', () => ({
  prisma: h.client(),
  getAuthUser: (req: any) => ({ userId: req.user.userId, groupId: req.user.groupId, role: req.user.role, email: '' }),
  getAuthInfo: (req: any) => ({ groupId: req.user.groupId, userId: req.user.userId, orgUnitScopeNodeId: null }),
  resolveOrgUnitScope: vi.fn(async () => undefined),
  resolveReadableDomainCodes: vi.fn(async () => undefined),
  denyUnreadableDomain: vi.fn(async () => false),
  authorizeDomain: vi.fn(async () => ({ allow: false })),
  checkDomainPermission: vi.fn(async () => false),
  isNodeInOrgScope: vi.fn(async () => true),
  principalRefusal: vi.fn(async () => null),
}));

import { mintDelegation } from '../../services/delegationService';
import { executeCloseHandler } from '../../routes/nodes/statusClose';
import { consumeStatusCloseToken } from '../../services/node/closureGuard';

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  res.setHeader = vi.fn();
  return res;
}
const MEMBER = { userId: 'member', groupId: 'g1', role: 'MEMBER' };
const row = (over: Record<string, unknown>) => ({
  id: 'd1', agentId: 'a1', userId: 'victim', createdById: 'victim', groupId: 'g1',
  expiresAt: new Date(Date.now() + 60_000), revokedAt: null, reason: 'status-close:risk-1:ACCEPTED', ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.exclusionMock.mockResolvedValue([]);
});

describe('the generic mint', () => {
  it.each(['status-close:risk-1:ACCEPTED', 'STATUS-CLOSE:risk-1:CLOSED', '  status-close:risk-1:CLOSED:SIGNED', 'evidence-verify:PRUNE:att1'])(
    'refuses the reserved reason %j before touching anything', async (reason) => {
      const r = await mintDelegation({ agentId: 'a1', reason, responsibleUserId: 'victim', caller: { userId: 'member', groupId: 'g1', role: 'MEMBER' } } as any);
      expect(r).toEqual({ ok: false, deny: 'RESERVED_REASON' });
    });
});

describe('execute: a token minted by someone else for the authorizing human', () => {
  it('is refused before the human or the flip is looked at', async () => {
    h.db.agentDelegation.findUnique.mockResolvedValue(row({ createdById: 'member' }));
    const res = mockRes();
    await executeCloseHandler({ user: MEMBER, params: { id: 'risk-1' }, body: { statusValue: 'ACCEPTED', authorizationToken: 'tok' }, headers: {}, query: {} } as any, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.error).toMatch(/not minted by its authorizing human/);
    expect(h.db.agentDelegation.updateMany).not.toHaveBeenCalled();
  });

  it('CONTROL: the human\'s own token passes this wall (and stops at the next one here)', async () => {
    h.db.agentDelegation.findUnique.mockResolvedValue(row({ reason: 'status-close:risk-1:CLOSED' }));
    const res = mockRes();
    await executeCloseHandler({ user: MEMBER, params: { id: 'risk-1' }, body: { statusValue: 'ACCEPTED', authorizationToken: 'tok' }, headers: {}, query: {} } as any, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.reason).toBe('UNBOUND');
  });
});

describe('the closure guard', () => {
  it('does not count (or consume) a token minted by someone else', async () => {
    h.db.agentDelegation.findUnique.mockResolvedValue(row({ createdById: 'member', reason: 'status-close:risk-1:ACCEPTED' }));
    expect(await consumeStatusCloseToken('tok', 'risk-1', 'ACCEPTED', 'g1')).toBe(false);
    expect(h.db.agentDelegation.updateMany).not.toHaveBeenCalled();
  });

  it('CONTROL: counts and consumes the human\'s own token', async () => {
    h.db.agentDelegation.findUnique.mockResolvedValue(row({ reason: 'status-close:risk-1:ACCEPTED' }));
    expect(await consumeStatusCloseToken('tok', 'risk-1', 'ACCEPTED', 'g1')).toBe(true);
    expect(h.db.agentDelegation.updateMany).toHaveBeenCalledTimes(1);
  });
});

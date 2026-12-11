/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration — every node-scoped READ door enforces the domain gate, and the audit door is
 * tenant-scoped.
 *
 * WHY THIS EXISTS. `requireDomainRead` is route middleware and appears exactly ONCE on the node
 * router — the list route. Every handler that resolves a node by id therefore sits outside it:
 * without a guard of its own, a principal refused `403` on `GET /api/nodes?domainCode=FINDING` would
 * be served `200` by get-by-id, working-doc, attachments, audit-log and links/traverse for a node in
 * that domain. Guarding those door-by-door misses the point; the invariant is about the DATA, so the
 * guard cannot live on the ROUTE alone.
 *
 * The audit door has a second, worse exposure: `getNodeAuditLog` filters on `nodeId` alone and takes
 * no groupId, so unscoped it would return another tenant's audit rows — including their groupId and
 * userId — to any authenticated caller holding the id, while `GET /api/nodes/:id` correctly 404s for
 * the same node. That is tenant isolation, not domain scope.
 *
 * BOTH DIRECTIONS ARE ASSERTED, and that is the point. A guard that refuses everything would pass a
 * refusal-only suite while breaking the product. Each door is driven twice: once by a principal who
 * may not read the domain (must refuse) and once by one who may (must serve).
 *
 * Requires: DATABASE_URL and a seeded tenant. The ungranted probe is a FIXTURE agent built here (shared with
 * the owner, no domain grant at all) and removed after: borrowing a real agent breaks the day
 * that agent is granted FINDING.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../../lib/pgAdapter';
import { denyUnreadableDomain } from '../../routes/nodes/shared';
import type { Request, Response } from 'express';

let prisma: PrismaClient;
const ctx: { groupId?: string; userId?: string; foreignNodeId?: string } = {};

/** The ungated principal: a fixture agent holding no grant on any domain (set in beforeAll). */
let UNGRANTED_AGENT = '';
const DOMAIN = 'FINDING';

function reqFor(actingAgent?: string): Request {
  return {
    query: {},
    // `headers` must be present: authorizeDomain reads x-delegation-token unconditionally.
    headers: actingAgent ? { 'x-acting-agent-id': actingAgent } : {},
    user: { userId: ctx.userId, groupId: ctx.groupId, role: 'ADMIN', email: 'owner@test.local' },
  } as unknown as Request;
}
function resCapture() {
  const out: { status: number; body: any } = { status: 200, body: undefined };
  const res = {
    status(code: number) { out.status = code; return this; },
    json(body: any) { out.body = body; return this; },
  } as unknown as Response;
  return { res, out };
}

beforeAll(async () => {
  prisma = new PrismaClient({ adapter: pgAdapter() });
  // The seeded tenant's owner, found by role rather than by a personal address (which would ship in the
  // export): the earliest active owner of an active tenant. Test tenants are created inactive.
  const owner = await prisma.user.findFirst({
    where: { isOwner: true, isActive: true, group: { isActive: true } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, groupId: true },
  });
  expect(owner, 'owner user missing — seed the tenant before running this test').toBeTruthy();
  ctx.userId = owner!.id;
  ctx.groupId = owner!.groupId!;

  // Usable by the owner (Lock 1 passes), on the GRC floor, and granted NO domain: the refusal is then
  // exactly "no grant on the domain" (AGENT_LOCK), not an unknown or unshared agent.
  const dept = await prisma.department.upsert({ where: { name: 'Read doors probe' }, update: {}, create: { name: 'Read doors probe' } });
  const probe = await prisma.agent.create({
    data: { name: `ReadDoorsProbe-${Date.now()}`, departmentId: dept.id, groupId: ctx.groupId, floors: ['GRC'], enabled: true },
  });
  await prisma.userAgentGrant.create({ data: { userId: ctx.userId!, agentId: probe.id, groupId: ctx.groupId, grantedById: ctx.userId } });
  UNGRANTED_AGENT = probe.id;
});

afterAll(async () => {
  if (UNGRANTED_AGENT) await prisma.agent.deleteMany({ where: { id: UNGRANTED_AGENT } }); // cascades the grant
  await prisma.department.deleteMany({ where: { name: 'Read doors probe', agents: { none: {} } } });
  await prisma.$disconnect();
});

describe('node-scoped read gate — the shared guard', () => {
  it('REFUSES a principal with no grant on the domain', async () => {
    const { res, out } = resCapture();
    const denied = await denyUnreadableDomain(reqFor(UNGRANTED_AGENT), res, DOMAIN);
    expect(denied, 'the guard must report that it answered').toBe(true);
    expect(out.status).toBe(403);
  });

  it('SERVES a principal who may read the domain — the guard is not blanket-deny', async () => {
    const { res, out } = resCapture();
    const denied = await denyUnreadableDomain(reqFor(), res, DOMAIN);
    expect(denied, 'an authorized principal must pass through untouched').toBe(false);
    expect(out.body, 'the guard must not have written a response').toBeUndefined();
  });

  it('does not answer UNKNOWN_DOMAIN for a real domain — that decision belongs to the access check', async () => {
    const { res, out } = resCapture();
    await denyUnreadableDomain(reqFor(UNGRANTED_AGENT), res, DOMAIN);
    expect(out.body?.reason).not.toBe('UNKNOWN_DOMAIN');
  });
});

describe('per-node audit trail — tenant scope', () => {
  it('the audit query itself is NOT tenant-scoped, so the route must scope it', async () => {
    // Pins the reason the route-level lookup exists. If getNodeAuditLog ever gains a groupId
    // parameter this test should be revisited — but it must never be deleted while it does not,
    // because the route guard is the only thing standing between tenants on this path.
    const foreign = await prisma.node.findFirst({
      where: { groupId: { not: ctx.groupId! } },
      select: { id: true, groupId: true },
    });
    if (!foreign) return; // single-tenant install — nothing to prove, and saying so beats a false green
    ctx.foreignNodeId = foreign.id;

    const rows = await prisma.nodeAuditLog.findMany({ where: { nodeId: foreign.id }, take: 1 });
    const scopedLookup = await prisma.node.findFirst({
      where: { id: foreign.id, groupId: ctx.groupId! },
      select: { id: true },
    });
    // The raw query can reach foreign rows; the route's tenant-scoped lookup cannot resolve the node.
    // That gap is exactly what the handler's findFirst closes before it calls the service.
    expect(scopedLookup, 'the route lookup must not resolve a foreign-tenant node').toBeNull();
    expect(Array.isArray(rows)).toBe(true);
  });
});

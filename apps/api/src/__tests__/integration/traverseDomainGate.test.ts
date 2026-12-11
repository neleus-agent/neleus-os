/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration — is `GET /api/nodes/:id/links/traverse` actually gated?
 *
 * WHY THIS EXISTS AT ALL. A traversal handler whose only filter is `groupId !== user.groupId` has
 * no domain read check, no org-unit scope, no private-floor exclusion and no `isActive`. But
 * *reading* a gate is not *proving* one, so this drives the route, with a real restricted
 * principal, against the real handler.
 *
 * THE CONTRAST IS THE POINT, not the traversal on its own. The same restricted user is asked for the
 * same data through BOTH doors: `checkDomainPermission` (which the list route enforces) and the
 * traversal. The test asserts what each door actually does, so a change to either door shows up
 * as a changed answer rather than silently going green on a rewritten expectation.
 *
 * SCOPE, HONESTLY. The fixture constructs cross-domain links, an archived node and a private-floor
 * bridge, and asserts each. Org-unit scope is NOT asserted here.
 *
 * Requires: DATABASE_URL + seeded domains (ORG and RISK must exist).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../../lib/pgAdapter';
import { seedStatusConfigsForLayer } from '../../services/statusConfigService';
import * as nodeService from '../../services/nodeService';
import { generateTokenString } from '../../services/omnitrexIdService';
import { checkDomainPermission, resolveReadableDomainCodes } from '../../routes/nodes/shared';
import { listNodes } from '../../services/node/query';
import { setTestKey, TEST_MASTER_KEY } from '../helpers/testKeys';
import type { Request, Response } from 'express';
import { traverseLinksHandler } from '../../routes/nodes/links';
import { linkSearchHandler } from '../../routes/nodes/linkSearch';
import { descendantsHandler } from '../../routes/nodes/hierarchy';
import { asRequest, asTenant, tenantPerTest } from '../helpers/rlsTest';

// Node is RLS-protected: every test runs as this suite's tenant, and the hooks'
// Node calls are wrapped in asTenant, as an admin request would run them.
tenantPerTest(() => ctx.groupId!);

let prisma: PrismaClient;
const stamp = Date.now();

/** The domain the restricted user MAY read, and the one they may not. */
const OPEN_DOMAIN = 'ORG';
const CLOSED_DOMAIN = 'RISK';

const ctx: {
  groupId?: string;
  adminId?: string;
  viewerId?: string;
  openNodeId?: string;
  closedNodeId?: string;
  closedOmnitrexId?: string;
  archivedNodeId?: string;
  personalNodeId?: string;
  beyondNodeId?: string;
  siblingNodeId?: string;
} = {};

/** Minimal Express doubles — the handler only ever calls res.status()/res.json(). */
function reqFor(userId: string, groupId: string, role: string, nodeId: string, query: any = {}): Request {
  // `headers` must be present, not merely optional: authorizeDomain reads
  // req.headers['x-delegation-token'] unconditionally, so a double without it throws inside the
  // handler and surfaces as a 500 that looks like a route defect rather than a harness gap.
  return {
    params: { id: nodeId },
    query,
    headers: {},
    user: { userId, groupId, role, email: `${role}@test.local` },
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

async function provisionDomain(groupId: string, code: string, label: string) {
  const domainDef = await prisma.domainDefinition.findFirst({ where: { code } });
  if (!domainDef) throw new Error(`${code} domain not found — run seed`);
  const domainConfig = await prisma.groupDomainConfig.create({
    data: { groupId, domainId: domainDef.id, isEnabled: true, goldenSource: 'OMNITREX' },
  });
  const layer = await prisma.groupLayerConfig.create({
    data: {
      groupDomainConfigId: domainConfig.id,
      level: 1,
      code: `TG_${label}_L1`,
      singularLabel: `TG ${label} Layer 1`,
      pluralLabel: `TG ${label} Layer 1s`,
      headLabel: `TG ${label} Head`,
    },
  });
  await seedStatusConfigsForLayer(groupId, layer.id);
  return { domainCode: domainDef.code, layerConfigId: layer.id };
}

beforeAll(async () => {
  setTestKey(TEST_MASTER_KEY);
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });

  const group = await prisma.group.create({
    data: {
      name: 'Traverse gate (domain scope test)',
      code: `TG-${stamp}`,
      omnitrexIdPrefix: generateTokenString(),
      contactEmail: `traverse-gate-${stamp}@test.local`,
      // isActive:false — teardown cannot always hard-delete (audit rows are immutable).
      isActive: false,
    },
  });
  ctx.groupId = group.id;

  const admin = await prisma.user.create({
    data: {
      email: `tg-admin-${stamp}@test.local`, passwordHash: 'test-hash',
      firstName: 'TG', lastName: 'Admin', groupId: group.id, role: 'ADMIN',
    },
  });
  ctx.adminId = admin.id;

  // The restricted principal: a VIEWER, granted read on ORG and NOTHING on RISK. Deny-by-default
  // means the absence of a RISK row is itself the denial — no explicit NONE record is needed.
  const viewer = await prisma.user.create({
    data: {
      email: `tg-viewer-${stamp}@test.local`, passwordHash: 'test-hash',
      firstName: 'TG', lastName: 'Viewer', groupId: group.id, role: 'VIEWER',
    },
  });
  ctx.viewerId = viewer.id;
  await prisma.userDomainPermission.create({
    data: { userId: viewer.id, groupId: group.id, domainCode: OPEN_DOMAIN, role: 'VIEWER' },
  });

  const open = await provisionDomain(group.id, OPEN_DOMAIN, 'OPEN');
  const closed = await provisionDomain(group.id, CLOSED_DOMAIN, 'CLOSED');

  const openNode = await asTenant(ctx.groupId!, () => nodeService.createNode({
    name: 'Readable ORG node', groupId: group.id, domainCode: open.domainCode,
    layerLevel: 1, groupLayerConfigId: open.layerConfigId, createdById: admin.id,
  }));
  const closedNode = await asTenant(ctx.groupId!, () => nodeService.createNode({
    name: 'SECRET risk the viewer may not read', groupId: group.id, domainCode: closed.domainCode,
    layerLevel: 1, groupLayerConfigId: closed.layerConfigId, createdById: admin.id,
    // Non-ORG nodes must declare an owning org unit; the readable ORG node serves as it.
    orgUnitNodeId: openNode.id,
  }));
  const archivedNode = await asTenant(ctx.groupId!, () => nodeService.createNode({
    name: 'Archived ORG node', groupId: group.id, domainCode: open.domainCode,
    layerLevel: 1, groupLayerConfigId: open.layerConfigId, createdById: admin.id,
  }));
  await asTenant(ctx.groupId!, () => prisma.node.update({ where: { id: archivedNode.id }, data: { isActive: false } }));

  ctx.openNodeId = openNode.id;
  ctx.closedNodeId = closedNode.id;
  ctx.closedOmnitrexId = closedNode.omnitrexId;
  ctx.archivedNodeId = archivedNode.id;

  // The private floor, used here as a BRIDGE. The Personal ORG subtree is excluded from
  // enumeration for any non-ADMIN, so for the VIEWER this node is outside the authorised set — which
  // makes it the cleanest possible test of "may the walk pass THROUGH something invisible?".
  const personal = await asTenant(ctx.groupId!, () => nodeService.createNode({
    name: 'Personal', groupId: group.id, domainCode: open.domainCode,
    layerLevel: 1, groupLayerConfigId: open.layerConfigId, createdById: admin.id,
  }));
  await asTenant(ctx.groupId!, () => prisma.node.update({
    where: { id: personal.id },
    data: { sourceSystem: 'agents-as-principals', sourceId: 'dept:personal' },
  }));
  // Reachable ONLY through the private floor: A → Personal → Beyond.
  const beyond = await asTenant(ctx.groupId!, () => nodeService.createNode({
    name: 'Reachable only through the private floor', groupId: group.id, domainCode: open.domainCode,
    layerLevel: 1, groupLayerConfigId: open.layerConfigId, createdById: admin.id,
  }));
  ctx.personalNodeId = personal.id;
  ctx.beyondNodeId = beyond.id;

  // A LIVE, READABLE neighbour — load-bearing rather than
  // decorative. Every other node linked to the anchor is unreachable for the viewer for a DIFFERENT
  // reason (wrong domain, archived, private floor), so with domain grants gating the walk the viewer's
  // legitimate result set would be empty, and "the gate does not refuse everything" unassertable. A
  // gate that refuses all passes every leak test ever written; this is the node that catches it.
  const sibling = await asTenant(ctx.groupId!, () => nodeService.createNode({
    name: 'Readable ORG neighbour', groupId: group.id, domainCode: open.domainCode,
    layerLevel: 1, groupLayerConfigId: open.layerConfigId, createdById: admin.id,
  }));
  ctx.siblingNodeId = sibling.id;

  await asTenant(ctx.groupId!, () => prisma.nodeLink.createMany({
    data: [
      { sourceNodeId: openNode.id, targetNodeId: closedNode.id, linkType: 'AFFECTS', createdById: admin.id, notes: 'secret risk relationship' },
      { sourceNodeId: openNode.id, targetNodeId: archivedNode.id, linkType: 'RELATES_TO', createdById: admin.id },
      { sourceNodeId: openNode.id, targetNodeId: personal.id, linkType: 'RELATES_TO', createdById: admin.id },
      { sourceNodeId: personal.id, targetNodeId: beyond.id, linkType: 'GOVERNS', createdById: admin.id },
      { sourceNodeId: openNode.id, targetNodeId: sibling.id, linkType: 'RELATES_TO', createdById: admin.id },
    ],
  }));
});

afterAll(async () => {
  if (!ctx.groupId) return;
  try {
    await asTenant(ctx.groupId!, () => prisma.nodeLink.deleteMany({ where: { sourceNode: { groupId: ctx.groupId } } }));
    await asTenant(ctx.groupId!, () => prisma.nodeAuditLog.deleteMany({ where: { node: { groupId: ctx.groupId } } }));
    await asTenant(ctx.groupId!, () => prisma.node.deleteMany({ where: { groupId: ctx.groupId } }));
    await prisma.statusConfig.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.userDomainPermission.deleteMany({ where: { user: { groupId: ctx.groupId } } });
    await prisma.groupLayerConfig.deleteMany({ where: { groupDomainConfig: { groupId: ctx.groupId } } });
    await prisma.groupDomainConfig.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.user.deleteMany({ where: { groupId: ctx.groupId } });
    await prisma.group.deleteMany({ where: { id: ctx.groupId } });
  } catch {
    console.warn(`traverseDomainGate: best-effort cleanup blocked (immutable audit rows) — group ${ctx.groupId} left inactive`);
  }
  await prisma.$disconnect();
});

describe('the fixture is what it claims to be', () => {
  it('the restricted user genuinely may NOT read the closed domain', async () => {
    // If this ever passes, the tests below prove nothing — the whole suite rests on this denial
    // being real, so it is asserted rather than assumed.
    const allowed = await checkDomainPermission(ctx.viewerId!, ctx.groupId!, 'VIEWER' as any, CLOSED_DOMAIN, 'read');
    expect(allowed).toBe(false);
  });

  it('and DOES have read on the domain they are anchored in', async () => {
    const allowed = await checkDomainPermission(ctx.viewerId!, ctx.groupId!, 'VIEWER' as any, OPEN_DOMAIN, 'read');
    expect(allowed).toBe(true);
  });
});

describe('traverse walks only inside the authorised set', () => {
  it('a VIEWER with no RISK grant no longer receives the RISK node — and nothing names it', async () => {
    const { res, out } = resCapture();
    { const req = reqFor(ctx.viewerId!, ctx.groupId!, 'VIEWER', ctx.openNodeId!); await asRequest(req, () => traverseLinksHandler(req, res)); }

    expect(out.status).toBe(200);
    const nodes = (out.body?.nodes ?? []) as any[];
    // The walk is constrained to the authorised set: neither the node list nor any other field names it.
    expect(nodes.find((n) => n.id === ctx.closedNodeId)).toBeUndefined();
    expect(JSON.stringify(out.body)).not.toContain(ctx.closedNodeId!);
    expect(JSON.stringify(out.body)).not.toContain(ctx.closedOmnitrexId!);
  });

  it('nor the edge to it, notes included — the relationship is itself the disclosure', async () => {
    const { res, out } = resCapture();
    { const req = reqFor(ctx.viewerId!, ctx.groupId!, 'VIEWER', ctx.openNodeId!); await asRequest(req, () => traverseLinksHandler(req, res)); }
    const edges = (out.body?.edges ?? []) as any[];
    expect(edges.find((e) => e.targetId === ctx.closedNodeId || e.sourceId === ctx.closedNodeId)).toBeUndefined();
    expect(JSON.stringify(out.body)).not.toContain('secret risk relationship');
  });

  it('the ADMIN still reaches the RISK node — the grant is what gates, not the walk', async () => {
    const { res, out } = resCapture();
    { const req = reqFor(ctx.adminId!, ctx.groupId!, 'ADMIN', ctx.openNodeId!); await asRequest(req, () => traverseLinksHandler(req, res)); }
    expect(((out.body?.nodes ?? []) as any[]).some((n) => n.id === ctx.closedNodeId)).toBe(true);
  });

  it('the VIEWER never sees the private floor, nor what lies only BEYOND it, nor a fragment of either', async () => {
    const { res, out } = resCapture();
    { const req = reqFor(ctx.viewerId!, ctx.groupId!, 'VIEWER', ctx.openNodeId!); await asRequest(req, () => traverseLinksHandler(req, res)); }
    const body = JSON.stringify(out.body);
    expect(body).not.toContain(ctx.personalNodeId!);
    expect(body).not.toContain(ctx.beyondNodeId!);
  });

  it('while the ADMIN reaches THROUGH it — so the refusal above is not vacuous', async () => {
    const { res, out } = resCapture();
    { const req = reqFor(ctx.adminId!, ctx.groupId!, 'ADMIN', ctx.openNodeId!); await asRequest(req, () => traverseLinksHandler(req, res)); }
    const ids = ((out.body?.nodes ?? []) as any[]).map((n) => n.id);
    expect(ids).toContain(ctx.personalNodeId);
    expect(ids).toContain(ctx.beyondNodeId);
  });

  it('archived nodes come back too — no isActive filter anywhere in the walk', async () => {
    const { res, out } = resCapture();
    { const req = reqFor(ctx.adminId!, ctx.groupId!, 'ADMIN', ctx.openNodeId!); await asRequest(req, () => traverseLinksHandler(req, res)); }
    const nodes = (out.body?.nodes ?? []) as any[];
    // Deliberate: archival is a visibility default, not an authorisation boundary
    // (authorisedSet.ts includeDeleted). Affects ADMINs as well, so it is not a permission bug — every other read surface applies
    // `isActive: true` unless includeDeleted is asked for, and this one has no such parameter.
    expect(nodes.some((n) => n.id === ctx.archivedNodeId)).toBe(true);
  });
});

describe('the bare list is gated by domain grants, not by naming one', () => {
  // WHAT THIS DESCRIBE GUARDS. A gate that only fires when the query names a `domainCode` is bypassed
  // by omitting the parameter: requireDomainRead calls next() and the list would return every domain.
  //
  // What prevents that is `readableDomainCodes`: domain read is a
  // property of the WHERE CLAUSE, which is the only place it can hold for a request that names no
  // domain at all.
  it('naming the domain IS refused — checkDomainPermission says no', async () => {
    expect(await checkDomainPermission(ctx.viewerId!, ctx.groupId!, 'VIEWER' as any, CLOSED_DOMAIN, 'read')).toBe(false);
  });

  it('the resolver reports exactly what the restricted caller may read', async () => {
    // Asserted before the list is driven, so a failure downstream is attributable: a wrong ANSWER and
    // a correctly-applied one look identical from the result set alone.
    const readable = await resolveReadableDomainCodes(reqFor(ctx.viewerId!, ctx.groupId!, 'VIEWER', ctx.openNodeId!));
    expect(readable).toBeDefined();
    expect(readable).toContain(OPEN_DOMAIN);
    expect(readable).not.toContain(CLOSED_DOMAIN);
  });

  it('and reports UNRESTRICTED for an ADMIN: the clause must not gate the ungatable', async () => {
    // `undefined` rather than "every code": the ADMIN query carries no domain clause at all.
    const readable = await resolveReadableDomainCodes(reqFor(ctx.adminId!, ctx.groupId!, 'ADMIN', ctx.openNodeId!));
    expect(readable).toBeUndefined();
  });

  it('a bare list with NO domainCode NO LONGER returns the unreadable domain', async () => {
    // The grant set is threaded exactly as the route threads it.
    const readable = await resolveReadableDomainCodes(reqFor(ctx.viewerId!, ctx.groupId!, 'VIEWER', ctx.openNodeId!));
    const result = await listNodes({ groupId: ctx.groupId!, limit: 100, readableDomainCodes: readable });
    expect(result.nodes.some((n: any) => n.id === ctx.closedNodeId)).toBe(false);
  });

  it('but still returns everything the caller IS entitled to — not a gate that refuses all', async () => {
    // A refusal that refuses everything passes the assertion above and is useless. Both halves, always.
    const readable = await resolveReadableDomainCodes(reqFor(ctx.viewerId!, ctx.groupId!, 'VIEWER', ctx.openNodeId!));
    const result = await listNodes({ groupId: ctx.groupId!, limit: 100, readableDomainCodes: readable });
    expect(result.nodes.some((n: any) => n.id === ctx.openNodeId)).toBe(true);
  });

  it('the ADMIN still sees the closed domain — the grant is what gates, not the domain', async () => {
    const readable = await resolveReadableDomainCodes(reqFor(ctx.adminId!, ctx.groupId!, 'ADMIN', ctx.openNodeId!));
    const result = await listNodes({ groupId: ctx.groupId!, limit: 100, readableDomainCodes: readable });
    expect(result.nodes.some((n: any) => n.id === ctx.closedNodeId)).toBe(true);
  });

  it('⚠ RESIDUAL — listNodes called WITHOUT the grant set is still ungated, by construction', async () => {
    // Stated as a test rather than a comment because it is the honest shape of this control: the
    // clause enforces what it is given, and every enumeration surface must give it. The four node
    // routes do; a NEW route that forgets would open a gap silently. This is the
    // argument for PostgreSQL RLS — one enforcement point no caller can forget. At this layer,
    // this expectation is the reminder, not a defect.
    const result = await listNodes({ groupId: ctx.groupId!, limit: 100 });
    expect(result.nodes.some((n: any) => n.id === ctx.closedNodeId)).toBe(true);
  });
});

describe('an unattributed machine key resolves to NO domains, not to its owner\'s tenant', () => {
  // Under RLS this answer is the request's `app.domains`. An ADMIN-owned key naming no agent must not
  // come back `undefined` (unrestricted): that is the whole tenant, every domain, on the strength of one omitted
  // header. Both halves, always: the refusal, and the JWT twin that proves it is the KEY that gates.
  const machineReq = (userId: string) => ({ ...reqFor(userId, ctx.groupId!, 'ADMIN', ctx.openNodeId!), apiKey: { id: 'k-f9' } } as unknown as Request);

  it('REFUSAL: an ADMIN\'s machine key naming no agent may read nothing — [] rather than undefined', async () => {
    const readable = await resolveReadableDomainCodes(machineReq(ctx.adminId!));
    expect(readable).toEqual([]);
  });

  it('and the list it feeds returns no node at all — open domain included', async () => {
    const readable = await resolveReadableDomainCodes(machineReq(ctx.adminId!));
    const result = await listNodes({ groupId: ctx.groupId!, limit: 100, readableDomainCodes: readable });
    expect(result.nodes).toHaveLength(0);
  });

  it('ALLOWED twin: the same ADMIN over a JWT is still unrestricted', async () => {
    const readable = await resolveReadableDomainCodes(reqFor(ctx.adminId!, ctx.groupId!, 'ADMIN', ctx.openNodeId!));
    expect(readable).toBeUndefined();
  });
});

describe('the link-search walks inside the authorised set — same data, gated door', () => {
  // The contrast that matters: identical fixture, identical caller, one
  // door that walks through an invisible node and one that cannot.
  async function linkSearch(userId: string, role: string, anchor: string) {
    const { res, out } = resCapture();
    { const req = reqFor(userId, ctx.groupId!, role, anchor, { limit: '100' }); await asRequest(req, () => linkSearchHandler(req, res)); }
    return out;
  }

  it('ADMIN reaches THROUGH the private floor — proving the graph really is connected', async () => {
    // Without this the refusals below would be vacuous: an empty graph refuses everything.
    const out = await linkSearch(ctx.adminId!, 'ADMIN', ctx.openNodeId!);
    expect(out.status).toBe(200);
    const ids = (out.body?.nodes ?? []).map((n: any) => n.id);
    expect(ids).toContain(ctx.personalNodeId);
    expect(ids).toContain(ctx.beyondNodeId);
    const beyondHit = (out.body?.nodes ?? []).find((n: any) => n.id === ctx.beyondNodeId);
    expect(beyondHit.match.hops).toBe(2);
    expect(beyondHit.match.path).toHaveLength(2);
  });

  it('the VIEWER never sees the private-floor node itself', async () => {
    const out = await linkSearch(ctx.viewerId!, 'VIEWER', ctx.openNodeId!);
    expect(out.status).toBe(200);
    const ids = (out.body?.nodes ?? []).map((n: any) => n.id);
    expect(ids).not.toContain(ctx.personalNodeId);
  });

  it('and cannot reach what lies BEYOND it — traversal does not pass through the invisible', async () => {
    // The whole point of constraining the walk rather than filtering its output. `beyond` is a node
    // the viewer would otherwise be perfectly entitled to see; it is absent because the only route to
    // it runs through something they may not see, and a path you cannot see is not a justification.
    const out = await linkSearch(ctx.viewerId!, 'VIEWER', ctx.openNodeId!);
    const ids = (out.body?.nodes ?? []).map((n: any) => n.id);
    expect(ids).not.toContain(ctx.beyondNodeId);
  });

  it('and NO path fragment anywhere mentions the hidden node — the second output channel is shut', async () => {
    // The leak this guards against: the node list can look clean while the path array names the hidden id.
    // Asserted against the serialised WHOLE response, so it cannot pass by checking the wrong field.
    const out = await linkSearch(ctx.viewerId!, 'VIEWER', ctx.openNodeId!);
    expect(JSON.stringify(out.body)).not.toContain(ctx.personalNodeId!);
  });

  it('but the viewer still gets everything they are entitled to — not a gate that refuses all', async () => {
    // Named, not counted. `length > 0` alone would go green on any survivor, including one that only
    // survived by accident; the readable neighbour is the node the viewer is actually owed.
    const out = await linkSearch(ctx.viewerId!, 'VIEWER', ctx.openNodeId!);
    const ids = (out.body?.nodes ?? []).map((n: any) => n.id);
    expect(ids).toContain(ctx.siblingNodeId);
    expect(out.body.mode).toBe('cross-domain');
  });

  it('and the unreadable DOMAIN is refused too — inherited from the clause, for free', async () => {
    // The dividend of having a single authorisation path. The authorised set mirrors
    // buildNodeWhereClause, so threading domain grants into that one clause gates this route without
    // touching it.
    const out = await linkSearch(ctx.viewerId!, 'VIEWER', ctx.openNodeId!);
    const ids = (out.body?.nodes ?? []).map((n: any) => n.id);
    expect(ids).not.toContain(ctx.closedNodeId);
  });

  it('and no path fragment names it either — the same second channel, one domain over', async () => {
    // Constraining the walk rather than filtering its output is what makes this hold. A domain filter
    // applied to the RESULT would leave `sourceNodeId`/`targetNodeId` in the edge list naming a node
    // the caller may not read — clean node list, leaking path.
    const out = await linkSearch(ctx.viewerId!, 'VIEWER', ctx.openNodeId!);
    expect(JSON.stringify(out.body)).not.toContain(ctx.closedNodeId!);
  });
});

describe('descendants walk only inside the authorised set', () => {
  // A parent chain through the private floor: anchor → Personal → Beyond. Set here, not in the shared
  // fixture, because only this walk reads parentage.
  beforeAll(async () => {
    await asTenant(ctx.groupId!, () => prisma.node.update({ where: { id: ctx.personalNodeId! }, data: { parentId: ctx.openNodeId! } }));
    await asTenant(ctx.groupId!, () => prisma.node.update({ where: { id: ctx.beyondNodeId! }, data: { parentId: ctx.personalNodeId! } }));
  });
  async function descendants(userId: string, role: string, root: string) {
    const { res, out } = resCapture();
    { const req = reqFor(userId, ctx.groupId!, role, root); await asRequest(req, () => descendantsHandler(req, res)); }
    return out;
  }

  it('a root in a domain the VIEWER may not read is a 404 (the row is not visible to the reader), not its subtree', async () => {
    const out = await descendants(ctx.viewerId!, 'VIEWER', ctx.closedNodeId!);
    expect(out.status).toBe(404);
    expect(out.body?.descendantIds).toBeUndefined();
  });

  it('the ADMIN may walk that root — the grant gates, not the route', async () => {
    expect((await descendants(ctx.adminId!, 'ADMIN', ctx.closedNodeId!)).status).not.toBe(404);
  });

  it('the ADMIN reaches THROUGH the private floor — so the graph is connected', async () => {
    const ids = (await descendants(ctx.adminId!, 'ADMIN', ctx.openNodeId!)).body?.descendantIds ?? [];
    expect(ids).toContain(ctx.personalNodeId);
    expect(ids).toContain(ctx.beyondNodeId);
  });

  it('the VIEWER gets neither the private floor nor what lies beneath it', async () => {
    const out = await descendants(ctx.viewerId!, 'VIEWER', ctx.openNodeId!);
    expect(out.status).not.toBe(404);
    const body = JSON.stringify(out.body);
    expect(body).not.toContain(ctx.personalNodeId!);
    expect(body).not.toContain(ctx.beyondNodeId!);
  });
});

describe('what traverse DOES enforce — the adjacent allowed case', () => {
  it('cross-tenant is genuinely blocked: a foreign anchor is a 404, not a leak', async () => {
    const { res, out } = resCapture();
    { const req = reqFor(ctx.viewerId!, 'some-other-group-id', 'VIEWER', ctx.openNodeId!); await asRequest(req, () => traverseLinksHandler(req, res)); }
    expect(out.status).toBe(404);
  });

  it('the anchor the caller may read is returned normally — the gate gap is not a total failure', async () => {
    const { res, out } = resCapture();
    { const req = reqFor(ctx.viewerId!, ctx.groupId!, 'VIEWER', ctx.openNodeId!); await asRequest(req, () => traverseLinksHandler(req, res)); }
    const nodes = (out.body?.nodes ?? []) as any[];
    expect(nodes.some((n) => n.id === ctx.openNodeId)).toBe(true);
  });
});

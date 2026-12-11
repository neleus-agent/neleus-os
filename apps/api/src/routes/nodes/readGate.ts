/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * readGate.ts: the private-floor and org-unit walls for routes that read ONE node by id.
 *
 * The list routes apply both walls in the query (privateFloorExclusion, and the org-unit scope through
 * buildNodeWhereClause). A by-id read never runs that query, and RLS always admits ORG, so without this a
 * caller reads the Personal department and its cells, or a node outside their org unit, by id or by a
 * guessed omnitrexId. A node behind either wall answers 404, the same as a node that does not exist.
 *
 * The org-unit wall uses the widest read the list grants the caller: the holding view (scope=holding),
 * so a by-id read never refuses a node the caller could reach in a listing. Writes stay on the narrower
 * isNodeInOrgScope.
 */
import type { Request, Response } from 'express';
import { privateFloorExclusion, floorRequesterFrom } from '../../services/node/privateFloor';
import { prisma, getAuthInfo, resolveOrgUnitScope, resolveReadableDomainCodes } from './shared';
import { nodeInOrgScope } from './orgScope';

export interface NodeReadScope {
  /** Node ids on the private floor this caller may not see. */
  excluded: Set<string>;
  /** The ORG units the caller may read under; undefined = no org-unit restriction. */
  allowed: string[] | undefined;
}

export interface ScopedNode {
  id: string;
  domainCode: string;
  orgUnitNodeId?: string | null;
}

/** Resolve the caller's walls once per request. */
export async function nodeReadScope(req: Request, groupId: string): Promise<NodeReadScope> {
  const { orgUnitScopeNodeId } = getAuthInfo(req);
  const [excluded, allowed] = await Promise.all([
    privateFloorExclusion(floorRequesterFrom(req), groupId),
    resolveOrgUnitScope(orgUnitScopeNodeId, { holding: true }),
  ]);
  return { excluded: new Set(excluded), allowed };
}

/** Is this node visible through both walls? */
export function nodeVisible(scope: NodeReadScope, node: ScopedNode): boolean {
  if (scope.excluded.has(node.id)) return false;
  return nodeInOrgScope({
    allowed: scope.allowed,
    nodeId: node.id,
    nodeOrgUnitId: node.orgUnitNodeId,
    isOrgNode: node.domainCode === 'ORG',
  });
}

/**
 * A filter for the OTHER nodes an answer names (a link's far end, a related record): the read walls and the
 * domains the caller, and an acting agent, may read. A node it refuses is left out of the answer.
 */
export async function readableNodeFilter(req: Request, groupId: string): Promise<(n: ScopedNode) => boolean> {
  const [scope, readable] = await Promise.all([nodeReadScope(req, groupId), resolveReadableDomainCodes(req)]);
  return (n) => nodeVisible(scope, n) && (!readable || readable.includes(n.domainCode));
}

/** True when the node is behind a wall and the route must answer 404. */
export async function nodeHiddenFromReader(req: Request, groupId: string, node: ScopedNode): Promise<boolean> {
  return !nodeVisible(await nodeReadScope(req, groupId), node);
}

/**
 * The route form: when the node is behind a wall, send the 404 and return true; the caller returns at
 * once. Call it after the tenant-scoped fetch and before the domain gate, so a hidden node is a 404
 * whatever the caller's domain grants.
 */
export async function denyHiddenNode(req: Request, res: Response, groupId: string, node: ScopedNode): Promise<boolean> {
  if (!(await nodeHiddenFromReader(req, groupId, node))) return false;
  res.status(404).json({ error: 'Node not found' });
  return true;
}

/**
 * The same walls for the OTHER nodes a write names: a destination parent, an owning org unit, a link's
 * far end. A write may not attach to, move under, or reach a node the caller could not read. Ids not
 * found in the tenant are left to the route's own validation. True when the 404 was sent.
 */
export async function denyHiddenTargets(req: Request, res: Response, groupId: string, ids: unknown[]): Promise<boolean> {
  const wanted = [...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0))];
  if (wanted.length === 0) return false;
  // eslint-disable-next-line no-restricted-syntax -- gated via the private-floor wall (nodeVisible below)
  const nodes = await prisma.node.findMany({
    where: { id: { in: wanted }, groupId },
    select: { id: true, domainCode: true, orgUnitNodeId: true },
  });
  if (nodes.length === 0) return false;
  const scope = await nodeReadScope(req, groupId);
  if (nodes.every((n) => nodeVisible(scope, n))) return false;
  res.status(404).json({ error: 'Node not found' });
  return true;
}

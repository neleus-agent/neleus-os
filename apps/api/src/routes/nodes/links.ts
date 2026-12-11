/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — cross-domain link handlers
 * List / create / update / delete links plus graph traversal.
 */

import { Request, Response } from 'express';
import { NodeLinkType } from '@prisma/client';
import nodeService from '../../services/nodeService';
import { extractAuditContext, createNodeAuditLog } from '../../services/auditService';
import { dispatchEvent } from '../../services/domainEvents';
import { prisma, getAuthUser, authorizeDomain, denyUnreadableDomain, getAuthInfo, resolveOrgUnitScope, resolveReadableDomainCodes } from './shared';
import { privateFloorExclusion, floorRequesterFrom } from '../../services/node/privateFloor';
import { denyHiddenNode, denyHiddenTargets, readableNodeFilter } from './readGate';
import { refuseNodeWrite } from './writeGate';
import { resolveAuthorisedSet } from '../../services/search/authorisedSet';

export async function getLinksHandler(req: Request, res: Response) {
  try {
    const { id } = req.params;

    // a bare node id must be owned by the caller's tenant — otherwise a node's links
    // and connected-node metadata leak cross-tenant. 404 = existence-hiding on mismatch.
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const node = await nodeService.getNodeById(id, user.groupId);
    if (!node) {
      return res.status(404).json({ error: 'Node not found' });
    }
    if (await denyHiddenNode(req, res, user.groupId, node)) return;
    // link records carry the neighbour's name, omnitrexId and relationship note.
    if (await denyUnreadableDomain(req, res, node.domainCode)) return;

    const nodeSelect = {
      id: true,
      name: true,
      omnitrexId: true,
      domainCode: true,
      layerLevel: true,
      orgUnitNodeId: true,
      groupLayerConfig: {
        select: { code: true },
      },
    };

    // No phantom edges: filter the CONNECTED node's isActive so an active node does not list
    // links into now-archived subtree nodes (mirrors graph.ts, which only edges between active
    // nodes). For asSource the connected node is the target; for asTarget it is the source.
    const [asSource, asTarget] = await Promise.all([
      prisma.nodeLink.findMany({
        where: { sourceNodeId: id, targetNode: { isActive: true } },
        include: {
          sourceNode: { select: nodeSelect },
          targetNode: { select: nodeSelect },
          createdBy: {
            select: { id: true, firstName: true, lastName: true },
          },
        },
      }),
      prisma.nodeLink.findMany({
        where: { targetNodeId: id, sourceNode: { isActive: true } },
        include: {
          sourceNode: { select: nodeSelect },
          targetNode: { select: nodeSelect },
          createdBy: {
            select: { id: true, firstName: true, lastName: true },
          },
        },
      }),
    ]);

    // Merge and deduplicate by link ID, adding connectedNode. A link whose far end the caller may not
    // read is left out: its name and id would otherwise cross the private floor or the org-unit wall.
    const readable = await readableNodeFilter(req, user.groupId);
    const seen = new Set<string>();
    const links = [];

    for (const link of asSource) {
      if (!seen.has(link.id) && readable(link.targetNode)) {
        seen.add(link.id);
        links.push({ ...link, connectedNode: link.targetNode });
      }
    }
    for (const link of asTarget) {
      if (!seen.has(link.id) && readable(link.sourceNode)) {
        seen.add(link.id);
        links.push({ ...link, connectedNode: link.sourceNode });
      }
    }

    res.json({ links });
  } catch (error) {
    console.error('Error fetching links:', error);
    res.status(500).json({ error: 'Failed to fetch links' });
  }
}

export async function createLinkHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;

    // Fetch source node to get domain code for permission check
    const sourceNode = await nodeService.getNodeById(id, user.groupId);
    if (!sourceNode) {
      return res.status(404).json({ error: 'Source node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    // The gates of PATCH /api/nodes/:id on the source (a link can also be proposed: create_link).
    if (await refuseNodeWrite(req, res, user.groupId, [sourceNode], { makerChecker: true })) return;
    if (await denyHiddenTargets(req, res, user.groupId, [req.body?.targetNodeId])) return;

    // Check write permission for the SOURCE node's domain (two-lock aware; the source id is threaded for the accountable-human gate).
    // The far/link-target node is intentionally NOT separately domain-gated here — only the source
    // governs, the same as under the single lock.
    const authz = await authorizeDomain(req, 'write', sourceNode.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to create links in ${sourceNode.domainCode} domain`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) {
      req.actingAgentId = authz.actingAgentId;
      req.onBehalfOfUserId = authz.onBehalfOfUserId;
    }

    const { targetNodeId, notes, linkType, ordinal } = req.body;

    if (!targetNodeId) {
      return res.status(400).json({ error: 'targetNodeId is required' });
    }

    // The ORDER of an AGGREGATES edge (NodeLink.ordinal): the position of a part within the whole
    // it belongs to. A column no route can write would be an order nobody can set. Validated
    // as a non-negative integer: "3" and 3.5 would each become an order nobody can read back.
    if (ordinal !== undefined && ordinal !== null && (!Number.isInteger(ordinal) || ordinal < 0)) {
      return res.status(400).json({
        error: 'Invalid ordinal',
        message: 'ordinal must be a non-negative integer',
      });
    }

    // Optional TYPED link: validate against the NodeLinkType enum. Absent → defaults to
    // RELATES_TO at the DB layer (schema default), which is what an untyped link means.
    if (linkType !== undefined && linkType !== null && !Object.values(NodeLinkType).includes(linkType)) {
      return res.status(400).json({
        error: 'Invalid linkType',
        message: `linkType must be one of: ${Object.values(NodeLinkType).join(', ')}`,
      });
    }

    // Prevent self-links
    if (id === targetNodeId) {
      return res.status(400).json({ error: 'Cannot create a link from a node to itself' });
    }

    // Tenant isolation: the target must belong to the caller's group.
    // (Source node group was already enforced via getNodeById(id, user.groupId).)
    const targetNode = await prisma.node.findFirst({
      where: { id: targetNodeId, groupId: user.groupId },
      select: { id: true },
    });
    if (!targetNode) {
      return res.status(404).json({ error: 'Target node not found' });
    }

    // Check if link already exists (A→B). findFirst (not findUnique): the unique key is
    // [source,target,linkType], but this route keeps a one-link-per-pair UX.
    const existing = await prisma.nodeLink.findFirst({
      where: {
        sourceNodeId: id,
        targetNodeId,
      },
    });

    if (existing) {
      return res.status(409).json({ error: 'Link already exists' });
    }

    // Check if reverse link already exists (B→A) — bidirectional duplicate prevention
    const reverseExisting = await prisma.nodeLink.findFirst({
      where: {
        sourceNodeId: targetNodeId,
        targetNodeId: id,
      },
    });

    if (reverseExisting) {
      return res.status(409).json({ error: 'A link between these nodes already exists (in the reverse direction)' });
    }

    const link = await prisma.nodeLink.create({
      data: {
        sourceNodeId: id,
        targetNodeId,
        ...(linkType ? { linkType: linkType as NodeLinkType } : {}), // typed; omit → schema default RELATES_TO
        ...(ordinal != null ? { ordinal } : {}),
        notes,
        createdById: user.userId,
      },
      include: {
        targetNode: {
          select: {
            id: true,
            name: true,
            omnitrexId: true,
            domainCode: true,
          },
        },
      },
    });

    // Audit: LINKED on source node
    await createNodeAuditLog(id, 'LINKED', extractAuditContext(req), undefined, undefined, {
      targetNodeId,
      linkId: link.id,
    });

    // Announce the domain event
    dispatchEvent(user.groupId, 'node.linked', {
      linkId: link.id,
      sourceNodeId: id,
      targetNodeId,
      targetNodeName: link.targetNode.name,
      targetDomainCode: link.targetNode.domainCode,
    });

    res.status(201).json({ link });
  } catch (error: any) {
    console.error('Error creating link:', error);
    res.status(500).json({ error: error.message || 'Failed to create link' });
  }
}

export async function updateLinkHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id, linkId } = req.params;
    const { notes, linkType, ordinal } = req.body;

    // Validate optional linkType against the enum (the type is editable post-create).
    if (linkType !== undefined && linkType !== null && !Object.values(NodeLinkType).includes(linkType)) {
      return res.status(400).json({
        error: 'Invalid linkType',
        message: `linkType must be one of: ${Object.values(NodeLinkType).join(', ')}`,
      });
    }

    // Ordinal: same rule as create. `null` is meaningful here and is NOT the same as omitting the field —
    // it CLEARS the order (a re-cut that drops a shot), which is why the guard lets null through.
    if (ordinal !== undefined && ordinal !== null && (!Number.isInteger(ordinal) || ordinal < 0)) {
      return res.status(400).json({
        error: 'Invalid ordinal',
        message: 'ordinal must be a non-negative integer',
      });
    }

    // Fetch source node to get domain code for permission check
    const sourceNode = await nodeService.getNodeById(id, user.groupId);
    if (!sourceNode) {
      return res.status(404).json({ error: 'Source node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    // Walls and org-unit write scope on the source; no proposal action edits a link, so no maker-checker.
    if (await refuseNodeWrite(req, res, user.groupId, [sourceNode], { makerChecker: false })) return;
    const linkEnds = await prisma.nodeLink.findUnique({ where: { id: linkId }, select: { sourceNodeId: true, targetNodeId: true } });
    if (linkEnds && (await denyHiddenTargets(req, res, user.groupId, [linkEnds.sourceNodeId, linkEnds.targetNodeId]))) return;

    // Check write permission for the SOURCE node's domain (two-lock aware; the source id is threaded for the accountable-human gate).
    // The far/link-target node is intentionally NOT separately domain-gated — only the source governs.
    const authz = await authorizeDomain(req, 'write', sourceNode.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to edit links in ${sourceNode.domainCode} domain`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) {
      req.actingAgentId = authz.actingAgentId;
      req.onBehalfOfUserId = authz.onBehalfOfUserId;
    }

    // Verify the link exists and belongs to this node
    const existingLink = await prisma.nodeLink.findUnique({
      where: { id: linkId },
    });

    if (!existingLink || (existingLink.sourceNodeId !== id && existingLink.targetNodeId !== id)) {
      return res.status(404).json({ error: 'Link not found' });
    }

    // Update the link — notes, linkType and ordinal are editable.
    const updateData: { notes?: string | null; linkType?: NodeLinkType; ordinal?: number | null } = {};
    if (notes !== undefined) updateData.notes = notes || null;
    if (linkType) updateData.linkType = linkType as NodeLinkType;
    if (ordinal !== undefined) updateData.ordinal = ordinal === null ? null : (ordinal as number);

    const updatedLink = await prisma.nodeLink.update({
      where: { id: linkId },
      data: updateData,
      include: {
        targetNode: {
          select: {
            id: true,
            name: true,
            omnitrexId: true,
            domainCode: true,
            layerLevel: true,
            groupLayerConfig: {
              select: { code: true },
            },
          },
        },
      },
    });

    res.json({ link: updatedLink });
  } catch (error: any) {
    console.error('Error updating link:', error);
    res.status(500).json({ error: error.message || 'Failed to update link' });
  }
}

export async function deleteLinkHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id, linkId } = req.params;

    // Fetch source node to get domain code for permission check
    const sourceNode = await nodeService.getNodeById(id, user.groupId);
    if (!sourceNode) {
      return res.status(404).json({ error: 'Source node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    // The gates of PATCH /api/nodes/:id on the source (a link removal can also be proposed: remove_link).
    if (await refuseNodeWrite(req, res, user.groupId, [sourceNode], { makerChecker: true })) return;
    // The link must touch THIS node (the write is authorised on this node's domain), and neither end may
    // be hidden from the caller.
    const linkEnds = await prisma.nodeLink.findUnique({ where: { id: linkId }, select: { sourceNodeId: true, targetNodeId: true } });
    if (!linkEnds || (linkEnds.sourceNodeId !== id && linkEnds.targetNodeId !== id)) {
      return res.status(404).json({ error: 'Link not found' });
    }
    if (await denyHiddenTargets(req, res, user.groupId, [linkEnds.sourceNodeId, linkEnds.targetNodeId])) return;

    // Check write permission for the SOURCE node's domain (two-lock aware; the source id is threaded for the accountable-human gate).
    // The far/link-target node is intentionally NOT separately domain-gated — only the source governs.
    const authz = await authorizeDomain(req, 'write', sourceNode.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to delete links in ${sourceNode.domainCode} domain`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) {
      req.actingAgentId = authz.actingAgentId;
      req.onBehalfOfUserId = authz.onBehalfOfUserId;
    }

    // Capture link data before deletion for the domain event
    const linkData = await prisma.nodeLink.findUnique({
      where: { id: linkId },
      select: { id: true, sourceNodeId: true, targetNodeId: true },
    });

    await prisma.nodeLink.delete({
      where: { id: linkId },
    });

    // Audit: UNLINKED on source node
    if (linkData) {
      await createNodeAuditLog(linkData.sourceNodeId, 'UNLINKED', extractAuditContext(req), undefined, {
        targetNodeId: linkData.targetNodeId,
        linkId: linkData.id,
      });
    }

    // Announce the domain event
    if (linkData) {
      dispatchEvent(user.groupId, 'node.unlinked', {
        linkId: linkData.id,
        sourceNodeId: linkData.sourceNodeId,
        targetNodeId: linkData.targetNodeId,
      });
    }

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error deleting link:', error);
    res.status(500).json({ error: error.message || 'Failed to delete link' });
  }
}

export async function traverseLinksHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;
    const {
      direction = 'both',
      maxDepth = '3',
      includeStartNode = 'true',
    } = req.query;

    // Validate parameters
    const depth = Math.min(parseInt(maxDepth as string) || 3, 10);
    const validDirections = ['outgoing', 'incoming', 'both'];
    if (!validDirections.includes(direction as string)) {
      return res.status(400).json({ error: 'Invalid direction. Use: outgoing, incoming, or both' });
    }

    // Verify start node exists and user has access
    const startNode = await prisma.node.findFirst({
      where: { id, groupId: user.groupId },
      select: {
        id: true,
        name: true,
        omnitrexId: true,
        domainCode: true,
        statusValue: true,
        orgUnitNodeId: true,
        groupLayerConfig: {
          select: { code: true, singularLabel: true },
        },
      },
    });

    if (!startNode) {
      return res.status(404).json({ error: 'Node not found' });
    }
    if (await denyHiddenNode(req, res, user.groupId, startNode)) return;
    // gate the ANCHOR, then constrain the WALK. The BFS crosses domains, so it moves only
    // inside the caller's authorised set (tenant, org scope, the private floor, domain read
    // grants): a neighbour outside it is never visited, its edge is never returned, and nothing beyond
    // it is reached through it. Archived nodes stay walkable (walk by permission).
    if (await denyUnreadableDomain(req, res, startNode.domainCode)) return;
    const { orgUnitScopeNodeId } = getAuthInfo(req);
    const authorised = await resolveAuthorisedSet({
      groupId: user.groupId,
      orgUnitScopeNodeIds: await resolveOrgUnitScope(orgUnitScopeNodeId),
      excludeNodeIds: await privateFloorExclusion(floorRequesterFrom(req), user.groupId),
      readableDomainCodes: await resolveReadableDomainCodes(req),
      includeDeleted: true,
    });
    if (!authorised.has(startNode.id)) {
      return res.status(404).json({ error: 'Node not found' });
    }

    // Traverse links using BFS
    interface TraversalNode {
      id: string;
      name: string;
      omnitrexId: string;
      domainCode: string;
      layerCode: string | null;
      depth: number;
      pathFromStart: string[];
    }

    interface TraversalEdge {
      id: string;
      sourceId: string;
      targetId: string;
      linkType: NodeLinkType;
      notes: string | null;
    }

    const visited = new Map<string, TraversalNode>();
    const edges: TraversalEdge[] = [];
    const queue: { nodeId: string; depth: number; path: string[] }[] = [];

    // Initialize with start node
    if (includeStartNode === 'true') {
      visited.set(id, {
        id: startNode.id,
        name: startNode.name,
        omnitrexId: startNode.omnitrexId,
        domainCode: startNode.domainCode,
        layerCode: startNode.groupLayerConfig?.code || null,
        depth: 0,
        pathFromStart: [startNode.name],
      });
    }

    queue.push({ nodeId: id, depth: 0, path: [startNode.name] });

    while (queue.length > 0) {
      const current = queue.shift()!;

      if (current.depth >= depth) continue;

      // Build link query based on direction
      const linkQueries: Promise<any[]>[] = [];

      if (direction === 'outgoing' || direction === 'both') {
        linkQueries.push(
          prisma.nodeLink.findMany({
            where: {
              sourceNodeId: current.nodeId,
            },
            select: {
              id: true,
              notes: true,
              linkType: true,
              targetNode: {
                select: {
                  id: true,
                  name: true,
                  omnitrexId: true,
                  domainCode: true,
                  groupId: true,
                  groupLayerConfig: {
                    select: { code: true },
                  },
                },
              },
            },
          })
        );
      }

      if (direction === 'incoming' || direction === 'both') {
        linkQueries.push(
          prisma.nodeLink.findMany({
            where: {
              targetNodeId: current.nodeId,
            },
            select: {
              id: true,
              notes: true,
              linkType: true,
              sourceNode: {
                select: {
                  id: true,
                  name: true,
                  omnitrexId: true,
                  domainCode: true,
                  groupId: true,
                  groupLayerConfig: {
                    select: { code: true },
                  },
                },
              },
            },
          })
        );
      }

      const linkResults = await Promise.all(linkQueries);

      // Process outgoing links
      if ((direction === 'outgoing' || direction === 'both') && linkResults[0]) {
        for (const link of linkResults[0]) {
          const targetNode = link.targetNode;
          if (!targetNode || targetNode.groupId !== user.groupId || !authorised.has(targetNode.id)) continue;

          // Add edge
          edges.push({
            id: link.id,
            sourceId: current.nodeId,
            targetId: targetNode.id,
            linkType: link.linkType,
            notes: link.notes,
          });

          // Add node if not visited
          if (!visited.has(targetNode.id)) {
            const newPath = [...current.path, targetNode.name];
            visited.set(targetNode.id, {
              id: targetNode.id,
              name: targetNode.name,
              omnitrexId: targetNode.omnitrexId,
              domainCode: targetNode.domainCode,
              layerCode: targetNode.groupLayerConfig?.code || null,
              depth: current.depth + 1,
              pathFromStart: newPath,
            });
            queue.push({
              nodeId: targetNode.id,
              depth: current.depth + 1,
              path: newPath,
            });
          }
        }
      }

      // Process incoming links
      const incomingIndex = direction === 'both' ? 1 : 0;
      if ((direction === 'incoming' || direction === 'both') && linkResults[incomingIndex]) {
        for (const link of linkResults[incomingIndex]) {
          const sourceNode = link.sourceNode;
          if (!sourceNode || sourceNode.groupId !== user.groupId || !authorised.has(sourceNode.id)) continue;

          // Add edge
          edges.push({
            id: link.id,
            sourceId: sourceNode.id,
            targetId: current.nodeId,
            linkType: link.linkType,
            notes: link.notes,
          });

          // Add node if not visited
          if (!visited.has(sourceNode.id)) {
            const newPath = [...current.path, sourceNode.name];
            visited.set(sourceNode.id, {
              id: sourceNode.id,
              name: sourceNode.name,
              omnitrexId: sourceNode.omnitrexId,
              domainCode: sourceNode.domainCode,
              layerCode: sourceNode.groupLayerConfig?.code || null,
              depth: current.depth + 1,
              pathFromStart: newPath,
            });
            queue.push({
              nodeId: sourceNode.id,
              depth: current.depth + 1,
              path: newPath,
            });
          }
        }
      }

      // Safety limit
      if (visited.size > 500) break;
    }

    // Group nodes by depth for easier visualization
    const nodesByDepth: Record<number, TraversalNode[]> = {};
    for (const node of visited.values()) {
      if (!nodesByDepth[node.depth]) {
        nodesByDepth[node.depth] = [];
      }
      nodesByDepth[node.depth].push(node);
    }

    // Group nodes by domain for summary
    const nodesByDomain: Record<string, number> = {};
    for (const node of visited.values()) {
      nodesByDomain[node.domainCode] = (nodesByDomain[node.domainCode] || 0) + 1;
    }

    res.json({
      startNode: {
        id: startNode.id,
        name: startNode.name,
        omnitrexId: startNode.omnitrexId,
        domainCode: startNode.domainCode,
      },
      traversalParams: {
        direction,
        maxDepth: depth,
      },
      summary: {
        totalNodes: visited.size,
        totalEdges: edges.length,
        maxDepthReached: Math.max(...Array.from(visited.values()).map(n => n.depth)),
        nodesByDomain,
      },
      nodes: Array.from(visited.values()),
      edges,
      nodesByDepth,
    });
  } catch (error: any) {
    console.error('Error traversing links:', error);
    res.status(500).json({ error: error.message || 'Failed to traverse links' });
  }
}

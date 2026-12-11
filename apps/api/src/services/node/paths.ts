/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { prisma } from './client';
import type { AncestorPathEntry } from './types';

/**
 * Get ancestor path for a node with layer codes
 * Returns array from root to immediate parent (excludes the node itself)
 */
async function getAncestorPathWithLayerCodes(nodeId: string): Promise<AncestorPathEntry[]> {
  const ancestors: AncestorPathEntry[] = [];

  // Start with the node's parent
  const node = await prisma.node.findUnique({
    where: { id: nodeId },
    select: { parentId: true },
  });

  let currentId: string | null = node?.parentId || null;

  while (currentId) {
    const ancestor = await prisma.node.findUnique({
      where: { id: currentId },
      select: {
        id: true,
        name: true,
        omnitrexId: true,
        layerLevel: true,
        parentId: true,
        groupLayerConfig: {
          select: { code: true },
        },
      },
    });

    if (!ancestor) break;

    ancestors.unshift({
      id: ancestor.id,
      name: ancestor.name,
      omnitrexId: ancestor.omnitrexId,
      layerCode: ancestor.groupLayerConfig?.code || '',
      layerLevel: ancestor.layerLevel,
    });

    currentId = ancestor.parentId;
  }

  return ancestors;
}

/**
 * Batch get ancestor paths for multiple nodes (optimized)
 */
export async function batchGetAncestorPaths(nodeIds: string[]): Promise<Map<string, AncestorPathEntry[]>> {
  const result = new Map<string, AncestorPathEntry[]>();

  // For now, fetch individually (can optimize later with recursive CTE if needed)
  // With pagination (50 nodes max), this is acceptable
  await Promise.all(
    nodeIds.map(async (nodeId) => {
      const path = await getAncestorPathWithLayerCodes(nodeId);
      result.set(nodeId, path);
    })
  );

  return result;
}

/**
 * Get ownership path for a node via NodeLinks to ORG domain
 * Returns the ORG hierarchy (Entity > Department > Team) that owns this node
 */
async function getOwnershipPath(nodeId: string): Promise<AncestorPathEntry[]> {
  // Find the most specific ORG node linked to this node (via NodeLink)
  // We look for links from ORG nodes where this node is the target
  const ownsLinks = await prisma.nodeLink.findMany({
    where: {
      targetNodeId: nodeId,
      sourceNode: {
        domainCode: 'ORG',
      },
    },
    include: {
      sourceNode: {
        select: {
          id: true,
          name: true,
          omnitrexId: true,
          layerLevel: true,
          parentId: true,
          domainCode: true,
          groupLayerConfig: {
            select: { code: true },
          },
        },
      },
    },
    orderBy: {
      sourceNode: {
        layerLevel: 'desc', // Get most specific (deepest) first
      },
    },
  });

  if (ownsLinks.length === 0) {
    return [];
  }

  // Take the most specific owner (deepest layer level)
  const owner = ownsLinks[0].sourceNode;

  // Build the path from root to this owner
  const path: AncestorPathEntry[] = [];

  // First, get the owner's ancestor path
  const ownerAncestors = await getAncestorPathWithLayerCodes(owner.id);
  path.push(...ownerAncestors);

  // Then add the owner itself
  path.push({
    id: owner.id,
    name: owner.name,
    omnitrexId: owner.omnitrexId,
    layerCode: owner.groupLayerConfig?.code || '',
    layerLevel: owner.layerLevel,
  });

  return path;
}

/**
 * Batch get ownership paths for multiple nodes (optimized)
 */
export async function batchGetOwnershipPaths(nodeIds: string[]): Promise<Map<string, AncestorPathEntry[]>> {
  const result = new Map<string, AncestorPathEntry[]>();

  await Promise.all(
    nodeIds.map(async (nodeId) => {
      const path = await getOwnershipPath(nodeId);
      result.set(nodeId, path);
    })
  );

  return result;
}

/**
 * Get an ORG node and all its descendants (for ownership filtering)
 * When filtering by an Entity, includes all Departments and Teams under it
 */
export async function getOrgNodeAndDescendants(orgNodeId: string): Promise<string[]> {
  const result: string[] = [orgNodeId];

  // Recursively get all children
  const getChildren = async (parentIds: string[]): Promise<void> => {
    if (parentIds.length === 0) return;

    const children = await prisma.node.findMany({
      where: {
        parentId: { in: parentIds },
        domainCode: 'ORG',
      },
      select: { id: true },
    });

    if (children.length > 0) {
      const childIds = children.map(c => c.id);
      result.push(...childIds);
      await getChildren(childIds);
    }
  };

  await getChildren([orgNodeId]);
  return result;
}

/**
 * Walk UP from an ORG node to its holding root — the topmost ORG ancestor.
 * Used by the all-holding rolled-up view: a user assigned to a
 * low-level org (e.g. a department) sees the whole holding by climbing to the root
 * and then taking everything beneath it. Stays inside the ORG domain and stops at
 * the first non-ORG parent or the tree root; a `seen` set guards against a cycle.
 */
export async function getOrgRootId(orgNodeId: string): Promise<string> {
  let currentId = orgNodeId;
  const seen = new Set<string>([currentId]);
  // Walk up parentId, staying inside the ORG domain, until the top ORG ancestor.
  while (true) {
    const current: { parentId: string | null } | null = await prisma.node.findUnique({
      where: { id: currentId },
      select: { parentId: true },
    });
    if (!current || !current.parentId) break;
    const parent: { id: string; domainCode: string } | null = await prisma.node.findUnique({
      where: { id: current.parentId },
      select: { id: true, domainCode: true },
    });
    if (!parent || parent.domainCode !== 'ORG' || seen.has(parent.id)) break;
    seen.add(parent.id);
    currentId = parent.id;
  }
  return currentId;
}

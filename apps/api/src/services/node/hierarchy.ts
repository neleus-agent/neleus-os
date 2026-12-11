/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { prisma } from './client';
import layerService from '../layerService';
import type { HierarchyOption, HierarchyOptions } from './types';

// ============================================
// HIERARCHY VALIDATION
// ============================================

/**
 * Centralized parent-child hierarchy validation.
 * Used by createNode, updateNode, and moveNode.
 */
export async function validateParentChild(params: {
  childNodeId?: string;
  childLayerLevel: number;
  childDomainCode: string;
  childGroupId: string;
  newParentId: string | null;
}): Promise<void> {
  const { childNodeId, childLayerLevel, childDomainCode, childGroupId, newParentId } = params;

  if (newParentId !== null) {
    // Self-reference check
    if (childNodeId && newParentId === childNodeId) {
      throw new Error('Invalid hierarchy: a node cannot be its own parent');
    }

    // Fetch parent node — scoped to the child's group (tenant isolation:
    // a parent in another group must be treated as not found)
    const parent = await prisma.node.findFirst({
      where: { id: newParentId, groupId: childGroupId },
      select: { layerLevel: true, domainCode: true },
    });

    if (!parent) {
      throw new Error('Parent node not found');
    }

    // Parent must be strictly higher in hierarchy (lower layer number)
    if (parent.layerLevel >= childLayerLevel) {
      throw new Error('Invalid hierarchy: parent must be at a higher level than child');
    }

    // Same domain check
    if (parent.domainCode !== childDomainCode) {
      throw new Error('Invalid hierarchy: parent and child must be in the same domain');
    }

    // Circular reference check (only for existing nodes, not creates)
    if (childNodeId) {
      const descendantIds = await getNodeDescendants(childNodeId, 50);
      if (descendantIds.includes(newParentId)) {
        throw new Error('Invalid hierarchy: circular reference detected — cannot set a descendant as parent');
      }
    }
  } else {
    // Removing parent — only allowed for root-layer nodes
    const isRoot = await layerService.isRootLayer(childGroupId, childDomainCode, childLayerLevel);
    if (!isRoot) {
      throw new Error('Invalid hierarchy: non-root nodes must have a parent');
    }
  }
}

// ============================================
// NODE HIERARCHY
// ============================================

/**
 * Get node ancestors (path to root)
 */
export async function getNodeAncestors(nodeId: string) {
  type AncestorNode = { id: string; name: string; omnitrexId: string; layerLevel: number; parentId: string | null };
  const ancestors: Array<Omit<AncestorNode, 'parentId'>> = [];

  let currentId: string | null = nodeId;

  while (currentId) {
    const foundNode: AncestorNode | null = await prisma.node.findUnique({
      where: { id: currentId },
      select: {
        id: true,
        name: true,
        omnitrexId: true,
        layerLevel: true,
        parentId: true,
      },
    });

    if (!foundNode || foundNode.id === nodeId) {
      currentId = foundNode?.parentId || null;
      continue;
    }

    ancestors.unshift({
      id: foundNode.id,
      name: foundNode.name,
      omnitrexId: foundNode.omnitrexId,
      layerLevel: foundNode.layerLevel,
    });

    currentId = foundNode.parentId;
  }

  return ancestors;
}

/**
 * Get node descendants (all children recursively)
 */
export async function getNodeDescendants(
  nodeId: string,
  maxDepth: number = 10,
  /** When given, a child outside the caller's authorised set is neither returned nor
   *  walked through. Omitted by system walks (lifecycle cascades), which must reach every descendant. */
  within?: (id: string) => boolean
): Promise<string[]> {
  const descendants: string[] = [];
  const queue: Array<{ id: string; depth: number }> = [{ id: nodeId, depth: 0 }];

  while (queue.length > 0) {
    const current = queue.shift()!;

    if (current.depth >= maxDepth) continue;

    const children = await prisma.node.findMany({
      where: {
        parentId: current.id,
        isActive: true,
      },
      select: { id: true },
    });

    for (const child of children) {
      if (within && !within(child.id)) continue;
      descendants.push(child.id);
      queue.push({ id: child.id, depth: current.depth + 1 });
    }
  }

  return descendants;
}

// ============================================
// HIERARCHY FILTER OPTIONS
// ============================================

/**
 * Get hierarchy options for filters
 * Returns entities, departments, and teams from the ORG domain with node counts
 */
export async function getHierarchyOptions(groupId: string, _domainCode?: string, excludeNodeIds?: string[]): Promise<HierarchyOptions> {
  // Get ORG nodes grouped by layer code for hierarchy filters
  // Entity = ENTY (level 2), Department = DEPT (level 5), Team = TEAM (level 6)

  // Get all active ORG nodes
  const orgNodes = await prisma.node.findMany({
    where: {
      groupId,
      domainCode: 'ORG',
      isActive: true,
      // Hide the private-floor (Personal) subtree from enumeration.
      ...(excludeNodeIds?.length ? { id: { notIn: excludeNodeIds } } : {}),
    },
    select: {
      id: true,
      name: true,
      parentId: true,
      groupLayerConfig: {
        select: { code: true },
      },
      _count: {
        select: { children: true },
      },
    },
  });

  // If a specific domain is provided, count nodes in that domain that have these ORG nodes as ancestors
  // For now, we'll just return counts of children within ORG

  const entities: HierarchyOption[] = [];
  const departments: HierarchyOption[] = [];
  const teams: HierarchyOption[] = [];

  for (const node of orgNodes) {
    const option: HierarchyOption = {
      id: node.id,
      name: node.name,
      count: node._count.children,
      parentId: node.parentId,
    };

    const layerCode = node.groupLayerConfig?.code;
    if (layerCode === 'ENTY') {
      entities.push(option);
    } else if (layerCode === 'DEPT') {
      departments.push(option);
    } else if (layerCode === 'TEAM') {
      teams.push(option);
    }
  }

  // Sort by name
  entities.sort((a, b) => a.name.localeCompare(b.name));
  departments.sort((a, b) => a.name.localeCompare(b.name));
  teams.sort((a, b) => a.name.localeCompare(b.name));

  return { entities, departments, teams };
}

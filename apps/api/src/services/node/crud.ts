/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { prisma } from './client';
import { resolveDefaultDomainHead, PermissionError } from '../permissionService';
import { dispatchEvent } from '../domainEvents';
import { validateStatusValue, getFirstStatus } from '../statusConfigService';
import { createNodeAuditLog, logNodeChanges } from '../auditService';
import { generateOmnitrexId, createNodeExtension } from './helpers';
import { validateParentChild } from './hierarchy';
import { NODE_UPDATE_SELECT } from './fieldRegistry';
import type { CreateNodeInput, UpdateNodeInput } from './types';

/** A create the caller can fix by changing its input: the route answers it 400, not as a server failure. */
export class NodeValidationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'NodeValidationError';
  }
}

/**
 * Create a new node
 */
export async function createNode(input: CreateNodeInput) {
  // Get the layer config to get the layer code and domain config
  const layerConfig = await prisma.groupLayerConfig.findUnique({
    where: { id: input.groupLayerConfigId },
    include: {
      groupDomainConfig: {
        select: { goldenSource: true },
      },
    },
  });

  if (!layerConfig) {
    throw new Error('Layer configuration not found');
  }

  // Validate parent-child relationship
  await validateParentChild({
    childLayerLevel: input.layerLevel,
    childDomainCode: input.domainCode,
    childGroupId: input.groupId,
    newParentId: input.parentId ?? null,
  });

  // Generate the node ID
  const omnitrexId = await generateOmnitrexId(
    input.groupId,
    input.domainCode,
    layerConfig.code
  );

  // Determine sourceId based on golden source setting
  // If OMNITREX is golden source, sourceId = omnitrexId
  // If EXTERNAL is golden source, sourceId is provided by user (required)
  const goldenSource = layerConfig.groupDomainConfig?.goldenSource || 'EXTERNAL';
  let sourceId: string;

  if (goldenSource === 'OMNITREX') {
    sourceId = omnitrexId;
  } else {
    if (!input.sourceId) {
      throw new Error('Source ID is required when golden source is EXTERNAL');
    }
    sourceId = input.sourceId;
  }

  // Enforce mandatory orgUnitNodeId
  const isOrgDomain = input.domainCode === 'ORG';
  if (!isOrgDomain && !input.orgUnitNodeId) {
    throw new NodeValidationError(
      'ORG_UNIT_REQUIRED',
      `A ${input.domainCode} record must belong to an organisation unit: pass orgUnitNodeId (an ORG record of this tenant)`
    );
  }
  // The unit must exist: without this an id that names no record reached the insert and came back as a
  // database error. Same rule as on update (an active ORG record), scoped to the caller's tenant.
  if (!isOrgDomain) {
    const orgUnit = typeof input.orgUnitNodeId === 'string'
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (one caller-named id, existence only; the route's read wall ran first)
      ? await prisma.node.findFirst({ where: { id: input.orgUnitNodeId, groupId: input.groupId, domainCode: 'ORG', isActive: true }, select: { id: true } })
      : null;
    if (!orgUnit) {
      throw new NodeValidationError('ORG_UNIT_NOT_FOUND', 'orgUnitNodeId must name an active ORG record of this tenant');
    }
  }

  // Enforce accountability at MINT: record a live accountable human on headId at create
  // time rather than leaving it null and relying on the per-read domain-owner fallback (which resolves
  // silently and writes nothing — masking ownerless nodes as PASS). If the caller supplies headId, honour
  // it; otherwise derive it from the domain seat (the SAME humanOwnerId resolveAccountableHuman would
  // fall back to) and WRITE it, so accountability is a recorded fact, not a resolved-on-demand coincidence.
  let resolvedHeadId: string | null = input.headId ?? null;
  if (resolvedHeadId == null) {
    resolvedHeadId = await resolveDefaultDomainHead(input.groupId, input.domainCode);
  }

  // Belt to can()'s create-side accountability gate: an AGENT-context create that still resolves no accountable
  // human refuses HERE too, so routes that reach createNode without threading the create context to
  // authorizeDomain (import, bulk, future lanes) cannot mint the frozen-at-birth node either. Same
  // resolver as the gate, so they cannot disagree. Human-direct creates (no agentId) are untouched.
  if (resolvedHeadId == null && input.agentId) {
    throw new PermissionError(
      'NO_ACCOUNTABLE_HUMAN',
      `Agent-context create in ${input.domainCode} resolves no live accountable human — supply headId or seat the domain`
    );
  }

  // Resolve statusValue via unified status system
  const scopeKey = input.groupLayerConfigId;
  let resolvedStatusValue: string;
  if (input.statusValue) {
    // Validate against StatusConfig
    const isValid = await validateStatusValue(input.groupId, scopeKey, input.statusValue);
    if (!isValid) {
      throw new Error(`Invalid status "${input.statusValue}" for this layer. Use GET /api/status-configs?scopeKey=${scopeKey} to see available options.`);
    }
    resolvedStatusValue = input.statusValue;
  } else {
    // Use first status by sortOrder from StatusConfig
    const firstStatus = await getFirstStatus(input.groupId, scopeKey);
    resolvedStatusValue = firstStatus?.value ?? 'ACTIVE';
  }

  // Create the node (ORG nodes use a two-step create to self-reference orgUnitNodeId)
  const nodeInclude = {
    parent: { select: { id: true, name: true, omnitrexId: true, sourceId: true } },
    orgUnit: { select: { id: true, name: true, omnitrexId: true } },
    head: { select: { id: true, firstName: true, lastName: true, email: true, avatarUrl: true } },
    createdBy: { select: { id: true, firstName: true, lastName: true } },
    modifiedBy: { select: { id: true, firstName: true, lastName: true } },
    _count: { select: { children: true } },
  };

  let node;
  try {
    if (isOrgDomain) {
      // ORG nodes: create first, then set orgUnitNodeId = self
      node = await prisma.$transaction(async (tx) => {
        const created = await tx.node.create({
          data: {
            omnitrexId,
            groupId: input.groupId,
            groupLayerConfigId: input.groupLayerConfigId,
            domainCode: input.domainCode,
            layerLevel: input.layerLevel,
            layerCode: layerConfig.code,
            parentId: input.parentId,
            name: input.name,
            sourceId,
            sourceSystem: input.sourceSystem,
            description: input.description,
            notes: input.notes,
            region: input.region,
            ...(input.recordClass ? { recordClass: input.recordClass } : {}),
            // orgUnitNodeId left null temporarily
            headId: resolvedHeadId,
            assigneeId: input.assigneeId,
            delegateId: input.delegateId,
            agentAssigneeId: input.agentAssigneeId,
            agentSecondaryId: input.agentSecondaryId,
            statusValue: resolvedStatusValue,
            createdById: input.createdById,
            modifiedById: input.createdById,
          },
        });

        // Set self-reference
        return tx.node.update({
          where: { id: created.id },
          data: { orgUnitNodeId: created.id },
          include: nodeInclude,
        });
      });
    } else {
      node = await prisma.node.create({
        data: {
          omnitrexId,
          groupId: input.groupId,
          groupLayerConfigId: input.groupLayerConfigId,
          domainCode: input.domainCode,
          layerLevel: input.layerLevel,
          layerCode: layerConfig.code,
          parentId: input.parentId,
          name: input.name,
          sourceId,
          sourceSystem: input.sourceSystem,
          description: input.description,
          notes: input.notes,
          region: input.region,
          ...(input.recordClass ? { recordClass: input.recordClass } : {}),
          orgUnitNodeId: input.orgUnitNodeId,
          headId: resolvedHeadId,
          assigneeId: input.assigneeId,
          delegateId: input.delegateId,
          agentAssigneeId: input.agentAssigneeId,
          agentSecondaryId: input.agentSecondaryId,
          statusValue: resolvedStatusValue,
          createdById: input.createdById,
          modifiedById: input.createdById,
        },
        include: nodeInclude,
      });
    }
  } catch (err: any) {
    if (err?.code === 'P2002') {
      const target = err.meta?.target;
      if (Array.isArray(target) && target.includes('omnitrexId')) {
        throw new Error(`A node with ID ${omnitrexId} already exists. Please try again.`, { cause: err });
      }
      if (Array.isArray(target) && target.includes('sourceId')) {
        throw new Error(`A node with source ID "${sourceId}" already exists in this domain.`, { cause: err });
      }
      throw new Error('A node with these details already exists.', { cause: err });
    }
    throw err;
  }

  // Create extension if layer has one
  if (layerConfig.extensionType) {
    await createNodeExtension(node.id, layerConfig.extensionType);
  }

  // Log creation in audit trail
  await createNodeAuditLog(node.id, 'CREATED', {
    userId: input.createdById,
    groupId: input.groupId,
    apiKeyId: input.apiKeyId,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    aiGenerated: input.aiGenerated,
    aiModel: input.aiModel,
    aiSessionId: input.aiSessionId,
    agentId: input.agentId,
    onBehalfOfUserId: input.onBehalfOfUserId,
  });

  // Announce the domain event
  dispatchEvent(input.groupId, 'node.created', {
    id: node.id,
    omnitrexId: node.omnitrexId,
    name: node.name,
    domainCode: input.domainCode,
    layerLevel: input.layerLevel,
  });

  return node;
}

/**
 * Update a node
 */
export async function updateNode(nodeId: string, input: UpdateNodeInput) {
  // Get current data for audit comparison. The select comes from the one canonical
  // registry (NODE_UPDATE_SELECT = audited fields + validation-context fields) so it cannot drift
  // from fieldsToTrack — a tracked-but-unselected field would otherwise log a false null → value.
  const currentNode = await prisma.node.findUnique({
    where: { id: nodeId },
    select: NODE_UPDATE_SELECT,
  });

  if (!currentNode) {
    throw new Error('Node not found');
  }

  // Validate orgUnitNodeId references an ORG domain node
  if (input.orgUnitNodeId) {
    const orgNode = await prisma.node.findFirst({
      where: { id: input.orgUnitNodeId, groupId: currentNode.groupId, domainCode: 'ORG', isActive: true },
      select: { id: true },
    });
    if (!orgNode) {
      throw new Error('orgUnitNodeId must reference an active node in the ORG domain');
    }
  }

  // Prevent clearing orgUnitNodeId on non-ORG nodes
  if ('orgUnitNodeId' in input && input.orgUnitNodeId === null && currentNode.domainCode !== 'ORG') {
    throw new Error('orgUnitNodeId cannot be cleared on non-ORG domain nodes');
  }

  // Validate parent-child relationship if parentId is changing
  if ('parentId' in input && input.parentId !== currentNode.parentId) {
    await validateParentChild({
      childNodeId: nodeId,
      childLayerLevel: currentNode.layerLevel,
      childDomainCode: currentNode.domainCode,
      childGroupId: currentNode.groupId,
      newParentId: input.parentId ?? null,
    });
  }

  // Separate audit context from update data
  const { ipAddress, userAgent, apiKeyId, modifiedById, aiGenerated, aiModel, aiSessionId, agentId, onBehalfOfUserId, ...updateData } = input;

  // Unified status: statusValue is the source of truth
  if (updateData.statusValue) {
    // Validate against StatusConfig
    const isValid = await validateStatusValue(currentNode.groupId, currentNode.groupLayerConfigId, updateData.statusValue);
    if (!isValid) {
      throw new Error(`Invalid status "${updateData.statusValue}" for this layer.`);
    }
  }

  let updatedNode;
  try {
    updatedNode = await prisma.node.update({
    where: { id: nodeId },
    data: {
      ...updateData,
      modifiedById,
      updatedAt: new Date(),
    },
    include: {
      parent: { select: { id: true, name: true, omnitrexId: true, sourceId: true } },
      orgUnit: { select: { id: true, name: true, omnitrexId: true } },
      head: { select: { id: true, firstName: true, lastName: true, email: true, avatarUrl: true } },
      assignee: { select: { id: true, firstName: true, lastName: true, email: true } },
      delegate: { select: { id: true, firstName: true, lastName: true, email: true } },
      modifiedBy: { select: { id: true, firstName: true, lastName: true } },
      groupLayerConfig: {
        select: {
          id: true,
          code: true,
          singularLabel: true,
        },
      },
      _count: {
        select: { children: true },
      },
    },
    });
  } catch (err: any) {
    // FK violation: a referenced entity (owner/head, assignee, delegate, parent, org unit) doesn't exist
    // or is the wrong type — e.g. headId must be a User, never an agent. Throw a CLEAN message; never
    // let the raw Prisma error propagate (it leaks the source file path + table/constraint names).
    if (err?.code === 'P2003') {
      const raw = err?.meta?.field_name ? String(err.meta.field_name) : '';
      const field = raw ? raw.replace(/^Node_/, '').replace(/_fkey$/, '') : 'a referenced field';
      throw new Error(`Invalid reference: ${field} must point to an existing, valid record (e.g. headId must be a User, not an agent).`, { cause: err });
    }
    throw err;
  }

  // Log changes to audit trail
  await logNodeChanges(nodeId, currentNode, updateData, {
    userId: modifiedById,
    groupId: currentNode.groupId,
    apiKeyId,
    ipAddress,
    userAgent,
    aiGenerated,
    aiModel,
    aiSessionId,
    agentId,
    onBehalfOfUserId,
  });

  // Announce the domain event
  dispatchEvent(currentNode.groupId, 'node.updated', {
    id: nodeId,
    name: updatedNode.name,
    domainCode: currentNode.domainCode,
    changes: Object.keys(updateData),
  });

  return updatedNode;
}

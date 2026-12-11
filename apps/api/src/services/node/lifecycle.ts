/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { ExtensionType } from '@prisma/client';
import { prisma } from './client';
import { dispatchEvent } from '../domainEvents';
import { resolveRestoreStatusValue } from '../statusConfigService';
import { createNodeAuditLog, type AuditLogContext } from '../auditService';
import { getNodeDescendants, validateParentChild } from './hierarchy';
import { extensionTableDelegate, extensionTableFor } from './extensionTables';

/**
 * Soft delete a node (archive)
 */
export async function archiveNode(
  nodeId: string,
  modifiedById: string,
  // agentId/onBehalfOfUserId thread the OmniVault dual-principal provenance onto the ARCHIVED
  // audit row (mirror of the edit path) so agent authorship is not lost. `reason` is an optional
  // GUI-supplied note; when absent the audit row is byte-identical to before.
  context?: {
    apiKeyId?: string;
    ipAddress?: string;
    userAgent?: string;
    agentId?: string;
    onBehalfOfUserId?: string;
    reason?: string;
  }
) {
  // Archive: set isActive=false, keep current statusValue unchanged
  const node = await prisma.node.update({
    where: { id: nodeId },
    data: {
      isActive: false,
      modifiedById,
      updatedAt: new Date(),
    },
  });

  // Log archive action. The optional reason rides on the existing fieldName/newValue columns
  // ('reason' → the note) — no schema change; omitted entirely when no reason is supplied.
  await createNodeAuditLog(
    nodeId,
    'ARCHIVED',
    {
      userId: modifiedById,
      groupId: node.groupId,
      apiKeyId: context?.apiKeyId,
      ipAddress: context?.ipAddress,
      userAgent: context?.userAgent,
      agentId: context?.agentId,
      onBehalfOfUserId: context?.onBehalfOfUserId,
    },
    context?.reason ? 'reason' : undefined,
    undefined,
    context?.reason ?? undefined
  );

  // Announce the domain event
  dispatchEvent(node.groupId, 'node.archived', {
    id: nodeId,
    name: node.name,
    domainCode: node.domainCode,
  });

  return node;
}

/**
 * Restore an archived node
 */
export async function restoreNode(
  nodeId: string,
  modifiedById: string,
  // undefined = keep the pre-archive statusValue (archive never touches it).
  // An explicit value is validated against the scope's StatusConfig vocabulary and refused
  // when absent from it — restore must never mint status vocabulary.
  newStatus?: string,
  context?: { apiKeyId?: string; ipAddress?: string; userAgent?: string }
) {
  const currentNode = await prisma.node.findUnique({
    where: { id: nodeId },
    select: { groupId: true, groupLayerConfigId: true, statusValue: true },
  });
  if (!currentNode) {
    throw new Error('Node not found');
  }
  const restoreValue = await resolveRestoreStatusValue(currentNode, newStatus);

  const node = await prisma.node.update({
    where: { id: nodeId },
    data: {
      isActive: true,
      statusValue: restoreValue,
      modifiedById,
      updatedAt: new Date(),
    },
  });

  // Log restore action
  await createNodeAuditLog(nodeId, 'RESTORED', {
    userId: modifiedById,
    groupId: node.groupId,
    apiKeyId: context?.apiKeyId,
    ipAddress: context?.ipAddress,
    userAgent: context?.userAgent,
  });

  // Announce the domain event
  dispatchEvent(node.groupId, 'node.restored', {
    id: nodeId,
    name: node.name,
    domainCode: node.domainCode,
    newStatus: newStatus,
  });

  return node;
}

/**
 * Collect every node ID an archive/delete of `nodeId` would touch: the node itself plus
 * (optionally) all of its active descendants. SINGLE SOURCE OF TRUTH for the delete subtree —
 * reused by hardDeleteNode AND the cascade preview so the two can never drift apart.
 */
export async function collectDeleteSubtreeIds(
  nodeId: string,
  deleteDescendants: boolean = true
): Promise<string[]> {
  const ids: string[] = [nodeId];
  if (deleteDescendants) {
    const descendantIds = await getNodeDescendants(nodeId, 100);
    ids.push(...descendantIds);
  }
  return ids;
}

/**
 * Read-only cascade blast-radius preview for an archive/delete of `nodeId`'s subtree.
 * Returns the count of ACTIVE nodes in the subtree and the count of non-soft-deleted
 * NodeAttachments across them — i.e. the evidence that the (now soft) cascade would HIDE.
 * Mutates nothing; drives both the confirm-gate (409) and the UI "are you sure?" warning.
 */
export async function getDeleteCascadePreview(
  nodeId: string,
  deleteDescendants: boolean = true
): Promise<{ nodeCount: number; attachmentCount: number }> {
  const nodeIds = await collectDeleteSubtreeIds(nodeId, deleteDescendants);
  const [nodeCount, attachmentCount] = await Promise.all([
    prisma.node.count({ where: { id: { in: nodeIds }, isActive: true } }),
    prisma.nodeAttachment.count({ where: { nodeId: { in: nodeIds }, deletedAt: null } }),
  ]);
  return { nodeCount, attachmentCount };
}

/**
 * Aggregate cascade preview across MULTIPLE roots (bulk delete). Subtrees may overlap, so
 * union the node IDs before counting (never double-count a shared descendant).
 */
export async function getDeleteCascadePreviewMany(
  nodeIds: string[]
): Promise<{ nodeCount: number; attachmentCount: number }> {
  const union = new Set<string>();
  for (const id of nodeIds) {
    for (const sid of await collectDeleteSubtreeIds(id, true)) union.add(sid);
  }
  const ids = [...union];
  if (ids.length === 0) return { nodeCount: 0, attachmentCount: 0 };
  const [nodeCount, attachmentCount] = await Promise.all([
    prisma.node.count({ where: { id: { in: ids }, isActive: true } }),
    prisma.nodeAttachment.count({ where: { nodeId: { in: ids }, deletedAt: null } }),
  ]);
  return { nodeCount, attachmentCount };
}

/**
 * "Delete" a node and its whole subtree (ADMIN only).
 * Nothing governed is hard-destroyed — this ARCHIVES the subtree:
 * - Nodes are soft-deleted (isActive=false)
 * - Attachments are soft-deleted (deletedAt tombstone) + a DETACHED audit row; bytes are retained
 * - Extensions, node links and custom-field values are PRESERVED (subordinate frozen-record data)
 * - A DELETED audit row is written per node (survives via SetNull on nodeId)
 * - All descendant nodes are archived (recursively)
 * (Name kept as hardDeleteNode for call-site stability; the behaviour is soft.)
 */
export async function hardDeleteNode(
  nodeId: string,
  options?: { deleteDescendants?: boolean },
  context?: AuditLogContext
): Promise<{ deletedCount: number; deletedIds: string[] }> {
  const deleteDescendants = options?.deleteDescendants ?? true;
  const deletedIds: string[] = [];

  // Capture node data before deletion for the domain event + audit
  const nodeForEvent = await prisma.node.findUnique({
    where: { id: nodeId },
    select: { id: true, name: true, omnitrexId: true, domainCode: true, groupId: true },
  });

  // Get all node IDs to delete (including descendants if requested) — shared traversal.
  const nodeIdsToDelete = await collectDeleteSubtreeIds(nodeId, deleteDescendants);

  // Soft-delete (archive) the whole subtree in a transaction:
  // nothing governed is ever hard-destroyed. Nodes are set isActive=false; attachments get a
  // tombstone + DETACHED audit; extensions, node links and custom-field values are subordinate
  // governed data and are PRESERVED as part of the frozen record (list/graph queries filter isActive).
  await prisma.$transaction(async (tx) => {
    // Snapshot every node in the subtree up-front (id + identity + group); reused by both audit trails.
    const nodesSnapshot = await tx.node.findMany({
      where: { id: { in: nodeIdsToDelete } },
      select: { id: true, name: true, omnitrexId: true, domainCode: true, groupId: true },
    });
    const groupByNodeId = new Map(nodesSnapshot.map((n) => [n.id, n.groupId]));

    // 1. Log a DELETED audit row per node BEFORE archiving (audit survives via SetNull on nodeId).
    if (context) {
      for (const n of nodesSnapshot) {
        await createNodeAuditLog(
          n.id,
          'DELETED',
          { ...context, groupId: n.groupId },
          undefined,
          { name: n.name, omnitrexId: n.omnitrexId, domainCode: n.domainCode },
          undefined,
          tx
        );
      }
    }

    // 2. Attachments → SOFT-delete. Tombstone each not-already-deleted attachment and write a
    //    DETACHED audit row. Evidence bytes are NEVER destroyed (no storage.delete, no deleteMany).
    const attachmentsToDetach = await tx.nodeAttachment.findMany({
      where: { nodeId: { in: nodeIdsToDelete }, deletedAt: null },
      select: { id: true, nodeId: true, fileName: true, storagePath: true },
    });
    for (const att of attachmentsToDetach) {
      await tx.nodeAttachment.update({
        where: { id: att.id },
        data: { deletedAt: new Date(), deletedById: context?.userId },
      });
      if (context) {
        await createNodeAuditLog(
          att.nodeId,
          'DETACHED',
          { ...context, groupId: groupByNodeId.get(att.nodeId) ?? context.groupId },
          'attachment',
          { attachmentId: att.id, fileName: att.fileName, storagePath: att.storagePath },
          undefined,
          tx
        );
      }
    }

    // 3. Nodes → SOFT-delete (archive). Extensions, node links and custom-field values are left
    //    intact as subordinate governed data of the archived node (frozen record).
    await tx.node.updateMany({
      where: { id: { in: nodeIdsToDelete } },
      data: context ? { isActive: false, modifiedById: context.userId } : { isActive: false },
    });
    for (const n of nodesSnapshot) deletedIds.push(n.id);
  });

  // Announce the domain event after successful deletion
  if (nodeForEvent) {
    dispatchEvent(nodeForEvent.groupId, 'node.deleted', {
      id: nodeForEvent.id,
      name: nodeForEvent.name,
      omnitrexId: nodeForEvent.omnitrexId,
      domainCode: nodeForEvent.domainCode,
      deletedCount: deletedIds.length,
      deletedIds,
    });
  }

  return {
    deletedCount: deletedIds.length,
    deletedIds,
  };
}

/**
 * Permanently delete multiple nodes (ADMIN only)
 */
export async function hardDeleteNodes(
  nodeIds: string[],
  context?: AuditLogContext
): Promise<{ deletedCount: number; deletedIds: string[] }> {
  const deletedIds: string[] = [];

  // Process each node (this handles descendants automatically)
  for (const nodeId of nodeIds) {
    const result = await hardDeleteNode(nodeId, { deleteDescendants: true }, context);
    deletedIds.push(...result.deletedIds);
  }

  // Remove duplicates (in case descendants overlapped)
  const uniqueDeletedIds = [...new Set(deletedIds)];

  return {
    deletedCount: uniqueDeletedIds.length,
    deletedIds: uniqueDeletedIds,
  };
}

/**
 * Move a node to a different parent
 */
export async function moveNode(
  nodeId: string,
  newParentId: string | null,
  modifiedById: string,
  context?: AuditLogContext
) {
  const node = await prisma.node.findUnique({
    where: { id: nodeId },
    select: { layerLevel: true, domainCode: true, groupId: true, parentId: true },
  });

  if (!node) {
    throw new Error('Node not found');
  }

  const oldParentId = node.parentId;

  await validateParentChild({
    childNodeId: nodeId,
    childLayerLevel: node.layerLevel,
    childDomainCode: node.domainCode,
    childGroupId: node.groupId,
    newParentId,
  });

  const updatedNode = await prisma.node.update({
    where: { id: nodeId },
    data: {
      parentId: newParentId,
      modifiedById,
      updatedAt: new Date(),
    },
  });

  // Log move action
  if (context) {
    await createNodeAuditLog(
      nodeId,
      'MOVED',
      { ...context, groupId: node.groupId },
      'parentId',
      oldParentId,
      newParentId
    );
  }

  return updatedNode;
}

/**
 * Update a node's extension data
 * Uses upsert to create the extension record if it doesn't exist
 */
/** A refused extension payload: the caller's input, answered as a 400. */
export class ExtensionDataError extends Error {
  constructor(message: string) { super(message); this.name = 'ExtensionDataError'; }
}

const NESTED_WRITE_OPS = new Set(['create', 'createMany', 'connect', 'connectOrCreate', 'update', 'updateMany',
  'upsert', 'delete', 'deleteMany', 'disconnect', 'set']);

/**
 * An extension payload writes the extension row's own columns, and only for the node in the path: the row's
 * keys (id, nodeId) and the relation to its node are not the caller's, and a nested write (an object carrying
 * a Prisma write operator) would reach another table past every wall. Throws ExtensionDataError.
 */
export function assertExtensionData(data: Record<string, any>): void {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ExtensionDataError('data must be an object of field values');
  for (const [k, v] of Object.entries(data)) {
    if (k === 'id' || k === 'nodeId' || k === 'node') throw new ExtensionDataError(`data may not set "${k}"`);
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)
      && Object.keys(v).some((op) => NESTED_WRITE_OPS.has(op))) {
      throw new ExtensionDataError(`data.${k} is a nested write, which is not allowed`);
    }
  }
}

/**
 * Fields of an extension row that record a human decision: accepting a risk, closing a finding, and judging a
 * control effective. An agent or API key may not set them (the value EFFECTIVE only, for the control fields).
 * Returns the refused field, or null.
 */
export function machineExtensionRefusal(extensionType: string, data: Record<string, any>): string | null {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(data, k);
  if (extensionType === 'RISK') {
    for (const k of ['riskAccepted', 'acceptedById', 'acceptedDate']) if (has(k)) return k;
  }
  if (extensionType === 'FINDING' && has('closedDate')) return 'closedDate';
  if (extensionType === 'CONTROL') {
    for (const k of ['designEffectiveness', 'operatingEffectiveness']) if (has(k) && data[k] === 'EFFECTIVE') return k;
  }
  return null;
}

export async function updateNodeExtension(
  nodeId: string,
  extensionType: ExtensionType,
  data: Record<string, any>,
  context?: AuditLogContext
) {
  const extensionMap: Partial<Record<ExtensionType, any>> = {
    LEGAL: prisma.nodeLegalEntityInfo,
    PROCESS: prisma.nodeProcessInfo,
    ASSET: prisma.nodeAssetInfo,
    VENDOR: prisma.nodeVendorInfo,
    RISK: prisma.nodeRiskInfo,
    CONTROL: prisma.nodeControlInfo,
    INCIDENT: prisma.nodeIncidentInfo,
    AUDIT: prisma.nodeAuditInfo,
    PROJECT: prisma.nodeProjectInfo,
    TRAINING: prisma.nodeTrainingInfo,
    POLICY: prisma.nodePolicyInfo,
    DATA: prisma.nodeDataInfo,
    CUSTOMER: prisma.nodeCustomerInfo,
    PRODUCT: prisma.nodeProductInfo,
    PORTFOLIO: prisma.nodePortfolioInfo,
    REPORT: prisma.nodeReportInfo,
    FINDING: prisma.nodeFindingInfo,
    INDICATOR: prisma.nodeIndicatorInfo,
  };

  // A type with no table (neither in the core nor registered by an extension) is refused as an unknown
  // extension type: the honest answer, not a silently-dropped payload.
  const table = extensionMap[extensionType] ? undefined : extensionTableFor(extensionType);
  const model = extensionMap[extensionType] ?? (table ? extensionTableDelegate(table) : null);
  if (!model) {
    throw new Error(`Unknown extension type: ${extensionType}`);
  }

  assertExtensionData(data);
  // Use upsert to create the extension record if it doesn't exist
  const result = model.upsert({
    where: { nodeId },
    update: data,
    create: { ...data, nodeId },
  });

  // Log extension update
  if (context) {
    await createNodeAuditLog(
      nodeId,
      'UPDATED',
      context,
      `extension:${extensionType}`,
      undefined,
      data
    );
  }

  return result;
}

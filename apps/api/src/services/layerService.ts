/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Layer Service
 * Handles operations for Layer Configurations and Layer Lifecycle Management
 */

import { ExtensionType } from '@prisma/client';
import { createPrismaClient } from '../lib/prismaFactory';
import { seedStatusConfigsForLayer } from './statusConfigService';
import { createNodeAuditLog, type AuditLogContext } from './auditService';
import { nullSafeNot } from '../utils/nullSafeNot';

const prisma = createPrismaClient();

// ============================================
// LAYER CONFIGURATION
// ============================================

/**
 * Get all layer configs for a group's domain
 */
export async function getLayerConfigs(groupId: string, domainCode: string) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
  });

  if (!domain) {
    return [];
  }

  const groupDomainConfig = await prisma.groupDomainConfig.findUnique({
    where: {
      groupId_domainId: {
        groupId,
        domainId: domain.id,
      },
    },
    include: {
      layerConfigs: {
        orderBy: { level: 'asc' },
      },
    },
  });

  return groupDomainConfig?.layerConfigs || [];
}

/**
 * Get a specific layer config
 */
export async function getLayerConfigById(layerConfigId: string) {
  return prisma.groupLayerConfig.findUnique({
    where: { id: layerConfigId },
    include: {
      groupDomainConfig: {
        include: {
          domain: true,
        },
      },
    },
  });
}

/**
 * Get layer config by code within a group's domain
 */
export async function getLayerConfigByCode(
  groupId: string,
  domainCode: string,
  layerCode: string
) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
  });

  if (!domain) {
    return null;
  }

  const groupDomainConfig = await prisma.groupDomainConfig.findUnique({
    where: {
      groupId_domainId: {
        groupId,
        domainId: domain.id,
      },
    },
  });

  if (!groupDomainConfig) {
    return null;
  }

  return prisma.groupLayerConfig.findFirst({
    where: {
      groupDomainConfigId: groupDomainConfig.id,
      code: layerCode,
    },
  });
}

/**
 * Check if a layer is the root (minimum enabled level) for a domain
 * Used for layer skipping validation - if HOLD is not enabled, ENTY becomes root
 */
export async function isRootLayer(groupId: string, domainCode: string, layerLevel: number) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
  });

  if (!domain) {
    return false;
  }

  const groupDomainConfig = await prisma.groupDomainConfig.findUnique({
    where: {
      groupId_domainId: {
        groupId,
        domainId: domain.id,
      },
    },
    include: {
      layerConfigs: {
        where: { isEnabled: true },
        orderBy: { level: 'asc' },
        take: 1,
      },
    },
  });

  if (!groupDomainConfig?.layerConfigs.length) {
    return false;
  }

  // This layer is root if it's the minimum enabled level
  return groupDomainConfig.layerConfigs[0].level === layerLevel;
}

/**
 * Update layer labels (mutable fields only)
 */
export async function updateLayerLabels(
  layerConfigId: string,
  data: {
    singularLabel?: string;
    pluralLabel?: string;
    headLabel?: string;
  }
) {
  return prisma.groupLayerConfig.update({
    where: { id: layerConfigId },
    data,
  });
}

/**
 * Enable/disable a layer
 */
export async function setLayerEnabled(layerConfigId: string, isEnabled: boolean) {
  return prisma.groupLayerConfig.update({
    where: { id: layerConfigId },
    data: { isEnabled },
  });
}

// ============================================
// LAYER LIFECYCLE - ADD LAYER
// ============================================

interface AddLayerInput {
  groupId: string;
  domainCode: string;
  insertAtLevel: number;
  code: string;
  singularLabel: string;
  pluralLabel: string;
  headLabel: string;
  extensionType?: ExtensionType;
}

/**
 * Add a new layer at a specific level
 * All existing layers at or above this level are shifted up
 */
export async function addLayer(input: AddLayerInput) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: input.domainCode },
  });

  if (!domain) {
    throw new Error(`Domain ${input.domainCode} not found`);
  }

  const groupDomainConfig = await prisma.groupDomainConfig.findUnique({
    where: {
      groupId_domainId: {
        groupId: input.groupId,
        domainId: domain.id,
      },
    },
    include: {
      layerConfigs: {
        orderBy: { level: 'asc' },
      },
    },
  });

  if (!groupDomainConfig) {
    throw new Error(`Domain ${input.domainCode} not enabled for this group`);
  }

  // Check max layers
  if (groupDomainConfig.layerConfigs.length >= domain.maxLayers) {
    throw new Error(`Maximum ${domain.maxLayers} layers allowed for this domain`);
  }

  // Check if layer code already exists
  const existingLayer = groupDomainConfig.layerConfigs.find(
    (l) => l.code === input.code
  );

  // If the layer exists but is disabled, re-enable it at its predefined level
  if (existingLayer) {
    if (existingLayer.isEnabled) {
      throw new Error(`Layer code ${input.code} is already enabled in this domain`);
    }

    // Re-enable the disabled layer at the predefined level
    const reenabledLayer = await prisma.groupLayerConfig.update({
      where: { id: existingLayer.id },
      data: {
        isEnabled: true,
        level: input.insertAtLevel,
        singularLabel: input.singularLabel,
        pluralLabel: input.pluralLabel,
        headLabel: input.headLabel,
        extensionType: input.extensionType, // Ensure extensionType is set on re-enable
      },
    });

    // Seed default StatusConfigs (idempotent, domain-aware)
    await seedStatusConfigsForLayer(input.groupId, reenabledLayer.id, input.extensionType, reenabledLayer.code);

    return reenabledLayer;
  }

  // NOTE: Each layer has a FIXED predefined level from LayerDefinition.
  // We do NOT shift other layers - just create the new layer at its predefined level.
  // The insertAtLevel comes from the LayerDefinition and is the correct fixed level.

  // Create the new layer at its predefined level
  const newLayer = await prisma.groupLayerConfig.create({
    data: {
      groupDomainConfigId: groupDomainConfig.id,
      level: input.insertAtLevel,
      code: input.code,
      singularLabel: input.singularLabel,
      pluralLabel: input.pluralLabel,
      headLabel: input.headLabel,
      extensionType: input.extensionType,
      isEnabled: true,
    },
  });

  // Seed default StatusConfigs for the new layer (domain-aware)
  await seedStatusConfigsForLayer(input.groupId, newLayer.id, input.extensionType, newLayer.code);

  return newLayer;
}

// ============================================
// LAYER LIFECYCLE - REMOVE LAYER
// ============================================

interface RemoveLayerResult {
  success: boolean;
  permanentlyDeletedCount: number;
  deletedLinkCount: number;
  message: string;
  // Evidence-cascade confirm gate: set when removal is refused because it would
  // hide live evidence and the caller has not acknowledged it.
  requiresConfirmation?: boolean;
  nodeCount?: number;
  attachmentCount?: number;
}

/**
 * Remove a layer - only allowed when no active/archived nodes exist
 * Soft-deleted nodes (isActive=false) will be permanently deleted
 */
export async function removeLayer(
  layerConfigId: string,
  options: { confirm?: boolean; acknowledgeEvidenceCascade?: boolean } = { confirm: false },
  context?: AuditLogContext
): Promise<RemoveLayerResult> {
  // First check if removal is allowed
  const canRemoveResult = await canRemoveLayer(layerConfigId);

  if (!canRemoveResult.canRemove) {
    return {
      success: false,
      permanentlyDeletedCount: 0,
      deletedLinkCount: 0,
      message: canRemoveResult.message,
    };
  }

  // Require explicit confirmation if there are soft-deleted nodes
  if (canRemoveResult.softDeletedCount > 0 && !options.confirm) {
    return {
      success: false,
      permanentlyDeletedCount: 0,
      deletedLinkCount: 0,
      message: `Confirmation required: ${canRemoveResult.softDeletedCount} soft-deleted nodes will be permanently deleted. Set confirm=true to proceed.`,
    };
  }

  const layerConfig = await prisma.groupLayerConfig.findUnique({
    where: { id: layerConfigId },
    include: {
      groupDomainConfig: {
        include: {
          domain: true,
          layerConfigs: {
            orderBy: { level: 'asc' },
          },
        },
      },
    },
  });

  if (!layerConfig) {
    throw new Error('Layer configuration not found');
  }

  const { groupDomainConfig } = layerConfig;

  // Get all soft-deleted nodes in this layer (the only nodes that should exist)
  const nodesToDelete = await prisma.node.findMany({
    where: {
      groupLayerConfigId: layerConfigId,
      isActive: false, // Only soft-deleted nodes
    },
    select: { id: true },
  });

  const nodeIds = nodesToDelete.map((n) => n.id);

  // Nothing governed is hard-destroyed. Attachments → SOFT-delete (tombstone +
  // DETACHED audit); node links, extension data and custom-field values are PRESERVED as
  // subordinate governed data of the archived node (frozen record). Only the pure layer CONFIG
  // below is torn down.
  const attachmentsToDetach = nodeIds.length > 0
    ? await prisma.nodeAttachment.findMany({
        where: { nodeId: { in: nodeIds }, deletedAt: null },
        select: { id: true, nodeId: true, fileName: true, storagePath: true },
      })
    : [];

  // Evidence-cascade confirm gate: archiving the layer's nodes also tombstones
  // their still-live attachments. Refuse unless the caller consciously acknowledges the blast
  // radius — this HIDES evidence (reversible, but a silent hide is what we guard against).
  if (attachmentsToDetach.length > 0 && !options.acknowledgeEvidenceCascade) {
    return {
      success: false,
      permanentlyDeletedCount: 0,
      deletedLinkCount: 0,
      requiresConfirmation: true,
      nodeCount: nodeIds.length,
      attachmentCount: attachmentsToDetach.length,
      message: `Removing this layer will archive ${attachmentsToDetach.length} evidence file(s) across ${nodeIds.length} record(s). They stay preserved and auditable, but will be hidden. Acknowledge the evidence cascade to proceed.`,
    };
  }

  // Archive nodes + tombstone attachments + tear down the layer CONFIG in ONE
  // transaction so a retry can never duplicate DELETED audit rows or leave a partial teardown.
  // Every createNodeAuditLog call takes the tx client so its hash-chained write is atomic too.
  await prisma.$transaction(async (tx) => {
    if (nodeIds.length > 0) {
      // 1. Log DELETED audit entries before archiving nodes (audit survives via SetNull)
      if (context) {
        const nodeSnapshots = await tx.node.findMany({
          where: { id: { in: nodeIds } },
          select: { id: true, name: true, omnitrexId: true, domainCode: true, groupId: true },
        });
        for (const n of nodeSnapshots) {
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

      // 2. Attachments → SOFT-delete (tombstone + DETACHED audit). Bytes are never destroyed.
      for (const att of attachmentsToDetach) {
        await tx.nodeAttachment.update({
          where: { id: att.id },
          data: { deletedAt: new Date(), deletedById: context?.userId },
        });
        if (context) {
          await createNodeAuditLog(
            att.nodeId,
            'DETACHED',
            { ...context, groupId: groupDomainConfig.groupId },
            'attachment',
            { attachmentId: att.id, fileName: att.fileName, storagePath: att.storagePath },
            undefined,
            tx
          );
        }
      }

      // 3. Nodes → SOFT-delete (archive). They are already isActive=false; enforce defensively.
      await tx.node.updateMany({
        where: { id: { in: nodeIds } },
        data: { isActive: false },
      });
    }

    // 4. Layer CONFIG teardown. The archived nodes still FK-reference this GroupLayerConfig
    // (Node_groupLayerConfigId_fkey is ON DELETE RESTRICT) and we no longer hard-destroy them, so
    // the config row cannot be deleted while nodes survive — disable the layer instead. When no
    // nodes reference it, tear the config + its sequence counter down as before (pure config data).
    if (nodeIds.length > 0) {
      await tx.groupLayerConfig.update({
        where: { id: layerConfigId },
        data: { isEnabled: false },
      });
    } else {
      await tx.layerSequenceCounter.deleteMany({
        where: {
          groupId: groupDomainConfig.groupId,
          domainCode: groupDomainConfig.domain.code,
          layerCode: layerConfig.code,
        },
      });
      // NOTE: We do NOT shift other layers - levels are fixed from LayerDefinition
      // Other layers keep their predefined levels (gaps are allowed)
      await tx.groupLayerConfig.delete({
        where: { id: layerConfigId },
      });
    }
  });

  return {
    success: true,
    permanentlyDeletedCount: 0, // archive model: nothing is permanently deleted
    deletedLinkCount: 0,        // node links are preserved as governed data
    message: nodeIds.length > 0
      ? `Layer disabled. ${nodeIds.length} node(s) archived (soft-deleted); evidence and records preserved.`
      : 'Layer removed successfully.',
  };
}

// ============================================
// LAYER STATS
// ============================================

/**
 * Get layer statistics (node counts, link counts)
 */
export async function getLayerStats(layerConfigId: string) {
  const nodeCount = await prisma.node.count({
    where: {
      groupLayerConfigId: layerConfigId,
      isActive: true,
    },
  });

  const nodeIds = await prisma.node.findMany({
    where: {
      groupLayerConfigId: layerConfigId,
    },
    select: { id: true },
  });

  const ids = nodeIds.map((n) => n.id);

  const incomingLinkCount = await prisma.nodeLink.count({
    where: {
      targetNodeId: { in: ids },
    },
  });

  const outgoingLinkCount = await prisma.nodeLink.count({
    where: {
      sourceNodeId: { in: ids },
    },
  });

  return {
    nodeCount,
    incomingLinkCount,
    outgoingLinkCount,
    totalLinkCount: incomingLinkCount + outgoingLinkCount,
  };
}

/**
 * Check if a layer can be safely removed
 * Per user decision: Only allow deletion when no active/archived nodes exist
 * Soft-deleted nodes (isActive=false, not archived) can be permanently deleted on removal
 */
export async function canRemoveLayer(layerConfigId: string) {
  // Count active nodes (isActive=true, any status except ARCHIVED)
  // A bare { not } would skip NULL-status nodes, undercount, and let a layer
  // holding real nodes be judged safely removable.
  const activeNodeCount = await prisma.node.count({
    where: {
      groupLayerConfigId: layerConfigId,
      isActive: true,
      ...nullSafeNot('statusValue', 'ARCHIVED'),
    },
  });

  // Count archived nodes (status = ARCHIVED, still active in system)
  const archivedNodeCount = await prisma.node.count({
    where: {
      groupLayerConfigId: layerConfigId,
      isActive: true,
      statusValue: 'ARCHIVED',
    },
  });

  // Count soft-deleted nodes (isActive=false) - these CAN be permanently deleted
  const softDeletedCount = await prisma.node.count({
    where: {
      groupLayerConfigId: layerConfigId,
      isActive: false,
    },
  });

  // Layer can only be removed if no active or archived nodes
  const canRemove = activeNodeCount === 0 && archivedNodeCount === 0;

  let message: string;
  if (canRemove) {
    if (softDeletedCount > 0) {
      message = `Layer can be removed. ${softDeletedCount} soft-deleted nodes will be permanently deleted.`;
    } else {
      message = 'Layer can be safely removed (no nodes).';
    }
  } else {
    const blockers: string[] = [];
    if (activeNodeCount > 0) blockers.push(`${activeNodeCount} active nodes`);
    if (archivedNodeCount > 0) blockers.push(`${archivedNodeCount} archived nodes`);
    message = `Cannot remove layer: ${blockers.join(' and ')} must be deleted first.`;
  }

  return {
    canRemove,
    activeNodeCount,
    archivedNodeCount,
    softDeletedCount,
    message,
  };
}

export default {
  getLayerConfigs,
  getLayerConfigById,
  getLayerConfigByCode,
  isRootLayer,
  updateLayerLabels,
  setLayerEnabled,
  addLayer,
  removeLayer,
  getLayerStats,
  canRemoveLayer,
};

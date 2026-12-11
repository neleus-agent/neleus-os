/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Domain Service
 * Handles operations for Domain Definitions, Templates, and Group Domain Configurations
 */

import { CompanySize, ExtensionType } from '@prisma/client';
import { createPrismaClient } from '../lib/prismaFactory';
import { seedStatusConfigsForLayer } from './statusConfigService';

const prisma = createPrismaClient();

// ============================================
// DOMAIN DEFINITIONS
// ============================================

/**
 * Get all active domain definitions
 */
export async function getAllDomains() {
  return prisma.domainDefinition.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: 'asc' },
    include: {
      layerDefinitions: {
        where: { isActive: true },
        orderBy: { level: 'asc' },
      },
    },
  });
}

/**
 * Get a single domain by code
 */
export async function getDomainByCode(code: string) {
  return prisma.domainDefinition.findUnique({
    where: { code },
    include: {
      layerDefinitions: {
        where: { isActive: true },
        orderBy: { level: 'asc' },
      },
      templates: {
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
      },
    },
  });
}

/**
 * Get domains enabled for a group
 */
export async function getEnabledDomainsForGroup(groupId: string) {
  const groupConfigs = await prisma.groupDomainConfig.findMany({
    where: { groupId, isEnabled: true },
    orderBy: { sortOrder: 'asc' },
    include: {
      domain: true,
      layerConfigs: {
        where: { isEnabled: true },
        orderBy: { level: 'asc' },
        include: {
          _count: {
            select: { nodes: true },
          },
        },
      },
    },
  });

  return groupConfigs;
}

/**
 * Enable a domain for a group
 * @param groupId - The group to enable the domain for
 * @param domainCode - The domain code (e.g., 'ORG', 'PROC')
 * @param options - Either templateId OR selectedLayers (array of layer codes to enable)
 */
export async function enableDomainForGroup(
  groupId: string,
  domainCode: string,
  options?: { templateId?: string; selectedLayers?: string[] }
) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
    include: {
      layerDefinitions: {
        where: { isActive: true },
        orderBy: { level: 'asc' },
      },
    },
  });

  if (!domain) {
    throw new Error(`Domain ${domainCode} not found`);
  }

  // Get template if specified
  let layersToCreate: Array<{
    level: number;
    code: string;
    singularLabel: string;
    pluralLabel: string;
    headLabel: string;
    extensionType?: ExtensionType | null;
  }> = [];

  // Priority: selectedLayers > templateId > all layers (default)
  if (options?.selectedLayers && options.selectedLayers.length > 0) {
    // User selected specific layers - filter layer definitions by code
    const selectedSet = new Set(options.selectedLayers.map(c => c.toUpperCase()));
    const selectedLayerDefs = domain.layerDefinitions.filter(l => selectedSet.has(l.code));

    // Use predefined levels from LayerDefinition (fixed, not renumbered)
    // This allows gaps in levels (e.g., L1, L2, L5, L6) when some layers are not selected
    layersToCreate = selectedLayerDefs.map((l) => ({
      level: l.level,  // Keep the predefined level from LayerDefinition
      code: l.code,
      singularLabel: l.singularLabel,
      pluralLabel: l.pluralLabel,
      headLabel: l.headLabel,
      extensionType: l.extensionType,
    }));
  } else if (options?.templateId) {
    const template = await prisma.domainTemplate.findUnique({
      where: { id: options.templateId },
    });
    if (template) {
      layersToCreate = template.layerConfig as typeof layersToCreate;
    }
  }

  // If nothing specified, use all layer definitions as default
  if (layersToCreate.length === 0) {
    layersToCreate = domain.layerDefinitions.map((l) => ({
      level: l.level,
      code: l.code,
      singularLabel: l.singularLabel,
      pluralLabel: l.pluralLabel,
      headLabel: l.headLabel,
      extensionType: l.extensionType,
    }));
  }

  // Create or update group domain config
  const groupDomainConfig = await prisma.groupDomainConfig.upsert({
    where: {
      groupId_domainId: {
        groupId,
        domainId: domain.id,
      },
    },
    update: {
      isEnabled: true,
    },
    create: {
      groupId,
      domainId: domain.id,
      isEnabled: true,
      sortOrder: domain.sortOrder,
    },
  });

  // Get existing layer configs with node counts
  const existingLayers = await prisma.groupLayerConfig.findMany({
    where: { groupDomainConfigId: groupDomainConfig.id },
    include: { _count: { select: { nodes: true } } },
  });

  // Build sets for quick lookup
  const newLayerCodes = new Set(layersToCreate.map((l) => l.code));
  const deletedLayerIds = new Set<string>();

  // First pass: Handle existing layers that conflict with the new template
  for (const existingLayer of existingLayers) {
    const hasNodes = existingLayer._count.nodes > 0;
    const codeKeptInNewTemplate = newLayerCodes.has(existingLayer.code);

    // Check if there's a level conflict (different code wants this level)
    const conflictingNewLayer = layersToCreate.find(
      (l) => l.level === existingLayer.level && l.code !== existingLayer.code
    );

    if (hasNodes) {
      if (conflictingNewLayer) {
        // Has data and a different layer wants this level - ERROR
        throw new Error(
          `Cannot switch template: Layer "${existingLayer.code}" at level ${existingLayer.level} has ${existingLayer._count.nodes} nodes. ` +
          `Archive or delete these nodes first, or use a compatible template.`
        );
      }
      if (!codeKeptInNewTemplate) {
        // Has data but code not in new template - keep but disable
        await prisma.groupLayerConfig.update({
          where: { id: existingLayer.id },
          data: { isEnabled: false },
        });
      }
    } else {
      // No nodes - safe to delete if it would conflict or isn't needed
      if (conflictingNewLayer || !codeKeptInNewTemplate) {
        await prisma.groupLayerConfig.delete({
          where: { id: existingLayer.id },
        });
        deletedLayerIds.add(existingLayer.id);
      }
    }
  }

  // Second pass: Create or update layer configs from new template
  for (const layer of layersToCreate) {
    // Now safe to upsert
    await prisma.groupLayerConfig.upsert({
      where: {
        groupDomainConfigId_code: {
          groupDomainConfigId: groupDomainConfig.id,
          code: layer.code,
        },
      },
      update: {
        level: layer.level, // Update level in case it changed
        isEnabled: true,
        singularLabel: layer.singularLabel,
        pluralLabel: layer.pluralLabel,
        headLabel: layer.headLabel,
        extensionType: layer.extensionType, // Ensure extensionType is set on update
      },
      create: {
        groupDomainConfigId: groupDomainConfig.id,
        level: layer.level,
        code: layer.code,
        singularLabel: layer.singularLabel,
        pluralLabel: layer.pluralLabel,
        headLabel: layer.headLabel,
        extensionType: layer.extensionType,
        isEnabled: true,
      },
    });
  }

  // Seed default StatusConfigs for all layer configs in this domain
  const allLayerConfigs = await prisma.groupLayerConfig.findMany({
    where: { groupDomainConfigId: groupDomainConfig.id },
    select: { id: true, extensionType: true, code: true },
  });
  for (const lc of allLayerConfigs) {
    // The layer CODE is passed too — CHNL reuses ASSET's vocabulary but needs the closure-act
    // flag on ACTIVE (statusConfigService.CLOSURE_ACT_BY_LAYER).
    await seedStatusConfigsForLayer(groupId, lc.id, lc.extensionType, lc.code);
  }

  return getGroupDomainConfig(groupId, domainCode);
}

/**
 * Disable a domain for a group
 */
export async function disableDomainForGroup(groupId: string, domainCode: string) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
  });

  if (!domain) {
    throw new Error(`Domain ${domainCode} not found`);
  }

  await prisma.groupDomainConfig.update({
    where: {
      groupId_domainId: {
        groupId,
        domainId: domain.id,
      },
    },
    data: { isEnabled: false },
  });
}

/**
 * Re-enable a previously disabled domain with its existing layer configuration
 * This is different from enableDomainForGroup which requires selecting layers
 */
export async function reenableDomainForGroup(groupId: string, domainCode: string) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
  });

  if (!domain) {
    throw new Error(`Domain ${domainCode} not found`);
  }

  // Get existing config
  const existingConfig = await prisma.groupDomainConfig.findUnique({
    where: {
      groupId_domainId: {
        groupId,
        domainId: domain.id,
      },
    },
    include: {
      layerConfigs: true,
    },
  });

  if (!existingConfig) {
    throw new Error(`Domain ${domainCode} was never enabled for this group. Use enableDomainForGroup instead.`);
  }

  if (existingConfig.isEnabled) {
    throw new Error(`Domain ${domainCode} is already enabled.`);
  }

  // Re-enable the domain config
  await prisma.groupDomainConfig.update({
    where: { id: existingConfig.id },
    data: { isEnabled: true },
  });

  // Re-enable all layer configs that were previously enabled
  // (we keep isEnabled state on layers for cases where user manually disabled some)
  // For re-enable, we just need to make sure at least one layer is enabled
  const hasEnabledLayers = existingConfig.layerConfigs.some(l => l.isEnabled);

  if (!hasEnabledLayers && existingConfig.layerConfigs.length > 0) {
    // If no layers are enabled but layers exist, enable them all
    await prisma.groupLayerConfig.updateMany({
      where: { groupDomainConfigId: existingConfig.id },
      data: { isEnabled: true },
    });
  }

  return getGroupDomainConfig(groupId, domainCode);
}

/**
 * Get ALL domain configs for a group (including disabled ones)
 * Used by the frontend to differentiate between re-enable and fresh enable
 */
export async function getAllDomainConfigsForGroup(groupId: string) {
  const groupConfigs = await prisma.groupDomainConfig.findMany({
    where: { groupId },
    orderBy: { sortOrder: 'asc' },
    include: {
      domain: true,
      layerConfigs: {
        orderBy: { level: 'asc' },
        include: {
          _count: {
            select: { nodes: true },
          },
        },
      },
    },
  });

  return groupConfigs;
}

/**
 * Get group domain configuration
 */
export async function getGroupDomainConfig(groupId: string, domainCode: string) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
  });

  if (!domain) {
    return null;
  }

  return prisma.groupDomainConfig.findUnique({
    where: {
      groupId_domainId: {
        groupId,
        domainId: domain.id,
      },
    },
    include: {
      domain: true,
      layerConfigs: {
        orderBy: { level: 'asc' },
      },
    },
  });
}

/**
 * Update group domain config (custom label, sort order)
 */
export async function updateGroupDomainConfig(
  groupId: string,
  domainCode: string,
  data: { customLabel?: string; sortOrder?: number }
) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
  });

  if (!domain) {
    throw new Error(`Domain ${domainCode} not found`);
  }

  return prisma.groupDomainConfig.update({
    where: {
      groupId_domainId: {
        groupId,
        domainId: domain.id,
      },
    },
    data,
    include: {
      domain: true,
      layerConfigs: {
        orderBy: { level: 'asc' },
      },
    },
  });
}

/**
 * Update golden source setting for a domain
 * When switching to OMNITREX: overwrites all sourceIds with omnitrexIds (irreversible!)
 * When switching to EXTERNAL: just changes the setting, no data changes
 */
export async function updateGoldenSource(
  groupId: string,
  domainCode: string,
  goldenSource: 'OMNITREX' | 'EXTERNAL'
) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
  });

  if (!domain) {
    throw new Error(`Domain ${domainCode} not found`);
  }

  // Get current config
  const currentConfig = await prisma.groupDomainConfig.findUnique({
    where: {
      groupId_domainId: {
        groupId,
        domainId: domain.id,
      },
    },
  });

  if (!currentConfig) {
    throw new Error(`Domain ${domainCode} not enabled for this group`);
  }

  // If switching from EXTERNAL to OMNITREX, overwrite all sourceIds
  let updatedNodeCount = 0;
  if (currentConfig.goldenSource === 'EXTERNAL' && goldenSource === 'OMNITREX') {
    // Get all nodes in this domain for this group
    const nodes = await prisma.node.findMany({
      where: {
        groupId,
        domainCode,
        isActive: true,
      },
      select: { id: true, omnitrexId: true },
    });

    // Update each node's sourceId to match omnitrexId
    for (const node of nodes) {
      await prisma.node.update({
        where: { id: node.id },
        data: { sourceId: node.omnitrexId },
      });
    }
    updatedNodeCount = nodes.length;
  }

  // Update the golden source setting
  const updated = await prisma.groupDomainConfig.update({
    where: {
      groupId_domainId: {
        groupId,
        domainId: domain.id,
      },
    },
    data: { goldenSource },
    include: {
      domain: true,
      layerConfigs: {
        orderBy: { level: 'asc' },
      },
    },
  });

  return {
    config: updated,
    updatedNodeCount,
    message: goldenSource === 'OMNITREX' && updatedNodeCount > 0
      ? `Golden source set to OMNITREX. ${updatedNodeCount} nodes updated.`
      : `Golden source set to ${goldenSource}.`,
  };
}

// ============================================
// TEMPLATES
// ============================================

/**
 * Get all templates for a domain
 */
export async function getTemplatesForDomain(domainCode: string) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
  });

  if (!domain) {
    return [];
  }

  return prisma.domainTemplate.findMany({
    where: {
      domainId: domain.id,
      isActive: true,
    },
    orderBy: { sortOrder: 'asc' },
  });
}

/**
 * Get recommended templates based on company size
 */
export async function getRecommendedTemplates(domainCode: string, companySize: CompanySize) {
  const domain = await prisma.domainDefinition.findUnique({
    where: { code: domainCode },
  });

  if (!domain) {
    return [];
  }

  return prisma.domainTemplate.findMany({
    where: {
      domainId: domain.id,
      isActive: true,
      recommendedForSize: { has: companySize },
    },
    orderBy: { sortOrder: 'asc' },
  });
}

/**
 * Get a template by ID
 */
export async function getTemplateById(templateId: string) {
  return prisma.domainTemplate.findUnique({
    where: { id: templateId },
    include: {
      domain: true,
    },
  });
}

/**
 * Apply a template to a group's domain configuration
 */
export async function applyTemplateToGroup(groupId: string, templateId: string) {
  const template = await prisma.domainTemplate.findUnique({
    where: { id: templateId },
    include: { domain: true },
  });

  if (!template) {
    throw new Error(`Template ${templateId} not found`);
  }

  // Delete existing layer configs
  const existingConfig = await prisma.groupDomainConfig.findUnique({
    where: {
      groupId_domainId: {
        groupId,
        domainId: template.domainId,
      },
    },
  });

  if (existingConfig) {
    await prisma.groupLayerConfig.deleteMany({
      where: { groupDomainConfigId: existingConfig.id },
    });
  }

  // Apply template
  return enableDomainForGroup(groupId, template.domain.code, { templateId });
}

// ============================================
// DOMAIN STATS
// ============================================

/**
 * Get comprehensive domain stats for a group
 * Returns node counts, layer counts, and totals
 */
export async function getDomainStatsForGroup(groupId: string) {
  // Get node counts per domain
  const nodeStats = await prisma.node.groupBy({
    by: ['domainCode'],
    where: { groupId, isActive: true },
    _count: { id: true },
  });

  // Get layer counts per domain config
  const layerStats = await prisma.groupLayerConfig.groupBy({
    by: ['groupDomainConfigId'],
    where: {
      groupDomainConfig: { groupId },
      isEnabled: true,
    },
    _count: { id: true },
  });

  // Get domain configs to map IDs to domain codes
  const domainConfigs = await prisma.groupDomainConfig.findMany({
    where: { groupId, isEnabled: true },
    include: { domain: true },
  });

  // Get total links
  const totalLinks = await prisma.nodeLink.count({
    where: { sourceNode: { groupId } },
  });

  // Build the response
  const domainMap = new Map<string, { nodeCount: number; layerCount: number; domainName: string }>();

  // Initialize from domain configs
  for (const config of domainConfigs) {
    domainMap.set(config.domain.code, {
      nodeCount: 0,
      layerCount: 0,
      domainName: config.domain.name,
    });
  }

  // Add node counts
  for (const stat of nodeStats) {
    const existing = domainMap.get(stat.domainCode);
    if (existing) {
      existing.nodeCount = stat._count.id;
    }
  }

  // Add layer counts
  for (const stat of layerStats) {
    const config = domainConfigs.find(c => c.id === stat.groupDomainConfigId);
    if (config) {
      const existing = domainMap.get(config.domain.code);
      if (existing) {
        existing.layerCount = stat._count.id;
      }
    }
  }

  const domains = Array.from(domainMap.entries()).map(([code, data]) => ({
    domainCode: code,
    domainName: data.domainName,
    nodeCount: data.nodeCount,
    layerCount: data.layerCount,
  }));

  const totalNodes = domains.reduce((sum, d) => sum + d.nodeCount, 0);

  return {
    totalDomains: domainConfigs.length,
    enabledDomains: domainConfigs.length,
    totalNodes,
    totalLinks,
    domains,
  };
}

export default {
  getAllDomains,
  getDomainByCode,
  getEnabledDomainsForGroup,
  getAllDomainConfigsForGroup,
  enableDomainForGroup,
  disableDomainForGroup,
  reenableDomainForGroup,
  getGroupDomainConfig,
  updateGroupDomainConfig,
  updateGoldenSource,
  getTemplatesForDomain,
  getRecommendedTemplates,
  getTemplateById,
  applyTemplateToGroup,
  getDomainStatsForGroup,
};

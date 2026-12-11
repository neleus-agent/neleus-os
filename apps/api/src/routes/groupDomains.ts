/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Group Domain Routes
 * API endpoints for managing domain configurations per group
 */

import { Router, Request, Response } from 'express';
import { createPrismaClient } from '../lib/prismaFactory';
import domainService from '../services/domainService';
import layerService from '../services/layerService';
import { createSystemAuditLog, extractAuditContext } from '../services/auditService';

const router = Router();
const prisma = createPrismaClient();

// AUTHENTICATION DEPENDENCY: this router is mounted in routes/index.ts behind
// authenticateJwtOrApiKey + requireDomainWriteOnMutations — auth MUST run at the mount, before the
// write gate reads req.user. No router-level auth here: a second authenticateJwtOrApiKey would cost
// a duplicate key validation + user fetch per request. Never mount this
// router anywhere without the index.ts auth chain.

// Helper to get groupId from authenticated user or request
function getGroupId(req: Request): string | null {
  // From JWT token (client users)
  if ((req as any).user?.groupId) {
    return (req as any).user.groupId;
  }
  // From query param — ONLY for vendor staff managing a specific group. The
  // isPlatformStaff gate makes the "for vendor staff" intent ENFORCED rather than
  // merely commented. Without it, ANY null-groupId principal (e.g. a staff-class API key) could set
  // ?groupId=<foreign tenant> and operate cross-tenant on that tenant's domains. Non-staff → null →
  // the route refuses (fail-closed).
  if ((req as any).user?.isPlatformStaff && req.query.groupId) {
    return req.query.groupId as string;
  }
  return null;
}

// Tenant isolation: verify a layer belongs to
// the caller's group AND to the domain named in the path. Without the domain binding the mount-level
// write gate is decorative for sub-resources — a principal holding EDITOR on one domain could mutate
// another domain's layer through its own domain's path. GroupLayerConfig has no direct groupId —
// both facts are reached via groupDomainConfig.
async function layerInGroup(layerId: string, groupId: string, domainCode: string): Promise<boolean> {
  const layer = await prisma.groupLayerConfig.findFirst({
    where: { id: layerId, groupDomainConfig: { groupId, domain: { code: domainCode.toUpperCase() } } },
    select: { id: true },
  });
  return !!layer;
}

// Tenant isolation: verify a custom-field definition belongs to the caller's group AND the
// path's domain (CustomFieldDefinition carries domainCode directly).
async function customFieldInGroup(fieldId: string, groupId: string, domainCode: string): Promise<boolean> {
  const field = await prisma.customFieldDefinition.findFirst({
    where: { id: fieldId, groupId, domainCode: domainCode.toUpperCase() },
    select: { id: true },
  });
  return !!field;
}

// ============================================
// GROUP DOMAIN CONFIGURATION
// ============================================

/**
 * GET /api/group-domains
 * Get all enabled domains for the current group
 * Query param: ?includeDisabled=true to also get disabled domains
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const includeDisabled = req.query.includeDisabled === 'true';

    if (includeDisabled) {
      const domains = await domainService.getAllDomainConfigsForGroup(groupId);
      res.json({ domains });
    } else {
      const domains = await domainService.getEnabledDomainsForGroup(groupId);
      res.json({ domains });
    }
  } catch (error) {
    console.error('Error fetching group domains:', error);
    res.status(500).json({ error: 'Failed to fetch group domains' });
  }
});

/**
 * GET /api/group-domains/:domainCode
 * Get configuration for a specific domain
 */
router.get('/:domainCode', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { domainCode } = req.params;
    const config = await domainService.getGroupDomainConfig(groupId, domainCode.toUpperCase());

    if (!config) {
      return res.status(404).json({ error: 'Domain not configured for this group' });
    }

    res.json({ config });
  } catch (error) {
    console.error('Error fetching group domain config:', error);
    res.status(500).json({ error: 'Failed to fetch group domain config' });
  }
});

/**
 * POST /api/group-domains
 * Enable a domain for the group
 * Body: { domainCode, selectedLayers?: string[], templateId?: string }
 * - selectedLayers: Array of layer codes to enable (e.g., ['HOLD', 'ENTY', 'TEAM'])
 * - templateId: Alternative to selectedLayers, use a predefined template
 * - If neither provided, all layers are enabled by default
 */
router.post('/', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { domainCode, templateId, selectedLayers } = req.body;

    if (!domainCode) {
      return res.status(400).json({ error: 'domainCode is required' });
    }

    const config = await domainService.enableDomainForGroup(
      groupId,
      domainCode.toUpperCase(),
      { templateId, selectedLayers }
    );

    res.status(201).json({ config });
  } catch (error: any) {
    console.error('Error enabling domain:', error);
    res.status(500).json({ error: error.message || 'Failed to enable domain' });
  }
});

/**
 * PATCH /api/group-domains/:domainCode
 * Update group domain config (custom label, sort order)
 */
router.patch('/:domainCode', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { domainCode } = req.params;
    const { customLabel, sortOrder } = req.body;

    const config = await domainService.updateGroupDomainConfig(
      groupId,
      domainCode.toUpperCase(),
      { customLabel, sortOrder }
    );

    res.json({ config });
  } catch (error: any) {
    console.error('Error updating group domain config:', error);
    res.status(500).json({ error: error.message || 'Failed to update group domain config' });
  }
});

/**
 * PATCH /api/group-domains/:domainCode/golden-source
 * Update golden source setting for a domain
 * WARNING: Switching to OMNITREX will overwrite all sourceIds with omnitrexIds (irreversible!)
 */
router.patch('/:domainCode/golden-source', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    // A golden-source flip to OMNITREX irreversibly overwrites every sourceId in the domain.
    // Restrict it to a tenant ADMIN (or vendor staff) — an ordinary member must not be able to trigger
    // a domain-wide irreversible mutation; authentication plus a confirm boolean is not enough of a gate.
    const user = (req as any).user;
    if (!user?.isPlatformStaff && user?.role !== 'ADMIN') {
      return res.status(403).json({
        error: 'Access denied',
        message: 'Only administrators can change a domain golden source (this overwrite is irreversible).',
      });
    }

    const { domainCode } = req.params;
    const { goldenSource, confirm } = req.body;

    if (!goldenSource || !['OMNITREX', 'EXTERNAL'].includes(goldenSource)) {
      return res.status(400).json({
        error: 'goldenSource must be "OMNITREX" or "EXTERNAL"',
      });
    }

    // Require confirmation when switching to OMNITREX (irreversible)
    if (goldenSource === 'OMNITREX' && !confirm) {
      return res.status(400).json({
        error: 'Confirmation required',
        warning: 'Switching to OMNITREX will overwrite ALL sourceIds with omnitrexIds. This is IRREVERSIBLE.',
        requiresConfirm: true,
      });
    }

    const result = await domainService.updateGoldenSource(
      groupId,
      domainCode.toUpperCase(),
      goldenSource
    );

    // Audit the irreversible flip at the config level (mirrors the DELETE route), so
    // a domain-wide overwrite always leaves a forensic trail.
    const ctx = extractAuditContext(req);
    await createSystemAuditLog(
      'UPDATE_DOMAIN_CONFIG',
      { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent },
      'GroupDomainConfig',
      domainCode.toUpperCase(),
      { action: 'golden-source', goldenSource, updatedNodeCount: result.updatedNodeCount }
    );

    res.json(result);
  } catch (error: any) {
    console.error('Error updating golden source:', error);
    res.status(500).json({ error: error.message || 'Failed to update golden source' });
  }
});

/**
 * DELETE /api/group-domains/:domainCode
 * Disable a domain for the group
 */
router.delete('/:domainCode', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { domainCode } = req.params;
    await domainService.disableDomainForGroup(groupId, domainCode.toUpperCase());

    const ctx = extractAuditContext(req);
    await createSystemAuditLog('UPDATE_DOMAIN_CONFIG', { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, 'GroupDomainConfig', domainCode.toUpperCase(), { action: 'disable' });

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error disabling domain:', error);
    res.status(500).json({ error: error.message || 'Failed to disable domain' });
  }
});

/**
 * PUT /api/group-domains/:domainCode/reenable
 * Re-enable a previously disabled domain with its existing layer configuration
 * This preserves the previous setup without going through the wizard
 */
router.put('/:domainCode/reenable', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { domainCode } = req.params;
    const config = await domainService.reenableDomainForGroup(groupId, domainCode.toUpperCase());

    res.json({ config, message: 'Domain re-enabled with previous configuration' });
  } catch (error: any) {
    console.error('Error re-enabling domain:', error);
    res.status(400).json({ error: error.message || 'Failed to re-enable domain' });
  }
});

/**
 * POST /api/group-domains/:domainCode/apply-template
 * Apply a template to the group's domain configuration
 */
router.post('/:domainCode/apply-template', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { templateId } = req.body;

    if (!templateId) {
      return res.status(400).json({ error: 'templateId is required' });
    }

    const config = await domainService.applyTemplateToGroup(groupId, templateId);
    res.json({ config });
  } catch (error: any) {
    console.error('Error applying template:', error);
    res.status(500).json({ error: error.message || 'Failed to apply template' });
  }
});

/**
 * GET /api/group-domains/stats
 * Get node counts per domain for the group
 */
router.get('/stats/overview', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const stats = await domainService.getDomainStatsForGroup(groupId);
    res.json(stats);
  } catch (error) {
    console.error('Error fetching domain stats:', error);
    res.status(500).json({ error: 'Failed to fetch domain stats' });
  }
});

// ============================================
// LAYER CONFIGURATION
// ============================================

/**
 * GET /api/group-domains/:domainCode/layers
 * Get layer configurations for a domain
 */
router.get('/:domainCode/layers', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { domainCode } = req.params;
    const layers = await layerService.getLayerConfigs(groupId, domainCode.toUpperCase());

    res.json({ layers });
  } catch (error) {
    console.error('Error fetching layer configs:', error);
    res.status(500).json({ error: 'Failed to fetch layer configs' });
  }
});

/**
 * POST /api/group-domains/:domainCode/layers
 * Add a new layer to the domain
 */
router.post('/:domainCode/layers', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { domainCode } = req.params;
    const { insertAtLevel, code, singularLabel, pluralLabel, headLabel, extensionType } = req.body;

    if (!insertAtLevel || !code || !singularLabel || !pluralLabel || !headLabel) {
      return res.status(400).json({
        error: 'Required fields: insertAtLevel, code, singularLabel, pluralLabel, headLabel',
      });
    }

    const layer = await layerService.addLayer({
      groupId,
      domainCode: domainCode.toUpperCase(),
      insertAtLevel,
      code: code.toUpperCase(),
      singularLabel,
      pluralLabel,
      headLabel,
      extensionType,
    });

    const ctx = extractAuditContext(req);
    await createSystemAuditLog('CREATE_LAYER', { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, 'GroupLayerConfig', layer.id, { domainCode: domainCode.toUpperCase(), code: code.toUpperCase(), singularLabel });

    res.status(201).json({ layer });
  } catch (error: any) {
    console.error('Error adding layer:', error);
    res.status(500).json({ error: error.message || 'Failed to add layer' });
  }
});

/**
 * PATCH /api/group-domains/:domainCode/layers/:layerId
 * Update layer labels
 */
router.patch('/:domainCode/layers/:layerId', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }
    const { layerId } = req.params;
    // Tenant isolation:verify the layer belongs to the caller's tenant before mutating.
    if (!(await layerInGroup(layerId, groupId, req.params.domainCode))) {
      return res.status(404).json({ error: 'Layer not found' });
    }
    const { singularLabel, pluralLabel, headLabel } = req.body;

    const layer = await layerService.updateLayerLabels(layerId, {
      singularLabel,
      pluralLabel,
      headLabel,
    });

    const ctx = extractAuditContext(req);
    await createSystemAuditLog('UPDATE_LAYER', { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, 'GroupLayerConfig', layerId, { singularLabel, pluralLabel, headLabel });

    res.json({ layer });
  } catch (error: any) {
    console.error('Error updating layer:', error);
    res.status(500).json({ error: error.message || 'Failed to update layer' });
  }
});

/**
 * PATCH /api/group-domains/:domainCode/layers/:layerId/toggle
 * Enable or disable a layer
 */
router.patch('/:domainCode/layers/:layerId/toggle', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }
    const { layerId } = req.params;
    const { isEnabled } = req.body;

    if (typeof isEnabled !== 'boolean') {
      return res.status(400).json({ error: 'isEnabled (boolean) is required' });
    }

    // Tenant isolation:verify the layer belongs to the caller's tenant.
    if (!(await layerInGroup(layerId, groupId, req.params.domainCode))) {
      return res.status(404).json({ error: 'Layer not found' });
    }

    const layer = await layerService.setLayerEnabled(layerId, isEnabled);
    res.json({ layer });
  } catch (error: any) {
    console.error('Error toggling layer:', error);
    res.status(500).json({ error: error.message || 'Failed to toggle layer' });
  }
});

/**
 * GET /api/group-domains/:domainCode/layers/:layerId/stats
 * Get layer statistics (for removal confirmation)
 */
router.get('/:domainCode/layers/:layerId/stats', async (req: Request, res: Response) => {
  try {
    const { layerId } = req.params;
    const stats = await layerService.getLayerStats(layerId);
    const canRemove = await layerService.canRemoveLayer(layerId);

    res.json({ stats, ...canRemove });
  } catch (error) {
    console.error('Error fetching layer stats:', error);
    res.status(500).json({ error: 'Failed to fetch layer stats' });
  }
});

/**
 * DELETE /api/group-domains/:domainCode/layers/:layerId
 * Remove a layer - only allowed when no active/archived nodes exist
 * Soft-deleted nodes will be permanently deleted on removal
 */
router.delete('/:domainCode/layers/:layerId', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }
    const { layerId } = req.params;
    const { confirm = false, acknowledgeEvidenceCascade = false } = req.body;

    // Tenant isolation:verify the layer belongs to the caller's tenant before any (destructive) removal.
    if (!(await layerInGroup(layerId, groupId, req.params.domainCode))) {
      return res.status(404).json({ error: 'Layer not found' });
    }

    // First check if removal is allowed
    const canRemove = await layerService.canRemoveLayer(layerId);

    if (!canRemove.canRemove) {
      return res.status(400).json({
        success: false,
        canRemove: false,
        activeNodeCount: canRemove.activeNodeCount,
        archivedNodeCount: canRemove.archivedNodeCount,
        message: canRemove.message,
      });
    }

    // If there are soft-deleted nodes and no confirmation, require confirmation
    if (canRemove.softDeletedCount > 0 && !confirm) {
      return res.status(400).json({
        success: false,
        canRemove: true,
        requiresConfirm: true,
        softDeletedCount: canRemove.softDeletedCount,
        message: `Confirmation required: ${canRemove.softDeletedCount} soft-deleted nodes will be permanently deleted.`,
      });
    }

    const ctx = extractAuditContext(req);
    const result = await layerService.removeLayer(layerId, { confirm: true, acknowledgeEvidenceCascade }, ctx);

    // Evidence-cascade confirm gate: removal refused until the caller acknowledges
    // that live evidence will be archived (hidden). Surface as 409 with the blast-radius counts.
    if (!result.success && result.requiresConfirmation) {
      return res.status(409).json(result);
    }

    await createSystemAuditLog('DELETE_LAYER', { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, 'GroupLayerConfig', layerId, { permanentlyDeletedCount: result.permanentlyDeletedCount });

    res.json(result);
  } catch (error: any) {
    console.error('Error removing layer:', error);
    res.status(500).json({ error: error.message || 'Failed to remove layer' });
  }
});

// ============================================
// CUSTOM FIELD DEFINITIONS
// ============================================

/**
 * GET /api/group-domains/:domainCode/layers/:layerId/custom-fields
 * Get custom field definitions for a layer
 */
router.get('/:domainCode/layers/:layerId/custom-fields', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }
    const { layerId } = req.params;

    // Tenant isolation:scope custom-field reads to the caller's tenant.
    const fields = await prisma.customFieldDefinition.findMany({
      where: { groupLayerConfigId: layerId, groupId, isActive: true },
      orderBy: { sortOrder: 'asc' },
    });

    res.json({ fields });
  } catch (error) {
    console.error('Error fetching custom field definitions:', error);
    res.status(500).json({ error: 'Failed to fetch custom field definitions' });
  }
});

/**
 * POST /api/group-domains/:domainCode/layers/:layerId/custom-fields
 * Create a custom field definition for a layer
 */
router.post('/:domainCode/layers/:layerId/custom-fields', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { domainCode, layerId } = req.params;

    // Tenant isolation:ensure the target layer belongs to the caller's tenant.
    if (!(await layerInGroup(layerId, groupId, req.params.domainCode))) {
      return res.status(404).json({ error: 'Layer not found' });
    }

    const {
      fieldKey,
      fieldLabel,
      fieldType,
      isRequired = false,
      defaultValue,
      options,
      minLength,
      maxLength,
      minValue,
      maxValue,
      pattern,
      helpText,
    } = req.body;

    if (!fieldKey || !fieldLabel || !fieldType) {
      return res.status(400).json({
        error: 'Required fields: fieldKey, fieldLabel, fieldType',
      });
    }

    // Get current max sort order
    const maxSort = await prisma.customFieldDefinition.aggregate({
      where: { groupLayerConfigId: layerId },
      _max: { sortOrder: true },
    });

    const field = await prisma.customFieldDefinition.create({
      data: {
        groupId,
        domainCode: domainCode.toUpperCase(),
        groupLayerConfigId: layerId,
        fieldKey,
        fieldLabel,
        fieldType,
        isRequired,
        defaultValue,
        options,
        minLength,
        maxLength,
        minValue,
        maxValue,
        pattern,
        helpText,
        sortOrder: (maxSort._max.sortOrder || 0) + 1,
      },
    });

    res.status(201).json({ field });
  } catch (error: any) {
    console.error('Error creating custom field:', error);
    res.status(500).json({ error: error.message || 'Failed to create custom field' });
  }
});

/**
 * PATCH /api/group-domains/:domainCode/layers/:layerId/custom-fields/:fieldId
 * Update a custom field definition
 */
router.patch('/:domainCode/layers/:layerId/custom-fields/:fieldId', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }
    const { fieldId } = req.params;
    // Tenant isolation:verify the field belongs to the caller's tenant.
    if (!(await customFieldInGroup(fieldId, groupId, req.params.domainCode))) {
      return res.status(404).json({ error: 'Custom field not found' });
    }
    const {
      fieldLabel,
      isRequired,
      defaultValue,
      options,
      minLength,
      maxLength,
      minValue,
      maxValue,
      pattern,
      helpText,
      sortOrder,
    } = req.body;

    const field = await prisma.customFieldDefinition.update({
      where: { id: fieldId },
      data: {
        fieldLabel,
        isRequired,
        defaultValue,
        options,
        minLength,
        maxLength,
        minValue,
        maxValue,
        pattern,
        helpText,
        sortOrder,
      },
    });

    res.json({ field });
  } catch (error: any) {
    console.error('Error updating custom field:', error);
    res.status(500).json({ error: error.message || 'Failed to update custom field' });
  }
});

/**
 * DELETE /api/group-domains/:domainCode/layers/:layerId/custom-fields/:fieldId
 * Soft delete a custom field definition
 */
router.delete('/:domainCode/layers/:layerId/custom-fields/:fieldId', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }
    const { fieldId } = req.params;
    // Tenant isolation:verify the field belongs to the caller's tenant.
    if (!(await customFieldInGroup(fieldId, groupId, req.params.domainCode))) {
      return res.status(404).json({ error: 'Custom field not found' });
    }

    await prisma.customFieldDefinition.update({
      where: { id: fieldId },
      data: { isActive: false },
    });

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error deleting custom field:', error);
    res.status(500).json({ error: error.message || 'Failed to delete custom field' });
  }
});

export default router;

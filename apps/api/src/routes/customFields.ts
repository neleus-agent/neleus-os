/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Custom Fields & Custom Enum Routes
 * API endpoints for client-customizable enum values and custom extension fields
 */

import { Router, Request, Response } from 'express';
import { createPrismaClient } from '../lib/prismaFactory';
import { authenticate } from '../middleware/authMiddleware';
import { authorizeDomain, denyUnreadableDomain, resolveReadableDomainCodes } from './nodes/shared';
import { denyHiddenNode, nodeReadScope, nodeVisible } from './nodes/readGate';
import { refuseNodeWrite } from './nodes/writeGate';

const router = Router();
const prisma = createPrismaClient();

// All custom field routes require authentication
router.use(authenticate);

// ============================================
// CUSTOM ENUM VALUES
// ============================================

/**
 * POST /api/custom-fields/custom-enums/hide
 * Hide a system enum value for this group
 * (Literal route — must be before :id param routes)
 */
router.post('/custom-enums/hide', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });

    const { enumName, value } = req.body;

    if (!enumName || !value) {
      return res.status(400).json({ error: 'enumName and value are required' });
    }

    const hidden = await prisma.hiddenSystemEnumValue.upsert({
      where: {
        groupId_enumName_value: {
          groupId: user.groupId,
          enumName,
          value,
        },
      },
      update: {},
      create: {
        groupId: user.groupId,
        enumName,
        value,
      },
    });

    res.status(201).json({ hidden });
  } catch (error: any) {
    console.error('Error hiding enum value:', error);
    res.status(500).json({ error: error.message || 'Failed to hide enum value' });
  }
});

/**
 * DELETE /api/custom-fields/custom-enums/unhide
 * Unhide a system enum value for this group
 * (Literal route — must be before :id param routes)
 */
router.delete('/custom-enums/unhide', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });

    const { enumName, value } = req.body;

    if (!enumName || !value) {
      return res.status(400).json({ error: 'enumName and value are required' });
    }

    await prisma.hiddenSystemEnumValue.deleteMany({
      where: {
        groupId: user.groupId,
        enumName,
        value,
      },
    });

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error unhiding enum value:', error);
    res.status(500).json({ error: error.message || 'Failed to unhide enum value' });
  }
});

/**
 * GET /api/custom-fields/custom-enums/:enumName
 * List custom values + hidden system values for a specific enum
 */
router.get('/custom-enums/:enumName', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });

    const { enumName } = req.params;

    const [customValues, hiddenValues] = await Promise.all([
      prisma.customEnumValue.findMany({
        where: {
          groupId: user.groupId,
          enumName,
        },
        orderBy: { sortOrder: 'asc' },
      }),
      prisma.hiddenSystemEnumValue.findMany({
        where: {
          groupId: user.groupId,
          enumName,
        },
      }),
    ]);

    res.json({
      customValues,
      hiddenValues: hiddenValues.map((h) => h.value),
    });
  } catch (error: any) {
    console.error('Error fetching custom enum values:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch custom enum values' });
  }
});

/**
 * POST /api/custom-fields/custom-enums
 * Add a custom enum value
 */
router.post('/custom-enums', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });

    const { enumName, value, label, description, color, sortOrder } = req.body;

    if (!enumName || !value || !label) {
      return res.status(400).json({ error: 'enumName, value, and label are required' });
    }

    const customValue = await prisma.customEnumValue.create({
      data: {
        groupId: user.groupId,
        enumName,
        value,
        label,
        description: description || null,
        color: color || null,
        sortOrder: sortOrder ?? 0,
      },
    });

    res.status(201).json({ customValue });
  } catch (error: any) {
    console.error('Error creating custom enum value:', error);
    if (error.code === 'P2002') {
      return res.status(409).json({ error: 'A custom value with this name already exists for this enum' });
    }
    res.status(500).json({ error: error.message || 'Failed to create custom enum value' });
  }
});

/**
 * PATCH /api/custom-fields/custom-enums/:id
 * Update a custom enum value
 */
router.patch('/custom-enums/:id', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });

    const { id } = req.params;

    // Verify ownership
    const existing = await prisma.customEnumValue.findFirst({
      where: { id, groupId: user.groupId },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Custom enum value not found' });
    }

    const { label, description, color, sortOrder, isActive } = req.body;

    const updateData: Record<string, any> = {};
    if (label !== undefined) updateData.label = label;
    if (description !== undefined) updateData.description = description;
    if (color !== undefined) updateData.color = color;
    if (sortOrder !== undefined) updateData.sortOrder = sortOrder;
    if (isActive !== undefined) updateData.isActive = isActive;

    const customValue = await prisma.customEnumValue.update({
      where: { id },
      data: updateData,
    });

    res.json({ customValue });
  } catch (error: any) {
    console.error('Error updating custom enum value:', error);
    res.status(500).json({ error: error.message || 'Failed to update custom enum value' });
  }
});

/**
 * DELETE /api/custom-fields/custom-enums/:id
 * Remove a custom enum value
 */
router.delete('/custom-enums/:id', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });

    const { id } = req.params;

    // Verify ownership
    const existing = await prisma.customEnumValue.findFirst({
      where: { id, groupId: user.groupId },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Custom enum value not found' });
    }

    await prisma.customEnumValue.delete({
      where: { id },
    });

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error deleting custom enum value:', error);
    res.status(500).json({ error: error.message || 'Failed to delete custom enum value' });
  }
});

// ============================================
// CUSTOM FIELDS
// ============================================

/**
 * GET /api/custom-fields/custom-fields
 * List custom field definitions for a domain
 * Optional query: ?domainCode=RISK
 */
router.get('/custom-fields', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });

    const { domainCode } = req.query;

    const where: Record<string, any> = {
      groupId: user.groupId,
    };

    if (domainCode) {
      where.domainCode = domainCode as string;
    }

    const fields = await prisma.customField.findMany({
      where,
      orderBy: [{ domainCode: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    });

    res.json({ fields });
  } catch (error: any) {
    console.error('Error fetching custom fields:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch custom fields' });
  }
});

/**
 * POST /api/custom-fields/custom-fields
 * Create a custom field definition
 */
router.post('/custom-fields', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });

    const {
      domainCode,
      extensionType,
      key,
      label,
      type,
      section,
      sortOrder,
      options,
      isRequired,
      helpText,
      placeholder,
    } = req.body;

    if (!domainCode || !extensionType || !key || !label || !type) {
      return res.status(400).json({
        error: 'domainCode, extensionType, key, label, and type are required',
      });
    }

    const field = await prisma.customField.create({
      data: {
        groupId: user.groupId,
        domainCode,
        extensionType,
        key,
        label,
        type,
        section: section || 'Custom Fields',
        sortOrder: sortOrder ?? 0,
        options: options || null,
        isRequired: isRequired ?? false,
        helpText: helpText || null,
        placeholder: placeholder || null,
      },
    });

    res.status(201).json({ field });
  } catch (error: any) {
    console.error('Error creating custom field:', error);
    if (error.code === 'P2002') {
      return res.status(409).json({ error: 'A custom field with this key already exists for this domain' });
    }
    res.status(500).json({ error: error.message || 'Failed to create custom field' });
  }
});

/**
 * PATCH /api/custom-fields/custom-fields/:id
 * Update a custom field definition
 */
router.patch('/custom-fields/:id', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });

    const { id } = req.params;

    // Verify ownership
    const existing = await prisma.customField.findFirst({
      where: { id, groupId: user.groupId },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Custom field not found' });
    }

    const {
      label,
      type,
      section,
      sortOrder,
      options,
      isRequired,
      isActive,
      helpText,
      placeholder,
    } = req.body;

    const updateData: Record<string, any> = {};
    if (label !== undefined) updateData.label = label;
    if (type !== undefined) updateData.type = type;
    if (section !== undefined) updateData.section = section;
    if (sortOrder !== undefined) updateData.sortOrder = sortOrder;
    if (options !== undefined) updateData.options = options;
    if (isRequired !== undefined) updateData.isRequired = isRequired;
    if (isActive !== undefined) updateData.isActive = isActive;
    if (helpText !== undefined) updateData.helpText = helpText;
    if (placeholder !== undefined) updateData.placeholder = placeholder;

    const field = await prisma.customField.update({
      where: { id },
      data: updateData,
    });

    res.json({ field });
  } catch (error: any) {
    console.error('Error updating custom field:', error);
    res.status(500).json({ error: error.message || 'Failed to update custom field' });
  }
});

/**
 * DELETE /api/custom-fields/custom-fields/:id
 * Deactivate a custom field (soft delete — sets isActive=false)
 */
router.delete('/custom-fields/:id', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });

    const { id } = req.params;

    // Verify ownership
    const existing = await prisma.customField.findFirst({
      where: { id, groupId: user.groupId },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Custom field not found' });
    }

    const field = await prisma.customField.update({
      where: { id },
      data: { isActive: false },
    });

    res.json({ field });
  } catch (error: any) {
    console.error('Error deactivating custom field:', error);
    res.status(500).json({ error: error.message || 'Failed to deactivate custom field' });
  }
});

// ============================================
// NODE CUSTOM FIELD VALUES
// ============================================

/**
 * GET /api/custom-fields/nodes/:nodeId/custom-values
 * Get custom field values for a specific node
 * Accessible by ADMIN and EDITOR roles
 */
router.get('/nodes/:nodeId/custom-values', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN' && user.role !== 'EDITOR') {
      return res.status(403).json({ error: 'Editor or Admin access required' });
    }

    const { nodeId } = req.params;

    // Verify the node belongs to the user's group
    const node = await prisma.node.findFirst({
      where: { id: nodeId, groupId: user.groupId },
      select: { id: true, domainCode: true, orgUnitNodeId: true },
    });

    if (!node) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The read walls of GET /api/nodes/:id: private floor and org unit (404), then the domain gate (403).
    if (await denyHiddenNode(req, res, user.groupId, node)) return;
    if (await denyUnreadableDomain(req, res, node.domainCode)) return;

    const values = await prisma.customFieldNodeValue.findMany({
      where: { nodeId },
      include: {
        customField: true,
      },
    });

    res.json({ values });
  } catch (error: any) {
    console.error('Error fetching custom field values:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch custom field values' });
  }
});

/**
 * PATCH /api/custom-fields/nodes/:nodeId/custom-values
 * Update custom field values for a specific node
 * Accessible by ADMIN and EDITOR roles
 * Body: { values: { customFieldId, textValue?, numberValue?, booleanValue?, dateValue?, jsonValue? }[] }
 */
router.patch('/nodes/:nodeId/custom-values', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });
    if (user.role !== 'ADMIN' && user.role !== 'EDITOR') {
      return res.status(403).json({ error: 'Editor or Admin access required' });
    }

    const { nodeId } = req.params;
    const { values } = req.body;

    if (!Array.isArray(values)) {
      return res.status(400).json({ error: 'values array is required' });
    }

    // Verify the node belongs to the user's group
    const node = await prisma.node.findFirst({
      where: { id: nodeId, groupId: user.groupId },
      select: { id: true, domainCode: true, orgUnitNodeId: true },
    });

    if (!node) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // Walls and org-unit write scope (./writeGate); no proposal action carries custom values, so no maker-checker.
    if (await refuseNodeWrite(req, res, user.groupId, [node], { makerChecker: false })) return;

    // A value on a record is a write to that record: the role alone is not enough, the caller (and an
    // acting agent) needs WRITE on the record's domain, as every node write does.
    const authz = await authorizeDomain(req, 'write', node.domainCode, node.id);
    if (!authz.allow) {
      return res.status(403).json({ error: 'Access denied', message: `You cannot write to ${node.domainCode}`, ...(authz.reason ? { reason: authz.reason } : {}) });
    }

    const results = [];

    for (const entry of values) {
      const { customFieldId, textValue, numberValue, booleanValue, dateValue, jsonValue } = entry;

      if (!customFieldId) {
        continue;
      }

      // Verify the custom field belongs to the user's group
      const field = await prisma.customField.findFirst({
        where: { id: customFieldId, groupId: user.groupId },
      });

      if (!field) {
        continue;
      }

      const result = await prisma.customFieldNodeValue.upsert({
        where: {
          nodeId_customFieldId: {
            nodeId,
            customFieldId,
          },
        },
        update: {
          textValue: textValue !== undefined ? textValue : undefined,
          numberValue: numberValue !== undefined ? numberValue : undefined,
          booleanValue: booleanValue !== undefined ? booleanValue : undefined,
          dateValue: dateValue !== undefined ? (dateValue ? new Date(dateValue) : null) : undefined,
          jsonValue: jsonValue !== undefined ? jsonValue : undefined,
        },
        create: {
          nodeId,
          customFieldId,
          textValue: textValue || null,
          numberValue: numberValue ?? null,
          booleanValue: booleanValue ?? null,
          dateValue: dateValue ? new Date(dateValue) : null,
          jsonValue: jsonValue || null,
        },
        include: {
          customField: true,
        },
      });

      results.push(result);
    }

    res.json({ values: results });
  } catch (error: any) {
    console.error('Error updating custom field values:', error);
    res.status(500).json({ error: error.message || 'Failed to update custom field values' });
  }
});

/**
 * POST /api/custom-fields/nodes/batch
 * Batch fetch custom field values for multiple nodes
 * Body: { nodeIds: string[] } (max 500)
 * Returns: { byNode: Record<string, CustomFieldNodeValue[]> }
 */
router.post('/nodes/batch', async (req: Request, res: Response) => {
  try {
    const user = (req as any).user;
    if (!user?.groupId) return res.status(401).json({ error: 'Unauthorized' });

    const { nodeIds } = req.body;
    if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
      return res.status(400).json({ error: 'nodeIds array is required' });
    }
    if (nodeIds.length > 500) {
      return res.status(400).json({ error: 'Maximum 500 nodeIds per request' });
    }

    // Verify nodes belong to this group, then keep only the ones the caller could read one by one: the
    // domain read filter the listings use, and the private-floor and org-unit walls (./nodes/readGate).
    // A node that fails either is omitted, as a listing omits it.
    // eslint-disable-next-line no-restricted-syntax -- gated via nodeVisible (the private-floor wall) below
    const tenantNodes = await prisma.node.findMany({
      where: { id: { in: nodeIds }, groupId: user.groupId },
      select: { id: true, domainCode: true, orgUnitNodeId: true },
    });
    const [readable, scope] = await Promise.all([resolveReadableDomainCodes(req), nodeReadScope(req, user.groupId)]);
    const validIds = new Set(tenantNodes
      .filter((n) => (!readable || readable.includes(n.domainCode)) && nodeVisible(scope, n))
      .map((n) => n.id));

    const values = await prisma.customFieldNodeValue.findMany({
      where: { nodeId: { in: [...validIds] } },
      include: { customField: true },
    });

    // Group by node ID
    const byNode: Record<string, any[]> = {};
    for (const val of values) {
      if (!byNode[val.nodeId]) byNode[val.nodeId] = [];
      byNode[val.nodeId].push(val);
    }

    res.json({ byNode });
  } catch (error: any) {
    console.error('Error fetching batch custom field values:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch batch custom field values' });
  }
});

export default router;

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — extension & custom-field handlers
 * Update node extension data and read/update custom field values.
 */

import { Request, Response } from 'express';
import { ExtensionType } from '@prisma/client';
import nodeService from '../../services/nodeService';
import { extractAuditContext } from '../../services/auditService';
import { extensionTableFor } from '../../services/node/extensionTables';
import { prisma, getAuthUser, authorizeDomain, denyUnreadableDomain, isNodeInOrgScope } from './shared';
import { nodeHiddenFromReader } from './readGate';
import { refuseNodeWrite } from './writeGate';
import { agentSignal as agentSignalOf } from '../../services/humanOnlyAct';
import { ExtensionDataError, machineExtensionRefusal } from '../../services/node/lifecycle';

export async function updateExtensionHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;
    const { extensionType, data } = req.body;

    if (!extensionType || !data) {
      return res.status(400).json({ error: 'extensionType and data are required' });
    }

    // Without authorization here any authenticated user
    // could mutate any node's extension payload (any tenant, any domain role). Gate it: tenant-scope the
    // node fetch, then authorize the write through the two-lock choke point (the accountable-human gate
    // fires for agent writes).
    const existingNode = await nodeService.getNodeById(id, user.groupId);
    if (!existingNode) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    // The gates of PATCH /api/nodes/:id: walls, org-unit write scope, maker-checker (./writeGate).
    if (await refuseNodeWrite(req, res, user.groupId, [existingNode], { makerChecker: true })) return;
    const authz = await authorizeDomain(req, 'write', existingNode.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to modify ${existingNode.domainCode} domain data`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) { req.actingAgentId = authz.actingAgentId; req.onBehalfOfUserId = authz.onBehalfOfUserId; }

    if (agentSignalOf(req)) {
      const field = machineExtensionRefusal(String(extensionType), data);
      if (field) {
        return res.status(403).json({ error: `An agent may not set ${field}; it records a human decision`, reason: 'HUMAN_ONLY_ACT' });
      }
    }

    const extension = await nodeService.updateNodeExtension(
      id,
      extensionType as ExtensionType,
      data,
      extractAuditContext(req)
    );

    // Announce writes to fields an installed extension declared deprecated
    const { buildDeprecatedHeader } = await import('../../services/fieldDeprecations');
    const extensionModelMap: Record<string, string> = {
      VENDOR: 'nodeVendorInfo', RISK: 'nodeRiskInfo', CONTROL: 'nodeControlInfo',
      INCIDENT: 'nodeIncidentInfo', PROCESS: 'nodeProcessInfo', ASSET: 'nodeAssetInfo',
      AUDIT: 'nodeAuditInfo', POLICY: 'nodePolicyInfo', TRAINING: 'nodeTrainingInfo',
      DATA: 'nodeDataInfo',
    };
    // Tables an installed extension registered are announced on the same header as every other extension.
    const modelName = extensionModelMap[extensionType as string] ?? extensionTableFor(extensionType as string)?.model;
    if (modelName) {
      const deprecatedHeader = buildDeprecatedHeader(modelName, Object.keys(data));
      if (deprecatedHeader) {
        res.setHeader('X-Deprecated-Fields', deprecatedHeader);
      }
    }

    res.json({ extension });
  } catch (error: any) {
    if (error instanceof ExtensionDataError) return res.status(400).json({ error: error.message });
    console.error('Error updating extension:', error);
    res.status(500).json({ error: error.message || 'Failed to update extension' });
  }
}

export async function getCustomFieldsHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const { id } = req.params;

    // CustomFieldValue has no RLS policy, so every wall is applied here, exactly as GET /api/nodes/:id
    // applies them: the node in the caller's tenant (404), the private-floor and org-unit walls (404),
    // then the domain read gate (403).
    const node = await nodeService.getNodeById(id, user.groupId);
    if (!node || (await nodeHiddenFromReader(req, user.groupId, node))) {
      return res.status(404).json({ error: 'Node not found' });
    }
    if (await denyUnreadableDomain(req, res, node.domainCode)) return;

    const values = await prisma.customFieldValue.findMany({
      where: { nodeId: id, fieldDefinition: { groupId: user.groupId } },
      include: {
        fieldDefinition: true,
      },
    });

    res.json({ customFields: values });
  } catch (error) {
    console.error('Error fetching custom fields:', error);
    res.status(500).json({ error: 'Failed to fetch custom fields' });
  }
}

export async function updateCustomFieldsHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;

    // Fetch node to get domain code for permission check
    const existingNode = await nodeService.getNodeById(id, user.groupId);
    if (!existingNode || (await nodeHiddenFromReader(req, user.groupId, existingNode))) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The org-unit WRITE scope, as on PATCH /api/nodes/:id.
    if (!(await isNodeInOrgScope(req, id))) {
      return res.status(403).json({ error: 'Access denied', message: 'Node is outside your organizational unit scope' });
    }

    // Authorize through the two-lock choke point (the accountable-human gate fires for agent writes; flag-off equivalent).
    const authz = await authorizeDomain(req, 'write', existingNode.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to modify ${existingNode.domainCode} domain data`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) { req.actingAgentId = authz.actingAgentId; req.onBehalfOfUserId = authz.onBehalfOfUserId; }

    const { fields } = req.body; // Array of { fieldDefinitionId, value }

    if (!Array.isArray(fields)) {
      return res.status(400).json({ error: 'fields array is required' });
    }

    // Every definition must be this tenant's, and defined for this node's domain. A foreign id would
    // otherwise be bound to the node and its definition echoed back through `include`.
    const definitionIds = [...new Set(fields.map((f: any) => f?.fieldDefinitionId))];
    if (definitionIds.some((d) => typeof d !== 'string' || !d)) {
      return res.status(400).json({ error: 'every field needs a fieldDefinitionId' });
    }
    const known = await prisma.customFieldDefinition.findMany({
      where: { id: { in: definitionIds as string[] }, groupId: user.groupId, domainCode: existingNode.domainCode },
      select: { id: true },
    });
    if (known.length !== definitionIds.length) {
      return res.status(400).json({ error: 'Unknown custom field definition for this node' });
    }

    const results = [];

    for (const field of fields) {
      const { fieldDefinitionId, value } = field;

      const result = await prisma.customFieldValue.upsert({
        where: {
          nodeId_fieldDefinitionId: {
            nodeId: id,
            fieldDefinitionId,
          },
        },
        update: { value },
        create: {
          nodeId: id,
          fieldDefinitionId,
          value,
        },
        include: {
          fieldDefinition: true,
        },
      });

      results.push(result);
    }

    res.json({ customFields: results });
  } catch (error: any) {
    console.error('Error updating custom fields:', error);
    res.status(500).json({ error: error.message || 'Failed to update custom fields' });
  }
}

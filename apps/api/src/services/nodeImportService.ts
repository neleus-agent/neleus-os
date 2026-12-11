/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Import Service
 * Handles bulk import of nodes from CSV data
 */

import { createPrismaClient } from '../lib/prismaFactory';
import nodeService from './nodeService';
import layerService from './layerService';
import { getStatusConfigs, DEFAULT_NODE_STATUSES } from './statusConfigService';
import { isHumanTerminalStatus, agentFlipLeavesTerminalState, isHumanDecisionForType } from './node/statusConstants';

const prisma = createPrismaClient();

// ============================================
// TYPES
// ============================================

export type ImportMode = 'CREATE' | 'UPDATE' | 'UPSERT';

export interface ImportRow {
  sourceId?: string;
  name: string;
  description?: string;
  parentSourceId?: string;
  headEmail?: string;
  status?: string;
  region?: string;
  notes?: string;
}

export interface ImportError {
  row: number;
  field: string;
  message: string;
}

export interface ImportResult {
  success: number;
  failed: number;
  errors: ImportError[];
  created: Array<{ sourceId: string; omnitrexId: string; name: string }>;
  updated: Array<{ sourceId: string; omnitrexId: string; name: string }>;
}

export interface ImportInput {
  groupId: string;
  userId: string;
  domainCode: string;
  layerCode: string;
  mode: ImportMode;
  data: ImportRow[];
  /** Raw row data including [CF] columns, keyed by header name */
  rawRows?: Record<string, string>[];
  /** ORG node applied as org unit to all created rows. Required for CREATE/UPSERT into non-ORG domains. */
  orgUnitNodeId?: string;
  /** The caller is a machine (API key, acting agent, delegation, AI headers): the status walls apply. */
  machineCaller?: boolean;
}

/**
 * The status walls for one import row from a machine caller, the same ones the single-node routes hold:
 *  - create: no node may be born in a human-owned terminal status or a StatusConfig human decision;
 *  - update: no move OUT of a human-owned terminal status, no move INTO a human decision, and no status
 *    change at all on a RUN layer or in the PLCY domain (a governance act).
 * Returns the refusal message, or null when the row may proceed. A same-status update is not a move.
 */
export function statusRowRefusal(args: {
  isUpdate: boolean;
  currentStatus: string | null;
  status: string;
  humanDecision: ReadonlySet<string>;
  governanceLayer: boolean;
}): string | null {
  const { isUpdate, currentStatus, status, humanDecision, governanceLayer } = args;
  const closureAct =
    `"${status}" is a human decision, not a field: a human records it (POST /nodes/:id/closure-act) ` +
    'or mints a status-close authorization for it';
  if (!isUpdate) {
    return isHumanTerminalStatus(status) || humanDecision.has(status)
      ? `${closureAct}. An agent may not import a node into it.`
      : null;
  }
  if (status === currentStatus) return null;
  if (governanceLayer) return 'A status change on a RUN layer or in the PLCY domain is a governance act an agent may not import.';
  if (agentFlipLeavesTerminalState({ currentStatus, newStatus: status })) {
    return `The node is in the human-owned terminal state "${currentStatus}"; an agent may not move it out (TERMINAL_STATE_LOCKED).`;
  }
  if (humanDecision.has(status)) return `${closureAct}. An agent may not import a move into it.`;
  return null;
}

// ============================================
// VALIDATION
// ============================================

/**
 * Validate a single import row
 */
function validateRow(
  row: ImportRow,
  rowNumber: number,
  mode: ImportMode,
  existingSourceIds: Set<string>,
  seenSourceIds: Set<string>,
  validStatusValues: string[]
): ImportError[] {
  const errors: ImportError[] = [];

  // Name is always required
  if (!row.name || row.name.trim() === '') {
    errors.push({ row: rowNumber, field: 'name', message: 'Name is required' });
  }

  // Source ID validation based on mode
  if (mode === 'UPDATE') {
    if (!row.sourceId || row.sourceId.trim() === '') {
      errors.push({ row: rowNumber, field: 'sourceId', message: 'Source ID is required for UPDATE mode' });
    } else if (!existingSourceIds.has(row.sourceId)) {
      errors.push({ row: rowNumber, field: 'sourceId', message: `Node with sourceId "${row.sourceId}" not found` });
    }
  } else if (mode === 'CREATE' && row.sourceId) {
    // In CREATE mode, sourceId must not already exist
    if (existingSourceIds.has(row.sourceId)) {
      errors.push({ row: rowNumber, field: 'sourceId', message: `Node with sourceId "${row.sourceId}" already exists` });
    }
  }

  // Check for duplicates within the file
  if (row.sourceId && row.sourceId.trim() !== '') {
    if (seenSourceIds.has(row.sourceId)) {
      errors.push({ row: rowNumber, field: 'sourceId', message: `Duplicate sourceId "${row.sourceId}" in import file` });
    }
    seenSourceIds.add(row.sourceId);
  }

  // Status validation — against the layer's StatusConfig vocabulary (same source createNode/updateNode enforce)
  if (row.status && !validStatusValues.includes(row.status.toUpperCase())) {
    errors.push({
      row: rowNumber,
      field: 'status',
      message: `Invalid status "${row.status}" for this layer. Must be one of: ${validStatusValues.join(', ')}`,
    });
  }

  return errors;
}

// ============================================
// IMPORT LOGIC
// ============================================

/**
 * Import nodes from parsed CSV data
 */
export async function importNodes(input: ImportInput): Promise<ImportResult> {
  const { groupId, userId, domainCode, layerCode, mode, data, orgUnitNodeId } = input;

  const result: ImportResult = {
    success: 0,
    failed: 0,
    errors: [],
    created: [],
    updated: [],
  };

  if (data.length === 0) {
    result.errors.push({ row: 0, field: '', message: 'No data to import' });
    return result;
  }

  // Get layer config
  const layerConfig = await layerService.getLayerConfigByCode(
    groupId,
    domainCode.toUpperCase(),
    layerCode.toUpperCase()
  );

  if (!layerConfig) {
    result.errors.push({ row: 0, field: '', message: 'Layer not found or not enabled for this group' });
    return result;
  }

  // Fail fast: creating non-ORG nodes requires an org unit (nodeService.createNode enforces it per node —
  // catch it here once instead of surfacing one error per row)
  const isOrgDomain = domainCode.toUpperCase() === 'ORG';
  const mayCreate = mode === 'CREATE' || mode === 'UPSERT';
  if (mayCreate && !isOrgDomain) {
    if (!orgUnitNodeId) {
      result.errors.push({
        row: 0,
        field: 'orgUnitNodeId',
        message: 'orgUnitNodeId is required to import nodes into a non-ORG domain in CREATE or UPSERT mode',
      });
      result.failed = data.length;
      return result;
    }
    const orgNode = await prisma.node.findFirst({
      where: { id: orgUnitNodeId, groupId, domainCode: 'ORG', isActive: true },
      select: { id: true },
    });
    if (!orgNode) {
      result.errors.push({
        row: 0,
        field: 'orgUnitNodeId',
        message: 'orgUnitNodeId must reference an active node in the ORG domain',
      });
      result.failed = data.length;
      return result;
    }
  }

  // Resolve the layer's status vocabulary once (StatusConfig — the same source createNode/updateNode validate against)
  const statusConfigs = await getStatusConfigs(groupId, layerConfig.id);
  const validStatusValues = statusConfigs.map(s => s.value);

  // Get all existing nodes in this layer to check for duplicates
  const existingNodes = await prisma.node.findMany({
    where: {
      groupId,
      groupLayerConfigId: layerConfig.id,
      isActive: true,
    },
    select: { id: true, sourceId: true, omnitrexId: true, statusValue: true },
  });

  const existingSourceIds = new Set(existingNodes.map(n => n.sourceId));
  const sourceIdToNode = new Map(existingNodes.map(n => [n.sourceId, n]));

  // Get all users for head lookup
  const users = await prisma.user.findMany({
    where: { groupId, isActive: true },
    select: { id: true, email: true },
  });
  const emailToUserId = new Map(users.map(u => [u.email.toLowerCase(), u.id]));

  // Get all potential parent nodes (one level up)
  let parentSourceIdToNode = new Map<string, { id: string; omnitrexId: string }>();
  if (layerConfig.level > 1) {
    // Get layer one level up
    const parentLayerConfigs = await prisma.groupLayerConfig.findMany({
      where: {
        groupDomainConfigId: layerConfig.groupDomainConfigId,
        level: { lt: layerConfig.level },
        isEnabled: true,
      },
      select: { id: true },
    });

    if (parentLayerConfigs.length > 0) {
      const parentNodes = await prisma.node.findMany({
        where: {
          groupId,
          groupLayerConfigId: { in: parentLayerConfigs.map(l => l.id) },
          isActive: true,
        },
        select: { id: true, sourceId: true, omnitrexId: true },
      });
      parentSourceIdToNode = new Map(parentNodes.map(n => [n.sourceId, { id: n.id, omnitrexId: n.omnitrexId }]));
    }
  }

  // Validate all rows first
  const seenSourceIds = new Set<string>();
  for (let i = 0; i < data.length; i++) {
    const rowErrors = validateRow(data[i], i + 1, mode, existingSourceIds, seenSourceIds, validStatusValues);
    result.errors.push(...rowErrors);
  }

  // The status walls PATCH, bulk and create hold for a machine caller, checked for every row before any
  // write (a refused row fails the whole import, like every other validation error here).
  if (input.machineCaller) {
    const humanDecision = new Set(
      statusConfigs
        .filter((s) => s.requiresClosureAct || isHumanDecisionForType(layerConfig.extensionType, s.value))
        .map((s) => s.value),
    );
    const governanceLayer = layerCode.toUpperCase() === 'RUN' || domainCode.toUpperCase() === 'PLCY';
    for (let i = 0; i < data.length; i++) {
      const row = data[i];
      const status = row.status ? row.status.toUpperCase() : undefined;
      if (!status) continue;
      const existing = row.sourceId ? sourceIdToNode.get(row.sourceId) : undefined;
      const isUpdate = mode === 'UPDATE' || (mode === 'UPSERT' && !!existing);
      const message = statusRowRefusal({
        isUpdate,
        currentStatus: existing?.statusValue ?? null,
        status,
        humanDecision,
        governanceLayer,
      });
      if (message) result.errors.push({ row: i + 1, field: 'status', message });
    }
  }

  // Validate parent references
  for (let i = 0; i < data.length; i++) {
    const row = data[i];
    if (row.parentSourceId && row.parentSourceId.trim() !== '') {
      if (!parentSourceIdToNode.has(row.parentSourceId)) {
        result.errors.push({
          row: i + 1,
          field: 'parentSourceId',
          message: `Parent node with sourceId "${row.parentSourceId}" not found`,
        });
      }
    } else if (layerConfig.level > 1) {
      // Parent is required for non-root layers
      result.errors.push({
        row: i + 1,
        field: 'parentSourceId',
        message: 'Parent source ID is required for non-root layer nodes',
      });
    }
  }

  // Validate head emails
  for (let i = 0; i < data.length; i++) {
    const row = data[i];
    if (row.headEmail && row.headEmail.trim() !== '') {
      if (!emailToUserId.has(row.headEmail.toLowerCase())) {
        result.errors.push({
          row: i + 1,
          field: 'headEmail',
          message: `User with email "${row.headEmail}" not found`,
        });
      }
    }
  }

  // If there are validation errors, return early
  if (result.errors.length > 0) {
    result.failed = data.length;
    return result;
  }

  // Detect [CF] columns from rawRows and load custom field definitions
  const customFieldHeaders: string[] = [];
  const customFieldDefs = new Map<string, { id: string; type: string; label: string }>();

  if (input.rawRows && input.rawRows.length > 0) {
    const firstRaw = input.rawRows[0];
    for (const header of Object.keys(firstRaw)) {
      if (header.startsWith('[CF] ')) {
        customFieldHeaders.push(header);
      }
    }

    if (customFieldHeaders.length > 0) {
      // Load custom field definitions for this domain
      const cfDefs = await prisma.customField.findMany({
        where: { groupId, domainCode: domainCode.toUpperCase(), isActive: true },
        select: { id: true, label: true, type: true },
      });

      for (const cf of cfDefs) {
        customFieldDefs.set(`[CF] ${cf.label}`, cf);
      }
    }
  }

  // Process each row
  for (let i = 0; i < data.length; i++) {
    const row = data[i];
    const rowNumber = i + 1;

    try {
      const existingNode = row.sourceId ? sourceIdToNode.get(row.sourceId) : null;
      const shouldUpdate = mode === 'UPDATE' || (mode === 'UPSERT' && existingNode);
      const shouldCreate = mode === 'CREATE' || (mode === 'UPSERT' && !existingNode);

      // Prepare common data
      const headId = row.headEmail ? emailToUserId.get(row.headEmail.toLowerCase()) : undefined;
      const parentNode = row.parentSourceId ? parentSourceIdToNode.get(row.parentSourceId) : null;
      const status = row.status ? row.status.toUpperCase() : undefined;

      let nodeId: string | null = null;

      if (shouldUpdate && existingNode) {
        // Update existing node
        const updatedNode = await nodeService.updateNode(existingNode.id, {
          name: row.name.trim(),
          description: row.description?.trim() || undefined,
          notes: row.notes?.trim() || undefined,
          headId: headId || null,
          statusValue: status,
          region: row.region?.trim() || null,
          modifiedById: userId,
        });

        nodeId = updatedNode.id;
        result.updated.push({
          sourceId: updatedNode.sourceId,
          omnitrexId: updatedNode.omnitrexId,
          name: updatedNode.name,
        });
        result.success++;
      } else if (shouldCreate) {
        // Create new node
        const newNode = await nodeService.createNode({
          groupId,
          groupLayerConfigId: layerConfig.id,
          domainCode: domainCode.toUpperCase(),
          layerLevel: layerConfig.level,
          parentId: parentNode?.id || undefined,
          orgUnitNodeId: isOrgDomain ? undefined : orgUnitNodeId,
          name: row.name.trim(),
          sourceId: row.sourceId?.trim() || undefined,
          description: row.description?.trim() || undefined,
          notes: row.notes?.trim() || undefined,
          headId: headId || undefined,
          statusValue: status,
          region: row.region?.trim() || undefined,
          createdById: userId,
        });

        nodeId = newNode.id;
        result.created.push({
          sourceId: newNode.sourceId,
          omnitrexId: newNode.omnitrexId,
          name: newNode.name,
        });
        result.success++;

        // Add to maps for subsequent rows that might reference this as parent
        if (newNode.sourceId) {
          existingSourceIds.add(newNode.sourceId);
          sourceIdToNode.set(newNode.sourceId, {
            id: newNode.id,
            sourceId: newNode.sourceId,
            omnitrexId: newNode.omnitrexId,
            statusValue: newNode.statusValue,
          });
        }
      }

      // Process custom field values for this node
      if (nodeId && input.rawRows && customFieldHeaders.length > 0) {
        const rawRow = input.rawRows[i];
        for (const header of customFieldHeaders) {
          const cfDef = customFieldDefs.get(header);
          if (!cfDef) continue;

          const rawValue = rawRow[header]?.trim();
          if (!rawValue && rawValue !== '0') continue;

          // Parse value by field type
          const upsertData: any = {
            nodeId,
            customFieldId: cfDef.id,
            textValue: null,
            numberValue: null,
            booleanValue: null,
            dateValue: null,
            jsonValue: null,
          };

          switch (cfDef.type) {
            case 'TEXT':
            case 'SELECT':
              upsertData.textValue = rawValue;
              break;
            case 'NUMBER':
              upsertData.numberValue = Number(rawValue) || null;
              break;
            case 'BOOLEAN':
              upsertData.booleanValue = ['yes', 'true', '1'].includes(rawValue.toLowerCase());
              break;
            case 'DATE':
              upsertData.dateValue = rawValue ? new Date(rawValue) : null;
              break;
            case 'MULTI_SELECT':
              upsertData.jsonValue = rawValue.split(';').map((v: string) => v.trim()).filter(Boolean);
              break;
            default:
              upsertData.textValue = rawValue;
          }

          await prisma.customFieldNodeValue.upsert({
            where: {
              nodeId_customFieldId: { nodeId, customFieldId: cfDef.id },
            },
            update: upsertData,
            create: upsertData,
          });
        }
      }
    } catch (error: any) {
      result.errors.push({
        row: rowNumber,
        field: '',
        message: error.message || 'Failed to process row',
      });
      result.failed++;
    }
  }

  return result;
}

/**
 * Generate CSV template for a layer
 */
export function generateCsvTemplate(layerLabel: string, isRootLayer: boolean, exampleStatus?: string): string {
  const headers = ['sourceId', 'name', 'description'];

  if (!isRootLayer) {
    headers.push('parentSourceId');
  }

  headers.push('headEmail', 'status', 'region', 'notes');

  const exampleRow = [
    'EXT-001',
    `Example ${layerLabel}`,
    `Description of the ${layerLabel.toLowerCase()}`,
  ];

  if (!isRootLayer) {
    exampleRow.push('PARENT-001');
  }

  exampleRow.push('user@example.com', exampleStatus || DEFAULT_NODE_STATUSES[0].value, 'EU', 'Internal notes');

  return [
    headers.join(','),
    exampleRow.join(','),
  ].join('\n');
}

export default {
  importNodes,
  generateCsvTemplate,
};

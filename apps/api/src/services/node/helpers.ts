/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { ExtensionType } from '@prisma/client';
import { prisma } from './client';
import { extensionTableDelegate, extensionTableFor } from './extensionTables';

// ============================================
// RECORD ID (omnitrexId) GENERATION
// ============================================

/**
 * Generate the next ID for a node
 * Format: {TENANT_TOKEN}-{LAYER_CODE}-{7_DIGIT_SEQ}
 */
export async function generateOmnitrexId(
  groupId: string,
  domainCode: string,
  layerCode: string
): Promise<string> {
  // Get the tenant token (opaque omnitrexId prefix)
  const group = await prisma.group.findUnique({
    where: { id: groupId },
    select: { omnitrexIdPrefix: true },
  });

  if (!group) {
    throw new Error('Group not found');
  }
  if (!group.omnitrexIdPrefix) {
    throw new Error(`Group ${groupId} has no omnitrexIdPrefix — run the prefix backfill before generating IDs`);
  }

  // Get or create sequence counter
  const counter = await prisma.layerSequenceCounter.upsert({
    where: {
      groupId_domainCode_layerCode: {
        groupId,
        domainCode,
        layerCode,
      },
    },
    update: {
      lastValue: { increment: 1 },
    },
    create: {
      groupId,
      domainCode,
      layerCode,
      lastValue: 1,
    },
  });

  const layerUpper = layerCode.toUpperCase();

  // Check if the generated ID already exists (stale counter recovery)
  // If it does, find the max existing sequence and jump ahead
  const candidateId = `${group.omnitrexIdPrefix}-${layerUpper}-${counter.lastValue.toString().padStart(7, '0')}`;
  const existing = await prisma.node.findUnique({ where: { omnitrexId: candidateId }, select: { id: true } });

  if (!existing) {
    return candidateId;
  }

  // Collision: find the actual max sequence for this prefix and reset counter
  const prefix = `${group.omnitrexIdPrefix}-${layerUpper}-`;
  const maxNode = await prisma.node.findFirst({
    where: { omnitrexId: { startsWith: prefix } },
    orderBy: { omnitrexId: 'desc' },
    select: { omnitrexId: true },
  });

  let nextValue = counter.lastValue + 1;
  if (maxNode) {
    const maxSeq = parseInt(maxNode.omnitrexId.replace(prefix, ''), 10);
    if (!isNaN(maxSeq) && maxSeq >= nextValue) {
      nextValue = maxSeq + 1;
    }
  }

  // Update counter to the correct value
  await prisma.layerSequenceCounter.update({
    where: { groupId_domainCode_layerCode: { groupId, domainCode, layerCode } },
    data: { lastValue: nextValue },
  });

  return `${group.omnitrexIdPrefix}-${layerUpper}-${nextValue.toString().padStart(7, '0')}`;
}

/**
 * Create the appropriate extension for a node
 */
export async function createNodeExtension(nodeId: string, extensionType: ExtensionType) {
  const extensionMap: Partial<Record<ExtensionType, () => Promise<any>>> = {
    LEGAL: () =>
      prisma.nodeLegalEntityInfo.create({ data: { nodeId } }),
    PROCESS: () =>
      prisma.nodeProcessInfo.create({ data: { nodeId } }),
    ASSET: () =>
      prisma.nodeAssetInfo.create({ data: { nodeId } }),
    VENDOR: () =>
      prisma.nodeVendorInfo.create({ data: { nodeId } }),
    RISK: () =>
      prisma.nodeRiskInfo.create({ data: { nodeId } }),
    CONTROL: () =>
      prisma.nodeControlInfo.create({ data: { nodeId } }),
    INCIDENT: () =>
      prisma.nodeIncidentInfo.create({ data: { nodeId } }),
    AUDIT: () =>
      prisma.nodeAuditInfo.create({ data: { nodeId } }),
    PROJECT: () =>
      prisma.nodeProjectInfo.create({ data: { nodeId } }),
    TRAINING: () =>
      prisma.nodeTrainingInfo.create({ data: { nodeId } }),
    POLICY: () =>
      prisma.nodePolicyInfo.create({ data: { nodeId } }),
    DATA: () =>
      prisma.nodeDataInfo.create({ data: { nodeId } }),
    CUSTOMER: () =>
      prisma.nodeCustomerInfo.create({ data: { nodeId } }),
    PRODUCT: () =>
      prisma.nodeProductInfo.create({ data: { nodeId } }),
    PORTFOLIO: () =>
      prisma.nodePortfolioInfo.create({ data: { nodeId } }),
    REPORT: () =>
      prisma.nodeReportInfo.create({ data: { nodeId } }),
    FINDING: () =>
      prisma.nodeFindingInfo.create({ data: { nodeId } }),
    INDICATOR: () =>
      prisma.nodeIndicatorInfo.create({ data: { nodeId } }),
  };

  // A type with no table of its own (neither in the core nor registered by an extension) mints nothing at
  // create: "no extension" is a valid outcome.
  const table = extensionMap[extensionType] ? undefined : extensionTableFor(extensionType);
  const createFn = extensionMap[extensionType]
    ?? (table ? () => extensionTableDelegate(table).create({ data: { nodeId } }) : null);
  if (createFn) {
    await createFn();
  }
}

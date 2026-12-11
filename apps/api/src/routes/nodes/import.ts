/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — CSV import handlers
 * Import nodes from CSV data and download CSV templates.
 */

import { Request, Response } from 'express';
import layerService from '../../services/layerService';
import nodeImportService from '../../services/nodeImportService';
import { getFirstStatus } from '../../services/statusConfigService';
import { prisma, getAuthUser } from './shared';
import { denyHiddenTargets } from './readGate';
import { refuseNodeWrite } from './writeGate';
import { agentSignal } from '../../services/humanOnlyAct';

export async function importNodesHandler(req: Request, res: Response) {
    try {
      const user = getAuthUser(req);
      if (!user) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const { domainCode, layerCode, mode, data, rawRows, orgUnitNodeId } = req.body;

      if (!domainCode || !layerCode || !mode || !data) {
        return res.status(400).json({
          error: 'Required fields: domainCode, layerCode, mode, data',
        });
      }

      if (!['CREATE', 'UPDATE', 'UPSERT'].includes(mode)) {
        return res.status(400).json({
          error: 'mode must be one of: CREATE, UPDATE, UPSERT',
        });
      }

      if (!Array.isArray(data) || data.length === 0) {
        return res.status(400).json({
          error: 'data must be a non-empty array',
        });
      }

      // Limit import size
      if (data.length > 1000) {
        return res.status(400).json({
          error: 'Maximum 1000 rows per import',
        });
      }

      // The gates every direct node write runs (./writeGate), before any row is written: an UPDATE or
      // UPSERT row that matches an existing node is a PATCH of that node (walls, org-unit write scope,
      // maker-checker), and the org unit new rows are given must be one the caller can read.
      if (await denyHiddenTargets(req, res, user.groupId, [orgUnitNodeId])) return;
      // The parents rows name (parentSourceId) must be nodes the caller can read: a row may not attach under
      // a node behind the private floor or the org-unit wall.
      const parentSourceIds = Array.isArray(data)
        ? [...new Set(data.map((r: any) => r?.parentSourceId).filter((s: unknown): s is string => typeof s === 'string' && s.trim() !== ''))]
        : [];
      if (parentSourceIds.length) {
        // eslint-disable-next-line no-restricted-syntax -- gated via denyHiddenTargets (the private-floor wall) below
        const parents = await prisma.node.findMany({ where: { groupId: user.groupId, sourceId: { in: parentSourceIds } }, select: { id: true } });
        if (await denyHiddenTargets(req, res, user.groupId, parents.map((p) => p.id))) return;
      }
      if (mode !== 'CREATE') {
        const sourceIds = [...new Set(data.map((r: any) => r?.sourceId).filter((s: unknown): s is string => typeof s === 'string' && s !== ''))];
        const layer = sourceIds.length
          ? await layerService.getLayerConfigByCode(user.groupId, String(domainCode).toUpperCase(), String(layerCode).toUpperCase())
          : null;
        if (layer) {
          // eslint-disable-next-line no-restricted-syntax -- gated via refuseNodeWrite (the private-floor wall) below
          const matched = await prisma.node.findMany({
            where: { groupId: user.groupId, groupLayerConfigId: layer.id, isActive: true, sourceId: { in: sourceIds } },
            select: { id: true, domainCode: true, orgUnitNodeId: true },
          });
          if (matched.length && (await refuseNodeWrite(req, res, user.groupId, matched, { makerChecker: true }))) return;
        }
      }

      const result = await nodeImportService.importNodes({
        groupId: user.groupId,
        userId: user.userId,
        domainCode: domainCode.toUpperCase(),
        layerCode: layerCode.toUpperCase(),
        mode,
        data,
        rawRows: Array.isArray(rawRows) ? rawRows : undefined,
        orgUnitNodeId: typeof orgUnitNodeId === 'string' && orgUnitNodeId.trim() !== '' ? orgUnitNodeId : undefined,
        // The machine signal PATCH and create use: the status walls then hold for every row.
        machineCaller: !!agentSignal(req),
      });

      res.json(result);
    } catch (error: any) {
      console.error('Error importing nodes:', error);
      res.status(500).json({ error: error.message || 'Failed to import nodes' });
    }
}

export async function importTemplateHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { domainCode, layerCode } = req.query;

    if (!domainCode || !layerCode) {
      return res.status(400).json({
        error: 'Required query params: domainCode, layerCode',
      });
    }

    // Get layer config
    const layerConfig = await layerService.getLayerConfigByCode(
      user.groupId,
      (domainCode as string).toUpperCase(),
      (layerCode as string).toUpperCase()
    );

    if (!layerConfig) {
      return res.status(404).json({ error: 'Layer not found' });
    }

    // Example status = the layer's default (first StatusConfig by sortOrder), so the template round-trips
    const firstStatus = await getFirstStatus(user.groupId, layerConfig.id);

    const template = nodeImportService.generateCsvTemplate(
      layerConfig.singularLabel,
      layerConfig.level === 1,
      firstStatus?.value
    );

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${domainCode}-${layerCode}-template.csv"`
    );
    res.send(template);
  } catch (error: any) {
    console.error('Error generating template:', error);
    res.status(500).json({ error: error.message || 'Failed to generate template' });
  }
}

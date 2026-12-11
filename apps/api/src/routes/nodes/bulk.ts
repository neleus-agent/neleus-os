/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — bulk operations
 * Bulk update / soft-delete / restore / permanent-delete / link creation.
 */

import { Request, Response } from 'express';
import nodeService from '../../services/nodeService';
import { extractAuditContext, createNodeAuditLog, logNodeChanges } from '../../services/auditService';
import { prisma, getAuthUser, authorizeDomain, evidenceCascadeGuard } from './shared';
import { refuseNodeWrite, refuseForeignUsers } from './writeGate';
import { denyHiddenTargets } from './readGate';
import { agentFlipLeavesTerminalState } from '../../services/node/statusConstants';
import { resolveRestoreStatusValue, validateStatusValue } from '../../services/statusConfigService';
import { readStatusInput, scopesRejectingStatus } from '../../services/node/statusInput';
import { NODE_BULK_WRITABLE_FIELDS } from '../../services/node/fieldRegistry';
import { closureActRefusal } from '../../services/node/closureGuard';
import { agentSignal as agentSignalOf, agentArchiveRefusal } from '../../services/humanOnlyAct';

/** Header the brain sends to name the agent it is acting as (mirrors shared.ts). */
const ACTING_AGENT_HEADER = 'x-acting-agent-id';

/**
 * Authorize a bulk write over many nodes through the two-lock choke point (authorizeDomain),
 * all-or-nothing. Header-gated fast path:
 *   - Human-direct (no x-acting-agent-id header → the accountable-human gate is inert): authorize ONCE per
 *     UNIQUE domainCode (targetNodeId omitted; the flag-off path ignores it anyway).
 *   - Agent-acting (header present): fan out PER-NODE so the accountable-human gate resolves against each
 *     record's own headId.
 * On the FIRST deny it writes the 403 and returns false — the caller must NOT perform the write (the write
 * stays atomic). Flag-off, both branches call the same checkDomainPermission with the same args, so the
 * allow/deny outcome is the same on either branch.
 */
async function authorizeBulkWrite(
  req: Request,
  res: Response,
  nodes: { id: string; domainCode: string }[],
  denyMessage: (domainCode: string) => string,
): Promise<boolean> {
  // Any machine signal, not only the acting-agent header: a delegation token names an agent without it, and
  // the accountable-human check of the single-record route must hold for that caller too.
  const agentActing = req.headers[ACTING_AGENT_HEADER] !== undefined || !!agentSignalOf(req);
  const checks: { domainCode: string; targetNodeId?: string }[] = agentActing
    ? nodes.map((n) => ({ domainCode: n.domainCode, targetNodeId: n.id }))
    : [...new Set(nodes.map((n) => n.domainCode))].map((domainCode) => ({ domainCode }));

  for (const c of checks) {
    const authz = await authorizeDomain(req, 'write', c.domainCode, c.targetNodeId);
    if (!authz.allow) {
      res.status(403).json({
        error: 'Access denied',
        message: denyMessage(c.domainCode),
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
      return false;
    }
    // Carry the dual principals to the audit path (agent authorship + accountable human).
    if (authz.actingAgentId) {
      req.actingAgentId = authz.actingAgentId;
      req.onBehalfOfUserId = authz.onBehalfOfUserId;
    }
  }
  return true;
}

export async function bulkUpdateHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { nodeIds, updates } = req.body;

    if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
      return res.status(400).json({ error: 'nodeIds array is required' });
    }

    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      return res.status(400).json({ error: 'updates object is required' });
    }

    // The status this body asks for, read ONCE (services/node/statusInput). The invariant of this handler:
    // the value every guard below judges is the value the write stores. A cleared, non-string or
    // two-valued status is refused here, before any record is looked up, so the answer says nothing
    // about which records exist.
    const statusInput = readStatusInput(updates);
    if ('error' in statusInput) {
      return res.status(400).json({ error: statusInput.error, message: statusInput.message });
    }
    const bulkNewStatus = statusInput.status;

    // Fetch all nodes to check permissions AND snapshot the pre-update values of every bulk-writable
    // field: the old value is needed to emit a proper per-field audit diff instead of a
    // diff-less 'bulk_update' blob.
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (scoped to explicit caller-supplied nodeIds for a write-permission check, not a roster)
    const nodes = await prisma.node.findMany({
      where: { id: { in: nodeIds }, groupId: user.groupId },
      select: {
        id: true, domainCode: true, statusValue: true, groupLayerConfigId: true, groupLayerConfig: { select: { code: true } },
        headId: true, assigneeId: true, delegateId: true, orgUnitNodeId: true,
      },
    });

    if (nodes.length === 0) {
      return res.status(404).json({ error: 'No nodes found' });
    }
    // The gates of PATCH /api/nodes/:id, for every node, all or nothing (./writeGate).
    if (await refuseNodeWrite(req, res, user.groupId, nodes, { makerChecker: true })) return;
    if (await refuseForeignUsers(res, user.groupId, [updates.headId, updates.assigneeId, updates.delegateId])) return;
    // A new owning org unit must be one the caller can read, as on PATCH.
    if (await denyHiddenTargets(req, res, user.groupId, [updates.orgUnitNodeId])) return;

    // Check write permission through the two-lock choke point (per-node when an agent acts, else per-domain).
    if (!(await authorizeBulkWrite(req, res, nodes, (d) => `You do not have permission to modify ${d} domain data`))) {
      return; // 403 already sent
    }

    // The owning organisation unit follows the single-record rules: never cleared on a record outside the ORG
    // domain, and a new one is an active ORG record of this tenant. Without this the write below stored
    // whatever id it was given, another tenant's or a non-ORG record's included.
    if (updates.orgUnitNodeId !== undefined) {
      const unitId = updates.orgUnitNodeId;
      if (unitId === null || unitId === '') {
        if (nodes.some((n) => n.domainCode !== 'ORG')) {
          return res.status(400).json({ error: 'orgUnitNodeId cannot be cleared on non-ORG domain nodes' });
        }
      } else {
        const unit = typeof unitId === 'string'
          // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (one caller-named id, existence only; denyHiddenTargets ran above)
          ? await prisma.node.findFirst({ where: { id: unitId, groupId: user.groupId, domainCode: 'ORG', isActive: true }, select: { id: true } })
          : null;
        if (!unit) {
          return res.status(400).json({ error: 'orgUnitNodeId must reference an active node in the ORG domain' });
        }
      }
    }

    // The single-node PATCH accepts only a status of the record's own layer; so does this route, for
    // every target, all or nothing. Asked after the permission checks, once per layer in the batch.
    if (bulkNewStatus !== undefined) {
      const rejected = await scopesRejectingStatus(
        nodes.map((n) => n.groupLayerConfigId),
        bulkNewStatus,
        (scopeKey, status) => validateStatusValue(user.groupId, scopeKey, status),
      );
      if (rejected.length > 0) {
        return res.status(400).json({
          error: 'Invalid status for this layer',
          message: `"${bulkNewStatus}" is not a status of every selected record's layer; nothing was changed.`,
        });
      }
    }

    // Bulk parity: the single-node PATCH refuses an agent-context
    // status flip out of a human-owned terminal state (and RUN/PLCY governance flips); the bulk route sets
    // statusValue via updateMany, so without this guard an agent could reopen a sealed node in bulk. Enforce
    // the SAME invariants here, per target node, BEFORE the all-or-nothing updateMany. Human-direct bulk
    // (no agent signal) is unaffected.
    // One copy of the rule (humanOnlyAct.agentSignal): an API key is a machine caller too.
    const bulkAgentSignal = !!agentSignalOf(req);
    if (bulkAgentSignal && bulkNewStatus !== undefined) {
      for (const n of nodes) {
        const layerCode = n.groupLayerConfig?.code;
        if (layerCode === 'RUN' || n.domainCode === 'PLCY') {
          return res.status(403).json({
            error: 'Agent-context status flip refused',
            message:
              `${n.domainCode === 'PLCY' ? 'Policy' : 'Run'} status changes from agent context must go through ` +
              `mint-to-close or human-direct closure-act (node ${n.id}); bulk agent status-flip refused.`,
          });
        }
        if (agentFlipLeavesTerminalState({ currentStatus: n.statusValue, newStatus: bulkNewStatus })) {
          return res.status(403).json({
            error: 'Agent-context terminal-state flip refused',
            message:
              `Node ${n.id} is in the human-owned terminal state "${n.statusValue}"; an agent may not move it ` +
              'out of a terminal state (bulk). A human must reopen it via POST /nodes/:id/closure-act.',
            reason: 'TERMINAL_STATE_LOCKED',
          });
        }
      }
    }

    // Bulk parity for the closure-act wall, for the same reason
    // as the terminal-state guard above: a rule enforced only on the single-node PATCH is a rule
    // with a bulk-shaped hole. Per target node, all-or-nothing, BEFORE the updateMany. Note this also
    // binds a HUMAN bulk write when an extension's status gate applies: that gate judges the record,
    // and moving twenty records at once is exactly when nobody checks twenty of them. A status-close
    // token binds ONE node, so it can satisfy at most one member of a batch: a machine bulk flip into
    // a ceremonial status is, in practice, refused. That is the intended shape, not a gap.
    if (bulkNewStatus !== undefined) {
      for (const n of nodes) {
        const refusal = await closureActRefusal({
          req,
          nodeId: n.id,
          groupId: user.groupId,
          scopeKey: n.groupLayerConfigId ?? null,
          newStatus: bulkNewStatus,
          currentStatus: n.statusValue,
          authorizationToken: (req.body as Record<string, unknown>)?.authorizationToken,
        });
        if (refusal) return res.status(403).json(refusal);
      }
    }

    // Prepare update data
    const updateData: any = {
      modifiedById: user.userId,
      updatedAt: new Date(),
    };

    // The same value the guards judged, never a second reading of the body.
    if (bulkNewStatus !== undefined) updateData.statusValue = bulkNewStatus;
    // The remaining bulk-writable fields come from the one canonical registry subset
    // (NODE_BULK_WRITABLE_FIELDS) so this allowlist cannot drift from the single-node
    // registry. Empty string → null (clear) coercion preserved.
    for (const field of NODE_BULK_WRITABLE_FIELDS) {
      if (updates[field] !== undefined) updateData[field] = updates[field] || null;
    }

    // Perform bulk update
    const result = await prisma.node.updateMany({
      where: { id: { in: nodeIds }, groupId: user.groupId },
      data: updateData,
    });

    // Audit: a proper per-field diff via the SHARED logNodeChanges — the same
    // registry-governed audit the single-node path uses — rather than a diff-less 'bulk_update'
    // blob that captures no old value and logs no-op fields as changes. Iterate the nodes we
    // actually found + authorized (each carries its own pre-update snapshot); no-op fields are
    // skipped by logNodeChanges' oldValue !== newValue check.
    const ctx = extractAuditContext(req);
    for (const n of nodes) {
      await logNodeChanges(n.id, n, updateData, ctx);
    }

    res.json({
      success: true,
      updated: result.count,
      message: `${result.count} nodes updated`,
    });
  } catch (error: any) {
    console.error('Error in bulk update:', error);
    res.status(500).json({ error: error.message || 'Failed to update nodes' });
  }
}

export async function bulkDeleteHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { nodeIds } = req.body;

    if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
      return res.status(400).json({ error: 'nodeIds array is required' });
    }

    // Fetch all nodes to check permissions
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (scoped to explicit caller-supplied nodeIds for a write-permission check, not a roster)
    const nodes = await prisma.node.findMany({
      where: { id: { in: nodeIds }, groupId: user.groupId },
      select: { id: true, domainCode: true, layerCode: true, statusValue: true, orgUnitNodeId: true, groupLayerConfig: { select: { code: true } } },
    });

    if (nodes.length === 0) {
      return res.status(404).json({ error: 'No nodes found' });
    }
    // The gates of DELETE /api/nodes/:id, for every node, all or nothing (./writeGate).
    if (await refuseNodeWrite(req, res, user.groupId, nodes, { makerChecker: true })) return;

    // The whole batch is refused if an agent would archive a decision record.
    if (agentSignalOf(req)) {
      // The layer as the single-record archive reads it: the column, else the layer configuration's code.
      const blocked = nodes.map((n) => agentArchiveRefusal({ domainCode: n.domainCode, layerCode: n.layerCode ?? n.groupLayerConfig?.code, statusValue: n.statusValue })).find(Boolean);
      if (blocked) return res.status(403).json({ error: `An agent may not archive ${blocked}; a human does`, reason: 'HUMAN_ONLY_ACT', act: 'DELETE' });
    }

    // Check write permission through the two-lock choke point (per-node when an agent acts, else per-domain).
    if (!(await authorizeBulkWrite(req, res, nodes, (d) => `You do not have permission to delete ${d} domain data`))) {
      return; // 403 already sent
    }

    // Soft delete all nodes
    const result = await prisma.node.updateMany({
      where: { id: { in: nodeIds }, groupId: user.groupId },
      data: {
        isActive: false,
        modifiedById: user.userId,
        updatedAt: new Date(),
      },
    });

    // Audit: one ARCHIVED entry per affected node (the nodes found in this tenant, never a sent id)
    const ctx = extractAuditContext(req);
    for (const n of nodes) {
      await createNodeAuditLog(n.id, 'ARCHIVED', ctx);
    }

    res.json({
      success: true,
      deleted: result.count,
      message: `${result.count} nodes deleted`,
    });
  } catch (error: any) {
    console.error('Error in bulk delete:', error);
    res.status(500).json({ error: error.message || 'Failed to delete nodes' });
  }
}

export async function bulkRestoreHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // no 'LIVE' default — an omitted status keeps each node's pre-archive
    // statusValue; an explicit one is vocabulary-validated per scope and refuses the whole batch.
    const { nodeIds, status } = req.body;

    if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
      return res.status(400).json({ error: 'nodeIds array is required' });
    }

    // Fetch all nodes to check permissions (include soft-deleted)
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (scoped to explicit caller-supplied nodeIds for a write-permission check, not a roster)
    const nodes = await prisma.node.findMany({
      where: { id: { in: nodeIds }, groupId: user.groupId },
      select: { id: true, domainCode: true, isActive: true, groupId: true, groupLayerConfigId: true, statusValue: true, orgUnitNodeId: true },
    });

    if (nodes.length === 0) {
      return res.status(404).json({ error: 'No nodes found' });
    }
    // The gates of a single restore, for every node, all or nothing (./writeGate).
    if (await refuseNodeWrite(req, res, user.groupId, nodes, { makerChecker: true })) return;

    // Check write permission through the two-lock choke point (per-node when an agent acts, else per-domain).
    if (!(await authorizeBulkWrite(req, res, nodes, (d) => `You do not have permission to restore ${d} domain data`))) {
      return; // 403 already sent
    }
    // An agent restores to the pre-archive status; choosing a status is a status change, which goes
    // through PATCH and its status walls.
    if (status !== undefined && agentSignalOf(req)) {
      return res.status(403).json({ error: 'Agent-context status on restore refused', message: 'An agent restores a node to its pre-archive status; change the status afterwards with PATCH /api/nodes/:id.' });
    }

    // Restore all nodes (both soft-deleted and ARCHIVED status). Each node resolves its own
    // restore status: pre-archive value when still valid vocabulary, else the
    // scope's first status. An invalid explicit status refuses the WHOLE batch before any write.
    const targets = nodes.filter((n) => !n.isActive || n.statusValue === 'ARCHIVED');
    let byStatus: Map<string | null, string[]>;
    try {
      byStatus = new Map();
      for (const n of targets) {
        const resolved = await resolveRestoreStatusValue(n, status as string | undefined);
        const bucket = byStatus.get(resolved);
        if (bucket) bucket.push(n.id);
        else byStatus.set(resolved, [n.id]);
      }
    } catch (e: any) {
      if (/^Invalid status /.test(e?.message || '')) {
        return res.status(400).json({ error: e.message });
      }
      throw e;
    }
    let restoredCount = 0;
    for (const [resolvedStatus, ids] of byStatus) {
      const r = await prisma.node.updateMany({
        where: { id: { in: ids }, groupId: user.groupId },
        data: {
          isActive: true,
          statusValue: resolvedStatus,
          modifiedById: user.userId,
          updatedAt: new Date(),
        },
      });
      restoredCount += r.count;
    }
    const result = { count: restoredCount };

    // Audit: one RESTORED entry per restored node (never a sent id outside the batch)
    const ctx = extractAuditContext(req);
    for (const n of targets) {
      await createNodeAuditLog(n.id, 'RESTORED', ctx);
    }

    res.json({
      success: true,
      restored: result.count,
      message: `${result.count} nodes restored`,
    });
  } catch (error: any) {
    console.error('Error in bulk restore:', error);
    res.status(500).json({ error: error.message || 'Failed to restore nodes' });
  }
}

export async function bulkPermanentDeleteHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // ADMIN only - hard delete is destructive
    if (user.role !== 'ADMIN') {
      return res.status(403).json({
        error: 'Access denied',
        message: 'Only administrators can permanently delete data',
      });
    }

    const { nodeIds, confirmationText } = req.body;

    if (!Array.isArray(nodeIds) || nodeIds.length === 0) {
      return res.status(400).json({ error: 'nodeIds array is required' });
    }

    // Fetch nodes to verify they exist and belong to this group
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (scoped to explicit caller-supplied nodeIds for an existence check, not a roster)
    const nodes = await prisma.node.findMany({
      where: { id: { in: nodeIds }, groupId: user.groupId },
      select: { id: true, name: true, domainCode: true, orgUnitNodeId: true },
    });

    if (nodes.length === 0) {
      return res.status(404).json({ error: 'No nodes found' });
    }
    // The walls and the org-unit write scope of a single permanent delete (which runs no maker-checker).
    if (await refuseNodeWrite(req, res, user.groupId, nodes, { makerChecker: false })) return;

    // Hardening (additive): route the destructive delete through the two-lock choke point too. Flag-off an
    // ADMIN resolves to checkDomainPermission → true (no-op, unchanged); flag-on it adds the accountable-human gate per node
    // when an agent acts.
    if (!(await authorizeBulkWrite(req, res, nodes, (d) => `You do not have permission to modify ${d} domain data`))) {
      return; // 403 already sent
    }

    // Require confirmation text for safety (node name or "DELETE")
    if (!confirmationText || confirmationText !== 'DELETE') {
      return res.status(400).json({
        error: 'Confirmation required',
        message: 'Please provide confirmationText: "DELETE" to confirm permanent deletion',
      });
    }

    // Evidence-cascade confirm gate: refuse to silently hide evidence across the
    // selected subtrees unless the caller acknowledges the blast radius. Covers agents/scripts too.
    const preview = await nodeService.getDeleteCascadePreviewMany(nodes.map(n => n.id));
    const cascadeGuard = evidenceCascadeGuard(req, preview);
    if (cascadeGuard) {
      return res.status(409).json(cascadeGuard);
    }

    // Perform hard delete
    const result = await nodeService.hardDeleteNodes(nodes.map(n => n.id), extractAuditContext(req));

    res.json({
      success: true,
      deleted: result.deletedCount,
      deletedIds: result.deletedIds,
      message: `${result.deletedCount} nodes permanently deleted`,
    });
  } catch (error: any) {
    console.error('Error in bulk permanent delete:', error);
    res.status(500).json({ error: error.message || 'Failed to permanently delete nodes' });
  }
}

export async function bulkLinksHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { sourceNodeIds, targetNodeId, targetNodeIds, sourceNodeId, notes } = req.body;

    // Determine the operation mode:
    // Mode 1: Multiple sources -> single target (sourceNodeIds + targetNodeId)
    // Mode 2: Single source -> multiple targets (sourceNodeId + targetNodeIds)
    let sources: string[] = [];
    let targets: string[] = [];

    if (Array.isArray(sourceNodeIds) && sourceNodeIds.length > 0 && targetNodeId) {
      // Mode 1: Many-to-one
      sources = sourceNodeIds;
      targets = [targetNodeId];
    } else if (sourceNodeId && Array.isArray(targetNodeIds) && targetNodeIds.length > 0) {
      // Mode 2: One-to-many
      sources = [sourceNodeId];
      targets = targetNodeIds;
    } else {
      return res.status(400).json({
        error: 'Invalid parameters',
        message: 'Provide either (sourceNodeIds + targetNodeId) for many-to-one, or (sourceNodeId + targetNodeIds) for one-to-many',
      });
    }

    // Fetch source nodes to check permissions and verify they exist
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (scoped to explicit caller-supplied source nodeIds, not a roster)
    const sourceNodes = await prisma.node.findMany({
      where: { id: { in: sources }, groupId: user.groupId },
      select: { id: true, domainCode: true, orgUnitNodeId: true },
    });

    if (sourceNodes.length === 0) {
      return res.status(404).json({ error: 'No source nodes found' });
    }
    // The gates of POST /:id/links on every source, all or nothing; the targets get the read walls.
    if (await refuseNodeWrite(req, res, user.groupId, sourceNodes, { makerChecker: true })) return;
    if (await denyHiddenTargets(req, res, user.groupId, targets)) return;

    // Check write permission for the SOURCE nodes' domains (source governs) through the two-lock choke
    // point (per-source-node when an agent acts, else per-source-domain).
    if (!(await authorizeBulkWrite(req, res, sourceNodes, (d) => `You do not have permission to create links from ${d} domain`))) {
      return; // 403 already sent
    }

    // Verify target nodes exist
    // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (scoped to explicit caller-supplied target nodeIds, not a roster)
    const targetNodes = await prisma.node.findMany({
      where: { id: { in: targets }, groupId: user.groupId },
      select: { id: true },
    });

    if (targetNodes.length === 0) {
      return res.status(404).json({ error: 'No target nodes found' });
    }

    // Build all source-target pairs, excluding self-links
    const pairs: { sourceNodeId: string; targetNodeId: string }[] = [];
    // From the records FOUND in this tenant, never from the ids as sent: an id that names nothing here links nothing.
    for (const { id: sourceId } of sourceNodes) {
      for (const { id: tgtId } of targetNodes) {
        if (sourceId !== tgtId) {
          pairs.push({ sourceNodeId: sourceId, targetNodeId: tgtId });
        }
      }
    }

    if (pairs.length === 0) {
      return res.status(400).json({ error: 'No valid links to create (self-links are not allowed)' });
    }

    // Bidirectional duplicate check — filter out pairs where reverse link already exists
    const reverseLinks = await prisma.nodeLink.findMany({
      where: {
        OR: pairs.map(p => ({
          sourceNodeId: p.targetNodeId,
          targetNodeId: p.sourceNodeId,
        })),
      },
      select: { sourceNodeId: true, targetNodeId: true },
    });

    const reverseSet = new Set(reverseLinks.map(l => `${l.targetNodeId}->${l.sourceNodeId}`));
    const linksToCreate = pairs
      .filter(p => !reverseSet.has(`${p.sourceNodeId}->${p.targetNodeId}`))
      .map(p => ({
        sourceNodeId: p.sourceNodeId,
        targetNodeId: p.targetNodeId,
        notes: notes || null,
        createdById: user.userId,
      }));

    if (linksToCreate.length === 0) {
      return res.status(400).json({ error: 'All links already exist (including reverse direction)' });
    }

    // Use createMany for efficiency (ignores duplicates)
    const result = await prisma.nodeLink.createMany({
      data: linksToCreate,
      skipDuplicates: true, // Don't fail on duplicate links
    });

    // Audit: one LINKED entry per source node
    const ctx = extractAuditContext(req);
    for (const link of linksToCreate) {
      await createNodeAuditLog(link.sourceNodeId, 'LINKED', ctx, undefined, undefined, {
        targetNodeId: link.targetNodeId,
      });
    }

    const skippedBidirectional = pairs.length - linksToCreate.length;
    res.status(201).json({
      success: true,
      created: result.count,
      message: `${result.count} links created`,
      ...(skippedBidirectional > 0 && {
        warning: `${skippedBidirectional} links skipped (reverse link already exists)`,
      }),
    });
  } catch (error: any) {
    console.error('Error in bulk link creation:', error);
    res.status(500).json({ error: error.message || 'Failed to create links' });
  }
}

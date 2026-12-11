/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Router, Request, Response } from 'express';
import { authenticateJwtOrApiKey } from '../middleware/apiKeyMiddleware';
import { prisma } from '../lib/prisma';
import { successResponse, createdResponse, errorResponse, notFoundResponse, forbiddenResponse } from '../utils/apiResponse';
import { ProposalStatus, ExtensionType } from '@prisma/client';
import nodeService from '../services/nodeService';
import layerService from '../services/layerService';
import { createNodeAuditLog, createSystemAuditLog, authorityAuditCtx } from '../services/auditService';
import { authorizeDomain, resolveReadableDomainCodes } from './nodes/shared';
import { privateFloorExclusion, floorRequesterFrom } from '../services/node/privateFloor';
import { refuseHumanOnly } from '../services/humanOnlyAct';
import { refuseNodeWrite, refuseForeignUsers } from './nodes/writeGate';
import { NODE_BODY_WRITABLE_FIELDS } from '../services/node/fieldRegistry';
import { readStatusInput, scopesRejectingStatus } from '../services/node/statusInput';
import { validateStatusValue } from '../services/statusConfigService';

const router = Router();

// All proposal routes require authentication
router.use(authenticateJwtOrApiKey);

/** The most changes one proposal may carry. Reading a proposal resolves every change it holds. */
export const MAX_PROPOSAL_CHANGES = 500;

/** Answers, for each proposal's `changes`, whether the caller may read that proposal. */
type ProposalReadFilter = (changeLists: unknown[]) => Promise<boolean[]>;

const wellFormedChange = (c: unknown): c is ProposalChange =>
  !!c && typeof c === 'object' && !!(c as ProposalChange).params && typeof (c as ProposalChange).params === 'object';

/**
 * The proposal READ gate. A proposal carries the field values it proposes, so reading it is reading
 * the domains it targets. A caller sees a proposal only when every change resolves to a domain they
 * may read (`resolveReadableDomainCodes`, the two-lock answer) and touches no node on the private
 * floor. A change whose target cannot be resolved hides the proposal (deny-by-default). For an
 * unrestricted ADMIN there is nothing to narrow, so no lookup runs at all.
 *
 * Cost: each call resolves a whole page of proposals with one link query and one node query, and the
 * answers are cached for the request, so a later page only asks for ids it has not seen.
 */
async function proposalReadFilter(req: Request, groupId: string): Promise<ProposalReadFilter> {
  const [readable, excluded] = await Promise.all([
    resolveReadableDomainCodes(req),
    privateFloorExclusion(floorRequesterFrom(req), groupId),
  ]);
  if (!readable && excluded.length === 0) return async (lists) => lists.map(() => true);
  const readableSet = readable ? new Set(readable.map((c) => c.toUpperCase())) : null;
  const excludedSet = new Set(excluded);

  // Request-lifetime cache: node id -> domain (null = not found), link id -> its ends (null = not found).
  const domainOf = new Map<string, string | null>();
  const linkOf = new Map<string, LinkEnds | null>();
  const cached: ChangeLookup = {
    nodeDomains: async (ids) => ids.map((id) => domainOf.get(id)).filter((d): d is string => !!d),
    link: async (id) => linkOf.get(id) ?? null,
  };

  const readableList = async (list: unknown): Promise<boolean> => {
    if (!Array.isArray(list)) return false;
    // No change names a domain, so only a caller unrestricted on domains may read it.
    if (list.length === 0) return !readableSet;
    for (const change of list) {
      if (!wellFormedChange(change)) return false;
      const domains = await resolveChangeDomains(change, groupId, cached);
      if (domains.length === 0) return false;
      if (readableSet && domains.some((d) => !readableSet.has(d))) return false;
      if (changeNodeIds(change, linkOf).some((nid) => excludedSet.has(nid))) return false;
    }
    return true;
  };

  return async (lists) => {
    const changes = lists.flatMap((l) => (Array.isArray(l) ? l.filter(wellFormedChange) : []));
    const linkIds = [...new Set(changes
      .filter((c) => c.action === 'remove_link' && c.params.linkId)
      .map((c) => String(c.params.linkId)))].filter((id) => !linkOf.has(id));
    if (linkIds.length) {
      const links = await prisma.nodeLink.findMany({
        where: { id: { in: linkIds } },
        select: { id: true, sourceNodeId: true, targetNodeId: true },
      });
      for (const id of linkIds) linkOf.set(id, null);
      for (const l of links) linkOf.set(l.id, { sourceNodeId: l.sourceNodeId, targetNodeId: l.targetNodeId });
    }
    const nodeIds = [...new Set(changes.flatMap((c) => changeNodeIds(c, linkOf)))].filter((id) => !domainOf.has(id));
    if (nodeIds.length) {
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (by explicit nodeIds from proposal changes; returns domainCode only for the read gate, not a roster)
      const nodes = await prisma.node.findMany({
        where: { id: { in: nodeIds }, groupId },
        select: { id: true, domainCode: true },
      });
      for (const id of nodeIds) domainOf.set(id, null);
      for (const n of nodes) domainOf.set(n.id, n.domainCode);
    }
    const answers: boolean[] = [];
    for (const list of lists) answers.push(await readableList(list));
    return answers;
  };
}

/** May the caller read this one proposal? (The detail, review and execute routes.) */
async function proposalReadable(req: Request, groupId: string, changes: unknown): Promise<boolean> {
  return (await (await proposalReadFilter(req, groupId))([changes]))[0];
}

/** Every existing node a change names (target, parent, organisation unit, link endpoints), for the
 *  private-floor check. `linkOf` holds the ends of the links remove_link names. */
function changeNodeIds(change: ProposalChange, linkOf: Map<string, LinkEnds | null>): string[] {
  const p = change.params;
  const ids: unknown[] = [
    p.nodeId, p.parentId, p.orgUnitNodeId, p.sourceNodeId, p.targetNodeId,
    ...(Array.isArray(p.nodeIds) ? p.nodeIds : []),
  ];
  if (change.action === 'remove_link' && p.linkId) {
    const link = linkOf.get(String(p.linkId));
    if (link) ids.push(link.sourceNodeId, link.targetNodeId);
  }
  return ids.filter((x): x is string => typeof x === 'string' && x.length > 0);
}

/**
 * POST /api/proposals — Create a new batch proposal
 */
router.post('/', async (req: Request, res: Response) => {
  try {
    const { title, description, changes } = req.body;
    const user = req.user!;
    const { groupId } = user;
    if (!groupId) {
      return errorResponse(res, 'User is not associated with a group', 400);
    }

    if (!title || !changes || !Array.isArray(changes)) {
      return errorResponse(res, 'title and changes array are required', 400);
    }
    if (changes.length > MAX_PROPOSAL_CHANGES) {
      return errorResponse(res, `A proposal may carry at most ${MAX_PROPOSAL_CHANGES} changes (this one has ${changes.length}); split it into several proposals`, 400);
    }

    const proposal = await prisma.proposal.create({
      data: {
        groupId,
        title,
        description: description || null,
        changes,
        createdById: user.userId,
      },
      include: {
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
    });

    return createdResponse(res, proposal);
  } catch {
    return errorResponse(res, 'Failed to create proposal', 500);
  }
});

/**
 * GET /api/proposals — List proposals
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { status } = req.query;

    if (!user.groupId) {
      return errorResponse(res, 'User is not associated with a group', 400);
    }

    const where: Record<string, unknown> = { groupId: user.groupId };
    if (status && Object.values(ProposalStatus).includes(status as ProposalStatus)) {
      where.status = status;
    }

    // Drop the proposals on domains the caller may not read (see proposalReadFilter), and keep reading
    // pages until LIST_SIZE readable ones are found or the rows run out, so hidden proposals do not
    // shrink the list. Bounded at LIST_MAX_PAGES pages per request.
    const LIST_SIZE = 50;
    const LIST_MAX_PAGES = 10;
    const readable = await proposalReadFilter(req, user.groupId);
    const visible: unknown[] = [];
    for (let page = 0; page < LIST_MAX_PAGES && visible.length < LIST_SIZE; page++) {
      const rows = await prisma.proposal.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: page * LIST_SIZE,
        take: LIST_SIZE,
        include: {
          createdBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
          reviewedBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });
      const answers = await readable(rows.map((p) => p.changes));
      rows.forEach((p, i) => { if (answers[i] && visible.length < LIST_SIZE) visible.push(p); });
      if (rows.length < LIST_SIZE) break;
    }

    return successResponse(res, visible);
  } catch {
    return errorResponse(res, 'Failed to list proposals', 500);
  }
});

/**
 * GET /api/proposals/:id — Get proposal details
 */
router.get('/:id', async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { groupId } = user;
    const { id } = req.params;
    if (!groupId) {
      return errorResponse(res, 'User is not associated with a group', 400);
    }

    const proposal = await prisma.proposal.findFirst({
      where: { id, groupId },
      include: {
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        reviewedBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
    });

    // A proposal on a domain the caller may not read is a 404, so its existence is not disclosed.
    if (!proposal || !(await proposalReadable(req, groupId, proposal.changes))) {
      return notFoundResponse(res, 'Proposal not found');
    }

    return successResponse(res, proposal);
  } catch {
    return errorResponse(res, 'Failed to get proposal', 500);
  }
});

/**
 * PATCH /api/proposals/:id/review — Approve or reject a proposal
 */
router.patch('/:id/review', async (req: Request, res: Response) => {
  // Approving or rejecting a proposal is the human decision the propose tier exists for. Executing
  // an approved one (POST /:id/execute) carries out that decision and stays agent-usable.
  if (refuseHumanOnly(req, res, 'GOVERNED_CLOSE')) return;
  try {
    const user = req.user!;
    const { groupId } = user;
    const { id } = req.params;
    const { status } = req.body;
    if (!groupId) {
      return errorResponse(res, 'User is not associated with a group', 400);
    }

    if (!status || !['APPROVED', 'REJECTED'].includes(status)) {
      return errorResponse(res, 'status must be APPROVED or REJECTED', 400);
    }

    const proposal = await prisma.proposal.findFirst({
      where: { id, groupId },
    });

    // The review answer returns the whole proposal, so the read gate holds here too.
    if (!proposal || !(await proposalReadable(req, groupId, proposal.changes))) {
      return notFoundResponse(res, 'Proposal not found');
    }

    if (proposal.status !== 'PENDING') {
      return errorResponse(res, `Proposal is already ${proposal.status}`, 400);
    }

    // Maker-checker (unconditional — flag-independent): the reviewer may not be the proposer.
    // Self-approval is never legitimate under four-eyes. In the usual flow the proposer is the
    // agent's principal and the approver is the owner (distinct), so this passes; it blocks only a human
    // approving their own proposal.
    if (proposal.createdById === user.userId) {
      return forbiddenResponse(res, 'Maker-checker: you cannot review your own proposal');
    }

    // Only admins and editors can review
    if (!['ADMIN', 'EDITOR'].includes(user.role)) {
      return forbiddenResponse(res, 'Only admins and editors can review proposals');
    }

    // An approval is the human decision the execution carries out, so the approver must hold the authority
    // the changes need: write on every target domain and the walls on every node and person they name.
    if (status === 'APPROVED') {
      const changes = (proposal.changes as unknown as ProposalChange[]) ?? [];
      for (const change of changes) {
        const domains = await resolveChangeDomains(change, groupId);
        if (domains.length === 0) {
          return forbiddenResponse(res, `Cannot resolve target domain for change #${change.order} (${change.action}) — denied`);
        }
        for (const dc of domains) {
          const authz = await authorizeDomain(req, 'write', dc);
          if (!authz.allow) {
            return forbiddenResponse(res, `Not authorized to approve a write to the ${dc} domain (change #${change.order} ${change.action})`);
          }
        }
      }
      if (await refuseChangeTargets(req, res, groupId, changes)) return;
    }

    // A review is a human-only act (GOVERNED_CLOSE): it lands a chained authority row with the request
    // provenance the provenance detector reads, in the same transaction.
    // The PENDING check above is advisory; this guarded claim is the real one: two
    // concurrent reviews cannot both land, and the loser writes no PROPOSAL_REVIEW row.
    const updated = await prisma.$transaction(async (tx) => {
      const claimed = await tx.proposal.updateMany({
        where: { id, groupId, status: 'PENDING' },
        data: {
          status: status as ProposalStatus,
          reviewedById: user.userId,
          reviewedAt: new Date(),
        },
      });
      if (claimed.count !== 1) return null;
      const row = await tx.proposal.findUniqueOrThrow({
        where: { id },
        include: {
          createdBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
          reviewedBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });
      await createSystemAuditLog('PROPOSAL_REVIEW', { userId: user.userId, groupId, ...authorityAuditCtx(req) },
        'Proposal', id, { status }, tx);
      return row;
    });
    if (!updated) return errorResponse(res, 'Proposal was reviewed concurrently and is no longer PENDING', 409);

    return successResponse(res, updated);
  } catch {
    return errorResponse(res, 'Failed to review proposal', 500);
  }
});

// ============================================================================
// PROPOSAL EXECUTION ENGINE
// ============================================================================

interface ProposalChange {
  action: string;
  params: Record<string, any>;
  order: number;
}

interface ChangeResult {
  order: number;
  action: string;
  success: boolean;
  result?: any;
  error?: string;
}

/**
 * Execute a single proposal change action.
 * Maps action names to service calls, mirroring the REST API behaviour.
 */
async function executeChange(
  change: ProposalChange,
  groupId: string,
  executedById: string,
  apiKeyId?: string
): Promise<ChangeResult> {
  const { action, params, order } = change;

  try {
    switch (action) {
      case 'create_node': {
        const { domainCode, layerCode, name, parentId, sourceId, description, notes, headId, clientStatus, statusValue } = params;
        if (!domainCode || !layerCode || !name) {
          throw new Error('create_node requires domainCode, layerCode, and name');
        }

        const layerConfig = await layerService.getLayerConfigByCode(
          groupId,
          domainCode.toUpperCase(),
          layerCode.toUpperCase()
        );
        if (!layerConfig) {
          throw new Error(`Layer ${domainCode}/${layerCode} not found or not enabled`);
        }

        const node = await nodeService.createNode({
          groupId,
          groupLayerConfigId: layerConfig.id,
          domainCode: domainCode.toUpperCase(),
          layerLevel: layerConfig.level,
          parentId: parentId || undefined,
          name,
          sourceId,
          description,
          notes,
          headId,
          // statusValue is the single source of truth; accept a legacy clientStatus param too
          statusValue: (statusValue as string) || (clientStatus as string) || undefined,
          createdById: executedById,
          apiKeyId,
        });

        return { order, action, success: true, result: { nodeId: node.id, omnitrexId: node.omnitrexId } };
      }

      case 'update_node': {
        const { nodeId, ...updateFields } = params;
        if (!nodeId) throw new Error('update_node requires nodeId');
        // The fields PATCH /api/nodes/:id may write, and no others (the canonical registry).
        const fields = updateNodeFields(updateFields);

        const node = await nodeService.updateNode(nodeId, {
          ...fields,
          modifiedById: executedById,
          apiKeyId,
        });

        return { order, action, success: true, result: { nodeId: node.id } };
      }

      case 'update_node_status': {
        const { nodeId, clientStatus: newStatus, statusValue: newStatusValue } = params;
        const effectiveStatus = newStatusValue || newStatus;
        if (!nodeId || !effectiveStatus) throw new Error('update_node_status requires nodeId and statusValue');

        const node = await nodeService.updateNode(nodeId, {
          statusValue: effectiveStatus as string,
          modifiedById: executedById,
          apiKeyId,
        });

        return { order, action, success: true, result: { nodeId: node.id, status: newStatus } };
      }

      case 'archive_node': {
        const { nodeId } = params;
        if (!nodeId) throw new Error('archive_node requires nodeId');

        await nodeService.archiveNode(nodeId, executedById, { apiKeyId });

        return { order, action, success: true, result: { nodeId, archived: true } };
      }

      case 'restore_node': {
        const { nodeId, clientStatus: restoreStatus, statusValue: restoreStatusValue } = params;
        if (!nodeId) throw new Error('restore_node requires nodeId');

        // no 'LIVE' fallback — an omitted status keeps the pre-archive statusValue.
        await nodeService.restoreNode(nodeId, executedById, ((restoreStatusValue || restoreStatus) as string) || undefined, { apiKeyId });

        return { order, action, success: true, result: { nodeId, restored: true } };
      }

      case 'create_link': {
        const { sourceNodeId, targetNodeId, notes: linkNotes } = params;
        if (!sourceNodeId || !targetNodeId) throw new Error('create_link requires sourceNodeId and targetNodeId');

        if (sourceNodeId === targetNodeId) throw new Error('Cannot link a node to itself');

        // Check for existing link in either direction
        const existing = await prisma.nodeLink.findFirst({
          where: {
            OR: [
              { sourceNodeId, targetNodeId },
              { sourceNodeId: targetNodeId, targetNodeId: sourceNodeId },
            ],
          },
        });
        if (existing) throw new Error('Link already exists (including reverse direction)');

        const link = await prisma.nodeLink.create({
          data: {
            sourceNodeId,
            targetNodeId,
            notes: linkNotes || null,
            createdById: executedById,
          },
        });

        return { order, action, success: true, result: { linkId: link.id } };
      }

      case 'remove_link': {
        const { linkId } = params;
        if (!linkId) throw new Error('remove_link requires linkId');

        await prisma.nodeLink.delete({ where: { id: linkId } });

        return { order, action, success: true, result: { linkId, removed: true } };
      }

      case 'move_node': {
        const { nodeId, parentId: newParentId } = params;
        if (!nodeId || !newParentId) throw new Error('move_node requires nodeId and parentId');

        await nodeService.moveNode(nodeId, newParentId, executedById);

        return { order, action, success: true, result: { nodeId, newParentId } };
      }

      case 'update_node_extension': {
        const { nodeId, extensionType, data } = params;
        if (!nodeId || !extensionType || !data) {
          throw new Error('update_node_extension requires nodeId, extensionType, and data');
        }

        await nodeService.updateNodeExtension(nodeId, extensionType as ExtensionType, data);

        return { order, action, success: true, result: { nodeId, extensionType } };
      }

      case 'bulk_update_nodes': {
        const { nodeIds, headId, assigneeId, clientStatus: bulkStatus, statusValue: bulkStatusValue } = params;
        if (!nodeIds || !Array.isArray(nodeIds) || nodeIds.length === 0) {
          throw new Error('bulk_update_nodes requires nodeIds array');
        }

        const updateData: Record<string, any> = { modifiedById: executedById, updatedAt: new Date() };
        if (headId) updateData.headId = headId;
        if (assigneeId) updateData.assigneeId = assigneeId;
        // The status is read once and must be a status of every target's own layer, as on the direct routes.
        const bulkStatusInput = readStatusInput({ statusValue: bulkStatusValue, clientStatus: bulkStatus });
        if ('error' in bulkStatusInput) throw new Error(`bulk_update_nodes: ${bulkStatusInput.error}`);
        const effectiveBulkStatus = bulkStatusInput.status;
        if (effectiveBulkStatus !== undefined) updateData.statusValue = effectiveBulkStatus;

        // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (the proposal's own node ids, walled before execution)
        const ownNodes = await prisma.node.findMany({ where: { id: { in: nodeIds }, groupId }, select: { id: true, groupLayerConfigId: true } });
        const own = ownNodes.map((n) => n.id);
        if (effectiveBulkStatus !== undefined) {
          const rejected = await scopesRejectingStatus(
            ownNodes.map((n) => n.groupLayerConfigId),
            effectiveBulkStatus,
            (scopeKey, status) => validateStatusValue(groupId, scopeKey, status),
          );
          if (rejected.length > 0) throw new Error(`bulk_update_nodes: "${effectiveBulkStatus}" is not a status of every target's layer`);
        }
        const result = await prisma.node.updateMany({
          where: { id: { in: own }, groupId },
          data: updateData,
        });

        // Audit: one UPDATED entry per affected node (this tenant's only, never a listed foreign id)
        const { modifiedById: _m, updatedAt: _u, ...auditableFields } = updateData;
        for (const nid of own) {
          await createNodeAuditLog(nid, 'UPDATED', {
            userId: executedById,
            groupId,
            apiKeyId,
          }, 'bulk_update', undefined, auditableFields);
        }

        return { order, action, success: true, result: { updated: result.count } };
      }

      case 'bulk_archive_nodes': {
        const { nodeIds } = params;
        if (!nodeIds || !Array.isArray(nodeIds) || nodeIds.length === 0) {
          throw new Error('bulk_archive_nodes requires nodeIds array');
        }

        let archived = 0;
        for (const nid of nodeIds) {
          await nodeService.archiveNode(nid, executedById, { apiKeyId });
          archived++;
        }

        return { order, action, success: true, result: { archived } };
      }

      default:
        throw new Error(`Unknown action: ${action}`);
    }
  } catch (err: any) {
    return { order, action, success: false, error: err.message || 'Unknown error' };
  }
}

/**
 * Resolve the target GRC domain(s) a single change would write to — the input to the two-lock gate.
 * Actions carry the domain differently (create_node has it directly; node-id actions must look it up;
 * links/bulk touch several). Returns the DISTINCT domains; write must be authorized on EVERY one.
 * An empty result means the target could not be resolved → the caller denies (deny-by-default).
 *
 * Note: the execute engine has no intra-batch id placeholders (links/parents reference pre-existing
 * nodes), so resolving domains BEFORE executing is safe — no change depends on an earlier one's output.
 */
async function resolveChangeDomains(
  change: ProposalChange,
  groupId: string,
  /** Where node domains and links are looked up: the database by default, a request's batch cache for the read gate. */
  lookup: ChangeLookup = dbLookup(groupId),
): Promise<string[]> {
  const { action, params } = change;
  const domainsOf = async (ids: (string | undefined)[]): Promise<string[]> => {
    const nodeIds = ids.filter((x): x is string => !!x);
    if (nodeIds.length === 0) return [];
    return [...new Set((await lookup.nodeDomains(nodeIds)).filter((c): c is string => !!c).map((c) => c.toUpperCase()))];
  };

  switch (action) {
    case 'create_node':
      return params.domainCode ? [String(params.domainCode).toUpperCase()] : [];
    case 'update_node':
    case 'update_node_status':
    case 'archive_node':
    case 'restore_node':
    case 'move_node':
    case 'update_node_extension':
      return domainsOf([params.nodeId]);
    case 'bulk_update_nodes':
    case 'bulk_archive_nodes':
      return Array.isArray(params.nodeIds) ? domainsOf(params.nodeIds) : [];
    case 'create_link':
      return domainsOf([params.sourceNodeId, params.targetNodeId]);
    case 'remove_link': {
      if (!params.linkId) return [];
      const link = await lookup.link(String(params.linkId));
      if (!link) return [];
      return domainsOf([link.sourceNodeId, link.targetNodeId]);
    }
    default:
      return [];
  }
}

/** update_node params narrowed to the fields PATCH may write; anything else refuses the change. */
function updateNodeFields(params: Record<string, any>): Record<string, any> {
  const allowed = new Set<string>(NODE_BODY_WRITABLE_FIELDS);
  const unknown = Object.keys(params).filter((k) => !allowed.has(k) && k !== 'clientStatus');
  if (unknown.length) throw new Error(`update_node may not set: ${unknown.join(', ')}`);
  const fields: Record<string, any> = {};
  for (const k of Object.keys(params)) if (allowed.has(k)) fields[k] = params[k];
  if (!('statusValue' in fields) && 'clientStatus' in params) fields.statusValue = params.clientStatus;
  if ('statusValue' in fields && (fields.statusValue == null || fields.statusValue === '')) {
    throw new Error('update_node may not clear statusValue');
  }
  return fields;
}

/** Every existing node a change touches or names (targets, parents, link ends), and every person it names. */
async function changeRefs(change: ProposalChange, groupId: string): Promise<{ nodeIds: string[]; userIds: unknown[] }> {
  const p = change.params ?? {};
  const nodeIds: unknown[] = [p.nodeId, p.parentId, p.sourceNodeId, p.targetNodeId, p.orgUnitNodeId];
  if (Array.isArray(p.nodeIds)) nodeIds.push(...p.nodeIds);
  if (change.action === 'remove_link' && p.linkId) {
    const link = await dbLookup(groupId).link(String(p.linkId));
    if (link) nodeIds.push(link.sourceNodeId, link.targetNodeId);
  }
  return {
    nodeIds: [...new Set(nodeIds.filter((x): x is string => typeof x === 'string' && x.length > 0))],
    userIds: [p.headId, p.assigneeId, p.delegateId],
  };
}

/**
 * The walls of the direct write routes, for every node a proposal touches or names: each is a node of this
 * tenant (else 404), passes the read walls and the caller's org-unit write scope (refuseNodeWrite, without
 * maker-checker: the proposal is the four-eyes), and every person it names is a user of this tenant.
 * Run for the reviewer on approval and for the executor on execution. True when the refusal has been sent.
 */
async function refuseChangeTargets(req: Request, res: Response, groupId: string, changes: ProposalChange[]): Promise<boolean> {
  const nodeIds = new Set<string>();
  const userIds: unknown[] = [];
  for (const c of changes) {
    const r = await changeRefs(c, groupId);
    r.nodeIds.forEach((id) => nodeIds.add(id));
    userIds.push(...r.userIds);
  }
  if (nodeIds.size) {
    // eslint-disable-next-line no-restricted-syntax -- gated via refuseNodeWrite (the private-floor wall) below
    const nodes = await prisma.node.findMany({
      where: { id: { in: [...nodeIds] }, groupId },
      select: { id: true, domainCode: true, orgUnitNodeId: true },
    });
    if (nodes.length !== nodeIds.size) {
      notFoundResponse(res, 'A node this proposal names was not found');
      return true;
    }
    if (await refuseNodeWrite(req, res, groupId, nodes, { makerChecker: false })) return true;
  }
  return refuseForeignUsers(res, groupId, userIds);
}

interface LinkEnds { sourceNodeId: string; targetNodeId: string }
interface ChangeLookup {
  /** The domain codes of the nodes found among these ids (in the tenant). */
  nodeDomains(ids: string[]): Promise<string[]>;
  link(id: string): Promise<LinkEnds | null>;
}

/** The live lookup the execute engine uses: one query per call. */
function dbLookup(groupId: string): ChangeLookup {
  return {
    async nodeDomains(ids) {
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (by explicit nodeIds from the proposal change; returns domainCode only for the two-lock gate, not a roster)
      const nodes = await prisma.node.findMany({
        where: { id: { in: ids }, groupId },
        select: { domainCode: true },
      });
      return nodes.map((n) => n.domainCode);
    },
    link: (id) => prisma.nodeLink.findUnique({
      where: { id },
      select: { sourceNodeId: true, targetNodeId: true },
    }),
  };
}

/**
 * POST /api/proposals/:id/execute — Execute an approved proposal
 *
 * Processes each change in order. Stops on first failure.
 * On success, updates proposal status to EXECUTED.
 */
router.post('/:id/execute', async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { groupId } = user;
    const { id } = req.params;

    // Only admins and editors can execute
    if (!['ADMIN', 'EDITOR'].includes(user.role)) {
      return forbiddenResponse(res, 'Only admins and editors can execute proposals');
    }
    if (!groupId) {
      return errorResponse(res, 'User is not associated with a group', 400);
    }

    const proposal = await prisma.proposal.findFirst({
      where: { id, groupId },
    });

    // A proposal the executor may not read is a 404 here too, before its status is disclosed.
    if (!proposal || !(await proposalReadable(req, groupId, proposal.changes))) {
      return notFoundResponse(res, 'Proposal not found');
    }

    if (proposal.status !== 'APPROVED') {
      return errorResponse(res, `Proposal must be APPROVED to execute (current: ${proposal.status})`, 400);
    }

    // Maker-checker (unconditional): the executor may not be the proposer.
    if (proposal.createdById === user.userId) {
      return forbiddenResponse(res, 'Maker-checker: you cannot execute your own proposal');
    }

    // Parse and sort changes by order
    const changes = (proposal.changes as unknown as ProposalChange[])
      .slice()
      .sort((a, b) => a.order - b.order);

    if (changes.length === 0) {
      return errorResponse(res, 'Proposal has no changes to execute', 400);
    }

    // Lock A AT COMMIT. Authorize EVERY change's target domain BEFORE executing any, as the
    // executor acting human-direct (agent = null — the approver takes ownership by committing). This is
    // the two-lock choke point; gating on system role alone would bypass it. It is
    // deny-by-default and all-or-nothing: an unresolved domain or a single denied change stops the whole
    // execution, so no partially-authorized batch can commit. Respects OMNIVAULT_TWO_LOCK (flag-off falls
    // back to the single-lock checkDomainPermission, so solo-ADMIN the owner is unaffected).
    for (const change of changes) {
      const domains = await resolveChangeDomains(change, groupId);
      if (domains.length === 0) {
        return forbiddenResponse(res, `Cannot resolve target domain for change #${change.order} (${change.action}) — denied`);
      }
      for (const dc of domains) {
        const authz = await authorizeDomain(req, 'write', dc);
        if (!authz.allow) {
          // Name the deny reason: a MACHINE_UNATTRIBUTED refusal misread as a
          // permission gap makes an operator grant roles when the fix is sending the agent header.
          return forbiddenResponse(
            res,
            `Not authorized to write the ${dc} domain (change #${change.order} ${change.action})${authz.reason ? ` [${authz.reason}]` : ''}`,
          );
        }
      }
    }

    // The walls of the direct write routes, on every node and person the changes name.
    if (await refuseChangeTargets(req, res, groupId, changes)) return;

    // Execute changes sequentially — stop on first failure
    const results: ChangeResult[] = [];
    for (const change of changes) {
      const result = await executeChange(
        change,
        groupId,
        user.userId,
        req.apiKey?.id
      );
      results.push(result);

      if (!result.success) {
        // Stop execution on first failure
        break;
      }
    }

    const allSucceeded = results.every((r) => r.success);
    const executed = results.filter((r) => r.success).length;
    const failed = results.find((r) => !r.success);

    if (allSucceeded) {
      // Mark proposal as EXECUTED
      await prisma.proposal.update({
        where: { id },
        data: { status: 'EXECUTED' },
      });
    }

    const updated = await prisma.proposal.findFirst({
      where: { id },
      include: {
        createdBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
        reviewedBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
    });

    return successResponse(res, {
      proposal: updated,
      execution: {
        totalChanges: changes.length,
        executed,
        success: allSucceeded,
        results,
        ...(failed && {
          stoppedAt: {
            order: failed.order,
            action: failed.action,
            error: failed.error,
          },
        }),
      },
    });
  } catch (error: any) {
    console.error('Error executing proposal:', error);
    return errorResponse(res, error.message || 'Failed to execute proposal', 500);
  }
});

export default router;

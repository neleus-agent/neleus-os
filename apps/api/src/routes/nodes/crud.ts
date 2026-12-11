/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — CRUD handlers
 * Single-node create/read/update/archive/restore plus hierarchy-options listing.
 */

import { Request, Response } from 'express';
import nodeService from '../../services/nodeService';
import layerService from '../../services/layerService';
import { maskNodeForUser, maskNodesForUser } from '../../services/fieldVisibility';
import { extractAuditContext } from '../../services/auditService';
import { effectiveAiContext } from '../../middleware/aiContextMiddleware';
import { validateSearchQuery } from '../../validators/nodeValidator';
import { resolveSearchMode, explainDirectMatch } from '../../services/search/contract';
import { SemanticIndexUnavailable } from '../../services/search/semanticProvider';
import { privateFloorExclusion, floorRequesterFrom } from '../../services/node/privateFloor';
import { PermissionError } from '../../services/permissionService';
import { NodeValidationError } from '../../services/node/crud';
import { agentFlipLeavesTerminalState } from '../../services/node/statusConstants';
import { NODE_PLAIN_WRITABLE_FIELDS } from '../../services/node/fieldRegistry';
import { closureActRefusal, createStatusRefusal } from '../../services/node/closureGuard';
import { nodeReadScope, nodeVisible, denyHiddenTargets, readableNodeFilter, type ScopedNode } from './readGate';
import { refuseForeignUsers } from './writeGate';
import { listingExclusions } from '../../services/node/listingExclusions';
import { agentSignal as agentSignalOf, agentArchiveRefusal } from '../../services/humanOnlyAct';
import {
  prisma,
  getAuthUser,
  authorizeDomain,
  getAuthInfo,
  resolveOrgUnitScope,
  resolveReadableDomainCodes,
  isNodeInOrgScope,
  evidenceCascadeGuard,
  denyUnreadableDomain,
  principalRefusal,
} from './shared';
import { makerCheckerRequired, MAKER_CHECKER_REFUSAL } from '../../services/makerChecker';
import {
  workingDocBodyRefusal,
  oversizedDescriptionRefusal,
  landWorkingDocBody,
  workingDocLandingFailure,
} from './inlineWorkingDoc';

// A node write outside the caller's org-unit subtree is forbidden.
const ORG_SCOPE_DENIED = {
  error: 'Access denied',
  message: 'Node is outside your organizational unit scope',
};

export async function hierarchyOptionsHandler(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { domainCode } = req.query;
    // Exclude the private-floor (Personal) subtree unless the caller is authorized.
    const excludeNodeIds = await privateFloorExclusion(floorRequesterFrom(req), groupId);
    const options = await nodeService.getHierarchyOptions(
      groupId,
      domainCode as string | undefined,
      excludeNodeIds
    );

    res.json(options);
  } catch (error) {
    console.error('Error getting hierarchy options:', error);
    res.status(500).json({ error: 'Failed to get hierarchy options' });
  }
}

/** The canonical route string this handler serves — matched against MODE_SURFACE (the search-mode contract). */
const LIST_ROUTE = 'GET /api/nodes';

export async function listNodesHandler(req: Request, res: Response) {
  try {
    const { groupId, orgUnitScopeNodeId } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    // Search-mode switch. Absent ⇒ `direct` ⇒ this handler behaves exactly as it
    // did before the parameter existed. An unknown mode, a mode served by an anchored sub-route, or
    // a mode not yet built all REFUSE here — none of them may degrade to flat search, because a
    // caller who asked for lineage and got flat hits reads them as lineage.
    const modeResolution = resolveSearchMode(req.query.mode, LIST_ROUTE);
    if (!modeResolution.ok) {
      const { status, ...body } = modeResolution.refusal;
      return res.status(status).json(body);
    }

    // Resolve org-unit scope for this user. `scope=holding` widens the
    // read to the whole holding — everything beneath the user's top ORG ancestor.
    const holdingView = req.query.scope === 'holding';
    const orgUnitScopeNodeIds = await resolveOrgUnitScope(orgUnitScopeNodeId, { holding: holdingView });

    // Exclude the private-floor (Personal) subtree unless the caller is authorized.
    const excludeNodeIds = await privateFloorExclusion(floorRequesterFrom(req), groupId);

    // domain read grants, enforced in the QUERY. The `requireDomainRead` middleware in
    // front of this route only fires when the request NAMES a domain — an unqualified list reaches the
    // handler ungated, so the restriction has to travel with the query.
    const readableDomainCodes = await resolveReadableDomainCodes(req);

    const {
      domainCode,
      domainCodes,     // Comma-separated array for multi-domain SEARCH
      layerLevel,
      layerCodes,      // Comma-separated layer code filter
      parentId,
      status,
      search,
      nameSearch,      // Search name + description only
      headId,          // Filter by owner
      assigneeId,      // Filter by assignee
      delegateId,      // Filter by delegate
      personId,        // Unified person filter (OR head/assignee/delegate)
      agentId,         // Unified agent-seat filter (OR agentAssigneeId/agentSecondaryId)
      personSearch,    // Text search for person name
      orgUnitNodeId,   // Filter by org unit
      orgSearch,       // Text search for org unit name
      sourceSystem,    // Filter by source system
      idSearch,        // Unified ID search (omnitrexId OR sourceId)
      omnitrexId,      // Alias of idSearch — callers guess this name, and silently dropping it
                       // returns a confident, unrelated default listing
      limit = '50',
      cursor,
      // Offset pagination (alternative to cursor)
      page,
      pageSize = '50',
      sortBy = 'name',
      sortOrder = 'asc',
      includeDeleted = 'false',
      includeExtension = 'false',
      includeAncestorPath = 'false',
      includeOwnership = 'false',
      includeCreatedBy = 'false',
      // Ownership filters (filter by ORG hierarchy that OWNS the nodes)
      entityId,
      departmentId,
      teamId,
      // Column-based filters (JSON array)
      filters,
    } = req.query;

    // Parse column filters (JSON format: [{"column":"name","operator":"contains","value":"test"}])
    // The service will validate the operators
    let columnFilters: any[] | undefined;
    if (filters) {
      try {
        columnFilters = JSON.parse(filters as string);
        if (!Array.isArray(columnFilters)) {
          return res.status(400).json({ error: 'Invalid filters format. Expected JSON array.' });
        }
      } catch {
        return res.status(400).json({ error: 'Invalid filters format. Expected JSON array.' });
      }
    }

    // Parse status array (string[] — supports domain-specific status values)
    let clientStatus: string[] | undefined;
    if (status) {
      clientStatus = (status as string).split(',');
    }

    // Validate search query length
    let validatedSearch: string | undefined;
    try {
      validatedSearch = validateSearchQuery(search as string | undefined);
    } catch (error: any) {
      return res.status(400).json({ error: error.message });
    }

    // Resolve effective domain code(s) — support single domainCode or comma-separated domainCodes
    const effectiveDomainCode = domainCode as string | undefined;
    const effectiveDomainCodes = domainCodes
      ? (domainCodes as string).split(',').map(d => d.trim())
      : undefined;
    const effectiveLayerCodes = layerCodes
      ? (layerCodes as string).split(',').map(l => l.trim())
      : undefined;

    const result = await nodeService.listNodes({
      groupId,
      domainCode: effectiveDomainCode,
      domainCodes: effectiveDomainCodes,
      layerLevel: layerLevel ? parseInt(layerLevel as string) : undefined,
      layerCodes: effectiveLayerCodes,
      parentId: parentId === 'null' ? null : (parentId as string | undefined),
      clientStatus,
      search: validatedSearch,
      nameSearch: nameSearch as string | undefined,
      headId: headId as string | undefined,
      assigneeId: assigneeId as string | undefined,
      delegateId: delegateId as string | undefined,
      personId: personId as string | undefined,
      agentId: agentId as string | undefined,
      personSearch: personSearch as string | undefined,
      orgUnitNodeId: orgUnitNodeId as string | undefined,
      orgSearch: orgSearch as string | undefined,
      sourceSystem: sourceSystem as string | undefined,
      idSearch: (idSearch ?? omnitrexId) as string | undefined,
      limit: Math.min(parseInt(limit as string), 100),
      cursor: cursor as string | undefined,
      // Offset pagination (if page provided, uses offset; otherwise cursor)
      page: page ? parseInt(page as string) : undefined,
      pageSize: Math.min(parseInt(pageSize as string), 100),
      sortBy: sortBy as 'name' | 'createdAt' | 'updatedAt' | 'omnitrexId' | 'domainCode' | 'layerCode' | 'statusValue' | 'relevance',
      sortOrder: sortOrder as 'asc' | 'desc',
      includeDeleted: includeDeleted === 'true',
      // Statuses an installed extension leaves out of listings; none in the shipped core.
      excludeStatusValues: listingExclusions(),
      includeExtension: includeExtension === 'true',
      includeAncestorPath: includeAncestorPath === 'true',
      includeOwnership: includeOwnership === 'true',
      includeCreatedBy: includeCreatedBy === 'true',
      // Ownership filters
      entityId: entityId as string | undefined,
      departmentId: departmentId as string | undefined,
      teamId: teamId as string | undefined,
      // Column-based filters
      columnFilters,
      // Org-unit scope
      orgUnitScopeNodeIds,
      // private-floor exclusion
      excludeNodeIds,
      // domain-read authorisation
      readableDomainCodes,
      // Which producer resolves the term to ids. Already validated against MODE_SURFACE above.
      searchMode: modeResolution.mode,
    });

    // Mask extension fields above the caller's clearance on the list path too
    // (mirrors GET /:id and /by-omnitrex-id; ADMIN sees all).
    maskNodesForUser(result.nodes, getAuthUser(req));

    // Match explainer, opt-in only. Computed AFTER masking so it can never describe a field the caller
    // was not allowed to see, and omitted entirely unless asked for — the absent-parameter response
    // stays byte-identical, which is the backwards-compatibility guarantee.
    if (req.query.includeMatch === 'true' && validatedSearch) {
      for (const node of result.nodes) {
        // In semantic mode the explainer is the WINDOW that matched, not a field — there is no
        // field, which is the entire point of the mode. `explainDirectMatch` would return null here
        // and a null explainer on a hit reads as "matched for no reason".
        const hit = result.semantic?.hits[node.id];
        node.match = hit
          ? {
            mode: 'semantic' as const,
            score: hit.score,
            model: result.semantic!.coverage.modelId,
            proposedOnly: true as const,
            chunkIndex: hit.chunkIndex,
            chunkStart: hit.chunkStart,
            chunkChars: hit.chunkChars,
            stale: hit.stale,
          }
          : explainDirectMatch(node, validatedSearch);
      }
    }

    // When the caller's grants restricted
    // the visible domain set, SAY SO — an empty list under restriction is otherwise indistinguishable from
    // "the vault holds no such node", and both a model and an operator read it as absence.
    // `undefined` from resolveReadableDomainCodes means unrestricted; an array means narrowed.
    res.json(readableDomainCodes !== undefined
      ? { ...result, grantFiltered: true, readableDomains: readableDomainCodes.length }
      : result);
  } catch (error) {
    // The semantic provider's index cannot answer. A 503 naming the reason, never a quiet fall back
    // to keyword search — a caller who asked for semantic and received flat hits reads them as
    // semantic ones, which is the failure the search-mode contract exists to prevent.
    if (error instanceof SemanticIndexUnavailable) {
      return res.status(503).json({
        code: 'SEMANTIC_INDEX_UNAVAILABLE',
        error: 'Semantic search is unavailable on this install',
        message: 'The semantic index is not usable, so semantic search refuses rather than falling back to keyword search.',
        detail: error.message,
      });
    }
    console.error('Error listing nodes:', error);
    res.status(500).json({ error: 'Failed to list nodes' });
  }
}

/**
 * The by-id read walls (./readGate): a node on the private floor or outside the caller's org units is a
 * 404, and children on the private floor are dropped from the answer. True when the 404 was sent.
 */
async function hideWalledNode(
  req: Request,
  res: Response,
  groupId: string,
  node: ScopedNode & { children?: Array<{ id: string }> },
): Promise<boolean> {
  const scope = await nodeReadScope(req, groupId);
  if (!nodeVisible(scope, node)) {
    res.status(404).json({ error: 'Node not found' });
    return true;
  }
  if (Array.isArray(node.children)) node.children = node.children.filter((c) => !scope.excluded.has(c.id));
  return false;
}

export async function getNodeHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;
    const node = await nodeService.getNodeById(id, user.groupId);

    if (!node) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The private-floor and org-unit walls the list routes apply (./readGate): 404 when hidden.
    if (await hideWalledNode(req, res, user.groupId, node)) return;
    // the list route's domain gate does not reach here; without this check this door answers 200 to a
    // principal the list route refuses 403 for the same domain.
    if (await denyUnreadableDomain(req, res, node.domainCode)) return;

    // The linked nodes the caller may not read are left out (private floor, org units, readable domains).
    const readable = await readableNodeFilter(req, user.groupId);
    const withLinks = node as any;
    if (Array.isArray(withLinks.linksAsA)) withLinks.linksAsA = withLinks.linksAsA.filter((l: any) => l.targetNode && readable(l.targetNode));
    if (Array.isArray(withLinks.linksAsB)) withLinks.linksAsB = withLinks.linksAsB.filter((l: any) => l.sourceNode && readable(l.sourceNode));

    // Mask extension fields above the caller's sensitivity clearance (ADMIN sees all).
    maskNodeForUser(node, user);

    res.json({ node });
  } catch (error) {
    console.error('Error fetching node:', error);
    res.status(500).json({ error: 'Failed to fetch node' });
  }
}

export async function getNodeByOmnitrexIdHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { omnitrexId } = req.params;
    // SECURITY: scope by the caller's groupId (tenant isolation) — mirrors GET /:id.
    const node = await nodeService.getNodeByOmnitrexId(omnitrexId, user.groupId);

    if (!node) {
      return res.status(404).json({ error: 'Node not found' });
    }
    if (await hideWalledNode(req, res, user.groupId, node)) return;
    // same gap as GET /:id; the human-readable id is the easier door to guess.
    if (await denyUnreadableDomain(req, res, node.domainCode)) return;

    // Mask extension fields above the caller's sensitivity clearance (ADMIN sees all).
    maskNodeForUser(node, user);

    res.json({ node });
  } catch (error) {
    console.error('Error fetching node by ID:', error);
    res.status(500).json({ error: 'Failed to fetch node' });
  }
}

export async function createNodeHandler(req: Request, res: Response) {
  try {
    const { groupId, userId } = getAuthInfo(req);
    if (!groupId || !userId) {
      return res.status(400).json({ error: 'Authentication required' });
    }

    const {
      domainCode,
      layerCode,
      parentId,
      name,
      sourceId,
      sourceSystem,
      description,
      notes,
      headId,
      assigneeId,
      delegateId,
      clientStatus,
      statusValue,
      orgUnitNodeId,
      recordClass,
      workingDocBody,
    } = req.body;

    if (!domainCode || !layerCode || !name) {
      return res.status(400).json({
        error: 'Required fields: domainCode, layerCode, name',
      });
    }
    // recordClass is optional; when supplied it must be a valid NodeRecordClass (the working-doc mint sets it).
    if (recordClass !== undefined && recordClass !== 'RECORD' && recordClass !== 'CONTROLLED_DOCUMENT') {
      return res.status(400).json({ error: 'recordClass must be RECORD or CONTROLLED_DOCUMENT' });
    }
    // The governed body may be landed on this same call (see ./inlineWorkingDoc), and a controlled
    // document may not carry its body in `description`. Both checks run BEFORE the create, so a refusal
    // leaves no node behind.
    const bodyRefusal = workingDocBodyRefusal(workingDocBody);
    if (bodyRefusal) return res.status(400).json(bodyRefusal);
    const descRefusal = oversizedDescriptionRefusal({ description, recordClass });
    if (descRefusal) return res.status(400).json(descRefusal);
    // Note: sourceId is validated in nodeService based on goldenSource setting
    // - If OMNITREX is golden source, sourceId is auto-generated
    // - If EXTERNAL is golden source, sourceId is required

    // Get layer config
    const layerConfig = await layerService.getLayerConfigByCode(
      groupId,
      domainCode.toUpperCase(),
      layerCode.toUpperCase()
    );

    if (!layerConfig) {
      return res.status(400).json({ error: 'Layer not found or not enabled for this group' });
    }

    // Validate parent for non-root nodes (supports layer skipping)
    // A layer is "root" if it's the minimum enabled level in the domain
    const isRoot = await layerService.isRootLayer(groupId, domainCode.toUpperCase(), layerConfig.level);
    if (!isRoot && !parentId) {
      return res.status(400).json({ error: 'Parent ID required for non-root nodes' });
    }

    // The read walls on the nodes a create names: no new node under, or owned by, a node the caller
    // cannot read (the private floor included).
    if (await denyHiddenTargets(req, res, groupId, [parentId, orgUnitNodeId])) return;
    if (await refuseForeignUsers(res, groupId, [headId, assigneeId, delegateId])) return;

    // Org-unit write scope: an org-scoped user may not graft a new
    // node under a parent outside their org-unit subtree.
    if (parentId && !(await isNodeInOrgScope(req, parentId))) {
      return res.status(403).json(ORG_SCOPE_DENIED);
    }

    // The closure-act wall on the INITIAL status: a machine caller may not create a node straight into a
    // human-owned terminal status or a StatusConfig human decision, which PATCH and bulk refuse it moving
    // a node into. Before any mutation; a human creator is unaffected.
    {
      const refusal = await createStatusRefusal({
        req,
        groupId,
        scopeKey: layerConfig.id,
        statusValue: (statusValue || clientStatus || undefined) as string | undefined,
      });
      if (refusal) return res.status(403).json(refusal);
    }

    const node = await nodeService.createNode({
      groupId,
      groupLayerConfigId: layerConfig.id,
      domainCode: domainCode.toUpperCase(),
      layerLevel: layerConfig.level,
      parentId,
      name,
      sourceId,
      sourceSystem,
      description,
      notes,
      headId,
      assigneeId,
      delegateId,
      orgUnitNodeId,
      recordClass,
      // statusValue is the single source of truth; map a legacy clientStatus input onto it
      statusValue: statusValue || clientStatus || undefined,
      createdById: userId,
      apiKeyId: req.apiKey?.id,
      // AI provenance: machine-ness DERIVED server-side (API key / acting agent), headers add detail
      // only — a machine write cannot record itself human-direct by omission.
      aiGenerated: effectiveAiContext(req).aiGenerated,
      aiModel: req.aiContext?.aiModel,
      aiSessionId: req.aiContext?.aiSessionId,
      // OmniVault dual principals from the two-lock gate (set on req when an agent acts)
      agentId: req.actingAgentId,
      onBehalfOfUserId: req.onBehalfOfUserId,
    });

    // The governed body, in the SAME call that made the node. On failure: a 500 that names the node now
    // standing without its body — never a 201 that reads as complete.
    let workingDoc;
    if (workingDocBody !== undefined && workingDocBody !== null) {
      const user = getAuthUser(req);
      if (!user) return res.status(401).json({ error: 'Authentication required' });
      try {
        workingDoc = await landWorkingDocBody(req, user, node.id, workingDocBody);
      } catch (err) {
        console.error('Error landing workingDocBody on create:', err);
        return res.status(500).json(workingDocLandingFailure(node, err));
      }
    }

    res.status(201).json(workingDoc ? { node, workingDoc } : { node });
  } catch (error: any) {
    // The service-level accountable-human check on create is a refusal, not a failure — answer it as one.
    if (error instanceof PermissionError) {
      return res.status(403).json({ error: 'Access denied', message: error.message, reason: error.reason });
    }
    // A create the caller can fix (a missing organisation unit) is a validation refusal, not a server failure.
    if (error instanceof NodeValidationError) {
      return res.status(400).json({ error: error.message, reason: error.code });
    }
    console.error('Error creating node:', error);
    res.status(500).json({ error: error.message || 'Failed to create node' });
  }
}

export async function updateNodeHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;

    // Principal-level refusals answer 403 before the lookup: under RLS an unattributed
    // machine reads nothing, so lookup-first would turn MACHINE_UNATTRIBUTED / AGENT_DISABLED into a 404.
    const early = await principalRefusal(req, 'write');
    if (early) {
      return res.status(403).json({ error: 'Access denied', message: 'This request may not modify vault data', reason: early.reason });
    }

    // Fetch node to get domain code for permission check
    const existingNode = await nodeService.getNodeById(id, user.groupId);
    if (!existingNode) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    if (await hideWalledNode(req, res, user.groupId, existingNode)) return;
    // Nor move the node under, or hand it to, a parent or org unit the caller cannot read.
    if (await denyHiddenTargets(req, res, user.groupId, [req.body?.parentId, req.body?.orgUnitNodeId])) return;
    if (await refuseForeignUsers(res, user.groupId, [req.body?.headId, req.body?.assigneeId, req.body?.delegateId])) return;

    // Org-unit write scope: reject mutation of a node outside the
    // caller's org-unit subtree (reads are already so scoped).
    if (!(await isNodeInOrgScope(req, id))) {
      return res.status(403).json(ORG_SCOPE_DENIED);
    }

    // Check write permission for the node's domain (two-lock aware; the node id is threaded so an
    // agent write refuses fail-closed when the target has no live accountable human).
    const authz = await authorizeDomain(req, 'write', existingNode.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to modify ${existingNode.domainCode} domain data`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    // Client four-eyes (2+ humans) routes the change through a proposal.
    if (await makerCheckerRequired(user.groupId)) return res.status(403).json(MAKER_CHECKER_REFUSAL);
    // Carry the dual principals to the audit path (agent authorship + accountable human).
    if (authz.actingAgentId) {
      req.actingAgentId = authz.actingAgentId;
      req.onBehalfOfUserId = authz.onBehalfOfUserId;
    }

    // Governed body on this same call, and the body-in-`description` refusal (see ./inlineWorkingDoc).
    // Evaluated against the record class the node will have AFTER this write, and only when THIS request
    // writes a description — an already-oversized one is grandfathered until backfilled. Placed after the
    // authorization decision so a caller who may not write here learns nothing about the payload.
    const { workingDocBody } = req.body;
    const bodyRefusal = workingDocBodyRefusal(workingDocBody);
    if (bodyRefusal) return res.status(400).json(bodyRefusal);
    const descRefusal = oversizedDescriptionRefusal({
      description: 'description' in req.body ? req.body.description : undefined,
      recordClass: ('recordClass' in req.body ? req.body.recordClass : existingNode.recordClass) as string | null,
    });
    if (descRefusal) return res.status(400).json(descRefusal);

    // RUN (Loop) and PLCY (policy) status flips are governance acts —
    // an agent-context PATCH of statusValue (or its clientStatus legacy alias) is refused and
    // routed to the authorized paths: mint-to-close (human-authorized, agent-executed) or
    // POST /nodes/:id/closure-act (human-direct). Minting a NEW node at an ordinary status via createNode
    // is NOT a flip and stays allowed (a terminal or human-decision status is refused there).
    // NOTE (honesty): the agent signal is derived server-side:
    // an API-key request counts as machine regardless of headers (effectiveAiContext).
    // The residual honest-agent gap is a JWT-authenticated agent that omits the X-AI-* headers.
    // One copy of the rule: humanOnlyAct.agentSignal reads the raw headers too.
    const agentSignal = !!agentSignalOf(req);
    const flipsStatus = 'statusValue' in req.body || 'clientStatus' in req.body;
    const layerCode = existingNode.layerCode ?? (existingNode as any).groupLayerConfig?.code;
    if (agentSignal && flipsStatus && (layerCode === 'RUN' || existingNode.domainCode === 'PLCY')) {
      return res.status(403).json({
        error: 'Agent-context status flip refused',
        message:
          `${existingNode.domainCode === 'PLCY' ? 'Policy' : 'Run'} status changes from agent context must go through ` +
          'mint-to-close (POST /nodes/:id/close-authorization + POST /nodes/:id/close) or be recorded ' +
          'human-direct via POST /nodes/:id/closure-act.',
      });
    }

    // A status is set, never cleared: null or empty would read as "no status change" to the guards below
    // while the write still stored it, reopening a sealed node.
    for (const k of ['statusValue', 'clientStatus']) {
      if (k in req.body && (req.body[k] == null || req.body[k] === '')) {
        return res.status(400).json({ error: `${k} cannot be cleared`, message: 'Send a status of the layer, or leave the field out.' });
      }
    }

    // GENERIC server-side terminal-state guard (all domains). The RUN/PLCY block above
    // refuses ALL agent status flips for those governance layers; this refuses an agent-context flip
    // that moves ANY node OUT of a human-owned terminal state (CLOSED / RISK_ACCEPTED). The invariant
    // must hold server-side, not only in the clients that call this API: otherwise
    // a raw PATCH bypassing those clients could reopen a human-sealed RISK/FINDING. Enforced here
    // for every domain. Idempotent same-status writes and moves INTO a terminal state are allowed;
    // only LEAVING a human-sealed terminal state from agent context is refused (a human reopens via
    // POST /nodes/:id/closure-act). Human-direct writes (no agent signal) are unaffected.
    if (
      agentSignal &&
      agentFlipLeavesTerminalState({
        currentStatus: existingNode.statusValue,
        newStatus: (req.body.statusValue ?? req.body.clientStatus) as string | undefined,
      })
    ) {
      return res.status(403).json({
        error: 'Agent-context terminal-state flip refused',
        message:
          `This ${existingNode.domainCode} node is in the human-owned terminal state ` +
          `"${existingNode.statusValue}". An agent may not move it out of a terminal state; a human must ` +
          'reopen it (POST /nodes/:id/closure-act) or authorize the change.',
        reason: 'TERMINAL_STATE_LOCKED',
      });
    }

    // The DATA-KEYED closure-act wall. The three refusals above are
    // each hand-written for one case and keyed on a hardcoded layer/value list; this one asks the
    // StatusConfig row whether the target status is a human decision, so a renamed or newly-added
    // ceremonial state is covered without editing this file. It also runs any status gate an installed
    // extension registers for the target status, and that gate binds EVERY principal.
    // Placed after authorization (a caller who may not write here learns nothing) and before any
    // mutation, including the working-doc landing below.
    {
      const refusal = await closureActRefusal({
        req,
        nodeId: id,
        groupId: user.groupId,
        scopeKey: existingNode.groupLayerConfigId ?? null,
        newStatus: (req.body.statusValue ?? req.body.clientStatus) as string | undefined,
        currentStatus: existingNode.statusValue,
        authorizationToken: req.body.authorizationToken,
      });
      if (refusal) return res.status(403).json(refusal);
    }

    // Only include fields that were explicitly sent in the request body
    // to avoid triggering validation for unchanged fields (e.g., parentId)
    const updateInput: Record<string, any> = {
      modifiedById: user.userId,
      apiKeyId: req.apiKey?.id,
      // AI provenance: machine-ness derived server-side — see the create path above.
      aiGenerated: effectiveAiContext(req).aiGenerated,
      aiModel: req.aiContext?.aiModel,
      aiSessionId: req.aiContext?.aiSessionId,
      // OmniVault dual principals from the two-lock gate (set on req when an agent acts)
      agentId: req.actingAgentId,
      onBehalfOfUserId: req.onBehalfOfUserId,
    };
    // Plain pass-through fields come from the one canonical registry
    // (NODE_PLAIN_WRITABLE_FIELDS) so this allowlist cannot drift from the audit
    // comparison-select and fieldsToTrack. Includes headId, the agent seats
    // (agentAssigneeId/agentSecondaryId), sourceSystem, parentId and orgUnitNodeId — all plain
    // copies; their guards (org-scope, ORG-domain validation) run as separate checks below/in the
    // service. Fields needing per-field validation stay explicit after this loop.
    for (const field of NODE_PLAIN_WRITABLE_FIELDS) {
      if (field in req.body) updateInput[field] = (req.body as Record<string, any>)[field];
    }
    // Rating: business-impact criticality (4-level enum, hand-set/backfilled).
    if ('criticality' in req.body) {
      const CRIT = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
      if (!CRIT.includes(req.body.criticality)) {
        return res.status(400).json({ error: `criticality must be one of ${CRIT.join(', ')}` });
      }
      updateInput.criticality = req.body.criticality;
    }
    // Governance class. recordClass governs the node's document-control treatment,
    // so it is not an ordinary mutable field and stays out of the plain allowlist
    // (where its absence alone would make a PATCH silently no-op). Three guards instead of silence:
    //   - human-only: reclassification is an accountable act, never an agent's to make
    //   - one-way: CONTROLLED_DOCUMENT -> RECORD would strand a live working doc
    //   - explicit refusal, so a caller learns it was denied rather than assuming success
    if ('recordClass' in req.body) {
      const RECORD_CLASSES = ['RECORD', 'CONTROLLED_DOCUMENT'];
      if (!RECORD_CLASSES.includes(req.body.recordClass)) {
        return res.status(400).json({ error: `recordClass must be one of ${RECORD_CLASSES.join(', ')}` });
      }
      // Keyed on the agent signal: req.actingAgentId alone is INERT with OMNIVAULT_TWO_LOCK off
      // (nothing stamps it flag-off) — the X-AI-* header signal makes the guard actually fire
      // for honest agents; the flag makes it adversarially binding.
      if (agentSignal) {
        return res.status(403).json({
          error: 'recordClass is human-only',
          message: 'Reclassifying a node between RECORD and CONTROLLED_DOCUMENT is a governance act reserved to an accountable human.',
        });
      }
      // A working doc is not stranded by the class (any recordClass
      // may carry one). The reason this stays one-way: the flip silently changes the
      // evidence-lifecycle treatment of every attachment already governed under clause-7.5
      // document control — that is a deliberate ceremony, not a PATCH.
      if (existingNode.recordClass === 'CONTROLLED_DOCUMENT' && req.body.recordClass === 'RECORD') {
        return res.status(409).json({
          error: 'recordClass downgrade refused',
          message: 'CONTROLLED_DOCUMENT -> RECORD would silently flip the evidence-lifecycle treatment of the node\'s existing attachments. Downgrade is a deliberate governance ceremony, not a PATCH.',
        });
      }
      updateInput.recordClass = req.body.recordClass;
    }
    // the classification trio, under recordClass's exact human-only rule. These are
    // MANDATORY-with-default columns on the base Node that are absent from the plain field
    // registry: without this block a PATCH would silently no-op and every node would keep its
    // default (INTERNAL / UNKNOWN / null) forever, while the UI offers the fields. Each
    // is validated against its enum, refused 400 on a bad value, and refused 403 from agent context —
    // classifying a node is an accountable act, not an inference. `null` is accepted for lawfulBasis
    // alone (it is the only nullable one; clearing it is how "no basis recorded" is stated).
    const CLASSIFICATION_ENUMS: Record<string, string[]> = {
      informationClassification: ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED', 'SECRET'],
      piiPresence: ['UNKNOWN', 'NONE', 'PRESENT'],
      lawfulBasis: ['CONSENT', 'CONTRACT', 'LEGAL_OBLIGATION', 'VITAL_INTERESTS', 'PUBLIC_TASK', 'LEGITIMATE_INTERESTS'],
    };
    for (const field of Object.keys(CLASSIFICATION_ENUMS)) {
      if (!(field in req.body)) continue;
      const value = (req.body as Record<string, any>)[field];
      const nullable = field === 'lawfulBasis';
      if (!(nullable && value === null) && !CLASSIFICATION_ENUMS[field].includes(value)) {
        return res.status(400).json({
          error: `${field} must be one of ${CLASSIFICATION_ENUMS[field].join(', ')}${nullable ? ' (or null)' : ''}`,
        });
      }
      if (agentSignal) {
        return res.status(403).json({
          error: `${field} is human-only`,
          message:
            'Classifying a node — its A.5.12 sensitivity, whether it holds personal data, and under which ' +
            'Art. 6 basis — is a governance act reserved to an accountable human.',
        });
      }
      updateInput[field] = value;
    }
    // statusValue is guarded (terminal-state checks above) and carries the legacy clientStatus
    // alias, so it stays explicit rather than joining the plain loop.
    if ('statusValue' in req.body) updateInput.statusValue = req.body.statusValue;
    else if ('clientStatus' in req.body) updateInput.statusValue = req.body.clientStatus; // legacy input → unified statusValue

    // Org-unit write scope: a re-parent must also land INSIDE scope,
    // not just start there — otherwise a node could be grafted out of the unit.
    if (req.body.parentId && !(await isNodeInOrgScope(req, req.body.parentId))) {
      return res.status(403).json(ORG_SCOPE_DENIED);
    }

    // The body lands BEFORE the node is touched, and this order is load-bearing. The typical PATCH
    // carrying a workingDocBody is a MIGRATION — the body moves out of `description` and a summary
    // replaces it — so updating first and failing second overwrites the body with its own summary while
    // the body goes nowhere (for example when the working doc is under a stale checkout by another
    // principal): the failure is loud, as designed, and the
    // content is still gone from the node, recoverable only from an audit row.
    //
    // Reversed, a check-in failure leaves the node exactly as it was and the caller can simply retry.
    // The residual — doc checked in, node update then fails — costs a superseded working-doc version,
    // which is a version bump, not a loss.
    let workingDoc;
    if (workingDocBody !== undefined && workingDocBody !== null) {
      try {
        workingDoc = await landWorkingDocBody(req, user, id, workingDocBody);
      } catch (err) {
        console.error('Error landing workingDocBody on update:', err);
        return res.status(500).json(workingDocLandingFailure(existingNode, err));
      }
    }

    const node = await nodeService.updateNode(id, updateInput as any);

    res.json(workingDoc ? { node, workingDoc } : { node });
  } catch (error: any) {
    console.error('Error updating node:', error);
    const msg = error.message || 'Failed to update node';
    if (msg.includes('Invalid hierarchy') || msg.includes('Parent node not found') || msg.includes('circular reference') || msg.includes('Invalid status')) {
      return res.status(400).json({ error: msg });
    }
    res.status(500).json({ error: msg });
  }
}

export async function archiveNodeHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;

    // Fetch node to get domain code for permission check
    const existingNode = await nodeService.getNodeById(id, user.groupId);
    if (!existingNode) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    if (await hideWalledNode(req, res, user.groupId, existingNode)) return;

    // An agent may archive, but not a record whose archival hides a decision.
    const archiveBlock = agentSignalOf(req) ? agentArchiveRefusal({
      domainCode: existingNode.domainCode,
      layerCode: existingNode.layerCode ?? (existingNode as any).groupLayerConfig?.code,
      statusValue: existingNode.statusValue,
    }) : null;
    if (archiveBlock) {
      return res.status(403).json({ error: `An agent may not archive ${archiveBlock}; a human does`, reason: 'HUMAN_ONLY_ACT', act: 'DELETE' });
    }

    // Org-unit write scope
    if (!(await isNodeInOrgScope(req, id))) {
      return res.status(403).json(ORG_SCOPE_DENIED);
    }

    // Check write permission for the node's domain (two-lock aware; the node id is threaded for the accountable-human gate).
    const authz = await authorizeDomain(req, 'write', existingNode.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to archive ${existingNode.domainCode} domain data`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    // Client four-eyes (2+ humans) routes the archive through a proposal.
    if (await makerCheckerRequired(user.groupId)) return res.status(403).json(MAKER_CHECKER_REFUSAL);
    if (authz.actingAgentId) {
      req.actingAgentId = authz.actingAgentId;
      req.onBehalfOfUserId = authz.onBehalfOfUserId;
    }

    // Optional archive reason from the request body (GUI supplies it); ignore non-strings.
    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
      ? req.body.reason.trim()
      : undefined;

    await nodeService.archiveNode(id, user.userId, {
      apiKeyId: req.apiKey?.id,
      agentId: req.actingAgentId,
      onBehalfOfUserId: req.onBehalfOfUserId,
      reason,
    });

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error archiving node:', error);
    res.status(500).json({ error: error.message || 'Failed to archive node' });
  }
}

export async function restoreNodeHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;

    // Fetch node to get domain code for permission check
    const existingNode = await nodeService.getNodeById(id, user.groupId);
    if (!existingNode) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    if (await hideWalledNode(req, res, user.groupId, existingNode)) return;

    // Org-unit write scope
    if (!(await isNodeInOrgScope(req, id))) {
      return res.status(403).json(ORG_SCOPE_DENIED);
    }
    // Maker-checker, as on archive: a restore can be proposed (restore_node).
    if (await makerCheckerRequired(user.groupId)) return res.status(403).json(MAKER_CHECKER_REFUSAL);

    // Check write permission for the node's domain (two-lock aware; the node id is threaded for the accountable-human gate).
    const authz = await authorizeDomain(req, 'write', existingNode.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to restore ${existingNode.domainCode} domain data`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) {
      req.actingAgentId = authz.actingAgentId;
      req.onBehalfOfUserId = authz.onBehalfOfUserId;
    }

    // no default — an omitted status keeps the node's pre-archive statusValue;
    // an explicit one is vocabulary-validated in the service and refused as a 400 when invalid.
    const { status } = req.body || {};
    // Restore brings back an archived node; it is not a status edit. An agent restores to the
    // pre-archive status: choosing a status is a status change, which goes through PATCH and its walls.
    if (existingNode.isActive && existingNode.statusValue !== 'ARCHIVED') {
      return res.status(400).json({ error: 'Node is not archived' });
    }
    if (status !== undefined && agentSignalOf(req)) {
      return res.status(403).json({ error: 'Agent-context status on restore refused', message: 'An agent restores a node to its pre-archive status; change the status afterwards with PATCH /api/nodes/:id.' });
    }
    const node = await nodeService.restoreNode(id, user.userId, status as string | undefined);
    res.json({ node });
  } catch (error: any) {
    if (/^Invalid status /.test(error?.message || '')) {
      return res.status(400).json({ error: error.message });
    }
    console.error('Error restoring node:', error);
    res.status(500).json({ error: error.message || 'Failed to restore node' });
  }
}

export async function permanentDeleteNodeHandler(req: Request, res: Response) {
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

    const { id } = req.params;
    const { confirmationText } = req.body || {};

    // Fetch node to verify it exists and belongs to this group
    const node = await prisma.node.findFirst({
      where: { id, groupId: user.groupId },
      select: { id: true, name: true, domainCode: true, orgUnitNodeId: true },
    });

    if (!node) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // The read walls first (./readGate): a write may not reach, or echo back, a node the caller cannot read.
    if (await hideWalledNode(req, res, user.groupId, node)) return;

    // Hardening (additive): route the destructive delete through the two-lock choke point too. Flag-off,
    // an ADMIN resolves to checkDomainPermission → true, so this is a no-op and behaviour is unchanged;
    // flag-on it adds the accountable-human gate when an agent acts.
    const authz = await authorizeDomain(req, 'write', node.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to modify ${node.domainCode} domain data`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) {
      req.actingAgentId = authz.actingAgentId;
      req.onBehalfOfUserId = authz.onBehalfOfUserId;
    }

    // Require typing the node name for confirmation
    if (!confirmationText || confirmationText !== node.name) {
      return res.status(400).json({
        error: 'Confirmation required',
        message: `Please type the node name "${node.name}" to confirm permanent deletion`,
        requiredConfirmation: node.name,
      });
    }

    // Evidence-cascade confirm gate: refuse to silently hide evidence unless the
    // caller acknowledges the blast radius. Covers humans, agents and scripts.
    const preview = await nodeService.getDeleteCascadePreview(id, true);
    const cascadeGuard = evidenceCascadeGuard(req, preview);
    if (cascadeGuard) {
      return res.status(409).json(cascadeGuard);
    }

    // Perform hard delete
    const result = await nodeService.hardDeleteNode(id, { deleteDescendants: true }, extractAuditContext(req));

    res.json({
      success: true,
      deleted: result.deletedCount,
      deletedIds: result.deletedIds,
      message: `Node "${node.name}" and ${result.deletedCount - 1} descendants permanently deleted`,
    });
  } catch (error: any) {
    console.error('Error in permanent delete:', error);
    res.status(500).json({ error: error.message || 'Failed to permanently delete node' });
  }
}

/**
 * GET /api/nodes/:id/delete-preview
 * Read-only cascade blast radius for archiving/deleting this node's subtree:
 * { nodeCount, attachmentCount }. Lets the UI/broker warn BEFORE cascading over evidence.
 * Mirrors the delete route's auth: authenticated, node in caller's group, domain WRITE permission.
 */
export async function deletePreviewHandler(req: Request, res: Response) {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;

    // Node must exist in the caller's group (tenant isolation).
    const node = await prisma.node.findFirst({
      where: { id, groupId: user.groupId },
      select: { id: true, domainCode: true, orgUnitNodeId: true },
    });
    if (!node) {
      return res.status(404).json({ error: 'Node not found' });
    }
    // A preview names the subtree, so the read walls hold first (404 when hidden).
    if (await hideWalledNode(req, res, user.groupId, node)) return;

    // Org-unit write scope — a preview is a pre-flight for a write.
    if (!(await isNodeInOrgScope(req, id))) {
      return res.status(403).json(ORG_SCOPE_DENIED);
    }

    // Domain WRITE permission — same gate a delete would need (two-lock aware; the node id is threaded
    // so preview and delete stay in lockstep).
    const authz = await authorizeDomain(req, 'write', node.domainCode, id);
    if (!authz.allow) {
      return res.status(403).json({
        error: 'Access denied',
        message: `You do not have permission to modify ${node.domainCode} domain data`,
        ...(authz.reason && authz.reason !== 'AUTH' ? { reason: authz.reason } : {}),
      });
    }
    if (authz.actingAgentId) {
      req.actingAgentId = authz.actingAgentId;
      req.onBehalfOfUserId = authz.onBehalfOfUserId;
    }

    const preview = await nodeService.getDeleteCascadePreview(id, true);
    res.json(preview);
  } catch (error: any) {
    console.error('Error building delete preview:', error);
    res.status(500).json({ error: error.message || 'Failed to build delete preview' });
  }
}

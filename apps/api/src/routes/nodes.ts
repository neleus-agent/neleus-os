/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes
 * API endpoints for Node CRUD operations in the Layered Domain Architecture
 *
 * Handler bodies live in ./nodes/*. This file is the router only —
 * it registers every route in the same order with the same middleware chain.
 */

import { Router, Request, Response, NextFunction } from 'express';
import { authenticateJwtOrApiKey } from '../middleware/apiKeyMiddleware';
import { requireDomainRead, requireDomainWrite, requireDomainCreate } from './nodes/shared';
import { uploadSingleFile } from './nodes/attachmentUpload';
import { keepRlsContext } from '../middleware/rlsContextMiddleware';
import {
  hierarchyOptionsHandler,
  listNodesHandler,
  getNodeHandler,
  getNodeByOmnitrexIdHandler,
  createNodeHandler,
  updateNodeHandler,
  archiveNodeHandler,
  restoreNodeHandler,
  permanentDeleteNodeHandler,
  deletePreviewHandler,
} from './nodes/crud';
import {
  bulkUpdateHandler,
  bulkDeleteHandler,
  bulkRestoreHandler,
  bulkPermanentDeleteHandler,
  bulkLinksHandler,
} from './nodes/bulk';
import { importNodesHandler, importTemplateHandler } from './nodes/import';
import {
  moveNodeHandler,
  ancestorsHandler,
  childrenHandler,
  descendantsHandler,
} from './nodes/hierarchy';
import { lineageSearchHandler } from './nodes/lineageSearch';
import { linkSearchHandler } from './nodes/linkSearch';
import {
  updateExtensionHandler,
  getCustomFieldsHandler,
  updateCustomFieldsHandler,
} from './nodes/extensions';
import {
  getLinksHandler,
  createLinkHandler,
  updateLinkHandler,
  deleteLinkHandler,
  traverseLinksHandler,
} from './nodes/links';
import { auditLogHandler, recentActivityHandler, estateAuditLogHandler } from './nodes/audit';
import {
  getAttachmentsHandler,
  uploadAttachmentHandler,
  downloadAttachmentHandler,
  deleteAttachmentHandler,
  pruneAttachmentHandler,
} from './nodes/attachments';
import {
  getWorkingDocHandler,
  checkoutWorkingDocHandler,
  checkinWorkingDocHandler,
  freezeWorkingDocHandler,
} from './nodes/workingDoc';
import {
  mintCloseAuthorizationHandler,
  executeCloseHandler,
} from './nodes/statusClose';
import { humanClosureActHandler } from './nodes/closureActs';

const router = Router();

// All node routes require authentication (JWT or API key)
router.use(authenticateJwtOrApiKey);

// Enforce declared API-key scopes on the node surface. JWT sessions (full user
// sessions) bypass — only API keys are scope-checked. The required scope is derived from the HTTP
// method + sub-resource: links sub-routes use links:read/write, audit reads use audit:read, and
// everything else uses nodes:read (GET) / nodes:write (mutations). Domain RBAC still applies on top.
// NOTE: every API key MUST carry the matching scopes or it gets a 403 here.
router.use((req: Request, res: Response, next: NextFunction) => {
  // JWT sessions keep full access (no API key on the request).
  if ((req as any).user && !req.apiKey) return next();
  if (!req.apiKey) return res.status(401).json({ error: 'Authentication required' });

  const isWrite = req.method !== 'GET';
  const path = req.path; // e.g. /:id/links, /:id/audit-log
  let required: string;
  if (path.includes('/links')) {
    required = isWrite ? 'links:write' : 'links:read';
  } else if (path.includes('/audit')) {
    required = 'audit:read';
  } else {
    required = isWrite ? 'nodes:write' : 'nodes:read';
  }

  if (!req.apiKey.scopes.includes(required)) {
    return res.status(403).json({ error: `Missing required scope: ${required}` });
  }
  return next();
});

// ============================================
// HIERARCHY FILTERS
// ============================================

/**
 * GET /api/nodes/hierarchy-options
 * Get hierarchy filter options (entities, departments, teams)
 * Used for filter dropdowns in the table UI
 */
router.get('/hierarchy-options', hierarchyOptionsHandler);

// ============================================
// NODE CRUD
// ============================================

/**
 * GET /api/nodes
 * List nodes with filtering and pagination
 * Requires read permission for the requested domain
 */
router.get(
  '/',
  requireDomainRead((req) => req.query.domainCode as string | undefined),
  listNodesHandler
);

// ============================================
// BULK OPERATIONS (must be defined before /:id routes)
// ============================================

/**
 * PATCH /api/nodes/bulk
 * Bulk update nodes (status, headId, archive)
 * Requires write permission for all affected domains
 */
router.patch('/bulk', bulkUpdateHandler);

/**
 * DELETE /api/nodes/bulk
 * Bulk soft-delete nodes
 * Requires write permission for all affected domains
 */
router.delete('/bulk', bulkDeleteHandler);

/**
 * POST /api/nodes/bulk/restore
 * Bulk restore soft-deleted nodes
 * Requires write permission for all affected domains
 */
router.post('/bulk/restore', bulkRestoreHandler);

/**
 * DELETE /api/nodes/bulk/permanent
 * Permanently delete nodes (ADMIN only - cascades all related data)
 * Requires ADMIN role
 */
router.delete('/bulk/permanent', bulkPermanentDeleteHandler);

/**
 * POST /api/nodes/bulk/links
 * Bulk create links from multiple source nodes to a single target, or from a single source to multiple targets
 * Requires write permission for source node domains
 */
router.post('/bulk/links', bulkLinksHandler);

// ============================================
// SINGLE NODE OPERATIONS
// ============================================

/**
 * GET /api/nodes/:id
 * Get a single node by ID (includes extensions, links, custom fields)
 */
router.get('/:id', getNodeHandler);

/**
 * GET /api/nodes/by-omnitrex-id/:omnitrexId
 * Get a node by its record id (omnitrexId)
 */
router.get('/by-omnitrex-id/:omnitrexId', getNodeByOmnitrexIdHandler);

/**
 * POST /api/nodes
 * Create a new node
 * Requires write permission for the target domain
 */
router.post(
  '/',
  requireDomainCreate(
    (req) => req.body.domainCode as string | undefined,
    (req) => req.body.headId as string | null | undefined
  ),
  createNodeHandler
);

/**
 * PATCH /api/nodes/:id
 * Update a node
 * Requires write permission for the node's domain
 */
router.patch('/:id', updateNodeHandler);

/**
 * DELETE /api/nodes/:id
 * Archive (soft delete) a node
 * Requires write permission for the node's domain
 */
router.delete('/:id', archiveNodeHandler);

/**
 * POST /api/nodes/:id/restore
 * Restore an archived node
 * Requires write permission for the node's domain
 */
router.post('/:id/restore', restoreNodeHandler);

/**
 * GET /api/nodes/:id/delete-preview
 * Read-only archive/delete cascade blast radius: { nodeCount, attachmentCount }.
 * Lets the UI/broker warn before archiving a subtree's evidence.
 */
router.get('/:id/delete-preview', deletePreviewHandler);

/**
 * DELETE /api/nodes/:id/permanent
 * Permanently delete a single node (ADMIN only - cascades all related data)
 * Requires ADMIN role and confirmation
 */
router.delete('/:id/permanent', permanentDeleteNodeHandler);

// ============================================
// IMPORT
// ============================================

/**
 * POST /api/nodes/import
 * Import nodes from CSV data
 * Requires write permission for the target domain
 */
router.post(
  '/import',
  requireDomainWrite((req) => req.body.domainCode as string | undefined),
  importNodesHandler
);

/**
 * GET /api/nodes/import/template
 * Download CSV template for a layer
 */
router.get('/import/template', importTemplateHandler);

/**
 * PATCH /api/nodes/:id/move
 * Move a node to a different parent
 * Requires write permission for the node's domain
 */
router.patch('/:id/move', moveNodeHandler);

// ============================================
// NODE HIERARCHY
// ============================================

/**
 * GET /api/nodes/:id/ancestors
 * Get the path from root to this node
 */
router.get('/:id/ancestors', ancestorsHandler);

/**
 * GET /api/nodes/:id/children
 * Get direct children of a node
 */
router.get('/:id/children', childrenHandler);

/**
 * GET /api/nodes/:id/descendants
 * Get all descendants (recursive)
 */
router.get('/:id/descendants', descendantsHandler);

/**
 * GET /api/nodes/:id/lineage-search
 * Search WITHIN this node's family: ancestors, descendants, or both, optionally narrowed by a term.
 * Every hit carries { direction, depth } relative to the anchor.
 *
 * Query params:
 * - search:    optional free-text term, applied INSIDE the family (absent ⇒ the whole family)
 * - direction: 'up' | 'down' | 'both' (default 'both')
 * - maxDepth:  hops to walk (default 10, ceiling 32)
 * - mode:      optional; defaults to 'lineage'. Anything else is refused, naming the right surface.
 *
 * This is parentage: the node's own parent and child chain, not a module's route.
 */
router.get('/:id/lineage-search', lineageSearchHandler);

/**
 * GET /api/nodes/:id/link-search (on the authorised traversal)
 * Search what is CONNECTED to this node across domains. Every hit carries { hops, path } — the
 * edges walked, which is the compliance justification rather than an annotation.
 *
 * Query params:
 * - direction: 'outbound' | 'inbound' | 'both' (default 'both'; the types are asymmetric)
 * - linkTypes: comma-separated NodeLinkType values, validated against the ENUM; unknown = 400
 * - maxHops:   default 3, ceiling 6
 * - search:    optional filter on the CONNECTED SET — NOT the anchor text (the anchor is :id)
 * - mode:      optional; defaults to 'cross-domain'
 *
 * This one walks inside the caller's authorised id set, which is what makes returning the path safe.
 */
router.get('/:id/link-search', linkSearchHandler);

// ============================================
// NODE EXTENSIONS
// ============================================

/**
 * PATCH /api/nodes/:id/extension
 * Update a node's extension data
 */
router.patch('/:id/extension', updateExtensionHandler);



// ============================================
// CROSS-DOMAIN LINKS
// ============================================

/**
 * GET /api/nodes/:id/links
 * Get all links for a node — flat array with connectedNode on each link
 */
router.get('/:id/links', getLinksHandler);

/**
 * POST /api/nodes/:id/links
 * Create a link from this node to another
 * Requires write permission for the source node's domain
 */
router.post('/:id/links', createLinkHandler);

/**
 * PATCH /api/nodes/:id/links/:linkId
 * Update a link (notes only)
 * Requires write permission for the source node's domain
 */
router.patch('/:id/links/:linkId', updateLinkHandler);

/**
 * DELETE /api/nodes/:id/links/:linkId
 * Delete a link
 * Requires write permission for the source node's domain
 */
router.delete('/:id/links/:linkId', deleteLinkHandler);

/**
 * GET /api/nodes/:id/links/traverse
 * Traverse links from a starting node to discover connected nodes
 * Useful for data flow analysis, impact analysis, and dependency mapping
 *
 * Query params:
 * - direction: 'outgoing' | 'incoming' | 'both' (default: 'both')
 * - maxDepth: maximum traversal depth (default: 3, max: 10)
 * - includeStartNode: whether to include the starting node in results (default: true)
 */
router.get('/:id/links/traverse', traverseLinksHandler);

// ============================================
// CUSTOM FIELD VALUES
// ============================================

/**
 * GET /api/nodes/:id/custom-fields
 * Get custom field values for a node
 */
router.get('/:id/custom-fields', getCustomFieldsHandler);

/**
 * PATCH /api/nodes/:id/custom-fields
 * Update custom field values for a node
 * Requires write permission for the node's domain
 */
router.patch('/:id/custom-fields', updateCustomFieldsHandler);

// ============================================
// AUDIT LOG
// ============================================

/**
 * GET /api/nodes/:id/audit-log
 * Get audit log entries for a node
 */
router.get('/:id/audit-log', auditLogHandler);

// ============================================
// ATTACHMENTS
// ============================================

/**
 * GET /api/nodes/:id/attachments
 * Get all attachments for a node
 */
router.get('/:id/attachments', getAttachmentsHandler);

/**
 * POST /api/nodes/:id/attachments
 * Upload an attachment to a node
 * Requires write permission for the node's domain
 */
// keepRlsContext: multer calls next() from a stream event, outside the request's RLS context.
router.post('/:id/attachments', keepRlsContext(uploadSingleFile), uploadAttachmentHandler);

/**
 * GET /api/nodes/:id/attachments/:attachmentId/download
 * Download an attachment
 */
router.get('/:id/attachments/:attachmentId/download', downloadAttachmentHandler);

/**
 * DELETE /api/nodes/:id/attachments/:attachmentId
 * Delete an attachment
 * Requires write permission for the node's domain
 */
router.delete('/:id/attachments/:attachmentId', deleteAttachmentHandler);

/**
 * POST /api/nodes/:id/attachments/:attachmentId/prune
 * Prune (tombstone + ARCHIVED disposition) a retention-elapsed evidence record.
 * The HTTP surface for a lifecycle WRITE op. Requires an INDEPENDENT verifier agent + that
 * verifier's own attestation token in the body (two-lock, not relaxed). See pruneAttachmentHandler.
 */
router.post('/:id/attachments/:attachmentId/prune', pruneAttachmentHandler);

// ============================================
// WORKING DOCUMENT (the single mutable living working doc per node)
// ============================================

/**
 * GET /api/nodes/:id/working-doc
 * Get the node's living working document (or null). Any recordClass may carry one (a node holds a
 * working doc AND evidence BOTH; recordClass routes evidence lifecycle, not doc capability).
 */
router.get('/:id/working-doc', getWorkingDocHandler);

/**
 * POST /api/nodes/:id/working-doc/checkout
 * Acquire the checkout lock on the node's working document (human write-lock).
 */
router.post('/:id/working-doc/checkout', checkoutWorkingDocHandler);

/**
 * POST /api/nodes/:id/working-doc/checkin
 * Commit a new body (JSON { body }), bump the version, clear the lock, and anchor a CHECKIN audit row.
 */
router.post('/:id/working-doc/checkin', checkinWorkingDocHandler);

/**
 * POST /api/nodes/:id/working-doc/freeze
 * Snapshot the current working-doc body into a fresh IMMUTABLE evidence NodeAttachment (the ATTACHED path)
 * and repoint frozenAttachmentId at it. A checkpoint, not a lock — the living doc keeps evolving.
 */
router.post('/:id/working-doc/freeze', freezeWorkingDocHandler);

/**
 * POST /api/nodes/:id/close-authorization  (mint-to-close)
 * A HUMAN mints a single-use, operation-bound token authorizing ONE (node, targetStatus) close.
 * POST /api/nodes/:id/close
 * An agent executes the close under that token; the audit row attributes the decision to the human
 * (onBehalfOfUserId) and the execution to the agent (agentId). Works with OMNIVAULT_TWO_LOCK off.
 */
router.post('/:id/close-authorization', mintCloseAuthorizationHandler);
router.post('/:id/close', executeCloseHandler);

/**
 * POST /api/nodes/:id/closure-act
 * A HUMAN records a closure-act ceremony (see CLOSURE_ACTS) directly (aiGenerated=false, no agent),
 * optionally flipping statusValue in the same request. Any agent signal → 403 (use mint-to-close).
 */
router.post('/:id/closure-act', humanClosureActHandler);

// ============================================
// RECENT ACTIVITY
// ============================================

/**
 * GET /api/nodes/audit/recent
 * Get recent audit log entries across all nodes for the group
 */
router.get('/audit/recent', recentActivityHandler);

/**
 * GET /api/nodes/audit/estate
 * Estate-wide audit trail (the global Audit page): filters (domain, action, aiGenerated) +
 * offset pagination, newest first by chain seq. Read-gated per domain — ADMIN sees all,
 * others only domains they hold read permission on (deny-by-default). The private-floor wall applies.
 */
router.get('/audit/estate', estateAuditLogHandler);

export default router;

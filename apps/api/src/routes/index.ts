/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Router } from 'express';
import authRoutes from './auth';
import clientRoutes from './client';

// Layered Domain Architecture routes
import domainRoutes from './domains';
import groupDomainRoutes from './groupDomains';
import nodeRoutes from './nodes';
import userRoutes from './users';
import storageRoutes from './storage';
import groupRoutes from './groups';
import apiKeyRoutes from './apiKeys';
import preferenceRoutes from './preferences';
import graphRoutes from './graph';
import customFieldRoutes from './customFields';
import proposalRoutes from './proposals';
import moduleRoutes from './modules';
import entitlementRoutes from './entitlements';
import statusConfigRoutes from './statusConfig';
import auditLogRoutes from './auditLogs';
import registryRoutes from './registry';
import omnivaultRoutes from './omnivault';
import { extractAiContext } from '../middleware/aiContextMiddleware';
import { agentDeleteGuard } from '../services/humanOnlyAct';
import { requireDomainWriteOnMutations } from './nodes/shared';
import { authenticateJwtOrApiKey } from '../middleware/apiKeyMiddleware';
import { requireAdminOnMutations } from '../middleware/authMiddleware';
import { APP_NAME } from '../config/constants';
import { loadExtensions } from '../extensions';

const router = Router();

// Extract AI provenance headers on all API requests
router.use(extractAiContext);

// An agent may not delete, outside a short allowlist of restorable or working-state removals.
// Here, before every router, so a new DELETE route is covered by default, an extension's included.
router.use(agentDeleteGuard);

// Auth routes
router.use('/auth', authRoutes);

// Client routes (for dashboard users - scoped to their group)
// NOTE: Legacy routes - to be migrated to /nodes/* endpoints
router.use('/client', clientRoutes);

// ============================================
// LAYERED DOMAIN ARCHITECTURE ROUTES
// ============================================

// Domain definitions and templates (read-only reference data; the router requires a signed-in caller)
router.use('/domains', domainRoutes);

// Group domain configuration (which domains are enabled for a group).
// The router itself is authenticate-only, so its mutating routes (enable/disable domain, layers, custom
// fields) need a domain authorization of their own: mutations require domain WRITE via authorizeDomain
// (two-lock aware, agent header validated); reads pass through. The domain being CONFIGURED is the domain
// being written. Mount-level middleware runs before the sub-router binds :domainCode, so read the first
// path segment (all mutating routes carry it there) and fall back to the body for POST / (enable-domain).
// Reconfiguring a domain is ADMIN only on top of that: requireAdminOnMutations.
router.use(
  '/group-domains',
  authenticateJwtOrApiKey, // must precede the gate (it reads req.user); the sub-router's own auth is now a no-op re-check
  requireAdminOnMutations,
  requireDomainWriteOnMutations((req) => req.path.split('/')[1] || req.body?.domainCode),
  groupDomainRoutes,
);

// Node CRUD operations
router.use('/nodes', nodeRoutes);

// User management routes
router.use('/users', userRoutes);

// Storage routes (file uploads/downloads)
router.use('/storage', storageRoutes);

// Group routes (Company page - user-scoped)
router.use('/groups', groupRoutes);

// API Key management routes
router.use('/api-keys', apiKeyRoutes);

// User preference routes (table views, filters, etc.)
router.use('/preferences', preferenceRoutes);

// Graph routes (records and their links, for the agents and any view built on them)
router.use('/graph', graphRoutes);

// Unified status system routes
router.use('/status-configs', statusConfigRoutes);

// System audit log routes
router.use('/audit-logs', auditLogRoutes);

// Agent-registry routes
router.use('/registry', registryRoutes);

// Two-lock admin: agent domain scope (Lock B) + user grants (Lock 1) + effective intersection
router.use('/omnivault', omnivaultRoutes);

// Custom fields & enums routes
router.use('/custom-fields', customFieldRoutes);

// Maker-checker proposals
router.use('/proposals', proposalRoutes);

// Module management routes (the framework; a module itself is an installed extension)
router.use('/modules', moduleRoutes);

// Licence entitlements per module code (services/licenceService): read by the app and the desktop
router.use('/entitlements', entitlementRoutes);

// ============================================
// INSTALLED EXTENSIONS
// ============================================
// Whatever is installed beside the core mounts its own routes here, after every core route. With nothing
// installed this loop does nothing, and every path the core does not serve falls through to the 404 handler.
const extensions = loadExtensions();
for (const extension of extensions) extension.mountApi?.(router);

// API info endpoint
router.get('/', (_req, res) => {
  res.json({
    success: true,
    message: `${APP_NAME} API v1.0`,
    endpoints: {
      health: 'GET /api/health',
      auth: {
        login: 'POST /api/auth/login',
        register: 'POST /api/auth/register',
        refresh: 'POST /api/auth/refresh',
        logout: 'POST /api/auth/logout',
        me: 'GET /api/auth/me',
        changePassword: 'POST /api/auth/change-password',
      },
      client: {
        note: 'Legacy routes - being migrated to /nodes/*',
      },
      layeredDomains: {
        domains: 'GET /api/domains',
        domainByCode: 'GET /api/domains/:code',
        domainLayers: 'GET /api/domains/:code/layers',
        domainTemplates: 'GET /api/domains/:code/templates',
        groupDomains: 'GET/POST /api/group-domains',
        groupDomainConfig: 'GET/PATCH/DELETE /api/group-domains/:domainCode',
        groupLayers: 'GET/POST /api/group-domains/:domainCode/layers',
        nodes: 'GET/POST /api/nodes',
        nodeById: 'GET/PATCH/DELETE /api/nodes/:id',
        nodeLinks: 'GET/POST /api/nodes/:id/links',
        nodeAttachments: 'GET/POST/DELETE /api/nodes/:id/attachments',
        nodeAuditLog: 'GET /api/nodes/:id/audit-log',
      },
      users: {
        list: 'GET /api/users',
        byId: 'GET/PATCH/DELETE /api/users/:id',
        permissions: 'GET/PUT /api/users/:id/permissions',
        stats: 'GET /api/users/stats/overview',
      },
      apiKeys: {
        list: 'GET /api/api-keys',
        create: 'POST /api/api-keys',
        byId: 'GET/PATCH/DELETE /api/api-keys/:id',
        scopes: 'GET /api/api-keys/scopes',
        usage: 'GET /api/api-keys/usage',
        keyUsage: 'GET /api/api-keys/:id/usage',
      },
      preferences: {
        list: 'GET /api/preferences',
        get: 'GET /api/preferences/:key',
        set: 'PUT /api/preferences/:key',
        delete: 'DELETE /api/preferences/:key',
      },
      graph: {
        all: 'GET /api/graph?domains=ORG,ASST&status=LIVE,PLANNED&includeHierarchy=true&includeLinks=true',
      },
      modules: {
        definitions: 'GET /api/modules/definitions',
        list: 'GET /api/modules',
        enable: 'POST /api/modules/:code/enable',
        disable: 'POST /api/modules/:code/disable',
        settings: 'PATCH /api/modules/:code/settings',
        permissions: 'GET /api/modules/permissions/:userId',
        setPermission: 'PUT /api/modules/permissions/:userId/:moduleCode',
      },
      customFields: {
        customEnums: 'GET /api/custom-fields/custom-enums/:enumName',
        createCustomEnum: 'POST /api/custom-fields/custom-enums',
        updateCustomEnum: 'PATCH /api/custom-fields/custom-enums/:id',
        deleteCustomEnum: 'DELETE /api/custom-fields/custom-enums/:id',
        hideSystemEnum: 'POST /api/custom-fields/custom-enums/hide',
        unhideSystemEnum: 'DELETE /api/custom-fields/custom-enums/unhide',
        customFields: 'GET /api/custom-fields/custom-fields?domainCode=RISK',
        createCustomField: 'POST /api/custom-fields/custom-fields',
        nodeCustomValues: 'GET/PATCH /api/custom-fields/nodes/:nodeId/custom-values',
      },
      ...Object.assign({}, ...extensions.map((x) => x.endpoints ?? {})),
    },
  });
});

export default router;

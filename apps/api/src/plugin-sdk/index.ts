/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * @neleus/plugin-sdk: the ONE surface through which a module or add-on reaches the core API.
 *
 * An extension imports `@neleus/plugin-sdk`, never a path into apps/**. At run time it resolves through the link
 * the extension loader keeps in each extension (`<ext>/api/node_modules/@neleus/plugin-sdk`, extensions/index.ts
 * ensureSdkLinks), which points at THIS folder of the running core, so it is the same module instance the core runs:
 * one prisma client, one RLS context, one registry per process. The type checker maps the name here by a tsconfig
 * path. Not an npm dependency: a local-file package in the shipped lockfile has no registry integrity hash, which
 * the release provenance check refuses.
 *
 * VERSIONING. CORE_API_VERSION is semver. Removing or changing the meaning of an export is a MAJOR bump; adding
 * one is MINOR. An extension declares the range it was built against in its api/package.json
 * (`"neleus": { "coreApi": "^1.0.0" }`) and the loader refuses it when this version does not satisfy that range.
 *
 * Keep it narrow: export what an extension needs, not what the core happens to have. Every name below is used by
 * at least one extension on the plugin-sdk.
 */

export { CORE_API_VERSION } from './version';

// ── the extension contract ─────────────────────────────────────────────────────────────────────────
export type { ApiExtension } from '../extensions';

// ── data: the core's prisma client, the RLS context, a scoped client for chain writers ─────────────
export { prisma } from '../lib/prisma';
export { createPrismaClient } from '../lib/prismaFactory';
export { pgAdapter } from '../lib/pgAdapter';
export { withRlsContext, tenantRlsContext, assertNoRlsContext } from '../lib/rlsContext';

// ── HTTP: authentication, the module gate, the two-lock domain checks, response envelopes ──────────
export { authenticateJwtOrApiKey, authenticateApiKey, requireScope } from '../middleware/apiKeyMiddleware';
export { requireModule, requireModulePermission } from '../middleware/moduleGateMiddleware';
export {
  requireDomainWriteOnMutations,
  authorizeDomain,
  resolveReadableDomainCodes,
  ACTING_AGENT_HEADER,
} from '../routes/nodes/shared';
export { successResponse, createdResponse, errorResponse, notFoundResponse } from '../utils/apiResponse';
export { csvField } from '../utils/cellSanitizer';

// ── permission and audit ───────────────────────────────────────────────────────────────────────────
export { resolveActingAgent } from '../services/permissionService';
export { createSystemAuditLog } from '../services/auditService';
export {
  GENESIS,
  computeEntryHash,
  walkChain,
  acquireChainLock,
  registerAuditChain,
  stableStringify,
  type ChainVerifyResult,
} from '../services/auditChain';

// ── registration hooks: what an extension contributes to the core's registries ─────────────────────
export { registerDomainCatalogue, type DomainSeed } from '../services/domainCatalogue';
export { registerEntityPrefix, generateOmnitrexId } from '../services/omnitrexIdService';
export { registerDeprecatedFields } from '../services/fieldDeprecations';

// ── modules and keys ───────────────────────────────────────────────────────────────────────────────
export { enabledGroupIds, enableModule, isModuleEnabled, isModuleWritable, liveModuleSwitch } from '../services/moduleService';
// 1.2.0: the licence entitlement of a module code (services/licenceService).
export { entitlement, entitlementAllowsRead, entitlementAllowsWrite } from '../services/licenceService';
// 1.3.0: the licence of a service add-on that registers no module, checked in its own route.
export { featureEntitled } from '../services/licenceService';
export { createApiKey } from '../services/apiKeyService';
// 1.4.0: the API-key scope rule an extension declares for its own mounts (ApiExtension.apiKeyScopes).
export { readWrite, type ApiKeyScopeRule } from '../middleware/apiKeyScopeGate';

// ── nodes: the governed write path and the read helpers ────────────────────────────────────────────
export { default as nodeService, createNode, updateNodeExtension, listNodes, getNodeById, getNodeAuditLog } from '../services/nodeService';
export { privateFloorExclusion, floorRequesterFrom } from '../services/node/privateFloor';
export { getEnabledDomainsForGroup } from '../services/domainService';
export { resolveFindingLayers, resolveOrgUnit, type LayerCfg } from '../services/node/findingAnchors';

// ── optional capabilities between extensions (1.1.0) ───────────────────────────────────────────────
export {
  registerNotificationProvider,
  notificationProvider,
  registerScheduledDispatcher,
  scheduledDispatcher,
  type NotificationProvider,
  type CreatedNotification,
  type ScheduledDispatcher,
} from '../services/notificationCapability';
export { registerCapability, capability } from '../services/extensionCapabilities';

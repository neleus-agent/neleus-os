/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * @neleus/plugin-sdk/testing: everything in @neleus/plugin-sdk plus the core's test helpers, for an extension's
 * own tests. Tests only: no runtime file may import it. A `vi.mock` of a core internal still names that internal's
 * path, because a mock replaces one module, not the plugin-sdk.
 */
export * from './index';

// tenants and RLS
export { asTenant, tenantPerTest, asRequest } from '../__tests__/helpers/rlsTest';
export { withoutRlsContext, currentRlsContext } from '../lib/rlsContext';
// module switch-on, keys and tokens
export { enableModulesFor } from '../__tests__/helpers/modules';
export { setTestKey, clearTestKey, TEST_MASTER_KEY } from '../__tests__/helpers/testKeys';
export { generateTokenString, ENTITY_PREFIXES, getEntityTypeFromPrefix } from '../services/omnitrexIdService';
export { generateAccessToken, type AccessTokenPayload } from '../utils/jwt';
export { FEATURES } from '../config/constants';
// what extensions contributed, read back
export { contributedDomainCatalogue } from '../services/domainCatalogue';
export { buildDeprecatedHeader } from '../services/fieldDeprecations';
export { verifyAllAuditChains } from '../services/auditChain';
// stand-ins for the optional capabilities
export { resetNotificationCapabilityForTest } from '../services/notificationCapability';
export { setCapabilityForTest } from '../services/extensionCapabilities';

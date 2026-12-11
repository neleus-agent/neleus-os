/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The human-facing vault id (tenant code, domain, number: <TENANT>-<DOMAIN>-<7 digits>), ONE pattern for every caller that
// routes an id to /api/nodes/by-omnitrex-id instead of /api/nodes/:id (the brain's grc.mjs, grc-write, analytics-read).
// Two copies drifted (one case-insensitive with any tenant length, one strict); a caller may not keep its own.
// Connector import: unbundled, ESM, node builtins only (packages/shared/README.md).
export const OMNITREX_ID = /^[A-Z0-9]{5}-[A-Z]+-\d+$/;
export const isOmnitrexId = (s) => typeof s === 'string' && OMNITREX_ID.test(s);

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * RLS context for integration tests.
 *
 * Under RLS a statement with no context sees nothing and may write nothing, so a test must say WHOSE
 * work it is doing — exactly as a request does in production:
 *   - `asTenant(groupId, fn)`: seeding, teardown and direct service calls, as that tenant, every domain
 *     (the per-tenant shape crons use, lib/rlsContext tenantRlsContext).
 *   - `asRequest(req, fn)`: a handler called with a fake req runs under the context the auth middleware
 *     would build for that req — the real lazy `resolveReadableDomainCodes(req)`, so domain narrowing
 *     is exercised, not assumed.
 *
 * ⚠ A CROSS-TENANT CASE RUNS AS THE CALLER, NEVER AS THE OWNER. `getNodeById(aNode, bGroup)` is B
 * asking, so it is `asTenant(bGroup, ...)`. Wrapping it as A would make the refusal test vacuous.
 */
import type { Request } from 'express';
import { aroundEach } from 'vitest';
import { tenantRlsContext, withRlsContext } from '../../lib/rlsContext';
import { establishRlsContext } from '../../middleware/rlsContextMiddleware';

export function asTenant<T>(groupId: string, fn: () => T): T {
  return withRlsContext(tenantRlsContext(groupId, 'test:tenant'), fn);
}

/**
 * For a SINGLE-TENANT suite: every test body runs as that tenant (every domain), as an admin request
 * would. Register at file top level; `getGroupId` is read per test, so a group created in beforeAll
 * works. Hooks are not wrapped — seed and tear down with asTenant. A handler test can still narrow
 * itself with asRequest, which replaces this context for its call.
 */
export function tenantPerTest(getGroupId: () => string): void {
  aroundEach(async (runTest) => {
    await asTenant(getGroupId(), () => runTest());
  });
}

export function asRequest<T>(req: Request, fn: () => T | Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    establishRlsContext(req, () => {
      Promise.resolve().then(fn).then(resolve, reject);
    });
  });
}

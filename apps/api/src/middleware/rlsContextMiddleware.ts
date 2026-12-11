/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * RLS: open the request's database context, right where `req.user` is set.
 *
 * Called at EVERY seam that assigns `req.user`: the three in core, `authenticate` and
 * `optionalAuth` (authMiddleware.ts) and `authenticateApiKey` (apiKeyMiddleware.ts), and any
 * extension that authenticates its own way must call it too: every `req.user =` assignment in `src/`
 * is followed by this call.
 *
 * The tenant comes from the authenticated principal only — the same fields `getAuthUser` reads —
 * never from `getAuthInfo`'s `req.query.groupId` fallback.
 *
 * The domain list is `resolveReadableDomainCodes(req)`, resolved lazily on the request's first
 * statement and memoised. Resolution itself runs under the tenant with every domain: its only Node read is a `groupBy domainCode`, which returns codes, not content.
 */
import { AsyncResource } from 'node:async_hooks';
import type { NextFunction, Request, RequestHandler } from 'express';
import { domainsSetting, lazyDomains, rlsMode, tagRlsRequest, withRlsContext } from '../lib/rlsContext';

const routeOf = (req: Request) => `${req.method} ${(req.originalUrl ?? req.url ?? '').split('?')[0]}`;

/** App-level, before any auth: names the route in the observe log for statements sent with no context. */
export function tagRlsRoute(req: Request, _res: unknown, next: NextFunction): void {
  if (rlsMode() === 'off') {
    next();
    return;
  }
  tagRlsRequest(routeOf(req), () => next());
}

/**
 * For middleware that calls `next()` from a stream event, multer above all: the
 * event fires in the socket's async context, not the request's, so the handler after it would run
 * with no RLS context. Binding `next` to the context current at entry carries it across.
 */
export function keepRlsContext(mw: RequestHandler): RequestHandler {
  return (req, res, next) => mw(req, res, AsyncResource.bind(next));
}

export function establishRlsContext(req: Request, next: NextFunction): void {
  const user = (req as { user?: { userId?: string; groupId?: string } }).user;
  if (rlsMode() === 'off' || !user?.userId || !user?.groupId) {
    next();
    return;
  }
  const groupId = user.groupId;
  const domains = lazyDomains(() =>
    withRlsContext({ groupId, domains: '*', source: 'rls:resolve-domains' }, async () => {
      // Imported lazily: routes/nodes/shared.ts pulls in the node services, and the auth middleware
      // must not depend on them at load time.
      const { resolveReadableDomainCodes } = await import('../routes/nodes/shared');
      return domainsSetting(await resolveReadableDomainCodes(req));
    }),
  );
  withRlsContext({ groupId, domains, source: `request:${routeOf(req)}` }, () => next());
}

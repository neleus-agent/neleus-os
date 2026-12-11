/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response, NextFunction } from 'express';

/**
 * Request logger. apiKeyUsageMiddleware early-returns unless req.apiKey, so without this JWT and
 * anonymous traffic — including every 404, unknown-path hit and error — would leave no trace at all. This middleware emits ONE JSON line per request to stdout on finish
 * (stdout goes wherever the process that started the API sends it).
 *
 * Mounted app-level BEFORE the body parsers so 404s, unknown paths and body-parse failures are all covered.
 * The principal is resolved at FINISH time (after routing), because req.user / req.apiKey are set
 * by the auth middlewares that run later in the chain.
 *
 * /api/health is skipped: it is polled constantly (Docker HEALTHCHECK, launcher probes) and would
 * drown the log in noise.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  if (req.path === '/api/health') return next();

  // Record start time
  const startTime = Date.now();

  // Track request body size
  const reqBytes = req.headers['content-length']
    ? parseInt(req.headers['content-length'], 10)
    : 0;

  // Track response body size by intercepting write
  let resBytes = 0;
  const originalWrite = res.write;
  const originalEnd = res.end;

  res.write = function (chunk: any, ...args: any[]): boolean {
    if (chunk) {
      resBytes += Buffer.isBuffer(chunk)
        ? chunk.length
        : Buffer.byteLength(typeof chunk === 'string' ? chunk : String(chunk));
    }
    return originalWrite.apply(res, [chunk, ...args] as any);
  };

  res.end = function (chunk: any, ...args: any[]): Response {
    if (chunk) {
      resBytes += Buffer.isBuffer(chunk)
        ? chunk.length
        : Buffer.byteLength(typeof chunk === 'string' ? chunk : String(chunk));
    }
    return originalEnd.apply(res, [chunk, ...args] as any);
  };

  res.on('finish', () => {
    // Principal is read HERE, after routing — the auth middlewares run downstream of us.
    const principal = req.apiKey
      ? { type: 'apiKey', id: req.apiKey.id }
      : req.user
        ? { type: 'jwt', userId: req.user.userId }
        : { type: 'anon' };

    console.log(JSON.stringify({
      ts: new Date(startTime).toISOString(),
      method: req.method,
      path: (req.originalUrl || req.path).split('?')[0], // the path only: a query string can carry a one-time token
      status: res.statusCode,
      durationMs: Date.now() - startTime,
      reqBytes,
      resBytes,
      ip: req.ip ?? null, // respects `trust proxy` (NELEUS_TRUST_PROXY) via Express
      userAgent: req.headers['user-agent'] || null,
      principal,
      // Turn-correlation join: without the acting agent and a turn id, deciding what an agent really
      // called takes a manual timing join. These three make fabrication-vs-honest-relay mechanically decidable: a turn id on no request =
      // the tool was never called; a 200 under it contradicted by the rendered answer = misreport.
      // Included only when present so human/anon traffic lines stay lean.
      ...(req.headers['x-acting-agent-id'] ? { actingAgent: String(req.headers['x-acting-agent-id']) } : {}),
      ...(req.headers['x-ai-turn-id'] ? { aiTurnId: String(req.headers['x-ai-turn-id']) } : {}),
      ...(req.headers['x-ai-session-id'] ? { aiSessionId: String(req.headers['x-ai-session-id']) } : {}),
    }));
  });

  next();
}

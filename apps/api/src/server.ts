/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import fs from 'node:fs';
import path from 'node:path';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import { APP_NAME, CONFIG, FEATURES, assertFeatureFlagValues } from './config/constants';
import { denialAuditHealth } from './services/auditService';
import { assertDatabaseTarget, assertMigrationParity, assertRlsPosture, dropOwnerCredentials } from './config/envGuard';
import { RLS_PROTECTED_TABLES, enableObserveFile } from './lib/rlsContext';
import { apiLimiter, apiKeyLimiter } from './middleware/rateLimiter';
import { apiKeyUsageMiddleware } from './middleware/apiKeyUsageMiddleware';
import { requestLogger } from './middleware/requestLogger';
import { tagRlsRoute } from './middleware/rlsContextMiddleware';
import routes from './routes';
import { loadExtensions, apiPackageDir, extensionRoot } from './extensions';
import { allowedCorsOrigin, configuredCorsOrigin } from './extensions/corsOrigins';
import { initSentry, Sentry } from './lib/sentry';
import { startUsageAggregationCron, usageAggregationPass } from './cron/usageAggregation';
import { startTokenCleanupCron, tokenCleanupPass } from './cron/tokenCleanup';
import { startLicenceNoticeCron, runLicenceNotices } from './cron/licenceNotice';
import { startAuditChainVerifyCron, auditChainVerifyPass } from './cron/auditChainVerify';
import { startRlsPostureVerifyCron, rlsPostureVerifyPass } from './cron/rlsPostureVerify';
import { scheduleBootSweeps } from './cron/bootSweeps';
import { ensureInstallLicence } from './services/licenceService';
import { jwtSecretProblems } from './utils/jwt';
import { auditChainKeyProblems, masterKeyProblems, databasePasswordProblems } from './config/secretPosture';


// Load environment variables
dotenv.config();

// The owner database URL is for Prisma Migrate and the maintenance tools, never the server: drop it before
// anything runs or spawns a child (checkRlsPosture refuses to serve if it is still set).
const droppedOwnerVars = dropOwnerCredentials();
if (droppedOwnerVars.length) console.log(`[posture] dropped ${droppedOwnerVars.join(', ')} from the server environment (migrate-only)`);

// Assert we are pointed at the intended database before doing anything else
// (never let a dev/local process silently hit prod).
assertDatabaseTarget();

// The two default-ON flags take 'true', 'false' or nothing: refuse to boot on anything
// else rather than guess a security posture from a typo.
const flagProblems = assertFeatureFlagValues();
if (flagProblems.length) {
  console.error(`[posture] refusing to boot: ${flagProblems.join('; ')}`);
  process.exit(1);
}

// A placeholder or short JWT secret lets anyone who has read the example file forge a session. The same
// holds for the audit-chain key (tamper evidence) and the master key (a bad one turned file encryption off).
const secretProblems = [...jwtSecretProblems(), ...auditChainKeyProblems(), ...masterKeyProblems(), ...databasePasswordProblems()];
if (secretProblems.length) {
  console.error(`[posture] refusing to boot: ${secretProblems.join('; ')}. Run npm run setup or set a random value.`);
  process.exit(1);
}

// Announce the two-lock posture unconditionally. This is a security posture, not a
// rollout switch: off means single-lock authorization with no runtime signal. The boot line + the
// /api/health field make a silent regression to single-lock impossible.
if (FEATURES.OMNIVAULT_TWO_LOCK) {
  console.log('[posture] OMNIVAULT_TWO_LOCK=ON — two-lock authorization (role = MIN(human, agent)) active');
} else {
  console.warn(
    '[posture] ⚠ OMNIVAULT_TWO_LOCK=OFF — the API is running SINGLE-LOCK: agent attribution, Lock B ' +
      'and every two-lock deny reason are INERT. Only an explicit OMNIVAULT_TWO_LOCK=false does this; ' +
      'remove it from apps/api/.env for any governed use.',
  );
}

// Assert the applied migrations match this checkout. Async by
// necessity (needs one DB query); exits the process on un-overridden drift, so
// a schema-drifted API can bind at most for the milliseconds the query takes.
// The prisma import stays dynamic: a static one would hoist PrismaClient's
// construction above dotenv.config().
// Then the RLS posture: the runtime role must actually be bound by the
// policies — not owner, superuser or bypass, RLS on, policy text as pinned, no system credential in
// env. Fail-closed with no escape hatch, including when the check itself cannot run.
// listen() waits for this promise, so no request is served before the
// posture is confirmed. A rejection the guards did not turn into an exit is fatal too: never bind.
const bootChecks = import('./lib/prisma').then(async ({ default: prisma }) => {
  // With an installed module's schema composed onto the core (tools/setup/extension-schema.mjs), the migrations on
  // disk are the composed ones (prisma.config.ts migrates from there too).
  const composedMigrations = path.join(apiPackageDir(), 'prisma', 'composed', 'migrations');
  await assertMigrationParity(prisma, fs.existsSync(composedMigrations) ? composedMigrations : path.join(apiPackageDir(), 'prisma', 'migrations'));
  await assertRlsPosture(prisma, RLS_PROTECTED_TABLES);
  enableObserveFile(process.env.RLS_OBSERVE_FILE);
});

// Initialize Sentry for error tracking
initSentry();

const app = express();

// BigInt reaches res.json. NodeAttachment.fileSize is a BigInt
// (a 32-bit column caps at 2.0 GiB) and the attachment metadata tables carry BigInt byte counts, so Prisma
// returns JS bigint on every attachment read. JSON.stringify THROWS on a bigint, which would have
// turned an ordinary attachment listing into a 500 — and the throw happens inside res.json, after
// the handler succeeded, so it reads as a server fault rather than as a serialization bug.
// Express's own `json replacer` hook rather than a BigInt.prototype.toJSON monkeypatch: this is
// scoped to what this app serialises and does not change the global for every library in-process.
// Number() is lossless below 2^53 (9 PB); a byte count is never near it, and a size is a number to
// every consumer (the renderer formats it), not a string.
app.set('json replacer', (_key: string, value: unknown) => (typeof value === 'bigint' ? Number(value) : value));

const PORT = Number(process.env.PORT || CONFIG.DEFAULT_PORT);
// Bind host. Default is LOOPBACK-ONLY: every local caller (Electron sidecar,
// brain, connectors, tools) targets 127.0.0.1/localhost, so nothing on the LAN should ever
// reach this process unless a deploy opts in explicitly (a container deploy sets 0.0.0.0,
// since a container is unreachable on loopback).
const HOST = process.env.NELEUS_API_HOST || '127.0.0.1';

// The proof the desktop checks before it sends this API a password or a token: a per-boot secret (handed over
// at spawn, or minted here) that /api/health answers a challenge with, and that only the operating user can
// read from var/ (packages/shared/sidecar-proof.cjs). Another listener on this port cannot answer it.
type SidecarProof = {
  CHALLENGE_HEADER: string; PROOF_HEADER: string; SECRET_ENV: string;
  mintSidecarSecret(): string; writeSidecarSecret(root: string, port: number, secret: string): void;
  proofHeaderFor(secret: string, challenge: unknown): string | null;
};
const INSTALL_ROOT = (() => { try { return extensionRoot(); } catch { return path.resolve(apiPackageDir(), '..', '..'); } })();
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sidecarProof = require(path.join(INSTALL_ROOT, 'packages', 'shared', 'sidecar-proof.cjs')) as SidecarProof;
const SIDECAR_SECRET = sidecarProof.mintSidecarSecret();
delete process.env[sidecarProof.SECRET_ENV]; // nothing this process starts inherits it

// Reverse-proxy hop count (NELEUS_TRUST_PROXY, integer; unset = off). Without this, behind a
// reverse proxy req.ip is the proxy's address — every IP-keyed rate limiter collapses into ONE
// shared bucket — while a direct bind with trust proxy ON would let clients spoof req.ip via
// X-Forwarded-For. So it must match the real topology, hence env-gated, off by default.
const TRUST_PROXY_HOPS = Number.parseInt(process.env.NELEUS_TRUST_PROXY ?? '', 10);
if (Number.isInteger(TRUST_PROXY_HOPS) && TRUST_PROXY_HOPS > 0) {
  app.set('trust proxy', TRUST_PROXY_HOPS);
  console.log(`[proxy] trust proxy = ${TRUST_PROXY_HOPS} hop(s) — req.ip taken from X-Forwarded-For`);
}

// Middleware - CORS configuration
app.use(cors({
  origin: function (origin, callback) {
    // No Origin (the desktop app's own process, curl), FRONTEND_URL when set, CORS_ALLOWED_ORIGINS
    if (!origin || configuredCorsOrigin(origin)) return callback(null, true);
    // Origins an installed extension vouches for (none in the core)
    allowedCorsOrigin(origin).then((ok) => callback(null, ok), () => callback(null, false));
  },
  credentials: true,
}));

// Security headers via Helmet
// CORP same-site: another site cannot embed API responses as no-cors resources (<img>, <script>). The desktop and
// web clients read the API with CORS fetch() (images arrive as blob URLs), which CORP does not govern.
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'same-site' },
}));

// Request logging — one JSON line per request to stdout on finish. App-level and
// ahead of the body parsers so 404s, unknown paths and body-parse failures all leave a trace.
app.use(requestLogger);

// 2mb (default 100kb): working-doc check-ins of controlled documents legitimately carry a styled
// HTML body with embedded assets (an embedded image travels as a data URI).
// The attachment lane has its own multer cap (ATTACHMENT_MAX_BYTES, 25 MB); this bound is for JSON bodies only.
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// RLS: name the route for the observe log. AFTER the body parsers, which call
// next() from a stream event and would drop the tag.
app.use(tagRlsRoute);

// Installed extensions that guard the whole surface mount first, ahead of the rate limiters.
const extensions = loadExtensions();
for (const extension of extensions) extension.mountEarly?.(app);

// Rate limiting
// Both count per caller (rateLimiter.ts callerKey): each accepted machine key and each signed-in member has its
// own bucket; a request the API cannot vouch for is counted by its address.
// General rate limit: 100 requests per minute
app.use('/api', apiLimiter);
// Per-caller rate limit: 60 requests per minute
app.use('/api', apiKeyLimiter);

// API key usage tracking (non-blocking, fires after response)
app.use('/api', apiKeyUsageMiddleware);

// Health check endpoint. `twoLock` is the SECURITY POSTURE, not a feature flag:
// with it off, authorizeDomain silently reverts to the legacy single lock and every two-lock deny
// reason goes inert with zero signal — so the posture must be observable from the outside.
app.get('/api/health', (req: Request, res: Response) => {
  const proof = sidecarProof.proofHeaderFor(SIDECAR_SECRET, req.get(sidecarProof.CHALLENGE_HEADER));
  if (proof) res.set(sidecarProof.PROOF_HEADER, proof);
  res.json({
    status: 'healthy',
    platform: APP_NAME,
    twoLock: FEATURES.OMNIVAULT_TWO_LOCK,
    // Refusal audit rows that failed to write since boot. Above 0 = lost evidence; alert on it.
    denialAuditLost: denialAuditHealth().lost,
    timestamp: new Date().toISOString(),
  });
});

// API routes
app.use('/api', routes);

// Routes an installed extension serves outside /api.
for (const extension of extensions) extension.mountApp?.(app);

// 404 handler — names the missed route, so a mistyped path is diagnosable from the log
app.use((req: Request, res: Response) => {
  console.warn(`[404] ${req.method} ${req.originalUrl}`);
  res.status(404).json({
    success: false,
    error: 'Endpoint not found',
  });
});

// Sentry error handler (must be before global error handler)
if (process.env.NODE_ENV === "production" && process.env.SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app);
}

// Global error handler
app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
  console.error(`[${APP_NAME}] Error on ${req.method} ${req.originalUrl}:`, err.message);
  res.status(500).json({
    success: false,
    error: process.env.NODE_ENV === 'production'
      ? 'Internal server error'
      : err.message,
  });
});

// Start server. A failed bind must be FATAL: without an explicit error handler, a boot-race
// loser survives as a full-weight zombie without the port (the predev port probe is fast-refusal UX, but two boots inside the bind window
// both pass it; the OS is the real mutex, so losing the bind has to kill the process).
bootChecks.then(() => {
  const server = app.listen(PORT, HOST, () => {
    console.log(`\n========================================`);
    console.log(`  ${APP_NAME} Platform API`);
    console.log(`  Bound to: http://${HOST}:${PORT}`);
    console.log(`  Environment: ${process.env.NODE_ENV || 'development'}`);
    console.log(`========================================\n`);
    // Written only now that this process owns the port: a boot that loses the bind never replaces the file.
    try { sidecarProof.writeSidecarSecret(INSTALL_ROOT, PORT, SIDECAR_SECRET); }
    catch (e) { console.warn(`[server] could not write the API proof file: ${(e as Error).message} (the desktop will refuse to send credentials)`); }

    // Start cron jobs
    startUsageAggregationCron();
    startTokenCleanupCron();
    startAuditChainVerifyCron();
    startRlsPostureVerifyCron();
    startLicenceNoticeCron();
    for (const extension of extensions) extension.startCrons?.();
    // The install identity (inst) a licence binds to: created on the first boot after setup, never fatal.
    ensureInstallLicence().catch((e: Error) => console.warn(`[licence] install identity not ready: ${e.message}`));
    // The Client's API runs only while Neleus runs, so the daily 07:15 pass can be missed: one pass at boot as well
    // (each notice is mailed once, so a repeat is harmless).
    runLicenceNotices().catch((e: Error) => console.warn(`[licence] notice pass at boot failed: ${e.message}`));
    // The night-time sweeps for the same reason: each also runs once shortly after start, the integrity checks first.
    scheduleBootSweeps([auditChainVerifyPass, rlsPostureVerifyPass, tokenCleanupPass, usageAggregationPass]);
  });
  server.on('error', (err: NodeJS.ErrnoException) => {
    console.error(`[server] listen failed on ${HOST}:${PORT} (${err.code}) — exiting hard, no zombie.`);
    process.exit(1);
  });
}).catch((err: Error) => {
  console.error(`[server] boot checks failed before bind: ${err.message} — refusing to serve, exiting.`);
  process.exit(1);
});

export default app;

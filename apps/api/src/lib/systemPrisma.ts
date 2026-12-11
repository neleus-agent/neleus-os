/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The cross-tenant maintenance client, as `neleus_system` (BYPASSRLS).
 *
 * FOR SEPARATE PROCESSES ONLY: seeders and maintenance scripts that read or write the RLS-protected
 * tables across tenants. The API server never holds this credential:
 *   - the URL is read from `secrets/system-database-url` (written by npm run setup),
 *     never from the environment, so no `.env` can carry it into the server;
 *   - nothing reachable from `src/server.ts` or `src/routes/**` may import this file, transitively
 *     (the rule this file depends on). Crons run per tenant as `neleus_app` instead.
 *
 * It is the one other place a PrismaClient is built: it must NOT take the RLS adapter or the
 * lookup rewrite, because it has no request context and needs none. Its own small pool (max 2) keeps
 * it from competing with the app's; the role itself is capped at 4 connections.
 */
import fs from 'fs';
import path from 'path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { scramOnly } from './pgScram';

const SYSTEM_ROLE = 'neleus_system';

/** Repo root by marker — never by counting `..`. */
function repoRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, '.neleus-root'))) return dir; // the marker every installation carries (packages/repo-root)
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('could not locate the repo root (no .neleus-root above ' + __dirname + ')');
}

/**
 * The system URL from its secret file. Refuses anything that does not log in as neleus_system.
 *
 * THE DATABASE FOLLOWS THE PROCESS. The secret names the live vault, so a script run with DATABASE_URL
 * on a rehearsal database would otherwise read the scratch copy through its app
 * client and WRITE LIVE through this one. When `appUrl` is set, the database name is taken from it; the
 * credential still comes only from the file, and a different host or port is refused, not followed.
 */
export function systemDatabaseUrl(
  file = path.join(repoRoot(), 'secrets', 'system-database-url'),
  appUrl: string | null = process.env.DATABASE_URL ?? null,
): string {
  let url: string;
  try {
    url = fs.readFileSync(file, 'utf8').trim();
  } catch {
    throw new Error(`systemPrisma: ${file} is missing — npm run setup writes it (secrets/system-database-url)`);
  }
  let user: string;
  try {
    user = decodeURIComponent(new URL(url).username);
  } catch {
    throw new Error(`systemPrisma: ${file} does not hold a postgres URL`);
  }
  if (user !== SYSTEM_ROLE) throw new Error(`systemPrisma: ${file} names role "${user}", expected ${SYSTEM_ROLE}`);
  if (!appUrl) return url;
  const system = new URL(url);
  let app: URL;
  try {
    app = new URL(appUrl);
  } catch {
    throw new Error('systemPrisma: DATABASE_URL is not a postgres URL — refusing to guess the database');
  }
  if (app.host !== system.host) {
    throw new Error(`systemPrisma: DATABASE_URL targets ${app.host} but the system secret targets ${system.host}`);
  }
  if (app.pathname === system.pathname) return url;
  system.pathname = app.pathname;
  return system.toString();
}

let client: PrismaClient | undefined;

/**
 * Every bypass connection names itself: with log_connections on, a neleus_system login whose
 * application_name does not start with `neleus-system:` is not ours.
 */
export const SYSTEM_APPLICATION_NAME = `neleus-system:${path.basename(process.argv[1] ?? 'node')}`.slice(0, 63);

/** The process-wide system client, built on first use. */
export function systemPrisma(): PrismaClient {
  if (!client) client = new PrismaClient({ adapter: new PrismaPg(scramOnly({ connectionString: systemDatabaseUrl(), max: 2, application_name: SYSTEM_APPLICATION_NAME })) });
  return client;
}

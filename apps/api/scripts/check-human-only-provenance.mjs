/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * HUMAN-ONLY ACT PROVENANCE CHECK — the detection half of the human-only guard.
 *
 * Grants, seats, roles, stewards and the owner's standing are human-only, and the API refuses
 * any request carrying an agent signal. One lane it cannot see: a bare Bearer token. A script that logs
 * in with the owner's password looks exactly like the owner.
 * The approach is audit and detect now, step-up later. Every authority audit row carries
 * the request user-agent and the token id, and the desktop shell names itself `NeleusDesktop`; this
 * check lists every human-only act that did NOT come from the shell, so a human can confirm each one.
 *
 * Every act from the provenance cutover on is judged, provenance or not: an act with no user-agent
 * is flagged, because the shell always sends one. The cutover is --since <ISO date>, else the first row
 * that carries provenance. Rows before it predate the provenance and say nothing either way.
 * Close-authorization mints and proposal reviews land CLOSE_AUTHORIZATION_MINT and PROPOSAL_REVIEW
 * authority rows; older ones wrote NO audit row at all (only an AgentDelegation / a Proposal update),
 * so there is nothing to read for them.
 *
 * Terminal-runnable:  node scripts/check-human-only-provenance.mjs [--days 30] [--since YYYY-MM-DD]
 * Exit 0 = every human-only act came from the shell. Exit 1 = at least one to confirm.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import pgScram from '../../../packages/shared/pg-scram-only.cjs';

const SHELL_UA = 'NeleusDesktop';
const HUMAN_ONLY_ACTIONS = [
  'AGENT_DOMAIN_PERMISSION_SET', 'AGENT_GRANT_GRANT', 'AGENT_GRANT_APPROVE', 'AGENT_GRANT_REVOKE',
  'DELEGATION_MINT', 'SEAT_UPSERT', 'STEWARD_ASSIGN', 'STEWARD_REVOKE',
  'CREATE_USER', 'REGISTER_USER', 'UPDATE_USER_ROLE', 'UPDATE_USER_STANDING', 'BULK_CHANGE_ROLE', 'IMPORT_USERS',
  'UPDATE_PERMISSION', 'DEACTIVATE_USER', 'REACTIVATE_USER', 'TERMINATE_USER', 'DELETE_USER',
  'MODULE_PERMISSION_SET', 'CREATE_API_KEY', 'REVOKE_API_KEY',
  'CLOSE_AUTHORIZATION_MINT', 'PROPOSAL_REVIEW',
  // Floor grants, passkey registration and the four BULK_* user changes are human-only acts too.
  'FLOOR_GRANT', 'FLOOR_REVOKE', 'PASSKEY_REGISTERED',
  'BULK_CHANGE_STATUS', 'BULK_ASSIGN_DEPARTMENT', 'BULK_REASSIGN', 'BULK_DEACTIVATE', 'BULK_REACTIVATE',
  // PATCH /api-keys/:id. The drift guard (src/__tests__/unit/humanOnlyDetectorDrift.test.ts)
  // keeps this list in step with the guarded routes.
  'UPDATE_API_KEY',
  // The supplier registry: the suppliers and the accounts (keys) every model call resolves.
  'CREATE_SUPPLIER', 'UPDATE_SUPPLIER', 'DELETE_SUPPLIER',
  'CREATE_SUPPLIER_ACCOUNT', 'UPDATE_SUPPLIER_ACCOUNT', 'DELETE_SUPPLIER_ACCOUNT',
];
const i = process.argv.indexOf('--days');
const days = i > 0 ? Number(process.argv[i + 1]) : 30;
const since = new Date(Date.now() - (Number.isFinite(days) && days > 0 ? days : 30) * 86_400_000);

// SCRAM (SHA-256) only: a listener on the database port that is not the database receives no password.
const prisma = new PrismaClient({ adapter: new PrismaPg(pgScram.scramOnlyPoolConfig(pg, { connectionString: process.env.DATABASE_URL, max: 2 })) });

try {
  const rows = await prisma.auditLog.findMany({
    where: { action: { in: HUMAN_ONLY_ACTIONS }, createdAt: { gte: since } },
    select: { id: true, action: true, userId: true, groupId: true, userAgent: true, details: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const s = process.argv.indexOf('--since');
  const firstProv = rows.find((r) => r.userAgent || r.details?.jti)?.createdAt;
  const cutover = s > 0 ? new Date(process.argv[s + 1]) : firstProv;
  const judged = cutover ? rows.filter((r) => r.createdAt >= cutover) : [];
  const flagged = judged
    .map((r) => {
      const d = r.details ?? {};
      if (d.apiKeyId || d.actingAgentId) return { r, why: 'agent signal on a human-only act (the guard should have refused it)' };
      if (r.userAgent !== SHELL_UA) return { r, why: `not from the desktop shell (user-agent ${JSON.stringify(r.userAgent ?? null)})` };
      return null;
    })
    .filter(Boolean);

  console.log(`human-only act provenance — since ${since.toISOString().slice(0, 10)}: ${rows.length} act(s), ${judged.length} with provenance, ${flagged.length} to confirm`);
  for (const { r, why } of flagged) {
    console.log(`  ${r.createdAt.toISOString()}  ${r.action.padEnd(28)} user ${r.userId}  jti ${r.details?.jti ?? '-'}  — ${why}`);
  }
  if (flagged.length) {
    console.log('\nEach line is a human-only act that a human should confirm they performed. A bare-Bearer script shows here by design until step-up authentication lands.');
  }
  process.exitCode = flagged.length ? 1 : 0;
} finally {
  await prisma.$disconnect();
}

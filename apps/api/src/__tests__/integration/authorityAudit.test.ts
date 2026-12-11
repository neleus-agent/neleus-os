/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration Tests — every grant change lands on the chained system audit trail,
 * carrying the request provenance the human-only detector reads (user-agent, token id).
 *
 * A fresh inactive tenant = a fresh chain: an ADMIN, a VIEWER, one grouped agent. Drives grantService
 * directly, then asserts one row per act, the provenance on each, and that the chain still verifies.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { pgAdapter } from '../../lib/pgAdapter';
import { generateTokenString } from '../../services/omnitrexIdService';
import { setAgentDomainPermission, grantAgentToUser, revokeAgentGrant, type Requester } from '../../services/grantService';
import { verifySystemAuditChain } from '../../services/auditChain';

let prisma: PrismaClient;
let privileged: PrismaClient;
const stamp = Date.now();
const TAMPER_URL = process.env.MIGRATION_DATABASE_URL;

let groupId = '';
let agentId = '';
let viewerId = '';
let requester: Requester;

beforeAll(async () => {
  process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || process.env.JWT_SECRET || 'test-audit-key';
  if (!TAMPER_URL) throw new Error('MIGRATION_DATABASE_URL is not set — teardown of the audit rows needs the owner role');
  prisma = new PrismaClient({ adapter: pgAdapter(), log: [] });
  privileged = new PrismaClient({ adapter: new PrismaPg({ connectionString: TAMPER_URL }), log: [] });

  const group = await prisma.group.create({
    data: { name: 'Authority audit', code: `AUTH-AUD-${stamp}`, omnitrexIdPrefix: generateTokenString(), isActive: false },
  });
  groupId = group.id;
  const admin = await prisma.user.create({
    data: { email: `auth-admin-${stamp}@test.local`, passwordHash: 'h', firstName: 'A', lastName: 'Admin', groupId, role: 'ADMIN' },
  });
  const viewer = await prisma.user.create({
    data: { email: `auth-viewer-${stamp}@test.local`, passwordHash: 'h', firstName: 'V', lastName: 'Viewer', groupId, role: 'VIEWER' },
  });
  viewerId = viewer.id;
  const dept = await prisma.department.upsert({ where: { name: 'Authority audit test' }, update: {}, create: { name: 'Authority audit test' } });
  const agent = await prisma.agent.create({
    data: { name: `AuthAuditAgent-${stamp}`, departmentId: dept.id, groupId, floors: ['GRC'], enabled: true },
  });
  agentId = agent.id;
  requester = {
    userId: admin.id, role: 'ADMIN', groupId, isPlatformStaff: false, agentSignal: null,
    audit: { userAgent: 'node', jti: `jti-${stamp}`, ipAddress: '127.0.0.1' },
  };
});

afterAll(async () => {
  try {
    await privileged.auditLog.deleteMany({ where: { groupId } });
    await prisma.agent.deleteMany({ where: { id: agentId } }); // cascades its grants
    await prisma.user.deleteMany({ where: { groupId } });
    await prisma.group.deleteMany({ where: { id: groupId } });
    await prisma.department.deleteMany({ where: { name: 'Authority audit test', agents: { none: {} } } });
  } catch (err) {
    console.warn(`cleanup: group ${groupId} left inactive — ${(err as Error).message}`);
  }
  await prisma.$disconnect();
  await privileged.$disconnect();
});

describe('authority writes land on the chained audit trail', () => {
  it('records a Lock B change with from/to, a Lock 1 grant and revoke, each with provenance', async () => {
    await setAgentDomainPermission(requester, agentId, 'RISK', 'EDITOR');
    await setAgentDomainPermission(requester, agentId, 'RISK', 'VIEWER');
    await grantAgentToUser(requester, agentId, viewerId);
    await revokeAgentGrant(requester, agentId, viewerId);
    await revokeAgentGrant(requester, agentId, viewerId); // idempotent no-op: writes no row

    const rows = await prisma.auditLog.findMany({ where: { groupId }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r) => r.action)).toEqual([
      'AGENT_DOMAIN_PERMISSION_SET', 'AGENT_DOMAIN_PERMISSION_SET', 'AGENT_GRANT_GRANT', 'AGENT_GRANT_REVOKE',
    ]);
    expect(rows[0].details).toMatchObject({ domainCode: 'RISK', from: null, to: 'EDITOR' });
    expect(rows[1].details).toMatchObject({ from: 'EDITOR', to: 'VIEWER' });
    for (const r of rows) {
      expect(r.userAgent).toBe('node');
      expect((r.details as any).jti).toBe(`jti-${stamp}`);
      expect(r.entryHash).toBeTruthy();
    }

    const chain = await verifySystemAuditChain(prisma, groupId);
    expect(chain.ok).toBe(true);
  });
});

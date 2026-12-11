/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Bind the install's agents to its tenant and give the main agent its owner's authority (called by
 * tools/setup/neleus-setup.mjs after the domains step).
 *
 *   SETUP_OWNER_EMAIL=<owner> DATABASE_URL=<owner-role url> npx tsx prisma/setup-agent-grants.ts
 *
 * seed-agents writes the roster before any tenant exists and never touches the two-lock columns, so on a fresh
 * install every agent has no tenant and can() refuses the main agent with TENANT before any grant is read
 * This script binds them as an explicit, audited act:
 *
 *   1 tenant   every agent with no tenant gets the owner's tenant and the owner as its accountable human.
 *              Only NULLs are filled. Subagents get NO grants: deny-by-default until the owner scopes them.
 *   2 main     the agent named Neleus becomes the tenant's main agent, when the tenant has none. The persona
 *              files are pinned, so the flag is placed here, by name, once; nothing reads the name after this.
 *   3 Lock 1   the owner may use the main agent (grantService.grantAgentToUser).
 *   4 Lock B   with the main-agent mirror OFF (the shipped default), the main agent gets the owner's own
 *              role in every domain on a floor it holds (grantService.setAgentDomainPermission: subset-only,
 *              so never more than the owner). With the mirror ON there is nothing to grant.
 *
 * Idempotent and conservative: a grant row that exists (even a revoked one, or a narrowed role) is the owner's
 * choice and is left exactly as it is.
 */
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../src/lib/pgAdapter';
import { floorAvailable } from '../src/config/capabilities';
import { FEATURES } from '../src/config/constants';
import { createSystemAuditLog } from '../src/services/auditService';
import { grantableDomainCodes, grantAgentToUser, setAgentDomainPermission, type Requester } from '../src/services/grantService';
import { humanDomainRole, domainFloor, agentAdmittedToFloor } from '../src/services/permissionService';
import { loadExtensions } from '../src/extensions';
import { normaliseEmail } from '../src/utils/email';

const prisma = new PrismaClient({ adapter: pgAdapter() });
const MAIN_AGENT_NAME = 'Neleus';

async function main() {
  // Installed extensions contribute floors: load them before any floor is read.
  loadExtensions();
  const email = normaliseEmail(process.env.SETUP_OWNER_EMAIL);
  if (!email) throw new Error('set SETUP_OWNER_EMAIL (the owner setup created)');
  const owner = await prisma.user.findUnique({ where: { email }, select: { id: true, groupId: true, role: true, isOwner: true } });
  if (!owner?.groupId || !owner.isOwner) throw new Error(`no owner ${email} with a tenant: run the owner step first`);
  const groupId = owner.groupId;
  const ctx = { userId: owner.id, groupId };

  // 1 tenant
  const unbound = await prisma.agent.findMany({ where: { groupId: null }, select: { id: true, name: true, humanOwnerId: true } });
  for (const a of unbound) {
    await prisma.$transaction(async (tx) => {
      await tx.agent.update({ where: { id: a.id }, data: { groupId, humanOwnerId: a.humanOwnerId ?? owner.id } });
      await createSystemAuditLog('AGENT_TENANT_BIND', ctx, 'Agent', a.id,
        { name: a.name, groupId, humanOwnerId: a.humanOwnerId ?? owner.id, by: 'setup' }, tx);
    });
  }
  console.log(`  agents: ${unbound.length} bound to the tenant`);

  // 2 main
  let mainAgent = await prisma.agent.findFirst({ where: { groupId, isMainAgent: true }, select: { id: true, name: true, floors: true } });
  if (!mainAgent) {
    const named = await prisma.agent.findFirst({ where: { groupId, name: MAIN_AGENT_NAME }, select: { id: true } });
    if (!named) throw new Error(`no ${MAIN_AGENT_NAME} agent in the tenant: run the reference-data step first`);
    mainAgent = await prisma.$transaction(async (tx) => {
      const row = await tx.agent.update({ where: { id: named.id }, data: { isMainAgent: true }, select: { id: true, name: true, floors: true } });
      await createSystemAuditLog('AGENT_MAIN_SET', ctx, 'Agent', row.id, { name: row.name, groupId, by: 'setup' }, tx);
      return row;
    });
    console.log(`  main agent: ${mainAgent.name} set`);
  } else console.log(`  main agent: ${mainAgent.name} (already set)`);

  const requester: Requester = { userId: owner.id, role: owner.role, groupId, isPlatformStaff: false, agentSignal: null };

  // 3 Lock 1
  const use = await prisma.userAgentGrant.findUnique({ where: { userId_agentId: { userId: owner.id, agentId: mainAgent.id } }, select: { id: true } });
  if (!use) { await grantAgentToUser(requester, mainAgent.id, owner.id); console.log('  use grant: owner -> main agent granted'); }
  else console.log('  use grant: present (left as it is)');

  // 4 Lock B
  if (FEATURES.OMNIVAULT_MAIN_AGENT_MIRROR) { console.log('  domain grants: none needed (the main-agent mirror is on)'); return; }
  const have = new Set((await prisma.agentDomainPermission.findMany({ where: { agentId: mainAgent.id, groupId }, select: { domainCode: true } }))
    .map((r) => r.domainCode));
  let set = 0, kept = 0, skipped = 0;
  for (const code of await grantableDomainCodes()) {
    if (have.has(code)) { kept++; continue; }
    const floor = await domainFloor(code);
    if (!agentAdmittedToFloor(mainAgent.floors, floor) || !floorAvailable(floor)) { skipped++; continue; }
    const role = await humanDomainRole({ userId: owner.id, groupId, role: owner.role, isPlatformStaff: false }, code);
    if (role === 'NONE') { skipped++; continue; }
    await setAgentDomainPermission(requester, mainAgent.id, code, role);
    set++;
  }
  console.log(`  domain grants: ${set} set to the owner's role, ${kept} already present, ${skipped} outside the agent's floors or on a floor this install cannot use`);
}

main()
  .catch((e) => { console.error('setup-agent-grants failed:', e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); });

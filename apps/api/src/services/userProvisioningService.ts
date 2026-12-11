/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * userProvisioningService — the ONE place a new human's Lock A rows come from.
 *
 * WHY IT EXISTS. `humanDomainRole` is deny-by-default and correct: no UserDomainPermission row means NONE
 * on that domain. So SOMETHING MUST WRITE THE ROWS. If no user-creation site provisions domain
 * authority (`POST /users` accepts an optional `domainPermissions` array, and `authService.register`,
 * the actual onboarding path, defaults a client user to VIEWER), a new human starts with zero rows.
 * The product could then only onboard somebody by making them ADMIN, because `humanDomainRole`
 * returns EDITOR for ADMIN before it reads any row, and every other human resolves NONE on every
 * domain and cannot read a node. God or nothing, with nothing in between.
 *
 * WHY THIS AND NOT A GATE CHANGE. The obvious-looking alternative is to have `humanDomainRole` fall back
 * to the tenant role when no row exists — the same shape as the seat default. It was rejected: that makes
 * deny-by-default a lie, silently widens every existing dormant account in the estate the moment it
 * deploys, and leaves the data still saying nothing about who may do what. Provisioning writes REAL rows,
 * with a `grantedById` and an audit trail, that the admin surface can already display and an admin can
 * already change. The gate is untouched.
 *
 * THE DEFAULT SET — a stated assumption, not a discovered fact. A newly created human gets their tenant
 * role mirrored across the GRC floor (the 18 governed working domains) and nothing else:
 *   · A floor an installed extension contributes is not general GRC work — opt-in.
 *   · PERSONAL (PDOC) is the PRIVATE FLOOR. Never provisioned by default, at any role.
 *   · A grant-target-only domain an extension registers (DomainDefinition.isActive = false) — opt-in.
 * If a buyer wants a narrower or wider starting posture, this constant is the one place to change it.
 *
 * ADMIN provisions NOTHING, deliberately. `humanDomainRole` short-circuits on ADMIN before reading a
 * row, so rows written for an admin would be inert decoration that reads like a control, which is
 * worse than no control. An admin's authority is their tenant role; the absence of rows is honest.
 */
import { Role, DomainRole, Floor } from '@prisma/client';

/** The floor a new human is provisioned into. See the header for why it is only this one. */
export const DEFAULT_PROVISION_FLOOR: Floor = 'GRC';

/**
 * The per-domain role a given tenant role starts with, or null when nothing should be written.
 * ADMIN → null (bypassed by the gate; rows would be inert). EDITOR → EDITOR. VIEWER → VIEWER.
 */
export function defaultDomainRoleForTenantRole(role: Role): DomainRole | null {
  if (role === 'ADMIN') return null;
  if (role === 'EDITOR') return DomainRole.EDITOR;
  return DomainRole.VIEWER;
}

/** The minimal client surface this needs — so it composes inside an interactive transaction (`tx`). */
type ProvisioningClient = {
  domainDefinition: { findMany: (args: any) => Promise<Array<{ code: string }>> };
  userDomainPermission: { createMany: (args: any) => Promise<{ count: number }> };
};

export interface ProvisionInput {
  userId: string;
  groupId: string | null | undefined;
  role: Role;
  /** The admin doing the creating; null for self-signup (nobody granted it, the system did). */
  grantedById?: string | null;
}

/**
 * Write a new human's default Lock A rows. Idempotent (skipDuplicates), and a no-op for ADMIN, for a
 * staff user with no tenant, or when the catalogue read yields nothing. Returns the row count written
 * so callers can log it honestly rather than assert it.
 *
 * NEVER call this to "top up" an existing user: it is a CREATE-time default, and running it over an
 * account whose rows an admin has since narrowed would re-widen them. Backfilling existing accounts is
 * a separate, explicit decision.
 */
export async function provisionDefaultDomainPermissions(
  client: ProvisioningClient,
  { userId, groupId, role, grantedById = null }: ProvisionInput
): Promise<number> {
  if (!groupId) return 0; // vendor staff carry no tenant; there is nothing to scope a row to
  const domainRole = defaultDomainRoleForTenantRole(role);
  if (!domainRole) return 0; // ADMIN — see the header

  const domains = await client.domainDefinition.findMany({
    where: { floor: DEFAULT_PROVISION_FLOOR, isActive: true },
    select: { code: true },
  });
  if (!domains.length) return 0; // never treat an empty catalogue read as "provision everything"

  const res = await client.userDomainPermission.createMany({
    data: domains.map((d) => ({
      userId,
      domainCode: d.code,
      role: domainRole,
      groupId,
      grantedById,
    })),
    skipDuplicates: true,
  });
  return res.count;
}

export const UserProvisioningService = {
  DEFAULT_PROVISION_FLOOR,
  defaultDomainRoleForTenantRole,
  provisionDefaultDomainPermissions,
};
export default UserProvisioningService;

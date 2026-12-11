/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import prisma from '../lib/prisma';
import { registeredModules } from '../config/moduleRegistry';
import { Prisma } from '@prisma/client';
import type { ModuleRole, Role } from '@prisma/client';
import { createSystemAuditLog, type AuthorityAuditCtx } from './auditService';
import { entitlement, entitlementAllowsRead, entitlementAllowsWrite } from './licenceService';

// ============================================
// MODULE DEFINITIONS (read-only reference data)
// ============================================

export async function listModuleDefinitions() {
  return prisma.moduleDefinition.findMany({
    where: { isActive: true },
    orderBy: { sortOrder: 'asc' },
  });
}

export async function getModuleDefinition(code: string) {
  return prisma.moduleDefinition.findUnique({
    where: { code },
  });
}

// ============================================
// GROUP MODULE CONFIG (enable/disable per tenant)
// ============================================

/**
 * The tenant's module rows, as the app's nav reads them: `isEnabled` is the EFFECTIVE switch (on, its own expiresAt not
 * passed, and a licence that lets the module be read), so an unlicensed module (state none) leaves the nav, while a
 * lapsed one (readonly) stays in it, readable and exportable; `entitlement`
 * carries the licence state and renewDue for the banner. `switchedOn` keeps the raw tenant switch for the settings grid.
 */
export async function listGroupModules(groupId: string) {
  const rows = await prisma.groupModuleConfig.findMany({
    where: { groupId },
    include: { module: true },
    orderBy: { module: { sortOrder: 'asc' } },
  });
  const now = new Date();
  return Promise.all(rows.map(async (r) => {
    const e = await entitlement(r.module.code);
    const live = r.isEnabled && (r.expiresAt === null || r.expiresAt > now);
    return { ...r, switchedOn: r.isEnabled, isEnabled: live && e.state !== 'none', entitlement: e };
  }));
}

export async function getGroupModule(groupId: string, moduleCode: string) {
  return prisma.groupModuleConfig.findFirst({
    where: {
      groupId,
      module: { code: moduleCode },
    },
    include: { module: true },
  });
}

/** A tenant's switch row counts while it is on and its own expiresAt (a trial end) has not passed. */
export const liveModuleSwitch = () => ({ isEnabled: true, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] });

/**
 * Is `moduleCode` on for the tenant: its switch is live AND its licence lets it be READ (active, grace or readonly;
 * services/licenceService). True in readonly, so the module stays loaded, in the nav and readable and exportable.
 * Writes need isModuleWritable (requireModule applies the split per route).
 */
export async function isModuleEnabled(groupId: string, moduleCode: string): Promise<boolean> {
  if (!(await entitlementAllowsRead(moduleCode))) return false;
  const config = await prisma.groupModuleConfig.findFirst({
    where: { groupId, module: { code: moduleCode }, ...liveModuleSwitch() },
    select: { id: true },
  });
  return !!config;
}

/** Is `moduleCode` on for the tenant AND licensed to write and run background work (active or grace)? */
export async function isModuleWritable(groupId: string, moduleCode: string): Promise<boolean> {
  return (await entitlementAllowsWrite(moduleCode)) && isModuleEnabled(groupId, moduleCode);
}

/** The tenants that have `moduleCode` switched on, for its background jobs (its crons): empty unless the licence
 *  is active or in grace, so a module in readonly runs no background work. */
export async function enabledGroupIds(moduleCode: string): Promise<Set<string>> {
  if (!(await entitlementAllowsWrite(moduleCode))) return new Set();
  const rows = await prisma.groupModuleConfig.findMany({
    where: { module: { code: moduleCode }, ...liveModuleSwitch() },
    select: { groupId: true },
  });
  return new Set(rows.map((r) => r.groupId));
}

export async function enableModule(groupId: string, moduleCode: string, settings?: Prisma.InputJsonValue) {
  const moduleDef = await prisma.moduleDefinition.findUnique({ where: { code: moduleCode } });
  if (!moduleDef) throw new Error(`Module ${moduleCode} not found`);
  if (!moduleDef.isActive) throw new Error(`Module ${moduleCode} is not available`);

  // Check required domains are enabled
  if (moduleDef.requiredDomains.length > 0) {
    const enabledDomains = await prisma.groupDomainConfig.findMany({
      where: {
        groupId,
        isEnabled: true,
        domain: { code: { in: moduleDef.requiredDomains } },
      },
      select: { domain: { select: { code: true } } },
    });
    const enabledCodes = new Set(enabledDomains.map((d) => d.domain.code));
    const missing = moduleDef.requiredDomains.filter((c) => !enabledCodes.has(c));
    if (missing.length > 0) {
      throw new Error(`Required domains not enabled: ${missing.join(', ')}`);
    }
  }

  // Check required modules are enabled
  if (moduleDef.requiredModules.length > 0) {
    const enabledModules = await prisma.groupModuleConfig.findMany({
      where: {
        groupId,
        isEnabled: true,
        module: { code: { in: moduleDef.requiredModules } },
      },
      select: { module: { select: { code: true } } },
    });
    const enabledCodes = new Set(enabledModules.map((m) => m.module.code));
    const missing = moduleDef.requiredModules.filter((c) => !enabledCodes.has(c));
    if (missing.length > 0) {
      throw new Error(`Required modules not enabled: ${missing.join(', ')}`);
    }
  }

  return prisma.groupModuleConfig.upsert({
    where: { groupId_moduleId: { groupId, moduleId: moduleDef.id } },
    create: {
      groupId,
      moduleId: moduleDef.id,
      isEnabled: true,
      settings: settings ?? undefined,
    },
    update: {
      isEnabled: true,
      enabledAt: new Date(),
      settings: settings !== undefined ? settings : undefined,
    },
    include: { module: true },
  });
}

export async function disableModule(groupId: string, moduleCode: string) {
  const moduleDef = await prisma.moduleDefinition.findUnique({ where: { code: moduleCode } });
  if (!moduleDef) throw new Error(`Module ${moduleCode} not found`);

  // Check reverse dependencies — other enabled modules that require this one
  const dependents = await prisma.groupModuleConfig.findMany({
    where: {
      groupId,
      isEnabled: true,
      module: { requiredModules: { has: moduleCode } },
    },
    include: { module: { select: { code: true, name: true } } },
  });
  if (dependents.length > 0) {
    const names = dependents.map((d) => d.module.name).join(', ');
    throw new Error(`Cannot disable: required by ${names}`);
  }

  // Soft disable — data preserved
  return prisma.groupModuleConfig.updateMany({
    where: { groupId, moduleId: moduleDef.id },
    data: { isEnabled: false },
  });
}

export async function updateModuleSettings(groupId: string, moduleCode: string, settings: Prisma.InputJsonValue) {
  const config = await getGroupModule(groupId, moduleCode);
  if (!config) throw new Error(`Module ${moduleCode} not configured for this group`);

  return prisma.groupModuleConfig.update({
    where: { id: config.id },
    data: { settings },
    include: { module: true },
  });
}

// ============================================
// MODULE PERMISSIONS
// ============================================

export async function checkModulePermission(
  userId: string,
  groupId: string,
  userRole: Role,
  moduleCode: string,
  action: 'read' | 'write' | 'admin',
): Promise<boolean> {
  // System ADMIN has full access
  if (userRole === 'ADMIN') return true;

  const permission = await prisma.userModulePermission.findUnique({
    where: { userId_moduleCode: { userId, moduleCode } },
  });

  if (permission) {
    const role = String(permission.role);
    if (role === 'NONE') return false;
    if (action === 'admin') return role === 'ADMIN';
    if (action === 'write') return role === 'ADMIN' || role === 'EDITOR';
    return role !== 'NONE'; // read
  }

  // Fallback: EDITOR system role → EDITOR module access, VIEWER → VIEWER
  if (action === 'admin') return false;
  if (action === 'write') return userRole === 'EDITOR';
  return true; // read for any authenticated user
}

/**
 * Per-user module verdict based ONLY on an explicit UserModulePermission row.
 * Returns `null` when the user has no explicit row, so the caller defers to existing
 * role checks — wiring this can therefore tighten access for users who were given an
 * explicit override (VIEWER/NONE/EDITOR/ADMIN) WITHOUT changing anything for everyone
 * else. This is the surgical enforcement of a permission that would otherwise be
 * stored but ignored. The full role-fallback model lives in
 * `checkModulePermission` above and can be wired later behind a product decision.
 */
export async function checkExplicitModulePermission(
  userId: string,
  moduleCode: string,
  action: 'read' | 'write' | 'admin',
): Promise<boolean | null> {
  const permission = await prisma.userModulePermission.findUnique({
    where: { userId_moduleCode: { userId, moduleCode } },
  });
  if (!permission) return null; // no explicit override → caller keeps current behavior
  const role = String(permission.role);
  if (role === 'NONE') return false;
  if (action === 'admin') return role === 'ADMIN';
  if (action === 'write') return role === 'ADMIN' || role === 'EDITOR';
  return true; // read with any non-NONE explicit role
}

export async function listUserModulePermissions(userId: string, groupId: string) {
  return prisma.userModulePermission.findMany({
    where: { userId, groupId },
  });
}

export async function setUserModulePermission(
  userId: string,
  moduleCode: string,
  groupId: string,
  role: ModuleRole,
  grantedById?: string,
  audit?: AuthorityAuditCtx,
) {
  // The target must be a member of the caller's tenant (otherwise this is a cross-tenant write).
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { groupId: true } });
  if (!target || target.groupId !== groupId) throw new Error('user not found in this tenant');
  return prisma.$transaction(async (tx) => {
    const before = await tx.userModulePermission.findUnique({ where: { userId_moduleCode: { userId, moduleCode } }, select: { role: true } });
    const row = await tx.userModulePermission.upsert({
      where: { userId_moduleCode: { userId, moduleCode } },
      create: { userId, moduleCode, groupId, role, grantedById },
      update: { role, grantedById },
    });
    // A grant change lands on the chained audit trail.
    await createSystemAuditLog('MODULE_PERMISSION_SET', { userId: grantedById ?? userId, groupId, ...audit }, 'UserModulePermission', row.id,
      { targetUserId: userId, moduleCode, from: before?.role ?? null, to: role }, tx);
    return row;
  });
}

// ============================================
// AUTO-ENABLE FOR EXISTING TENANTS
// ============================================

export async function autoEnableModulesForGroup(groupId: string) {
  const modules = await prisma.moduleDefinition.findMany({ where: { isActive: true } });
  const results: string[] = [];

  for (const mod of modules) {
    // Check if already configured
    const existing = await prisma.groupModuleConfig.findFirst({
      where: { groupId, moduleId: mod.id },
    });
    if (existing) continue;

    // Detect usage to decide whether to auto-enable
    let shouldEnable = false;

    const inUse = registeredModules().find((m) => m.code === mod.code)?.inUse;
    if (inUse) shouldEnable = await inUse(groupId);

    if (shouldEnable) {
      await prisma.groupModuleConfig.create({
        data: {
          groupId,
          moduleId: mod.id,
          isEnabled: true,
        },
      });
      results.push(mod.code);
    }
  }

  return results;
}

/**
 * Initialize all core modules for a newly created group.
 * Creates GroupModuleConfig entries (enabled) for every active core module.
 * Non-core/beta modules are created as disabled so they appear in the settings grid.
 */
export async function initializeModulesForGroup(groupId: string) {
  const modules = await prisma.moduleDefinition.findMany({ where: { isActive: true } });
  const results: string[] = [];

  for (const mod of modules) {
    const existing = await prisma.groupModuleConfig.findFirst({
      where: { groupId, moduleId: mod.id },
    });
    if (existing) continue;

    const shouldEnable = mod.isCore && !mod.isBeta;

    await prisma.groupModuleConfig.create({
      data: {
        groupId,
        moduleId: mod.id,
        isEnabled: shouldEnable,
      },
    });

    if (shouldEnable) results.push(mod.code);
  }

  return results;
}

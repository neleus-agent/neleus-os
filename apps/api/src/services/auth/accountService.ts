/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { prisma } from '../../lib/prisma';
import { hashPassword, comparePassword, validatePasswordStrength } from '../../utils/password';
import { type Role } from '../../config/constants';
import { logoutAll } from './tokenService';
import type { AuthUser, AccountDeletionResult, GDPRExportData } from './types';
import { staffAccess } from '../../config/capabilities';
import { createSystemAuditLog, type AuthorityAuditCtx } from '../auditService';

/**
 * Get user by ID
 */
export async function getUserById(userId: string): Promise<AuthUser | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      group: {
        select: { name: true },
      },
    },
  });

  if (!user) {
    return null;
  }

  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role as Role,
    isPlatformStaff: staffAccess(user.isPlatformStaff),
    groupId: user.groupId,
    groupName: user.group?.name,
    departmentNodeId: user.departmentNodeId,
  };
}

/**
 * Change password
 */
export async function changePassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
  auditCtx: AuthorityAuditCtx = {}
): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    throw new Error('User not found');
  }

  // Verify current password
  const isValid = await comparePassword(currentPassword, user.passwordHash);
  if (!isValid) {
    throw new Error('Current password is incorrect');
  }

  // Validate new password strength
  const passwordValidation = validatePasswordStrength(newPassword);
  if (!passwordValidation.valid) {
    throw new Error(passwordValidation.errors.join(', '));
  }

  // The password, the passkeys, the refresh tokens and the audit row change together or not at all. A new password
  // retires every passkey too, so a key planted by whoever knew the old one cannot outlive the rotation.
  const passwordHash = await hashPassword(newPassword);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash } });
    await tx.webAuthnCredential.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.refreshToken.deleteMany({ where: { userId } });
    await createSystemAuditLog('PASSWORD_CHANGED', { ...auditCtx, userId, groupId: user.groupId ?? undefined }, 'User', userId,
      { sessionsRevoked: true, passkeysRetired: true }, tx);
  });
}

/**
 * Request account deletion: the account is deactivated at once. Nothing deletes it, so the member is promised no
 * deletion and no date; an administrator can reactivate the account. User must confirm with their password
 */
export async function requestAccountDeletion(
  userId: string,
  password: string
): Promise<AccountDeletionResult> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
  });

  if (!user) {
    throw new Error('User not found');
  }

  // Verify password
  const isValid = await comparePassword(password, user.passwordHash);
  if (!isValid) {
    throw new Error('Invalid password');
  }

  // Deactivate the account; no deletion date is recorded because nothing deletes accounts
  await prisma.user.update({
    where: { id: userId },
    data: {
      isActive: false,
    },
  });

  // Invalidate all refresh tokens
  await logoutAll(userId);

  return {
    message: 'Account deactivated. An administrator can reactivate it.',
  };
}

export async function exportUserData(userId: string): Promise<GDPRExportData> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      group: true,
    },
  });

  if (!user) {
    throw new Error('User not found');
  }

  // A summary of the records this user created, last modified or heads
  const nodes = await prisma.node.findMany({
    where: {
      OR: [
        { createdById: userId },
        { modifiedById: userId },
        { headId: userId },
      ],
    },
    select: {
      id: true,
      name: true,
      omnitrexId: true,
      domainCode: true,
      createdAt: true,
    },
    take: 1000, // the export stops here: a summary, not every record
  });

  // The most recent audit entries this user made (up to 1000)
  const auditLogs = await prisma.nodeAuditLog.findMany({
    where: { userId },
    select: {
      id: true,
      action: true,
      nodeId: true,
      createdAt: true,
    },
    take: 1000,
    orderBy: { createdAt: 'desc' },
  });

  return {
    user: {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      createdAt: user.createdAt,
      lastLoginAt: user.lastLoginAt,
    },
    group: user.group ? {
      id: user.group.id,
      name: user.group.name,
      code: user.group.code,
    } : null,
    nodes,
    auditLogs,
    exportedAt: new Date(),
  };
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

import { Request, Response } from 'express';
import { Role, DomainRole, EmploymentType, NodeSensitivityTier } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { hashPassword } from '../../utils/password';
import { normaliseEmail, userWhereForEmail } from '../../utils/email';
import { dispatchEvent } from '../../services/domainEvents';
import { createSystemAuditLog, extractAuditContext } from '../../services/auditService';
import { prisma, getAuthInfo, refuseForeignRefs } from './shared';
import { provisionDefaultDomainPermissions } from '../../services/userProvisioningService';
import { refuseOwnerAct, ownerConstraintRefusal, touchesStanding } from '../../services/authorityService';

// Field-RBAC clearance: the tier a user may see, gating MEDIUM/HIGH sensitivity
// fields via services/fieldVisibility.ts. Admin-settable (these routes are requireAdmin-gated).
const CLEARANCE_TIERS = Object.values(NodeSensitivityTier) as string[];
function isValidClearanceTier(v: unknown): v is NodeSensitivityTier {
  return typeof v === 'string' && CLEARANCE_TIERS.includes(v);
}

export async function createUser(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { creatingRole: req.body?.role })) return; // owner protection
    const { groupId, userId: createdById } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const {
      email: typedEmail,
      firstName,
      lastName,
      role = 'VIEWER',
      employeeId,
      jobTitle,
      phone,
      managerId,
      departmentNodeId,
      domainPermissions,
      maxClearanceTier,
    } = req.body;

    const email = normaliseEmail(typedEmail); // the one stored form, so the account signs in as typed in any case
    if (!email || !firstName || !lastName) {
      return res.status(400).json({ error: 'Email, firstName, and lastName are required' });
    }
    if (await refuseForeignRefs(res, groupId, { userIds: [managerId] })) return;
    if (maxClearanceTier !== undefined && !isValidClearanceTier(maxClearanceTier)) {
      return res.status(400).json({ error: `maxClearanceTier must be one of: ${CLEARANCE_TIERS.join(', ')}` });
    }

    // Check if email already exists
    const existing = await prisma.user.findUnique({ where: await userWhereForEmail(prisma.user, email) });
    if (existing) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    // Generate temporary password.
    // Math.random() is NOT a CSPRNG — V8 seeds xorshift128+ from a small state, and observing a few
    // outputs recovers it, so a `Math.random().toString(36).slice(-8)` would make every temp
    // password this admin route mints predictable from any other one. Hence randomBytes; the
    // trailing 'A1!' only guarantees the upper/digit/symbol classes validatePasswordStrength wants
    // (base64url already covers lower/upper/digit), it is not where the entropy lives — the 18 random
    // bytes are, at 144 bits.
    const tempPassword = randomBytes(18).toString('base64url') + 'A1!';
    // Via the shared helper, not bcrypt directly: every
    // caller uses CONFIG.PASSWORD_HASH_ROUNDS, and a future hash migration has to have ONE seam.
    const passwordHash = await hashPassword(tempPassword);

    // Create user
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        firstName,
        lastName,
        role: role as Role,
        groupId,
        employeeId,
        jobTitle,
        phone,
        managerId,
        departmentNodeId: departmentNodeId || null,
        ...(maxClearanceTier !== undefined && { maxClearanceTier: maxClearanceTier as NodeSensitivityTier }),
        isActive: true,
        emailVerified: false,
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        maxClearanceTier: true,
      },
    });

    // Lock A rows. An explicit list from the caller wins; otherwise the tenant role's default set is
    // provisioned (callers rarely supply the list, and without the default a
    // user created here would start with NONE on every domain and could not read a node).
    if (domainPermissions && Array.isArray(domainPermissions)) {
      for (const perm of domainPermissions) {
        await prisma.userDomainPermission.create({
          data: {
            userId: user.id,
            domainCode: perm.domainCode,
            role: perm.role as DomainRole,
            groupId,
            grantedById: createdById,
          },
        });
      }
    } else {
      await provisionDefaultDomainPermissions(prisma, {
        userId: user.id, groupId, role: user.role, grantedById: createdById,
      });
    }

    // Announce the domain event
    dispatchEvent(groupId, 'user.created', {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
    });

    // Audit: system log for user creation
    const ctx = extractAuditContext(req);
    await createSystemAuditLog('CREATE_USER', { userId: ctx.userId, groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId, agentId: ctx.agentId }, 'User', user.id, { email, role });

    res.status(201).json({
      user,
      tempPassword,
      message: 'User created. Pass the temporary password to the user yourself: it is shown only once and nothing sends it.',
    });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error creating user:', error);
    res.status(500).json({ error: error.message || 'Failed to create user' });
  }
}

export async function updateUser(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { targetIds: touchesStanding(req.body) ? [req.params.id] : [], newRole: req.body?.role })) return; // owner protection
    const { groupId } = getAuthInfo(req);
    const { id } = req.params;

    // Verify user belongs to this group
    const existingUser = await prisma.user.findFirst({
      where: { id, groupId, isPlatformStaff: false },
    });

    if (!existingUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (req.body.maxClearanceTier !== undefined && !isValidClearanceTier(req.body.maxClearanceTier)) {
      return res.status(400).json({ error: `maxClearanceTier must be one of: ${CLEARANCE_TIERS.join(', ')}` });
    }

    const {
      firstName,
      lastName,
      role,
      isActive,
      employeeId,
      jobTitle,
      phone,
      managerId,
      maxClearanceTier,
      // Employment details
      startDate,
      employmentType,
      workLocation,
      departmentNodeId,
      employmentStatus,
      terminationReason,
      leaveStartDate,
      leaveEndDate,
      leaveType,
      // Emergency contact
      emergencyContactName,
      emergencyContactPhone,
      emergencyContactRelation,
    } = req.body;
    if (await refuseForeignRefs(res, groupId!, { userIds: [managerId] })) return;

    const user = await prisma.user.update({
      where: { id },
      data: {
        ...(firstName !== undefined && { firstName }),
        ...(lastName !== undefined && { lastName }),
        ...(role !== undefined && { role: role as Role }),
        ...(maxClearanceTier !== undefined && { maxClearanceTier: maxClearanceTier as NodeSensitivityTier }),
        ...(isActive !== undefined && { isActive }),
        ...(isActive === true && { deletionScheduledAt: null }), // reactivation cancels a requested account deletion
        ...(employeeId !== undefined && { employeeId }),
        ...(jobTitle !== undefined && { jobTitle }),
        ...(phone !== undefined && { phone }),
        ...(managerId !== undefined && { managerId }),
        // Employment details
        ...(startDate !== undefined && { startDate: startDate ? new Date(startDate) : null }),
        ...(employmentType !== undefined && { employmentType: employmentType as EmploymentType || null }),
        ...(workLocation !== undefined && { workLocation }),
        ...(departmentNodeId !== undefined && { departmentNodeId }),
        ...(employmentStatus !== undefined && { statusValue: employmentStatus as string }),
        ...(terminationReason !== undefined && { terminationReason }),
        ...(leaveStartDate !== undefined && { leaveStartDate: leaveStartDate ? new Date(leaveStartDate) : null }),
        ...(leaveEndDate !== undefined && { leaveEndDate: leaveEndDate ? new Date(leaveEndDate) : null }),
        ...(leaveType !== undefined && { leaveType }),
        // Emergency contact
        ...(emergencyContactName !== undefined && { emergencyContactName }),
        ...(emergencyContactPhone !== undefined && { emergencyContactPhone }),
        ...(emergencyContactRelation !== undefined && { emergencyContactRelation }),
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        maxClearanceTier: true,
        isActive: true,
        employeeId: true,
        jobTitle: true,
        phone: true,
        startDate: true,
        employmentType: true,
        workLocation: true,
        departmentNodeId: true,
        statusValue: true,
        terminatedAt: true,
        terminationReason: true,
        leaveStartDate: true,
        leaveEndDate: true,
        leaveType: true,
        emergencyContactName: true,
        emergencyContactPhone: true,
        emergencyContactRelation: true,
      },
    });

    // Announce the domain event
    if (groupId) {
      dispatchEvent(groupId, 'user.updated', {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        isActive: user.isActive,
      });
    }

    // Audit: system log for user update
    const ctx = extractAuditContext(req);
    // A standing change without a role change gets its own action, so the provenance detector sees it.
    const action = role !== undefined && role !== existingUser.role ? 'UPDATE_USER_ROLE'
      : touchesStanding(req.body) ? 'UPDATE_USER_STANDING' : 'UPDATE_USER';
    await createSystemAuditLog(action, { userId: ctx.userId, groupId: groupId!, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId, agentId: ctx.agentId }, 'User', id, { changes: Object.keys(req.body), ...(action === 'UPDATE_USER_ROLE' ? { from: existingUser.role, to: role } : {}) });

    res.json({ user });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error updating user:', error);
    res.status(500).json({ error: error.message || 'Failed to update user' });
  }
}

export async function deactivateUser(req: Request, res: Response) {
  try {
    if (await refuseOwnerAct(res, (req as any).user?.userId ?? null, { targetIds: [req.params.id] })) return; // owner protection
    const { groupId, userId: currentUserId } = getAuthInfo(req);
    const { id } = req.params;

    // Can't deactivate yourself
    if (id === currentUserId) {
      return res.status(400).json({ error: 'Cannot deactivate your own account' });
    }

    // Verify user belongs to this group
    const existingUser = await prisma.user.findFirst({
      where: { id, groupId, isPlatformStaff: false },
    });

    if (!existingUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    await prisma.user.update({
      where: { id },
      data: { isActive: false },
    });

    // Announce the domain event
    if (groupId) {
      dispatchEvent(groupId, 'user.deactivated', {
        id: existingUser.id,
        email: existingUser.email,
        firstName: existingUser.firstName,
        lastName: existingUser.lastName,
      });
    }

    // Audit: system log for deactivation
    const ctx = extractAuditContext(req);
    await createSystemAuditLog('DEACTIVATE_USER', { userId: ctx.userId, groupId: groupId!, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId, agentId: ctx.agentId }, 'User', id, { email: existingUser.email });

    res.json({ success: true });
  } catch (error: any) {
    if (ownerConstraintRefusal(error, res)) return;
    console.error('Error deactivating user:', error);
    res.status(500).json({ error: error.message || 'Failed to deactivate user' });
  }
}

export async function reactivateUser(req: Request, res: Response) {
  try {
    const { groupId } = getAuthInfo(req);
    const { id } = req.params;

    const user = await prisma.user.updateMany({
      where: { id, groupId, isPlatformStaff: false },
      data: { isActive: true, deletionScheduledAt: null }, // reactivation cancels a requested account deletion
    });

    if (user.count === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Audit: system log for reactivation
    const ctx = extractAuditContext(req);
    await createSystemAuditLog('REACTIVATE_USER', { userId: ctx.userId, groupId: groupId!, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId, agentId: ctx.agentId }, 'User', id);

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error reactivating user:', error);
    res.status(500).json({ error: error.message || 'Failed to reactivate user' });
  }
}

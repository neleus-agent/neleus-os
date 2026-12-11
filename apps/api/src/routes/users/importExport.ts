/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

import { Request, Response } from 'express';
import { Role, EmploymentType } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { prisma, getAuthInfo } from './shared';
import { normaliseEmail } from '../../utils/email';
import { provisionDefaultDomainPermissions } from '../../services/userProvisioningService';
import { createSystemAuditLog, authorityAuditCtx } from '../../services/auditService';
import { refuseOwnerAct } from '../../services/authorityService';

export async function importUsers(req: Request, res: Response) {
  try {
    const { groupId, userId: importedById } = getAuthInfo(req);
    if (!groupId) {
      return res.status(400).json({ error: 'Group ID required' });
    }

    const { mode, data } = req.body as {
      mode: 'CREATE' | 'UPDATE' | 'UPSERT';
      data: Array<{
        email?: string;
        firstName?: string;
        lastName?: string;
        role?: string;
        jobTitle?: string;
        employeeId?: string;
        phone?: string;
        employmentType?: string;
        employmentStatus?: string;
        workLocation?: string;
        departmentName?: string;
        managerEmail?: string;
      }>;
    };

    if (!mode || !['CREATE', 'UPDATE', 'UPSERT'].includes(mode)) {
      return res.status(400).json({ error: 'Invalid mode. Must be CREATE, UPDATE, or UPSERT' });
    }
    if (!Array.isArray(data) || data.length === 0) {
      return res.status(400).json({ error: 'Data array is required and must not be empty' });
    }
    if (data.length > 1000) {
      return res.status(400).json({ error: 'Maximum 1000 rows per import' });
    }

    // Pre-resolve department names → node IDs
    const deptNames = [...new Set(data.map(r => r.departmentName).filter(Boolean))] as string[];
    const deptNodes = deptNames.length > 0
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (resolves explicit dept names supplied in the import payload, not a roster)
      ? await prisma.node.findMany({
          where: { groupId, name: { in: deptNames, mode: 'insensitive' } },
          select: { id: true, name: true },
        })
      : [];
    const deptMap = new Map(deptNodes.map(d => [d.name.toLowerCase(), d.id]));

    // Pre-resolve manager emails → user IDs
    const mgrEmails = [...new Set(data.map(r => r.managerEmail).filter(Boolean))] as string[];
    const managers = mgrEmails.length > 0
      // eslint-disable-next-line no-restricted-syntax -- not Personal-enumerable (resolves explicit manager emails supplied in the import payload, not a roster)
      ? await prisma.user.findMany({
          where: { groupId, email: { in: mgrEmails, mode: 'insensitive' } },
          select: { id: true, email: true },
        })
      : [];
    const mgrMap = new Map(managers.map(m => [m.email.toLowerCase(), m.id]));

    const created: Array<{ email: string; name: string }> = [];
    const updated: Array<{ email: string; name: string }> = [];
    const errors: Array<{ row: number; field: string; message: string }> = [];

    const validRoles = ['ADMIN', 'EDITOR', 'VIEWER'];
    const validStatuses = ['ACTIVE', 'PROBATION', 'ON_LEAVE', 'NOTICE_PERIOD', 'SUSPENDED', 'TERMINATED'];
    const validTypes = ['FULL_TIME', 'PART_TIME', 'CONTRACTOR', 'INTERN', 'CONSULTANT'];

    // Owner protection: an import may neither touch the owner (unless the owner runs it) nor make an
    // ADMIN (unless the owner runs it). Checked for the whole file before any row is written.
    const emails = (Array.isArray(data) ? data : []).map((r) => r.email?.toLowerCase()).filter((e): e is string => !!e);
    // Ids only, of users the file itself names, in the caller's tenant; nothing is returned to the
    // caller, so this cannot enumerate the Personal cell.
    // eslint-disable-next-line no-restricted-syntax
    const existing = emails.length ? await prisma.user.findMany({ where: { groupId, email: { in: emails } }, select: { id: true, email: true, role: true } }) : [];
    const makesAdmin = (Array.isArray(data) ? data : []).some((r) => r.role?.toUpperCase() === 'ADMIN');
    // An UPDATE row that takes an existing ADMIN's role away unmakes an ADMIN: owner only.
    const rowRole = new Map((Array.isArray(data) ? data : []).filter((r) => r.email && r.role).map((r) => [r.email!.toLowerCase(), r.role!.toUpperCase()]));
    const unmade = existing.filter((u) => u.role === 'ADMIN' && rowRole.has(u.email.toLowerCase()) && rowRole.get(u.email.toLowerCase()) !== 'ADMIN');
    if (await refuseOwnerAct(res, importedById, { creatingRole: makesAdmin ? 'ADMIN' : null, targetIds: existing.map((u) => u.id) })) return;
    if (unmade.length && await refuseOwnerAct(res, importedById, { targetIds: unmade.map((u) => u.id), newRole: 'EDITOR' })) return;

    for (let i = 0; i < data.length; i++) {
      const row = data[i];
      const rowNum = i + 1;

      try {
        // Validate email
        if (!row.email) {
          errors.push({ row: rowNum, field: 'email', message: 'Email is required' });
          continue;
        }

        // Validate role if provided
        if (row.role && !validRoles.includes(row.role.toUpperCase())) {
          errors.push({ row: rowNum, field: 'role', message: `Invalid role: ${row.role}` });
          continue;
        }

        // Validate status if provided
        if (row.employmentStatus && !validStatuses.includes(row.employmentStatus.toUpperCase())) {
          errors.push({ row: rowNum, field: 'employmentStatus', message: `Invalid status: ${row.employmentStatus}` });
          continue;
        }

        // Validate employment type if provided
        if (row.employmentType && !validTypes.includes(row.employmentType.toUpperCase())) {
          errors.push({ row: rowNum, field: 'employmentType', message: `Invalid type: ${row.employmentType}` });
          continue;
        }

        // Resolve department
        const departmentNodeId = row.departmentName
          ? deptMap.get(row.departmentName.toLowerCase()) || null
          : undefined;
        if (row.departmentName && !departmentNodeId) {
          errors.push({ row: rowNum, field: 'departmentName', message: `Department not found: ${row.departmentName}` });
          continue;
        }

        // Resolve manager
        const managerId = row.managerEmail
          ? mgrMap.get(row.managerEmail.toLowerCase()) || null
          : undefined;
        if (row.managerEmail && !managerId) {
          errors.push({ row: rowNum, field: 'managerEmail', message: `Manager not found: ${row.managerEmail}` });
          continue;
        }

        // Check if user exists
        const existing = await prisma.user.findFirst({
          where: { email: { equals: normaliseEmail(row.email), mode: 'insensitive' }, groupId },
        });

        if (mode === 'CREATE') {
          if (existing) {
            errors.push({ row: rowNum, field: 'email', message: `User already exists: ${row.email}` });
            continue;
          }

          if (!row.firstName || !row.lastName) {
            errors.push({ row: rowNum, field: 'name', message: 'First name and last name are required for new users' });
            continue;
          }

          // Generate temporary password
          const tempPassword = randomBytes(18).toString('base64url') + 'A1!';
          const passwordHash = await bcrypt.hash(tempPassword, 12);

          const createdUser = await prisma.user.create({
            data: {
              email: normaliseEmail(row.email),
              firstName: row.firstName,
              lastName: row.lastName,
              passwordHash,
              role: (row.role?.toUpperCase() as Role) || 'VIEWER',
              jobTitle: row.jobTitle || null,
              employeeId: row.employeeId || null,
              phone: row.phone || null,
              employmentType: row.employmentType ? (row.employmentType.toUpperCase() as EmploymentType) : null,
              statusValue: (row.employmentStatus?.toUpperCase() as string) || 'ACTIVE',
              workLocation: row.workLocation || null,
              departmentNodeId: departmentNodeId || null,
              managerId: managerId || null,
              groupId,
              isActive: true,
              // The random password is never returned or mailed: the account cannot sign in until one is set for it
            },
          });
          // without this a bulk-imported human would land with NONE on every domain.
          await provisionDefaultDomainPermissions(prisma, {
            userId: createdUser.id, groupId, role: createdUser.role, grantedById: importedById,
          });

          created.push({ email: row.email, name: `${row.firstName} ${row.lastName}` });
        } else if (mode === 'UPDATE') {
          if (!existing) {
            errors.push({ row: rowNum, field: 'email', message: `User not found: ${row.email}` });
            continue;
          }

          const updateData: any = {};
          if (row.firstName) updateData.firstName = row.firstName;
          if (row.lastName) updateData.lastName = row.lastName;
          if (row.role) updateData.role = row.role.toUpperCase() as Role;
          if (row.jobTitle !== undefined) updateData.jobTitle = row.jobTitle || null;
          if (row.employeeId !== undefined) updateData.employeeId = row.employeeId || null;
          if (row.phone !== undefined) updateData.phone = row.phone || null;
          if (row.employmentType) updateData.employmentType = row.employmentType.toUpperCase() as EmploymentType;
          if (row.employmentStatus) {
            updateData.statusValue = row.employmentStatus.toUpperCase() as string;
          }
          if (row.workLocation !== undefined) updateData.workLocation = row.workLocation || null;
          if (departmentNodeId !== undefined) updateData.departmentNodeId = departmentNodeId;
          if (managerId !== undefined) updateData.managerId = managerId;

          await prisma.user.update({
            where: { id: existing.id },
            data: updateData,
          });

          updated.push({ email: row.email, name: `${existing.firstName} ${existing.lastName}` });
        } else {
          // UPSERT
          if (existing) {
            const updateData: any = {};
            if (row.firstName) updateData.firstName = row.firstName;
            if (row.lastName) updateData.lastName = row.lastName;
            if (row.role) updateData.role = row.role.toUpperCase() as Role;
            if (row.jobTitle !== undefined) updateData.jobTitle = row.jobTitle || null;
            if (row.employeeId !== undefined) updateData.employeeId = row.employeeId || null;
            if (row.phone !== undefined) updateData.phone = row.phone || null;
            if (row.employmentType) updateData.employmentType = row.employmentType.toUpperCase() as EmploymentType;
            if (row.employmentStatus) {
            updateData.statusValue = row.employmentStatus.toUpperCase() as string;
          }
            if (row.workLocation !== undefined) updateData.workLocation = row.workLocation || null;
            if (departmentNodeId !== undefined) updateData.departmentNodeId = departmentNodeId;
            if (managerId !== undefined) updateData.managerId = managerId;

            await prisma.user.update({
              where: { id: existing.id },
              data: updateData,
            });

            updated.push({ email: row.email, name: `${existing.firstName} ${existing.lastName}` });
          } else {
            if (!row.firstName || !row.lastName) {
              errors.push({ row: rowNum, field: 'name', message: 'First name and last name are required for new users' });
              continue;
            }

            const tempPassword = randomBytes(18).toString('base64url') + 'A1!';
            const passwordHash = await bcrypt.hash(tempPassword, 12);

            const createdUser = await prisma.user.create({
              data: {
                email: normaliseEmail(row.email),
                firstName: row.firstName,
                lastName: row.lastName,
                passwordHash,
                role: (row.role?.toUpperCase() as Role) || 'VIEWER',
                jobTitle: row.jobTitle || null,
                employeeId: row.employeeId || null,
                phone: row.phone || null,
                employmentType: row.employmentType ? (row.employmentType.toUpperCase() as EmploymentType) : null,
                statusValue: (row.employmentStatus?.toUpperCase() as string) || 'ACTIVE',
                workLocation: row.workLocation || null,
                departmentNodeId: departmentNodeId || null,
                managerId: managerId || null,
                groupId,
                isActive: true,
                // The random password is never returned or mailed: the account cannot sign in until one is set for it
              },
            });
            // same default provisioning as the single-create and CSV paths.
            await provisionDefaultDomainPermissions(prisma, {
              userId: createdUser.id, groupId, role: createdUser.role, grantedById: importedById,
            });

            created.push({ email: row.email, name: `${row.firstName} ${row.lastName}` });
          }
        }
      } catch (rowError: any) {
        errors.push({ row: rowNum, field: '', message: rowError.message || 'Unknown error' });
      }
    }

    // An import that sets roles is a role change; one chained row records who got which role.
    const done = new Set([...created, ...updated].map((c) => c.email));
    const roles = data.filter((r) => r.role && r.email && done.has(r.email)).map((r) => ({ email: r.email, role: r.role!.toUpperCase() }));
    if (created.length || roles.length) {
      await createSystemAuditLog('IMPORT_USERS', { userId: importedById!, groupId, ...authorityAuditCtx(req) }, 'User', undefined,
        { mode, created: created.map((c) => c.email), updated: updated.map((u) => u.email), roles });
    }

    res.json({
      success: created.length + updated.length,
      failed: errors.length,
      errors,
      created,
      updated,
      ...(created.length > 0 && {
        note: 'Created accounts cannot sign in until a password is set for them: run `npm run set-password`, or send a reset e-mail where a mail server is configured.',
      }),
    });
  } catch (error: any) {
    console.error('Error importing users:', error);
    res.status(500).json({ error: error.message || 'Failed to import users' });
  }
}

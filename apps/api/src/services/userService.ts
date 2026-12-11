/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { prisma } from '../lib/prisma';
import { provisionDefaultDomainPermissions } from './userProvisioningService';
import { hashPassword } from '../utils/password';
import { normaliseEmail, userWhereForEmail } from '../utils/email';
import { Role, Prisma } from '@prisma/client';
import { staffAccess } from '../config/capabilities';

export interface CreateUserData {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  role: Role;
  groupId?: string;
  isPlatformStaff?: boolean;
  employeeId?: string;
}

export interface UpdateUserData {
  firstName?: string;
  lastName?: string;
  role?: Role;
  groupId?: string | null;
  isActive?: boolean;
  employeeId?: string | null;
}

export interface UserListParams {
  page?: number;
  limit?: number;
  search?: string;
  role?: Role;
  groupId?: string;
  isPlatformStaff?: boolean;
  isActive?: boolean;
}

export const userService = {
  async list(params: UserListParams) {
    // Ensure numeric values are parsed (query params come as strings)
    const page = Number(params.page) || 1;
    const limit = Number(params.limit) || 20;
    const {
      search,
      role,
      groupId,
      isPlatformStaff,
      isActive,
    } = params;

    const where: Prisma.UserWhereInput = {};

    if (search) {
      where.OR = [
        { email: { contains: search, mode: 'insensitive' } },
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { employeeId: { contains: search, mode: 'insensitive' } },
      ];
    }

    if (role) {
      where.role = role;
    }

    if (groupId) {
      where.groupId = groupId;
    }

    if (isPlatformStaff !== undefined) {
      where.isPlatformStaff = isPlatformStaff;
    }

    if (isActive !== undefined) {
      where.isActive = isActive;
    }

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          isPlatformStaff: true,
          isActive: true,
          lastLoginAt: true,
          createdAt: true,
          employeeId: true,
          group: {
            select: { id: true, name: true, code: true },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.user.count({ where }),
    ]);

    return {
      users,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  },

  async getById(id: string) {
    return prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        isPlatformStaff: true,
        isActive: true,
        lastLoginAt: true,
        createdAt: true,
        updatedAt: true,
        employeeId: true,
        group: {
          select: { id: true, name: true, code: true },
        },
      },
    });
  },

  async create(data: CreateUserData) {
    const existingUser = await prisma.user.findUnique({
      where: await userWhereForEmail(prisma.user, data.email),
    });

    if (existingUser) {
      throw new Error('User with this email already exists');
    }

    const passwordHash = await hashPassword(data.password);

    const created = await prisma.user.create({
      data: {
        email: normaliseEmail(data.email),
        passwordHash,
        firstName: data.firstName,
        lastName: data.lastName,
        role: data.role,
        groupId: data.groupId,
        isPlatformStaff: staffAccess(data.isPlatformStaff),
        employeeId: data.employeeId,
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        isPlatformStaff: true,
        isActive: true,
        createdAt: true,
        employeeId: true,
      },
    });

    // one provisioning seam at every user-creation site, so a rights-less account
    // cannot be minted by any path. No-ops for ADMIN and for a tenant-less staff user.
    await provisionDefaultDomainPermissions(prisma, {
      userId: created.id, groupId: data.groupId, role: created.role, grantedById: null,
    });
    return created;
  },

  async update(id: string, data: UpdateUserData) {
    const user = await prisma.user.findUnique({ where: { id } });

    if (!user) {
      throw new Error('User not found');
    }

    return prisma.user.update({
      where: { id },
      data: {
        firstName: data.firstName,
        lastName: data.lastName,
        role: data.role,
        groupId: data.groupId,
        isActive: data.isActive,
        employeeId: data.employeeId,
      },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        isPlatformStaff: true,
        isActive: true,
        updatedAt: true,
        employeeId: true,
      },
    });
  },

  async deactivate(id: string) {
    const user = await prisma.user.findUnique({ where: { id } });

    if (!user) {
      throw new Error('User not found');
    }

    return prisma.user.update({
      where: { id },
      data: { isActive: false },
    });
  },

  async activate(id: string) {
    const user = await prisma.user.findUnique({ where: { id } });

    if (!user) {
      throw new Error('User not found');
    }

    return prisma.user.update({
      where: { id },
      data: { isActive: true },
    });
  },

  async resetPassword(id: string, newPassword: string) {
    const user = await prisma.user.findUnique({ where: { id } });

    if (!user) {
      throw new Error('User not found');
    }

    const passwordHash = await hashPassword(newPassword);

    return prisma.user.update({
      where: { id },
      data: { passwordHash },
      select: { id: true, email: true },
    });
  },

  async getStats() {
    const [totalUsers, platformStaff, clientUsers, activeUsers, roleStats] = await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { isPlatformStaff: true } }),
      prisma.user.count({ where: { isPlatformStaff: false } }),
      prisma.user.count({ where: { isActive: true } }),
      prisma.user.groupBy({
        by: ['role'],
        _count: true,
      }),
    ]);

    return {
      totalUsers,
      platformStaff,
      clientUsers,
      activeUsers,
      inactiveUsers: totalUsers - activeUsers,
      byRole: roleStats.reduce((acc, curr) => {
        acc[curr.role] = curr._count;
        return acc;
      }, {} as Record<string, number>),
    };
  },
};

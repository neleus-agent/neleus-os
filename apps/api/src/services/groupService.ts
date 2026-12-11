/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { prisma } from '../lib/prisma';
import { CONFIG } from '../config/constants';
import { seedStatusConfigsForUsers } from './statusConfigService';
import { initializeModulesForGroup } from './moduleService';
import { mintOmnitrexIdPrefix } from './omnitrexIdService';

// Types
export interface CreateGroupData {
  name: string;
  code: string;
  description?: string;
  primaryContact?: string;
  contactEmail?: string;
  contractStart?: Date;
  contractEnd?: Date;
}

export interface UpdateGroupData {
  name?: string;
  description?: string;
  primaryContact?: string;
  contactEmail?: string;
  contractStart?: Date;
  contractEnd?: Date;
  isActive?: boolean;
}

export interface GroupListOptions {
  page?: number;
  limit?: number;
  search?: string;
  isActive?: boolean;
}

/**
 * Create a new group (client organization)
 */
export async function createGroup(data: CreateGroupData) {
  // Check if code already exists
  const existing = await prisma.group.findUnique({
    where: { code: data.code },
  });

  if (existing) {
    throw new Error('Group code already exists');
  }

  const group = await prisma.group.create({
    data: {
      name: data.name,
      code: data.code.toUpperCase(),
      omnitrexIdPrefix: await mintOmnitrexIdPrefix(),
      description: data.description,
      primaryContact: data.primaryContact,
      contactEmail: data.contactEmail,
      isActive: true,
    },
    include: {
      _count: {
        select: {
          nodes: true,
          users: true,
        },
      },
    },
  });

  // Seed default USER StatusConfigs for the new group
  await seedStatusConfigsForUsers(group.id);

  // Initialize core modules for the new group
  await initializeModulesForGroup(group.id);

  return group;
}

/**
 * Get all groups with pagination and filtering
 */
export async function getGroups(options: GroupListOptions = {}) {
  // Ensure numeric values are parsed (query params come as strings)
  const page = Number(options.page) || 1;
  const limit = Math.min(Number(options.limit) || CONFIG.DEFAULT_PAGE_SIZE, CONFIG.MAX_PAGE_SIZE);
  const skip = (page - 1) * limit;

  const where: Record<string, unknown> = {};

  // Default to active-only: soft-deleted (isActive=false) groups — incl. integration-test
  // debris that cannot be hard-deleted (immutable audit rows) — must not appear
  // in tenant listings/pickers. Callers can still pass isActive=false explicitly.
  where.isActive = typeof options.isActive === 'boolean' ? options.isActive : true;

  if (options.search) {
    where.OR = [
      { name: { contains: options.search, mode: 'insensitive' } },
      { code: { contains: options.search, mode: 'insensitive' } },
      { description: { contains: options.search, mode: 'insensitive' } },
    ];
  }

  const [groups, total] = await Promise.all([
    prisma.group.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: {
            nodes: true,
            users: true,
          },
        },
      },
    }),
    prisma.group.count({ where }),
  ]);

  return {
    groups,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

/**
 * Get a single group by ID
 */
export async function getGroupById(id: string) {
  const group = await prisma.group.findUnique({
    where: { id },
    include: {
      _count: {
        select: {
          nodes: true,
          users: true,
        },
      },
    },
  });

  if (!group) {
    throw new Error('Group not found');
  }

  return group;
}

/**
 * Update a group
 */
export async function updateGroup(id: string, data: UpdateGroupData) {
  const existing = await prisma.group.findUnique({
    where: { id },
  });

  if (!existing) {
    throw new Error('Group not found');
  }

  const group = await prisma.group.update({
    where: { id },
    data,
    include: {
      _count: {
        select: {
          nodes: true,
          users: true,
        },
      },
    },
  });

  return group;
}

/**
 * Delete a group (soft delete by setting isActive to false)
 */
export async function deleteGroup(id: string, hard = false) {
  const existing = await prisma.group.findUnique({
    where: { id },
    include: {
      _count: {
        select: {
          users: true,
          nodes: true,
        },
      },
    },
  });

  if (!existing) {
    throw new Error('Group not found');
  }

  if (hard) {
    // Hard delete - check if there are any users/nodes first
    if (existing._count.users > 0 || existing._count.nodes > 0) {
      throw new Error('Cannot delete group with existing users or data');
    }

    await prisma.group.delete({
      where: { id },
    });

    return { deleted: true };
  }

  // Soft delete
  await prisma.group.update({
    where: { id },
    data: { isActive: false },
  });

  return { deactivated: true };
}

/**
 * Get group statistics for admin dashboard
 */
export async function getGroupStats() {
  const [totalGroups, activeGroups, totalUsers, totalNodes] = await Promise.all([
    prisma.group.count(),
    prisma.group.count({ where: { isActive: true } }),
    prisma.user.count({ where: { isPlatformStaff: false } }),
    prisma.node.count(),
  ]);

  return {
    totalGroups,
    activeGroups,
    inactiveGroups: totalGroups - activeGroups,
    totalClientUsers: totalUsers,
    totalNodes,
  };
}

/**
 * Get users belonging to a group
 */
export async function getGroupUsers(groupId: string, options: { page?: number; limit?: number } = {}) {
  // Ensure numeric values are parsed (query params come as strings)
  const page = Number(options.page) || 1;
  const limit = Math.min(Number(options.limit) || CONFIG.DEFAULT_PAGE_SIZE, CONFIG.MAX_PAGE_SIZE);
  const skip = (page - 1) * limit;

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where: { groupId },
      skip,
      take: limit,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        role: true,
        isActive: true,
        createdAt: true,
        lastLoginAt: true,
      },
    }),
    prisma.user.count({ where: { groupId } }),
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
}

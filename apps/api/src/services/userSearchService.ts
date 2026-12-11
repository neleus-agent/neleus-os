/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * User Search Service
 *
 * Provides paginated, searchable user queries for the UserSelector component.
 * Simplified: Returns email for display context (above employeeId).
 */

import { prisma } from '../lib/prisma';
import { filterPrivateFloorMembers, type PrivateFloorRequester } from './node/privateFloor';

export interface UserSearchResult {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  employeeId: string | null;
  avatarUrl: string | null;
  jobTitle: string | null;
  statusValue: string | null;
  departmentNodeId: string | null;
  departmentName: string | null;
}

export interface UserSearchResponse {
  users: UserSearchResult[];
  nextCursor: string | null;
  hasMore: boolean;
}

/**
 * Search users with pagination and optional text query.
 * Searches firstName, lastName, email, and employeeId fields.
 */
export async function searchUsers(
  groupId: string,
  options: {
    query?: string;
    cursor?: string;
    limit?: number;
    requester?: PrivateFloorRequester;
  } = {}
): Promise<UserSearchResponse> {
  const { query, cursor, limit = 20, requester } = options;
  const limitNum = Math.min(limit, 50);
  const searchTerm = query?.trim() || '';

  const where: any = {
    groupId,
    isActive: true,
  };

  // Add search conditions if query provided
  if (searchTerm) {
    where.OR = [
      { firstName: { contains: searchTerm, mode: 'insensitive' } },
      { lastName: { contains: searchTerm, mode: 'insensitive' } },
      { email: { contains: searchTerm, mode: 'insensitive' } },
      { employeeId: { contains: searchTerm, mode: 'insensitive' } },
      { jobTitle: { contains: searchTerm, mode: 'insensitive' } },
    ];
  }

  const users = await prisma.user.findMany({
    where,
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      role: true,
      employeeId: true,
      avatarUrl: true,
      jobTitle: true,
      statusValue: true,
      departmentNodeId: true,
    },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    take: limitNum + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });

  const hasMore = users.length > limitNum;
  const rawResults = hasMore ? users.slice(0, -1) : users;

  // Batch resolve department names
  const deptNodeIds = [...new Set(rawResults.filter(u => u.departmentNodeId).map(u => u.departmentNodeId!))];
  const deptNodes = deptNodeIds.length > 0 ? await prisma.node.findMany({
    where: { id: { in: deptNodeIds } },
    select: { id: true, name: true },
  }) : [];
  const deptMap = new Map(deptNodes.map(n => [n.id, n.name]));

  const results: UserSearchResult[] = rawResults.map((user) => ({
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    employeeId: user.employeeId,
    avatarUrl: user.avatarUrl,
    jobTitle: user.jobTitle,
    statusValue: user.statusValue,
    departmentNodeId: user.departmentNodeId,
    departmentName: user.departmentNodeId ? deptMap.get(user.departmentNodeId) || null : null,
  }));
  // Cursor stays keyed on the raw page tail (pre-filter) to preserve pagination continuity.
  const nextCursor = hasMore && results.length > 0 ? results[results.length - 1].id : null;

  // Drop Personal-cell members unless the requester is authorized.
  const visibleUsers = requester ? await filterPrivateFloorMembers(requester, groupId, results) : results;

  return {
    users: visibleUsers,
    nextCursor,
    hasMore,
  };
}

export const userSearchService = {
  searchUsers,
};

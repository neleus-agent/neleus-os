/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import type { Role } from '../../config/constants';

// Types
export interface LoginCredentials {
  email: string;
  password: string;
}

export interface RegisterData {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  isPlatformStaff?: boolean;
  role?: Role;
  groupId?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface AuthUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: Role;
  isPlatformStaff: boolean;
  groupId: string | null;
  groupName?: string | null;
  departmentNodeId?: string | null;
}

export interface AuthResult {
  user: AuthUser;
  tokens: AuthTokens;
}

/**
 * Self-service signup data
 */
export interface SelfServiceSignupData {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  companyName: string;
  companySize: string;
}

/**
 * Account deactivation data for response
 */
export interface AccountDeletionResult {
  message: string;
}

/**
 * The member's own data export: their profile, their group, and a summary (up to 1000 each) of the records
 * and audit entries they touched. It is not every record that mentions them.
 */
export interface GDPRExportData {
  user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    role: string;
    createdAt: Date;
    lastLoginAt: Date | null;
  };
  group: {
    id: string;
    name: string;
    code: string;
  } | null;
  nodes: {
    id: string;
    name: string;
    omnitrexId: string;
    domainCode: string;
    createdAt: Date;
  }[];
  auditLogs: {
    id: string;
    action: string;
    nodeId: string | null;
    createdAt: Date;
  }[];
  exportedAt: Date;
}

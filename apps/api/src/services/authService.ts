/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 *
 * Auth service facade. Core credential flows (login / register / self-service signup)
 * live here; token, password-reset, email-verification and account-lifecycle concerns
 * are split into ./auth/* sub-modules and re-exported below so the public
 * `authService` surface (consumed via `import * as authService`) stays stable.
 */
import { prisma } from '../lib/prisma';
import { provisionDefaultDomainPermissions } from './userProvisioningService';
import { seatOwnerOnEveryDomain } from './domainPrincipalService';
import { hashPassword, comparePassword, validatePasswordStrength } from '../utils/password';
import { normaliseEmail, userWhereForEmail } from '../utils/email';
import { ROLES, type Role } from '../config/constants';
import { initializeModulesForGroup } from './moduleService';
import { generateTokens } from './auth/tokenService';
import { mintOmnitrexIdPrefix } from './omnitrexIdService';
import { createSystemAuditLog } from './auditService';
import type {
  LoginCredentials,
  RegisterData,
  AuthResult,
  SelfServiceSignupData,
} from './auth/types';
import { staffAccess, hasCapability } from '../config/capabilities';

// Re-export the full auth surface so existing imports keep resolving unchanged.
export * from './auth/types';
export * from './auth/tokenService';
export * from './auth/passwordResetService';
export * from './auth/emailVerificationService';
export * from './auth/accountService';
export * from './auth/passkeyService';

/** A bcrypt hash no account holds, compared against when the email is unknown (timing only). */
let dummyHash: Promise<string> | undefined;

/**
 * Login a user with email and password
 */
export async function login(
  credentials: LoginCredentials,
  ctx: { ipAddress?: string; userAgent?: string } = {}
): Promise<AuthResult> {
  const { email, password } = credentials;

  // Find user by email, in its one stored form (a row stored with capitals is still found)
  const user = await prisma.user.findUnique({
    where: await userWhereForEmail(prisma.user, email),
    include: {
      group: {
        select: { name: true },
      },
    },
  });

  if (!user) {
    // Spend the same bcrypt work as a real check, so an unknown email is not told apart by its timing.
    dummyHash ??= hashPassword('not-a-real-password');
    await comparePassword(password, await dummyHash);
    throw new Error('Invalid email or password');
  }

  // Sign-ins land in the hash-chained system audit. A row needs an account to
  // attribute it to, so an unknown email is not recorded. A failure row never masks the login error.
  const auditCtx = { userId: user.id, groupId: user.groupId ?? undefined, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent };
  const auditFailure = (reason: string) =>
    createSystemAuditLog('LOGIN_FAILED', auditCtx, 'User', user.id, { method: 'password', reason }).catch(() => undefined);

  // Verify password FIRST: the account's status is told only to a caller who proved the credential, so a
  // wrong password answers the same for an active, a deactivated and an unknown account (no enumeration).
  const isValid = await comparePassword(password, user.passwordHash);
  if (!isValid) {
    await auditFailure('password');
    throw new Error('Invalid email or password');
  }

  // Check if user is active
  if (!user.isActive) {
    await auditFailure('deactivated');
    throw new Error('Account is deactivated');
  }

  // Generate tokens
  const tokens = await generateTokens(user.id);

  // Update last login
  await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
  });
  await createSystemAuditLog('LOGIN', auditCtx, 'User', user.id, { method: 'password' });

  return {
    user: {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role as Role,
      isPlatformStaff: staffAccess(user.isPlatformStaff),
      groupId: user.groupId,
      groupName: user.group?.name,
    },
    tokens,
  };
}

/**
 * Register a new user
 */
export async function register(data: RegisterData): Promise<AuthResult> {
  const { email, password, firstName, lastName, role, groupId } = data;
  // Vendor staff accounts need the staff-access capability; an install without it refuses to create one.
  if (data.isPlatformStaff === true && !hasCapability('staff-access')) throw new Error('Staff accounts cannot be created in this installation');
  const isPlatformStaff = staffAccess(data.isPlatformStaff);

  // Validate password strength
  const passwordValidation = validatePasswordStrength(password);
  if (!passwordValidation.valid) {
    throw new Error(passwordValidation.errors.join(', '));
  }

  // Check if email already exists
  const existingUser = await prisma.user.findUnique({
    where: await userWhereForEmail(prisma.user, email),
  });

  if (existingUser) {
    throw new Error('Email already registered');
  }

  // If not vendor staff, must have a groupId
  if (!isPlatformStaff && !groupId) {
    throw new Error('Client users must be assigned to a group');
  }

  // Hash password
  const passwordHash = await hashPassword(password);

  // Determine role based on user type
  let userRole: Role;
  if (isPlatformStaff) {
    // Vendor staff defaults to ADMIN
    userRole = role || ROLES.ADMIN;
  } else {
    // Client users default to VIEWER
    userRole = role || ROLES.VIEWER;
  }

  // Create user
  const user = await prisma.user.create({
    data: {
      email: normaliseEmail(email),
      passwordHash,
      firstName,
      lastName,
      isPlatformStaff: isPlatformStaff || false,
      role: userRole,
      groupId: isPlatformStaff ? null : groupId,
    },
    include: {
      group: {
        select: { name: true },
      },
    },
  });

  // THE onboarding path. A client user defaults to VIEWER, and without this landed with
  // NO UserDomainPermission rows at all, i.e. NONE on every domain: an account that cannot read a node.
  // ADMIN and vendor-staff no-op inside the helper.
  await provisionDefaultDomainPermissions(prisma, {
    userId: user.id, groupId: user.groupId, role: user.role, grantedById: null,
  });

  // Generate tokens
  const tokens = await generateTokens(user.id);

  return {
    user: {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role as Role,
      isPlatformStaff: staffAccess(user.isPlatformStaff),
      groupId: user.groupId,
      groupName: user.group?.name,
    },
    tokens,
  };
}

/**
 * Generate a unique group code from company name
 */
function generateGroupCode(companyName: string): string {
  // Convert to uppercase, remove special chars, take first 10 chars
  const base = companyName
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .substring(0, 10);

  // Add random suffix to ensure uniqueness
  const suffix = Math.random().toString(36).substring(2, 6).toUpperCase();

  return `${base}-${suffix}`;
}

/**
 * Self-service signup - creates both Group and User
 * Reached only when SELF_SERVICE_SIGNUP=true (middleware/signupGate.ts)
 */
export async function selfServiceSignup(data: SelfServiceSignupData): Promise<AuthResult> {
  const { email, password, firstName, lastName, companyName, companySize } = data;

  // Validate password strength
  const passwordValidation = validatePasswordStrength(password);
  if (!passwordValidation.valid) {
    throw new Error(passwordValidation.errors.join(', '));
  }

  // Check if email already exists
  const existingUser = await prisma.user.findUnique({
    where: await userWhereForEmail(prisma.user, email),
  });

  if (existingUser) {
    throw new Error('Email already registered');
  }

  // Hash password
  const passwordHash = await hashPassword(password);

  // Generate unique group code + opaque omnitrexId prefix
  const groupCode = generateGroupCode(companyName);
  const omnitrexIdPrefix = await mintOmnitrexIdPrefix();

  // Create Group and User in a transaction
  const result = await prisma.$transaction(async (tx) => {
    // Create the Group
    const group = await tx.group.create({
      data: {
        name: companyName,
        code: groupCode,
        omnitrexIdPrefix,
        contactEmail: normaliseEmail(email),
        primaryContact: `${firstName} ${lastName}`,
        companySize,
      },
    });

    // Create the User as ADMIN of the new group
    const user = await tx.user.create({
      data: {
        email: normaliseEmail(email),
        passwordHash,
        firstName,
        lastName,
        isPlatformStaff: false,
        role: 'ADMIN', // Self-signup users are admins of their org
        isOwner: true, // the contractee who creates the group is its one OWNER
        groupId: group.id,
      },
      include: {
        group: {
          select: { name: true },
        },
      },
    });

    // Self-signup mints an ADMIN, for whom the helper writes nothing (the gate short-circuits on
    // ADMIN before reading a row). Called anyway so every creation site has one provisioning seam.
    await provisionDefaultDomainPermissions(tx as any, {
      userId: user.id, groupId: group.id, role: user.role, grantedById: null,
    });

    // The first-run owner is seated on every domain (owner seat only; chiefs are seated later).
    await seatOwnerOnEveryDomain(tx, group.id, user.id);

    return { user, group };
  });

  // Initialize core modules for the new group (after transaction commits)
  await initializeModulesForGroup(result.group.id);

  // Generate tokens
  const tokens = await generateTokens(result.user.id);

  return {
    user: {
      id: result.user.id,
      email: result.user.email,
      firstName: result.user.firstName,
      lastName: result.user.lastName,
      role: result.user.role as Role,
      isPlatformStaff: staffAccess(result.user.isPlatformStaff),
      groupId: result.user.groupId,
      groupName: result.user.group?.name,
    },
    tokens,
  };
}

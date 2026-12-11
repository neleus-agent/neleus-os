/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { OAuth2Client } from 'google-auth-library';
import { provisionDefaultDomainPermissions } from './userProvisioningService';
import { seatOwnerOnEveryDomain } from './domainPrincipalService';
import { prisma } from '../lib/prisma';
import { generateTokensForUser, type AuthResult } from './authService';
import { ROLES } from '../config/constants';
import { initializeModulesForGroup } from './moduleService';
import { mintOmnitrexIdPrefix } from './omnitrexIdService';
import { staffAccess } from '../config/capabilities';

/** Google's ID-token issuers (https://developers.google.com/identity/sign-in/web/backend-auth). */
export const GOOGLE_ISSUERS = ['accounts.google.com', 'https://accounts.google.com'];

/** One message for every binding refusal, so a probe learns nothing about which check failed. */
export const OAUTH_BINDING_REFUSED = 'This sign-in is not linked to an account. Sign in with your password.';

// Types
export interface OAuthUserInfo {
  email: string;
  firstName: string;
  lastName: string;
  provider: 'google' | 'microsoft';
  providerId: string;
  picture?: string;
}

export interface OAuthSignupData {
  token: string;
  provider: 'google' | 'microsoft';
  companyName?: string;
  companySize?: string;
}

export interface OAuthLoginData {
  token: string;
  provider: 'google' | 'microsoft';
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
 * Verify a Google ID token and extract user info. Refused unless GOOGLE_CLIENT_ID is set (it is the
 * audience: without it any app's Google token for the address would pass), the issuer is Google and
 * Google states the e-mail is verified.
 */
async function verifyGoogleToken(idToken: string): Promise<OAuthUserInfo> {
  const clientId = (process.env.GOOGLE_CLIENT_ID ?? '').trim();
  if (!clientId) throw new Error('Google sign-in is not configured (GOOGLE_CLIENT_ID is not set)');
  let payload;
  try {
    const ticket = await new OAuth2Client(clientId).verifyIdToken({ idToken, audience: clientId });
    payload = ticket.getPayload();
  } catch (error) {
    console.error('Google token verification failed:', error instanceof Error ? error.message : error);
    throw new Error('Invalid Google token', { cause: error });
  }
  if (!payload) throw new Error('Invalid Google token');
  // verifyIdToken checks aud already; checked again here so the rule does not rest on a library default.
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(clientId)) throw new Error('Invalid Google token');
  if (!GOOGLE_ISSUERS.includes(payload.iss)) throw new Error('Invalid Google token');
  if (!payload.sub) throw new Error('Invalid Google token');
  if (!payload.email) throw new Error('Google account does not have an email');
  if (payload.email_verified !== true) throw new Error('Google account e-mail is not verified');

  return {
    email: payload.email,
    firstName: payload.given_name || payload.name?.split(' ')[0] || 'User',
    lastName: payload.family_name || payload.name?.split(' ').slice(1).join(' ') || '',
    provider: 'google',
    providerId: payload.sub,
    picture: payload.picture,
  };
}

/**
 * Microsoft sign-in is refused. Calling Graph /me with a handed-in access token is not a safe check: Graph
 * accepts a token minted for any app and trusts a mail/UPN a tenant admin can set (nOAuth). A correct
 * path validates an ID token (JWKS signature, aud = our client id, iss/tid) and binds on oid+tid; until
 * that exists, no Microsoft token is accepted. See SECURITY.md, Known limitations.
 */
async function verifyMicrosoftToken(_token: string): Promise<OAuthUserInfo> {
  throw new Error('Microsoft sign-in is not supported');
}

/**
 * A login must match the provider identity stored on the account. An account with no stored identity
 * (a password account) is never linked by e-mail match: that would let anyone holding a provider token
 * for the address take the account. Linking needs a signed-in flow, which is not provided.
 */
export function assertOAuthBinding(
  user: { oauthProvider: string | null; oauthProviderId: string | null },
  oauthUser: Pick<OAuthUserInfo, 'provider' | 'providerId'>,
): void {
  // A password account stores null for both, so it never matches: no silent link by e-mail.
  if (user.oauthProvider !== oauthUser.provider || user.oauthProviderId !== oauthUser.providerId) {
    throw new Error(OAUTH_BINDING_REFUSED);
  }
}

/**
 * Verify OAuth token based on provider
 */
export async function verifyOAuthToken(token: string, provider: 'google' | 'microsoft'): Promise<OAuthUserInfo> {
  if (provider === 'google') {
    return verifyGoogleToken(token);
  } else if (provider === 'microsoft') {
    return verifyMicrosoftToken(token);
  } else {
    throw new Error(`Unsupported OAuth provider: ${provider}`);
  }
}

/**
 * OAuth Login - for existing users
 * Verifies the OAuth token and logs in if user exists
 */
export async function oauthLogin(data: OAuthLoginData): Promise<AuthResult> {
  const { token, provider } = data;

  // Verify token and get user info
  const oauthUser = await verifyOAuthToken(token, provider);

  // Find existing user by email
  const user = await prisma.user.findUnique({
    where: { email: oauthUser.email.toLowerCase() },
    include: {
      group: {
        select: { name: true },
      },
    },
  });

  // An unknown email answers exactly like an identity not bound to the account (no enumeration), and the
  // account's status is told only after the identity proved its binding.
  if (!user) {
    throw new Error(OAUTH_BINDING_REFUSED);
  }

  assertOAuthBinding(user, oauthUser);

  if (!user.isActive) {
    throw new Error('Account is deactivated');
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
  });

  // Generate tokens
  const tokens = await generateTokensForUser(user.id);

  return {
    user: {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role as typeof ROLES[keyof typeof ROLES],
      isPlatformStaff: staffAccess(user.isPlatformStaff),
      groupId: user.groupId,
      groupName: user.group?.name,
    },
    tokens,
  };
}

/**
 * OAuth Signup - for new users
 * Creates a new Group and User
 */
export async function oauthSignup(data: OAuthSignupData): Promise<AuthResult> {
  const { token, provider, companyName, companySize } = data;

  // Verify token and get user info
  const oauthUser = await verifyOAuthToken(token, provider);

  // Check if user already exists
  const existingUser = await prisma.user.findUnique({
    where: { email: oauthUser.email.toLowerCase() },
  });

  if (existingUser) {
    throw new Error('An account with this email already exists. Please sign in instead.');
  }

  // Determine company name
  const finalCompanyName = companyName || `${oauthUser.firstName}'s Company`;

  // Generate unique group code + opaque omnitrexId prefix
  const groupCode = generateGroupCode(finalCompanyName);
  const omnitrexIdPrefix = await mintOmnitrexIdPrefix();

  // Create Group and User in a transaction
  const result = await prisma.$transaction(async (tx) => {
    // Create the group (company)
    const group = await tx.group.create({
      data: {
        name: finalCompanyName,
        code: groupCode,
        omnitrexIdPrefix,
        contactEmail: oauthUser.email.toLowerCase(),
        primaryContact: `${oauthUser.firstName} ${oauthUser.lastName}`,
        companySize: companySize || undefined,
      },
    });

    // Create the user as ADMIN of the new group
    const user = await tx.user.create({
      data: {
        email: oauthUser.email.toLowerCase(),
        passwordHash: '', // No password for OAuth users
        firstName: oauthUser.firstName,
        lastName: oauthUser.lastName,
        role: ROLES.ADMIN,
        isOwner: true, // the contractee who creates the group is its one OWNER
        isPlatformStaff: false,
        groupId: group.id,
        oauthProvider: provider,
        oauthProviderId: oauthUser.providerId,
        emailVerified: true, // OAuth emails are pre-verified
      },
    });

    // OAuth self-signup also mints an ADMIN — the helper no-ops, but the seam is here so a future
    // change to the signup role cannot silently produce a rights-less account.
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
  const tokens = await generateTokensForUser(result.user.id);

  return {
    user: {
      id: result.user.id,
      email: result.user.email,
      firstName: result.user.firstName,
      lastName: result.user.lastName,
      role: result.user.role as typeof ROLES[keyof typeof ROLES],
      isPlatformStaff: staffAccess(result.user.isPlatformStaff),
      groupId: result.user.groupId,
      groupName: result.group.name,
    },
    tokens,
  };
}

/**
 * OAuth Login or Signup
 * Attempts to login, if user doesn't exist, creates a new account
 */
export async function oauthLoginOrSignup(data: OAuthSignupData): Promise<AuthResult & { isNewUser: boolean }> {
  const { token, provider, companyName, companySize } = data;

  // Verify token and get user info
  const oauthUser = await verifyOAuthToken(token, provider);

  // Check if user already exists
  const existingUser = await prisma.user.findUnique({
    where: { email: oauthUser.email.toLowerCase() },
    include: {
      group: {
        select: { name: true },
      },
    },
  });

  if (existingUser) {
    // User exists - login
    assertOAuthBinding(existingUser, oauthUser);

    if (!existingUser.isActive) {
      throw new Error('Account is deactivated');
    }

    await prisma.user.update({
      where: { id: existingUser.id },
      data: { lastLoginAt: new Date() },
    });

    const tokens = await generateTokensForUser(existingUser.id);

    return {
      user: {
        id: existingUser.id,
        email: existingUser.email,
        firstName: existingUser.firstName,
        lastName: existingUser.lastName,
        role: existingUser.role as typeof ROLES[keyof typeof ROLES],
        isPlatformStaff: staffAccess(existingUser.isPlatformStaff),
        groupId: existingUser.groupId,
        groupName: existingUser.group?.name,
      },
      tokens,
      isNewUser: false,
    };
  }

  // User doesn't exist - signup
  const signupResult = await oauthSignup({ token, provider, companyName, companySize });
  return { ...signupResult, isNewUser: true };
}

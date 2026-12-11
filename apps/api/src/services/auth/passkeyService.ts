/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 *
 * Passkey (WebAuthn) sign-.
 *
 * The desktop app runs the browser half of the ceremony on a page its main process serves at
 * http://neleus.localhost (no network listener). The server only ever stores the PUBLIC key; the
 * secret stays in the device authenticator (Windows Hello / TPM), unlocked by the user's PIN.
 *
 * Controls: fixed origin + rpId allow-list (never taken from the request),
 * single-use challenges with a 5-minute TTL, user verification required, signature-counter
 * regression refused and audited, enrolment needs the current password, every enrol /
 * revoke / sign-in / failure lands in the hash-chained system audit.
 */
import crypto from 'crypto';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
  type AuthenticatorTransportFuture,
} from '@simplewebauthn/server';
import { prisma } from '../../lib/prisma';
import { comparePassword } from '../../utils/password';
import { createSystemAuditLog } from '../auditService';
import { generateTokens, logoutAll } from './tokenService';
import type { Role } from '../../config/constants';
import type { AuthResult } from './types';
import { staffAccess } from '../../config/capabilities';

export const PASSKEY_RP_ID = 'neleus.localhost';
export const PASSKEY_ORIGIN = 'http://neleus.localhost';
const RP_NAME = 'Neleus';
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/** One generic message for every sign-in refusal, so the response never says why. */
export const PASSKEY_LOGIN_FAILED = 'Passkey sign-in failed';

export interface PasskeyRequestContext {
  ipAddress?: string;
  userAgent?: string;
}

// ---- Challenge store (single sidecar process, so memory is enough; lost on restart = harmless) ----

type ChallengeKind = 'register' | 'login';
interface PendingChallenge {
  kind: ChallengeKind;
  challenge: string;
  userId?: string;
  expiresAt: number;
}
const pending = new Map<string, PendingChallenge>();
/** Hard cap on outstanding challenges: a flood of /options calls cannot grow memory without bound. */
const MAX_PENDING = 1000;
export const PASSKEY_BUSY = 'Too many passkey requests. Please try again shortly.';

function putChallenge(entry: Omit<PendingChallenge, 'expiresAt'>): string {
  const now = Date.now();
  // Sweep only when full, so the cost is one pass when the cap is reached, not one per insert.
  if (pending.size >= MAX_PENDING) {
    for (const [id, c] of pending) if (c.expiresAt <= now) pending.delete(id);
    if (pending.size >= MAX_PENDING) throw new Error(PASSKEY_BUSY);
  }
  const challengeId = crypto.randomBytes(24).toString('base64url');
  pending.set(challengeId, { ...entry, expiresAt: now + CHALLENGE_TTL_MS });
  return challengeId;
}

/** Take (and always consume) a challenge. Returns null when unknown, expired or of the wrong kind. */
function takeChallenge(challengeId: string, kind: ChallengeKind): PendingChallenge | null {
  const entry = pending.get(challengeId);
  pending.delete(challengeId);
  if (!entry || entry.kind !== kind || entry.expiresAt <= Date.now()) return null;
  return entry;
}

/** Test hook: forget every pending challenge. */
export function _resetPasskeyChallenges(): void {
  pending.clear();
}

async function audit(
  action: string,
  user: { id: string; groupId: string | null },
  ctx: PasskeyRequestContext,
  entityId?: string,
  details?: Record<string, unknown>
): Promise<void> {
  await createSystemAuditLog(
    action,
    { userId: user.id, groupId: user.groupId ?? undefined, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent },
    'WebAuthnCredential',
    entityId,
    details
  );
}

// ---- Enrolment (authenticated + current password) ----

export async function registrationOptions(userId: string, password: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { webAuthnCredentials: { where: { revokedAt: null } } },
  });
  if (!user || !user.isActive) throw new Error('Authentication required');
  if (!(await comparePassword(password, user.passwordHash))) throw new Error('Current password is incorrect');

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: PASSKEY_RP_ID,
    userName: user.email,
    userDisplayName: `${user.firstName} ${user.lastName}`.trim(),
    userID: new TextEncoder().encode(user.id),
    attestationType: 'none',
    excludeCredentials: user.webAuthnCredentials.map(c => ({
      id: c.credentialId,
      transports: c.transports as AuthenticatorTransportFuture[],
    })),
    authenticatorSelection: {
      residentKey: 'required',
      userVerification: 'required',
      authenticatorAttachment: 'platform',
    },
  });
  const challengeId = putChallenge({ kind: 'register', challenge: options.challenge, userId: user.id });
  return { challengeId, options };
}

export async function verifyRegistration(
  userId: string,
  challengeId: string,
  response: RegistrationResponseJSON,
  label: string | undefined,
  ctx: PasskeyRequestContext
) {
  const entry = takeChallenge(challengeId, 'register');
  if (!entry || entry.userId !== userId) throw new Error('Passkey set-up expired, please try again');

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.isActive) throw new Error('Authentication required');

  const result = await verifyRegistrationResponse({
    response,
    expectedChallenge: entry.challenge,
    expectedOrigin: PASSKEY_ORIGIN,
    expectedRPID: PASSKEY_RP_ID,
    requireUserVerification: true,
  });
  if (!result.verified || !result.registrationInfo) throw new Error('Passkey could not be verified');

  const info = result.registrationInfo;
  const created = await prisma.webAuthnCredential.create({
    data: {
      userId: user.id,
      credentialId: info.credential.id,
      publicKey: Buffer.from(info.credential.publicKey),
      counter: info.credential.counter,
      transports: info.credential.transports ?? [],
      aaguid: info.aaguid,
      backupEligible: info.credentialDeviceType === 'multiDevice',
      backupState: info.credentialBackedUp,
      label: label?.slice(0, 80) || null,
    },
  });
  await audit('PASSKEY_REGISTERED', user, ctx, created.id, { label: created.label, aaguid: created.aaguid });
  return toPublic(created);
}

// ---- Sign-in (public, usernameless) ----

export async function loginOptions() {
  const options = await generateAuthenticationOptions({ rpID: PASSKEY_RP_ID, userVerification: 'required' });
  const challengeId = putChallenge({ kind: 'login', challenge: options.challenge });
  return { challengeId, options };
}

export async function verifyLogin(
  challengeId: string,
  response: AuthenticationResponseJSON,
  ctx: PasskeyRequestContext
): Promise<AuthResult> {
  const entry = takeChallenge(challengeId, 'login');
  if (!entry) throw new Error(PASSKEY_LOGIN_FAILED);

  const cred = await prisma.webAuthnCredential.findUnique({
    where: { credentialId: String(response?.id ?? '') },
    include: { user: { include: { group: { select: { name: true } } } } },
  });
  // Unknown credential: there is no account to attribute an audit row to.
  if (!cred) throw new Error(PASSKEY_LOGIN_FAILED);
  const user = cred.user;

  const fail = async (reason: string): Promise<never> => {
    await audit('LOGIN_FAILED', user, ctx, cred.id, { method: 'passkey', reason }).catch(() => undefined);
    throw new Error(PASSKEY_LOGIN_FAILED);
  };

  if (cred.revokedAt) return fail('revoked');
  if (!user.isActive) return fail('deactivated');

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: entry.challenge,
      expectedOrigin: PASSKEY_ORIGIN,
      expectedRPID: PASSKEY_RP_ID,
      requireUserVerification: true,
      credential: {
        id: cred.credentialId,
        publicKey: new Uint8Array(cred.publicKey),
        counter: cred.counter,
        transports: cred.transports as AuthenticatorTransportFuture[],
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/counter/i.test(message)) {
      await audit('PASSKEY_COUNTER_REGRESSION', user, ctx, cred.id, { stored: cred.counter }).catch(() => undefined);
      return fail('counter-regression');
    }
    return fail('verification');
  }
  if (!verification.verified) return fail('verification');

  await prisma.webAuthnCredential.update({
    where: { id: cred.id },
    data: {
      counter: verification.authenticationInfo.newCounter,
      backupState: verification.authenticationInfo.credentialBackedUp,
      lastUsedAt: new Date(),
    },
  });
  const tokens = await generateTokens(user.id);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await audit('LOGIN_PASSKEY', user, ctx, cred.id);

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

// ---- Manage ----

function toPublic(c: { id: string; label: string | null; createdAt: Date; lastUsedAt: Date | null; backupState: boolean }) {
  return { id: c.id, label: c.label, createdAt: c.createdAt, lastUsedAt: c.lastUsedAt, synced: c.backupState };
}

export async function listPasskeys(userId: string) {
  const creds = await prisma.webAuthnCredential.findMany({
    where: { userId, revokedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  return creds.map(toPublic);
}

/** Revoke one of the caller's passkeys and sign out every session. */
export async function revokePasskey(userId: string, id: string, ctx: PasskeyRequestContext): Promise<void> {
  const cred = await prisma.webAuthnCredential.findFirst({ where: { id, userId, revokedAt: null }, include: { user: true } });
  if (!cred) throw new Error('Passkey not found');
  await prisma.webAuthnCredential.update({ where: { id: cred.id }, data: { revokedAt: new Date() } });
  await logoutAll(userId);
  await audit('PASSKEY_REVOKED', cred.user, ctx, cred.id);
}

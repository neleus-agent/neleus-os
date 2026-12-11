/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * authorityService.ts — the OWNER.
 *
 * Exactly one OWNER per install, the contractee. Nobody else may demote, deactivate, terminate, delete
 * or change the standing of the owner; only the owner makes or unmakes an ADMIN; ADMIN has full rights
 * except over the owner. The owner cannot demote or delete itself either: ownership transfer is not available yet.
 *
 * THIS IS THE CONTROL. The database's own owner rules (a CHECK, a one-owner unique index and an
 * undeletable-owner trigger, created by the schema migrations) are the backstop against a bug here; ownerConstraintRefusal() turns a
 * backstop hit into a 409 instead of a 500 that leaks the constraint name.
 *
 * isOwner is read from the DB at check time, never carried in the JWT.
 */
import type { Response } from 'express';
import { prisma } from '../lib/prisma';

/** The fields that make a PATCH a change to someone's standing. employmentStatus /
 *  terminationReason can mark a user terminated without touching isActive, and the department moves
 *  private-floor visibility. */
export const STANDING_FIELDS = ['role', 'isActive', 'maxClearanceTier', 'statusValue', 'employmentStatus', 'terminationReason',
  'terminatedAt', 'departmentNodeId', 'orgUnitScopeNodeId', 'groupId', 'isPlatformStaff', 'isOwner'] as const;

export function touchesStanding(body: unknown): boolean {
  return !!body && typeof body === 'object' && STANDING_FIELDS.some((f) => Object.prototype.hasOwnProperty.call(body, f));
}

export type OwnerRefusal = { status: 403; reason: 'OWNER_PROTECTED' | 'OWNER_ONLY'; error: string };

export interface OwnerCheck {
  /** The users this act changes. */
  targetIds?: string[];
  /** The role the act gives them, when it changes a role. */
  newRole?: string | null;
  /** The role of a user being CREATED (create, register, import). */
  creatingRole?: string | null;
}

export async function isOwner(userId: string): Promise<boolean> {
  return !!(await prisma.user.findUnique({ where: { id: userId }, select: { isOwner: true } }))?.isOwner;
}

/** Null when the act may proceed; otherwise the refusal to send. */
export async function ownerRefusal(actorId: string | null, check: OwnerCheck): Promise<OwnerRefusal | null> {
  const actor = actorId ? await prisma.user.findUnique({ where: { id: actorId }, select: { isOwner: true, groupId: true } }) : null;
  const actorIsOwner = !!actor?.isOwner;

  if (check.creatingRole?.toUpperCase() === 'ADMIN' && !actorIsOwner) {
    return { status: 403, reason: 'OWNER_ONLY', error: 'Only the owner can make an ADMIN' };
  }

  // Runs before the handler validates its input, so a malformed list is simply no targets (the handler
  // then rejects it as before).
  const ids = Array.isArray(check.targetIds) ? [...new Set(check.targetIds.filter((x) => typeof x === 'string' && x))] : [];
  if (!ids.length) return null;
  // Only targets in the actor's own tenant, so a refusal never confirms another tenant's owner
  // id exists (the handler then answers 404 for a foreign id, as before).
  const targets = await prisma.user.findMany({
    where: { id: { in: ids }, ...(actor?.groupId ? { groupId: actor.groupId } : {}) },
    select: { id: true, isOwner: true, role: true },
  });

  for (const t of targets) {
    if (t.isOwner && t.id !== actorId) {
      return { status: 403, reason: 'OWNER_PROTECTED', error: 'The owner can only be changed by the owner' };
    }
    if (t.isOwner && check.newRole && check.newRole.toUpperCase() !== 'ADMIN') {
      return { status: 403, reason: 'OWNER_PROTECTED', error: 'The owner stays an ADMIN; ownership transfer is not available yet' };
    }
  }
  if (check.newRole) {
    const involvesAdmin = check.newRole.toUpperCase() === 'ADMIN' || targets.some((t) => t.role === 'ADMIN');
    if (involvesAdmin && !actorIsOwner) {
      return { status: 403, reason: 'OWNER_ONLY', error: 'Only the owner can make or unmake an ADMIN' };
    }
  }
  return null;
}

/** Route form: sends the refusal and returns true when the act is refused. */
export async function refuseOwnerAct(res: Response, actorId: string | null, check: OwnerCheck): Promise<boolean> {
  const r = await ownerRefusal(actorId, check);
  if (!r) return false;
  res.status(r.status).json({ error: r.error, reason: r.reason });
  return true;
}

/** Maps a hit on the SQL backstop (CHECK User_owner_is_active_admin = 23514, trigger SQLSTATE NLOWN, the
 *  one-owner index) to 409 OWNER_PROTECTED. Returns true when it answered. */
export function ownerConstraintRefusal(error: unknown, res: Response): boolean {
  const s = `${(error as any)?.code ?? ''} ${(error as any)?.meta?.code ?? ''} ${(error as any)?.message ?? ''}`;
  if (!/User_owner_is_active_admin|User_one_owner_per_group|OWNER_PROTECTED|NLOWN/.test(s)) return false;
  res.status(409).json({ error: 'The owner cannot be demoted, deactivated or deleted', reason: 'OWNER_PROTECTED' });
  return true;
}

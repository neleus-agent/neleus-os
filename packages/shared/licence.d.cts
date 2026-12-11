/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import type { KeyObject } from 'node:crypto';

export type EntitlementState = 'active' | 'grace' | 'readonly' | 'none';
export interface LicenceClaims {
  lic: string;
  inst: string;
  org?: unknown;
  modules: { code: string; versions?: string }[];
  iat: number;
  nbf: number;
  exp: number;
  grace?: number;
  dist?: string;
  [k: string]: unknown;
}
export interface Entitlement {
  state: EntitlementState;
  exp: number | null;
  lic: string | null;
  renewDue: boolean;
  /** The grace of the token that decided the state, in days (absent when none). */
  grace?: number;
}
export const DAY: number;
export const DEFAULT_GRACE_DAYS: number;
export const RENEW_NOTICE_DAYS: number;
export function verifyLicenceToken(text: string, keys: Map<string, KeyObject>, retiredKeys?: Map<string, KeyObject>): { ok: true; claims: LicenceClaims; kid: string; retired: boolean } | { ok: false; reason: string };
export function graceDays(claims: LicenceClaims): number;
export function tokenState(claims: LicenceClaims, code: string, inst: string, now: number, retired?: boolean): EntitlementState;
export function entitlementOf(held: { claims: LicenceClaims; floor?: number; retired?: boolean }[], code: string, inst: string, now: number): Entitlement;
export function effectiveNow(wall: number, lastSeen: number | null | undefined): number;
export function lastSeenAfterImport(lastSeen: number | null | undefined, iat: number, wall: number, newestIat: number | null | undefined): number;
export function signLicenceToken(claims: LicenceClaims, opts: { privateKey: KeyObject; kid: string }): string;
export function versionInRange(range: string | null | undefined, version: string): boolean;
export interface LicenceNotice { level: 'renew' | 'grace' | 'readonly'; lastDay: string; graceEnd: string; text: string }
export function licenceNotice(code: string, e: Entitlement | null | undefined): LicenceNotice | null;

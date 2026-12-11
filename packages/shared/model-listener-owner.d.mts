/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
export function loopbackPort(url: string): number | null;
export function refusalText(port: number, why: string, account?: string | null, label?: string): string;
export function trustedModelServerUsers(env?: Record<string, string | undefined>): string[];
export function modelListenerGuard(opts?: { platform?: string; deps?: Record<string, unknown>; trusted?: string[] | null; label?: string }): (urls: string | string[]) => Promise<string | null>;
export function loopbackOwnerGuard(label: string, opts?: { platform?: string; deps?: Record<string, unknown> }): (url: string) => Promise<string | null>;
export function portHeldByProcessTree(port: number, rootPid: number | undefined, opts?: { platform?: string; deps?: Record<string, unknown> }): Promise<{ ok: true } | { ok: false; why: 'none' | 'foreign' | 'lookup'; reason: string; pid?: number }>;

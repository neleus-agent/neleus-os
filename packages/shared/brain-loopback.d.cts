/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
export function proveBrain(opts: { host?: string; port: number; secret: string | null | undefined; purpose?: 'loopback' | 'gate'; timeoutMs?: number }): Promise<{ ok: true } | { ok: false; reason: string; code?: string }>;

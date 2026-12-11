/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
export const PRIVATE_V4: { re: RegExp; why: string }[];
export function privateDestination(host: string): string | null;
export function resolvedPrivateDestination(host: string): Promise<string | null>;
export class EgressFloorError extends Error {
  constructor(host: string, reason: string);
  name: 'EgressFloorError';
  code: 'EGRESS_FLOOR';
  host: string;
  reason: string;
}
export function assertPublicDestination(url: string): Promise<URL>;

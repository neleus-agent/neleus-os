/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
export type InstallMode = 'full' | 'business' | 'personal' | 'spine';
export function resolveInstallMode(env?: Record<string, string | undefined>): InstallMode;
export function floorAllowed(floor: unknown, mode?: string): boolean;
export const FLOOR_SENSITIVITY: Readonly<Record<string, 'business' | 'private'>>;
export function agentFloorsAllowed(floors: unknown, mode?: string): boolean;
export const CONNECTOR_FLOOR: Record<string, 'business' | 'private' | 'both'>;
export function registerConnectorFloor(name: string, floor: 'business' | 'private' | 'both'): void;
export function connectorAllowed(name: string, mode?: string): boolean;
export const INSTALL_MODE: InstallMode;

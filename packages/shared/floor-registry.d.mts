/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
export type FloorSensitivity = 'business' | 'private';
export type LegacyFloorWord = 'business' | 'private' | 'both';
export interface FloorRegistration {
  code: string;
  sensitivity: FloorSensitivity;
  legacy?: readonly LegacyFloorWord[];
  available?: () => boolean;
}
export const CORE_FLOORS: readonly string[];
export function registerFloor(floor: FloorRegistration): void;
export function markFloorsLoaded(): void;
export function floorCodes(): string[];
export function isFloor(code: unknown): boolean;
export function floorSensitivity(code: unknown): FloorSensitivity | undefined;
export function legacyFloorSet(word: unknown): string[] | undefined;
export function floorUsable(code: unknown): boolean;
export function contributedFloors(): FloorRegistration[];
export function resetFloorsForTest(): void;

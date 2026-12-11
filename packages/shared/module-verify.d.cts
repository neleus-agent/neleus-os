/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import type { KeyObject } from 'node:crypto';

export interface PackageManifest {
  schema: 1;
  name: string;
  version: string;
  code?: string;
  coreApi?: string;
  files: Record<string, string>;
  [k: string]: unknown;
}
export interface Trust {
  devTree: boolean;
  release: Map<string, KeyObject>;
  licence: Map<string, KeyObject>;
  /** Verify-only licence keys (a planned rotation): their tokens grant at most readonly; never used to sign. */
  licenceRetired: Map<string, KeyObject>;
  floors: Map<string, string>;
  revoked: Set<string>;
  revokedKeys: Set<string>;
  error: string | null;
}
export interface Verdict {
  kind: string;
  name: string;
  dir: string;
  load: boolean;
  signed: boolean;
  manifest: PackageManifest | null;
  reason: string | null;
}
export const DEV_MARKER: string;
export const KIND_MARKER: string;
export const TRUST_FILE: string;
export const MANIFEST: string;
export const SIGNATURE: string;
export function extensionKinds(root: string): string[];
export function readTrust(root: string): Trust;
export function verifyModulePackage(dir: string, keys: Map<string, KeyObject>, sdkDir?: string | string[], rules?: { floors?: Map<string, string>; revoked?: Set<string> }): { ok: true; manifest: PackageManifest } | { ok: false; reason: string };
export function judgeExtension(root: string, kind: string, name: string, trust?: Trust): Verdict;
export function listExtensions(root: string, trust?: Trust): Verdict[];
export function loadableExtensions(root: string): Verdict[];
export function refusedExtensions(root: string): Verdict[];
export function claimedCodeRefusal(trust: Trust, verdict: Verdict | null, code: string): string | null;
export const BUILT_IN_CODES: ReadonlySet<string>;
export function isBuiltInCode(code: string): boolean;
export const RETAINED_DIR: string;
export const RETAINED_RECORD: string;
export function compareVersions(a: string, b: string): -1 | 0 | 1;
export function sdkDirs(root: string): string[];
export interface Retained { key: string; name: string; code: string | null; version: string | null; dir: string; schemaDir: string | null; roleFile: string | null }
export function retainedModules(root: string): Retained[];

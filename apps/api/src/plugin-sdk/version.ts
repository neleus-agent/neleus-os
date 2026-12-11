/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The plugin-sdk's version and the one range check the loader runs before an extension executes. Kept apart from
 * index.ts so the loader can read it without pulling in the services the plugin-sdk re-exports.
 */
export const CORE_API_VERSION = '1.4.0';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/**
 * Does `version` satisfy `range`? Two forms only: an exact `x.y.z`, or a caret `^x.y.z` (same major, and not
 * older; for a 0.x major the minor is pinned too, as npm does). Anything else is refused, never guessed at.
 */
export function satisfiesCoreApi(range: string, version: string = CORE_API_VERSION): boolean {
  const v = version.match(SEMVER);
  if (!v) throw new Error(`core API version "${version}" is not x.y.z`);
  const caret = range.startsWith('^');
  const r = (caret ? range.slice(1) : range).match(SEMVER);
  if (!r) throw new Error(`coreApi range "${range}" is not x.y.z or ^x.y.z`);
  const [vM, vm, vp] = v.slice(1).map(Number);
  const [rM, rm, rp] = r.slice(1).map(Number);
  if (!caret) return vM === rM && vm === rm && vp === rp;
  if (vM !== rM) return false;
  if (rM === 0 && vm !== rm) return false;
  return vm > rm || (vm === rm && vp >= rp);
}

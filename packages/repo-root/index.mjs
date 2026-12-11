/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * @neleus/repo-root — the ONE way a module finds the repo root.
 *
 * WHY THIS EXISTS. A module that computes the repo root by counting "../.." from its own location is
 * BROKEN BY A MOVE, NOT RENAMED. tsc stays clean, eslint stays clean, the load-bearing import check
 * stays clean — because `path.join(ROOT, 'secrets', 'grc-api-key')` is a DATA path, not an import
 * specifier, and static checks do not look at data paths.
 *
 * It is not hypothetical: a script moved one directory deeper with its climb left unchanged resolves
 * ROOT to <repo>/tools and reads tools/secrets/grc-api-key, which does not exist, while every static
 * check stays green.
 *
 * THE DESIGN RULE: FAIL LOUD, NEVER GUESS. A resolver that falls back to process.cwd(), or returns
 * null for the caller to handle, or picks the nearest package.json, converts an UNKNOWN into a
 * confident answer, and the caller breaks silently rather than throwing on line one.
 * Every path out of this module either returns a
 * directory that provably contains the marker, or throws.
 *
 * A SECOND, QUIETER WIN. Callers reach this module through an IMPORT specifier. If a future move
 * breaks that specifier, module resolution fails immediately and loudly, on the first run. So adopting
 * this resolver converts a silent data-path
 * failure into a loud import failure — which is the whole point, and is true even before workspaces
 * make it resolvable by package name.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The marker file that identifies the repo root. Exactly one of these exists in the tree. */
export const MARKER = '.neleus-root';

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));

function hasMarker(dir) {
  return fs.existsSync(path.join(dir, MARKER));
}

/** Walk up from `start` looking for the marker. Returns every directory tried, for the error message. */
function walkUp(start) {
  const tried = [];
  let dir = path.resolve(start);
  for (;;) {
    tried.push(dir);
    if (hasMarker(dir)) return { root: dir, tried };
    const parent = path.dirname(dir);
    if (parent === dir) return { root: null, tried };
    dir = parent;
  }
}

let cached = null;

/**
 * Resolve the repo root.
 *
 * Order, and it matters:
 *   1. NELEUS_ROOT if set — VALIDATED against the marker, or throw. This is the child-process contract
 *      (apps/desktop/main/main.cjs spawns children with four different cwds, so cwd is meaningless) and the escape
 *      hatch for a packaged install. An env var pointing at the wrong tree is worse than an unset one,
 *      so it is never trusted on faith.
 *   2. Walk up from this module's own location to the marker.
 *   3. Throw, naming the start directory and every directory tried.
 *
 * @param {{from?: string}} [opts] `from` overrides the walk's starting directory. Used by the refusal
 *   tests, which must be able to start somewhere that has no marker above it — walking up from this
 *   module's real location would always find the real root and prove nothing.
 * @returns {string} absolute path to the repo root
 */
export function repoRoot(opts = {}) {
  const { from } = opts;
  if (from === undefined && cached) return cached;

  const env = process.env.NELEUS_ROOT;
  if (env) {
    const abs = path.resolve(env);
    if (!hasMarker(abs)) {
      throw new Error(
        `NELEUS_ROOT_INVALID: NELEUS_ROOT=${env} resolves to ${abs}, which contains no ${MARKER}. ` +
          `Refusing to use it — a root that points at the wrong tree fails silently downstream, ` +
          `which is the failure this resolver exists to prevent.`,
      );
    }
    if (from === undefined) cached = abs;
    return abs;
  }

  const start = from ?? SELF_DIR;
  const { root, tried } = walkUp(start);
  if (!root) {
    throw new Error(
      `NELEUS_ROOT_NOT_FOUND: no ${MARKER} found walking up from ${path.resolve(start)}.\n` +
        `Tried:\n${tried.map((d) => `  ${d}`).join('\n')}\n` +
        `Set NELEUS_ROOT to the repo root, or restore the ${MARKER} marker. ` +
        `Deliberately NOT falling back to process.cwd() — a guessed root is the bug, not the fix.`,
    );
  }
  if (from === undefined) cached = root;
  return root;
}

/** Join segments onto the repo root. `fromRepoRoot('secrets', 'grc-api-key')`. */
export function fromRepoRoot(...segments) {
  return path.join(repoRoot(), ...segments);
}

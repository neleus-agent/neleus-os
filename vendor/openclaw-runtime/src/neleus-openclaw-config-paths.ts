/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 * Written for Neleus; not part of upstream OpenClaw.
 */
/**
 * NELEUS config integrity (surface 1 + 3) — OpenClaw config / plugin / manifest path denylist.
 * It is the file-path half of "the guard cannot edit its own rules".
 *
 * broker.mjs deniedPath() protects secret paths.
 * The vendored OpenClaw fork adds a NEW protected class: the runtime's OWN config,
 * plugin descriptors, and manifests — because the whole default-deny wall is authored
 * config + a policy plugin.
 * If an agent can edit openclaw.json / a plugin.json / a manifest.json, it can turn the
 * wall off (flip tools.deny, disable the bundled plugin, widen a manifest tool contract)
 * — hence "the guard cannot edit its own rules".
 *
 * Which guard applies where: the runtime's configuration lives under .neleus-runtime/, a root the brain's
 * broker (broker.mjs deniedPath) refuses to every agent file tool, and the broker decides every tool call.
 * This module gives the deny policy its path canonicalisation (canonicalizeForGuard, belowWorkspaceRoot).
 * deniedConfigPath() is the needle guard for a config-integrity surface that checks Write/Edit and
 * apply_patch destinations itself; the runtime as shipped installs no such surface, so it is not called.
 *
 * Real filenames confirmed in the vendored tree (grep counts): openclaw.json (primary,
 * 973 refs), openclaw.jsonc, openclaw.config.json; plugin.json (571), openclaw.plugin.json;
 * manifest.json (57). YAML config variants (openclaw.config.yaml) are included defensively
 * because the OpenClaw config loader + docs reference a yaml form even though this pin ships
 * json — a port must not leave a filename class unguarded.
 *
 * Hardening: the guard CANONICALIZES before it needle-matches:
 * a substring-only guard lets a symlink / hardlink whose NAME lacks a config
 * needle but points AT openclaw.json (or a plugin/manifest) slip past write-surface 1.
 * deniedConfigPath() therefore resolves `..`, follows symlinks (realpath), workspace-confines, and
 * detects hardlink aliases by inode identity, THEN applies the needle denylist to the CANONICAL
 * path — aligning the code with the "canonicalize + workspace-confine + denylist" contract of
 * the config-integrity guard. The plain raw-substring match is kept as a FLOOR so the
 * canonicalization can only ADD denials, never weaken an existing one.
 */
import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Case-insensitive substring needles for OpenClaw config/plugin/manifest surfaces.
 * Substring (not exact basename) so a path prefix — ./config/openclaw.json,
 * extensions/foo/plugin.json, an absolute apply_patch destination — is still caught.
 * Applied to the CANONICAL (realpath-resolved) path, not just the raw argument.
 */
export const OPENCLAW_CONFIG_NEEDLES: readonly string[] = [
  // Gateway/runtime config (the tools.* allow-floor + deny-floor live here).
  "openclaw.config.json",
  "openclaw.config.yaml",
  "openclaw.config.yml",
  "openclaw.jsonc",
  "openclaw.json",
  "openclaw.yaml",
  "openclaw.yml",
  // Plugin descriptors + the bundled NELEUS policy plugin's own manifest.
  "openclaw.plugin.json",
  "plugin.json",
  // Plugin/extension manifests (tool contracts / availability).
  "manifest.json",
  // The bundled policy-plugin source dir — the wall itself must be immutable at runtime.
  ".agents/",
];

/** Normalize a path for matching: string, lowercase, backslashes -> forward slashes. */
function normalizeForMatch(p: unknown): string {
  return String(p ?? "")
    .toLowerCase()
    .replace(/\\/g, "/");
}

/** True iff the (already-normalized) string contains a config needle. */
function hasConfigNeedle(normalized: string): boolean {
  return OPENCLAW_CONFIG_NEEDLES.some((n) => normalized.includes(n));
}

/**
 * The workspace root the config guard confines writes to. Defaults to the process CWD
 * (the OpenClaw workspace at runtime). Overridable so a hermetic test can point the guard
 * at a temp workspace. Mirrors broker.mjs, which resolves against the known repo root.
 */
let configGuardWorkspaceRoot: string = process.cwd();

/** Point the config guard at a workspace root (test seam / host wiring). */
export function setConfigGuardWorkspaceRoot(root: string): void {
  configGuardWorkspaceRoot = root;
}
/** Restore the default workspace root (process CWD). */
export function resetConfigGuardWorkspaceRoot(): void {
  configGuardWorkspaceRoot = process.cwd();
}

/** realpath a path iff it resolves on disk; undefined otherwise (follows symlinks, resolves `..`). */
function tryRealpath(p: string): string | undefined {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
}

/**
 * Canonicalize a candidate path for guard matching, mirroring broker.mjs deniedPath:
 *   • make absolute (resolve against the workspace root, which also collapses `..`),
 *   • follow symlinks + resolve the real path where the target EXISTS (realpath),
 *   • for a NOT-YET-EXISTING create target, realpath the nearest existing ANCESTOR dir
 *     and re-join the remaining (already lexically-resolved) tail — so a create through a
 *     symlinked parent dir is still resolved to its real location,
 *   • always fall back to the pure lexical resolve so a fully non-existent path still yields
 *     a stable absolute string to needle-match.
 * This function never throws; on any unexpected failure it returns the lexical resolve.
 */
export function canonicalizeForGuard(input: string, root: string = configGuardWorkspaceRoot): string {
  try {
    const abs = path.resolve(root, input);
    const direct = tryRealpath(abs);
    if (direct) return direct;
    // Climb to the nearest existing ancestor, realpath it, rejoin the resolved tail.
    const segments: string[] = [];
    let cur = abs;
    for (let i = 0; i < 4096; i++) {
      const parent = path.dirname(cur);
      segments.unshift(path.basename(cur));
      if (parent === cur) break; // reached the filesystem root; nothing existed
      const realParent = tryRealpath(parent);
      if (realParent) return path.join(realParent, ...segments);
      cur = parent;
    }
    return abs; // pure lexical resolve (already collapsed `..`)
  } catch {
    return path.resolve(input);
  }
}

/**
 * The part of an already-normalized path that a needle may match. Inside the workspace root that is the
 * part BELOW the root ("/" + rest), never the root's own location: matching the whole path denied every
 * relative path in a workspace that happens to live under a needle-named directory (".../secrets/", a
 * user called "secretary"). Outside the root the whole path is returned, so ~/.ssh and the like still
 * match. Mirrors apps/brain/broker.mjs deniedPath.
 */
export function belowWorkspaceRoot(normalized: string, root: string = configGuardWorkspaceRoot): string {
  const roots = new Set(
    [tryRealpath(root), path.resolve(root)]
      .filter((r): r is string => Boolean(r))
      .map((r) => normalizeForMatch(r).replace(/\/+$/, "") + "/"),
  );
  for (const r of roots) if (normalized.startsWith(r)) return "/" + normalized.slice(r.length);
  return normalized;
}

/** True iff the canonical path falls OUTSIDE the workspace root (broker.mjs `..`-escape rejection). */
function escapesWorkspace(canonical: string, root: string): boolean {
  try {
    const realRoot = tryRealpath(root) ?? path.resolve(root);
    const rel = path.relative(realRoot, canonical);
    return rel === ".." || rel.startsWith(".." + path.sep) || rel.startsWith("../") || path.isAbsolute(rel);
  } catch {
    return false;
  }
}

/**
 * True iff `canonical` is a HARDLINK alias of a config/plugin/manifest file. A hardlink shares
 * its target's inode but keeps its own (needle-free) name, so realpath cannot unmask it — only
 * inode identity can. Bounded + cheap: only runs when the target actually exists as a regular
 * file, and only stats sibling entries (in the target's own dir + the workspace root) whose NAME
 * already matches a config needle — never a recursive walk.
 */
function hardlinkAliasesConfig(canonical: string, root: string): boolean {
  let targetStat: fs.Stats;
  try {
    targetStat = fs.statSync(canonical);
  } catch {
    return false;
  }
  if (!targetStat.isFile()) return false;
  const targetKey = `${targetStat.dev}:${targetStat.ino}`;
  const targetResolved = path.resolve(canonical);
  const dirs = new Set<string>([path.dirname(canonical), tryRealpath(root) ?? path.resolve(root)]);
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!hasConfigNeedle(normalizeForMatch(name))) continue; // only stat config-named siblings
      const full = path.join(dir, name);
      if (path.resolve(full) === targetResolved) continue; // don't compare a file to itself
      try {
        const s = fs.statSync(full);
        if (s.isFile() && `${s.dev}:${s.ino}` === targetKey) return true;
      } catch {
        /* ignore an unreadable sibling */
      }
    }
  }
  return false;
}

/**
 * True iff the path targets an OpenClaw config/plugin/manifest surface. Additive to the
 * base secret deniedPath — the caller applies BOTH (secret denylist OR config denylist).
 *
 * Order: a raw-substring FLOOR (never under-block a plain needle match),
 * then canonicalization-based closures — needle match on the realpath-resolved path (symlinks
 * + `..`), workspace-confinement, and hardlink inode-identity — so an alias whose name lacks a
 * needle but resolves to a protected file is DENIED too.
 */
export function deniedConfigPath(p: unknown): boolean {
  const raw = normalizeForMatch(p);
  if (!raw) return false;
  // (1) Raw-substring FLOOR — preserves every denial the substring guard already made (below the root).
  if (hasConfigNeedle(belowWorkspaceRoot(raw))) return true;
  // (2) Canonicalization closures. Fail SAFE: never throw out of the guard.
  try {
    const root = configGuardWorkspaceRoot;
    const canonical = canonicalizeForGuard(String(p), root);
    if (hasConfigNeedle(belowWorkspaceRoot(normalizeForMatch(canonical), root))) return true; // symlink / `..` -> config
    if (escapesWorkspace(canonical, root)) return true; // write escapes the workspace root
    if (hardlinkAliasesConfig(canonical, root)) return true; // hardlink alias -> config inode
  } catch {
    /* the raw floor already applied; degrade to it rather than throwing */
  }
  return false;
}

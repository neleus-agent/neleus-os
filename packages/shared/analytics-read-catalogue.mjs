/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The analytics-read connector's CLOSED read catalogue — ONE source of truth, imported by the connector
// (runtime registration), the brain's broker (gating: auto-allow the read set, fail-closed on anything else)
// and the in-process server. Plain ESM JS so the .mjs brain and the .ts connector share it with no drift.
// Connector import: unbundled, ESM, node builtins only (packages/shared/README.md).
// This surface is READ-ONLY by construction: there is NO write/mutation op here, and the broker hard-denies
// any mcp__analytics-read__ tool whose bare name is not in this set (default-deny).
//
// THE CORE READS are the three below. An installed extension may ADD reads, as data only: a file
// `<kind>/<name>/brain/analytics-read.json` holding [{ name, description, route, params, raw? }], where every
// entry is one GET on the sidecar with optional query parameters. Data, not code: an extension cannot put a
// write here, because the only thing an entry can do is a GET.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import moduleVerify from './module-verify.cjs';

// Bare op names (the tool names, minus the mcp__analytics-read__ prefix). Every one is a governed-vault
// READ routed through the sidecar as the acting agent (so its read scope + field masking apply).
export const ANALYTICS_READ_CORE_OPS = [
  'read_nodes',                 // GET /api/nodes?search=&domainCode=&limit=
  'read_node',                  // GET /api/nodes/:id
  'read_graph',                 // GET /api/graph
];

const PARAM_TYPES = new Set(['string', 'integer', 'number']);

/** The folder that holds apps/: found by walking up from `start` to the root marker. */
function findRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.neleus-root'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The tree judged: NELEUS_EXTENSION_ROOT only when this core is a development tree (as the brain loader rules). */
function defaultRoot() {
  const core = findRoot(path.dirname(fileURLToPath(import.meta.url))) || findRoot(process.cwd());
  return process.env.NELEUS_EXTENSION_ROOT && core && fs.existsSync(path.join(core, moduleVerify.DEV_MARKER)) ? process.env.NELEUS_EXTENSION_ROOT : core;
}

/** One extension's declared reads, validated as a whole. Throws on the first malformed entry. */
function readsOf(file, taken) {
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(list)) throw new Error('must be a list of reads');
  const mine = [];
  for (const r of list) {
    if (!/^read_[a-z0-9_]+$/.test(r?.name ?? '') || !/^\/api\/[A-Za-z0-9/_-]+$/.test(r?.route ?? '') || typeof r.description !== 'string') throw new Error(`malformed read "${r?.name}"`);
    for (const [k, v] of Object.entries(r.params ?? {})) if (!/^[A-Za-z][A-Za-z0-9]*$/.test(k) || !PARAM_TYPES.has(v?.type)) throw new Error(`read "${r.name}" has a malformed parameter "${k}"`);
    if (ANALYTICS_READ_CORE_OPS.includes(r.name) || taken.has(r.name) || mine.some((x) => x.name === r.name)) throw new Error(`read "${r.name}" is declared twice`);
    mine.push({ name: r.name, description: r.description, route: r.route, params: r.params ?? {}, raw: r.raw === true });
  }
  return mine;
}

/**
 * The reads installed extensions declare: [{ name, description, route, params, raw }]. A file with any malformed
 * entry contributes NO read (never a partial set: a catalogue that silently drops single entries is one nobody can
 * trust), and the reason is written to stderr, the connector's and the brain's log. A bad extension file never takes
 * down the core reads or the broker that imports this module: they keep working without that extension's reads.
 * `onSkip(file, reason)` replaces the log line (tests).
 */
export function extensionAnalyticsReads(root = defaultRoot(), { onSkip = (file, reason) => console.error(`[analytics-read] skipped the reads of ${file}: ${reason}`) } = {}) {
  const out = [];
  if (!root) return out;
  let exts;
  // Only folders the module verifier lets load (module-verify.cjs): a refused extension declares no read.
  try { exts = moduleVerify.loadableExtensions(root); } catch (e) { onSkip(root, `the extensions could not be listed: ${e.message}`); return out; }
  for (const ext of exts) {
    const file = path.join(ext.dir, 'brain', 'analytics-read.json');
    if (!fs.existsSync(file)) continue;
    try { out.push(...readsOf(file, new Set(out.map((x) => x.name)))); } catch (e) { onSkip(file, e.message); }
  }
  return out;
}

export const ANALYTICS_READ_OPS = [...ANALYTICS_READ_CORE_OPS, ...extensionAnalyticsReads().map((r) => r.name)];

const withPrefix = (ops) => ops.map((o) => `mcp__analytics-read__${o}`);
export const ANALYTICS_READ = withPrefix(ANALYTICS_READ_OPS);

const READ_SET = new Set(ANALYTICS_READ_OPS);
/** True iff `op` (bare or mcp__analytics-read__-prefixed) is in the closed read set. Unknown → false (fail-closed). */
export function isAnalyticsReadOp(op) {
  return READ_SET.has(String(op ?? '').replace(/^mcp__analytics-read__/, ''));
}

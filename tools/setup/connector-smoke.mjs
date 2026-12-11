#!/usr/bin/env node
/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The core connectors' start smoke: spawn a BUILT connector (catalogue/connectors/<name>/dist/index.js)
 * over stdio the way the runtime does, send initialize and tools/list, and require the tools the runtime promises.
 * A connector that exits, answers wrongly or stays silent fails with its own stderr.
 *
 *   node tools/setup/connector-smoke.mjs [name ...]      (default: every core connector)
 *
 * Used by setup (step 2, also under --check) and by the analytics-read and grc-write `npm test`.
 */
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { probeStdio, inheritedEnv, expectedTools, CORE_CONNECTORS } from '../../packages/shared/mcp-stdio-probe.mjs';

// The probe itself lives in packages/shared, the one copy the brain's runtime connector health also runs.
export { CORE_CONNECTORS, expectedTools, inheritedEnv };

/** The environment the runtime gives each core connector, with a dead loopback port (9, discard) wherever it would
 *  give a live service: tools/list needs no sidecar, no key and no brain, and the smoke proves it. */
export function connectorEnv(name) {
  const env = inheritedEnv();
  const own = {
    'analytics-read': { NELEUS_ANALYTICS_ACTING_AGENT: 'Neleus', NELEUS_SIDECAR_URL: 'http://127.0.0.1:9' },
    'grc-write': { NELEUS_SIDECAR_URL: 'http://127.0.0.1:9' },
    delegate: { NELEUS_DELEGATE_URL: 'http://127.0.0.1:9/internal/delegate', NELEUS_DELEGATE_TOKEN_FILE: path.join(os.tmpdir(), 'neleus-smoke-no-token') },
    llm: { NELEUS_SIDECAR_URL: 'http://127.0.0.1:9' },
  }[name] || {};
  return { ...env, ...own };
}

/** Start one built connector entry (node <entry>) and list its tools: probeStdio, with the default 10 s timeout. */
export function smokeStart({ entry, expect, env = {}, cwd, timeoutMs }) {
  return probeStdio({ args: [entry], expect, env, cwd, timeoutMs });
}

/** Smoke one core connector of the tree at `root`. */
export async function smokeConnector(root, name, { timeoutMs } = {}) {
  let expect;
  try { expect = await expectedTools(root, name); } catch (e) { return { name, ok: false, tools: [], missing: [], detail: `expected tools unknown: ${e.message}`, stderr: '' }; }
  const entry = path.join(root, 'catalogue', 'connectors', name, 'dist', 'index.js');
  return { name, expect, ...(await smokeStart({ entry, expect, env: connectorEnv(name), cwd: root, timeoutMs })) };
}

/** Smoke several core connectors, one after the other. */
export async function smokeConnectors(root, names = CORE_CONNECTORS, opts = {}) {
  const out = [];
  for (const n of names) out.push(await smokeConnector(root, n, opts));
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const { repoRoot } = await import('../../packages/repo-root/index.mjs');
  const names = process.argv.slice(2);
  const results = await smokeConnectors(repoRoot(), names.length ? names : CORE_CONNECTORS);
  for (const r of results) {
    console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.name}: ${r.detail}${r.ok ? ` (${r.tools.join(', ')})` : ''}`);
    if (!r.ok && r.stderr) console.log(r.stderr.split('\n').map((l) => `    | ${l}`).join('\n'));
  }
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

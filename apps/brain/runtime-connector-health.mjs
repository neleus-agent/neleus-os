/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The sovereign runtime's MCP servers, checked: a connector that does not start must be loud. The runtime drops a stdio server that fails to
// start and still offers the other tools, so a broken vault read connector looked like an agent that "cannot find"
// data. The brain starts each declared server itself, as the generated config declares it (same command, args and env,
// plus the OS variables the runtime's stdio transport adds), and lists its tools: once at brain start, again at every
// gateway boot, and at the start of each turn for the servers that are down (all of them once the last full check is
// a minute old), so a rebuilt connector stops being reported and a fresh failure is seen. A failure is loud:
// /api/health names it with its error, the turn states it in the chat, the model is told which capability is missing
// (never the error text, which can carry paths and user names), and the broker audit records it.
// The probe is packages/shared/mcp-stdio-probe.mjs: tools/ does not ship in the packaged desktop build.
import path from 'node:path';
import { probeStdio, expectedTools, inheritedEnv } from '../../packages/shared/mcp-stdio-probe.mjs';

/** What the user loses when a runtime server is down, by its runtime server name. */
const WHAT = {
  'analytics-read': 'the vault read tool',
  'neleus-grc': 'the vault write tools',
  'neleus-delegate': 'the delegation tool',
};

/** A full re-check is due once the last one is this old. */
export const FULL_RECHECK_MS = 60000;

let state = { checkedAt: null, servers: {}, specs: {}, missing: {} };

/** The connector folder a declared stdio server runs from (catalogue/connectors/<name>/dist/index.js), or null. */
function connectorOf(spec) {
  for (const arg of spec?.args || []) {
    if (typeof arg !== 'string' || arg.startsWith('-')) continue;
    const parts = path.resolve(arg).split(path.sep);
    const i = parts.lastIndexOf('connectors');
    if (i > 0 && parts[i - 1] === 'catalogue' && parts[i + 2] === 'dist') return parts[i + 1];
  }
  return null;
}

/** One server's check. Never rejects. A spec with no command is not a stdio server: recorded, not probed. */
async function checkOne(spec, { root, probe, expect, timeoutMs }) {
  if (!spec?.command) return { ok: true, probed: false, connector: null, tools: [], detail: 'not a stdio server, not probed' };
  const connector = connectorOf(spec);
  let want = [];
  if (connector) {
    try { want = await expect(root, connector); }
    catch (e) { return { ok: false, probed: false, connector, tools: [], detail: `its expected tools are unknown: ${e.message}` }; }
  }
  let r;
  try { r = await probe({ command: spec.command, args: spec.args || [], expect: want, env: { ...inheritedEnv(), ...(spec.env || {}) }, cwd: root, timeoutMs }); }
  catch (e) { r = { ok: false, tools: [], detail: `probe failed: ${e.message}`, stderr: '' }; }
  const lastErr = (r.stderr || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => /error/i.test(l)).pop();
  return { ok: !!r.ok, probed: true, connector, tools: r.tools || [], detail: r.ok ? r.detail : [r.detail, lastErr].filter(Boolean).join(': ') };
}

/** A core server that could not be declared (its key is missing): down, never probed, until the next declaration. */
const notDeclared = (detail) => ({ ok: false, probed: false, connector: null, tools: [], detail });

/**
 * Check every declared server and make the result the recorded state. Never rejects: a probe that cannot run is a
 * failure of that server. `missing` ({ name: detail }) names the core servers that could not be declared at all
 * (no key provisioned): they are recorded as down, so health and the turn report them like a server that crashed.
 * `probe` and `expect` are injectable for tests.
 */
export async function probeRuntimeServers(servers, { root, probe = probeStdio, expect = expectedTools, timeoutMs, missing = {} } = {}) {
  const specs = { ...(servers || {}) };
  const out = {};
  await Promise.all(Object.entries(specs).map(async ([name, spec]) => { out[name] = await checkOne(spec, { root, probe, expect, timeoutMs }); }));
  const absent = Object.fromEntries(Object.entries(missing || {}).filter(([name]) => !(name in specs)));
  for (const [name, detail] of Object.entries(absent)) out[name] = notDeclared(detail);
  state = { checkedAt: new Date().toISOString(), servers: out, specs, missing: absent };
  return state;
}

/**
 * At the start of a turn: re-check the servers that are down, or all of them once the last full check is older than
 * maxAgeMs. Uses the specs of the last full check; does nothing before the first one. Never rejects.
 */
export async function refreshRuntimeServers({ root, probe = probeStdio, expect = expectedTools, timeoutMs, maxAgeMs = FULL_RECHECK_MS, now = Date.now() } = {}) {
  if (!state.checkedAt) return state;
  if (now - Date.parse(state.checkedAt) >= maxAgeMs) return probeRuntimeServers(state.specs, { root, probe, expect, timeoutMs, missing: state.missing });
  const down = Object.entries(state.servers).filter(([n, s]) => !s.ok && !(n in state.missing)).map(([n]) => n);
  if (!down.length) return state;
  const again = {};
  await Promise.all(down.map(async (name) => { again[name] = await checkOne(state.specs[name], { root, probe, expect, timeoutMs }); }));
  state = { ...state, servers: { ...state.servers, ...again } };
  return state;
}

/** For /api/health: when the servers were last checked, each one's result, and the names of those that failed. */
export function runtimeConnectorHealth() {
  const failed = Object.entries(state.servers).filter(([, s]) => !s.ok).map(([n]) => n);
  return { checkedAt: state.checkedAt, ok: state.checkedAt ? failed.length === 0 : null, failed, servers: state.servers };
}

/** The servers that failed their last check: [{ name, what, detail }]. */
export function runtimeConnectorFailures() {
  return Object.entries(state.servers).filter(([, s]) => !s.ok).map(([name, s]) => ({ name, what: WHAT[name] || `the ${name} tools`, detail: s.detail }));
}

/** One line per failed server, for the chat. */
export function connectorDownNotice(failures) {
  return failures.map((f) => `${f.what[0].toUpperCase()}${f.what.slice(1)} is unavailable (${f.name}): ${f.detail}`).join('\n');
}

/** For the model: WHICH capability is missing, so it says it cannot read instead of reporting that nothing was found.
 *  Never the error detail: stderr can carry absolute paths and the user's name, and the model is not where they go. */
export function connectorDownPrompt(failures) {
  return [
    'TOOLS UNAVAILABLE IN THIS TURN. These connectors failed to start, so their tools are not offered:',
    ...failures.map((f) => `- ${f.what} (${f.name})`),
    'Tell the user plainly which capability is unavailable before anything else. Never present a missing read as an empty result or as "nothing found".',
  ].join('\n');
}

/** Test seam: reset the recorded state. */
export function _resetConnectorHealth() { state = { checkedAt: null, servers: {}, specs: {}, missing: {} }; }

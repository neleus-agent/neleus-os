/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// A runtime connector that does not start is loud: health names it, the turn's notice and the
// model's note state it, and the broker audit records it. The servers here are small scripts in a temp tree laid
// out like catalogue/connectors/<name>/dist/index.js; no built connector and no gateway are needed.
// Run: node --test apps/brain/runtime-connector-health.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  probeRuntimeServers, refreshRuntimeServers, FULL_RECHECK_MS, runtimeConnectorHealth, runtimeConnectorFailures, connectorDownNotice, connectorDownPrompt, _resetConnectorHealth,
} from './runtime-connector-health.mjs';

process.env.NELEUS_AUDIT_KEY ||= Buffer.from([...Array(32).keys()]).toString('hex');
const { createBroker } = await import('./broker.mjs');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-connector-health-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function connector(name, body) {
  const entry = path.join(root, 'catalogue', 'connectors', name, 'dist', 'index.js');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, body);
  return { transport: 'stdio', command: process.execPath, args: [entry], env: {} };
}

const LISTS_GRC = `
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
    const r = m.method === 'initialize' ? { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 't', version: '0' } }
      : m.method === 'tools/list' ? { tools: [{ name: 'grc_create_node', inputSchema: { type: 'object' } }] } : null;
    if (r) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: r }) + '\\n');
  }
});
`;
const CRASHES = `throw new Error('Dynamic require of "crypto" is not supported');\n`;
const expect = async (_root, name) => (name === 'grc-write' ? ['grc_create_node'] : ['read_nodes']);

test('before any gateway boot, health says the connectors were not checked yet', () => {
  _resetConnectorHealth();
  assert.deepEqual(runtimeConnectorHealth(), { checkedAt: null, ok: null, failed: [], servers: {} });
  assert.deepEqual(runtimeConnectorFailures(), []);
});

test('a declared server that crashes at start is named in health, with its error; one that lists its tools is ok', async () => {
  _resetConnectorHealth();
  await probeRuntimeServers({
    'analytics-read': connector('analytics-read', CRASHES),
    'neleus-grc': connector('grc-write', LISTS_GRC),
  }, { root, expect });
  const h = runtimeConnectorHealth();
  assert.equal(h.ok, false);
  assert.deepEqual(h.failed, ['analytics-read']);
  assert.equal(h.servers['neleus-grc'].ok, true);
  assert.equal(h.servers['analytics-read'].connector, 'analytics-read');
  assert.match(h.servers['analytics-read'].detail, /exited \(code 1\) before listing its tools: Error: Dynamic require of "crypto" is not supported/);
});

test('the local notice says the vault read tool is unavailable and why; the model note names only the capability', () => {
  const down = runtimeConnectorFailures();
  assert.equal(down.length, 1);
  const notice = connectorDownNotice(down);
  assert.match(notice, /^The vault read tool is unavailable \(analytics-read\): exited/);
  const note = connectorDownPrompt(down);
  assert.match(note, /TOOLS UNAVAILABLE IN THIS TURN/);
  assert.match(note, /- the vault read tool \(analytics-read\)$/m);
  assert.match(note, /Never present a missing read as an empty result/);
  // The error text (stderr: absolute paths, the user's name) never reaches the model.
  assert.doesNotMatch(note, /exited|Dynamic require|crypto/);
  assert.ok(!note.includes(root), 'no path of the install reaches the model');
});

test('a connector whose expected tools cannot be known is recorded as down, not probed with an empty list', async () => {
  _resetConnectorHealth();
  await probeRuntimeServers({ 'neleus-grc': connector('grc-write', LISTS_GRC) }, { root, expect: async () => { throw new Error('malformed read "x"'); } });
  assert.deepEqual(runtimeConnectorHealth().failed, ['neleus-grc']);
  assert.match(runtimeConnectorFailures()[0].detail, /its expected tools are unknown: malformed read "x"/);
});

test('a spec is started as the runtime would: its own command and args, a leading flag included; no command is not probed', async () => {
  _resetConnectorHealth();
  const spec = connector('grc-write', LISTS_GRC);
  await probeRuntimeServers({
    'neleus-grc': { ...spec, args: ['--no-warnings', spec.args[0]] },
    remote: { transport: 'http', url: 'http://127.0.0.1:9/mcp' },
  }, { root, expect });
  const h = runtimeConnectorHealth();
  assert.equal(h.ok, true, JSON.stringify(h.servers));
  assert.equal(h.servers['neleus-grc'].connector, 'grc-write', 'the connector is found past the flag, so its tools are still required');
  assert.equal(h.servers.remote.probed, false);
});

test('a turn re-checks the down servers: a rebuilt connector stops being reported', async () => {
  _resetConnectorHealth();
  const spec = connector('analytics-read', CRASHES);
  await probeRuntimeServers({ 'analytics-read': spec }, { root, expect });
  assert.deepEqual(runtimeConnectorHealth().failed, ['analytics-read']);
  fs.writeFileSync(spec.args[0], LISTS_GRC.replace('grc_create_node', 'read_nodes')); // "rebuilt"
  await refreshRuntimeServers({ root, expect });
  assert.equal(runtimeConnectorHealth().ok, true);
});

test('a turn sees a fresh failure once the last full check has expired', async () => {
  _resetConnectorHealth();
  const spec = connector('grc-write', LISTS_GRC);
  await probeRuntimeServers({ 'neleus-grc': spec }, { root, expect });
  fs.writeFileSync(spec.args[0], CRASHES); // broken after the check
  await refreshRuntimeServers({ root, expect }); // within the window: an up server is not re-checked
  assert.equal(runtimeConnectorHealth().ok, true);
  await refreshRuntimeServers({ root, expect, now: Date.now() + FULL_RECHECK_MS });
  assert.deepEqual(runtimeConnectorHealth().failed, ['neleus-grc']);
});

test('a server that lists its tools but not the expected ones fails', async () => {
  _resetConnectorHealth();
  await probeRuntimeServers({ 'neleus-grc': connector('grc-write', LISTS_GRC) }, { root, expect: async () => ['grc_set_status'] });
  assert.deepEqual(runtimeConnectorHealth().failed, ['neleus-grc']);
  assert.match(runtimeConnectorFailures()[0].detail, /does not list grc_set_status/);
});

test('a core server left out for a missing key is down in health, the notice and the model note, and stays down', async () => {
  _resetConnectorHealth();
  const missing = { 'analytics-read': 'not provisioned: its key (secrets/analytics-read-key) is missing; run npm run setup' };
  await probeRuntimeServers({ 'neleus-grc': connector('grc-write', LISTS_GRC) }, { root, expect, missing });
  const h = runtimeConnectorHealth();
  assert.equal(h.ok, false);
  assert.deepEqual(h.failed, ['analytics-read']);
  assert.equal(h.servers['analytics-read'].probed, false);
  const down = runtimeConnectorFailures();
  assert.match(connectorDownNotice(down), /vault read tool is unavailable \(analytics-read\): not provisioned/);
  assert.match(connectorDownPrompt(down), /- the vault read tool \(analytics-read\)/);
  await refreshRuntimeServers({ root, expect }); // a down re-check does not turn a missing server into "not a stdio server, ok"
  assert.deepEqual(runtimeConnectorHealth().failed, ['analytics-read']);
  await refreshRuntimeServers({ root, expect, now: Date.now() + FULL_RECHECK_MS }); // nor does a full re-check
  assert.deepEqual(runtimeConnectorHealth().failed, ['analytics-read']);
});

test('a missing entry for a server that IS declared is ignored: the probe decides', async () => {
  _resetConnectorHealth();
  await probeRuntimeServers({ 'neleus-grc': connector('grc-write', LISTS_GRC) }, { root, expect, missing: { 'neleus-grc': 'stale' } });
  assert.equal(runtimeConnectorHealth().ok, true);
});

test('all servers up: health ok, no failures, no notice', async () => {
  _resetConnectorHealth();
  await probeRuntimeServers({ 'neleus-grc': connector('grc-write', LISTS_GRC) }, { root, expect });
  assert.equal(runtimeConnectorHealth().ok, true);
  assert.deepEqual(runtimeConnectorFailures(), []);
});

test('a connector-down line lands in the broker audit chain', async () => {
  const b = createBroker({ ROOT: path.join(root, 'broker'), sse: () => {}, allowedTools: [] });
  await b.auditConnectorDown({ server: 'analytics-read', detail: 'exited (code 1) before listing its tools', chatSessionKey: 'chat-1' });
  const row = b.auditTail(5).pop();
  assert.equal(row.decision, 'CONNECTOR-DOWN');
  assert.equal(row.target, 'analytics-read');
  assert.equal(row.tool, 'mcp__analytics-read__*');
  assert.equal(row.chatSessionKey, 'chat-1');
  assert.match(row.note, /exited \(code 1\)/);
  assert.ok(row.entryHash && row.prevHash, 'it is in the hash chain');
});

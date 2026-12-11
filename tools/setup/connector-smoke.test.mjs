/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The connector start smoke passes a server that lists its tools and fails every other way.
// Hermetic: the servers are small scripts written to a temp folder; no built connector is needed.
// Run: node --test tools/setup/connector-smoke.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { smokeStart, connectorEnv } from './connector-smoke.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-smoke-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A stdio JSON-RPC server that answers initialize and tools/list with `tools`. */
function server(file, tools, { prelude = '' } = {}) {
  const p = path.join(dir, file);
  fs.writeFileSync(p, `${prelude}
let buf = '';
process.stdin.on('data', (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
    if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 't', version: '0' } } }) + '\\n');
    if (m.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { tools: ${JSON.stringify(tools.map((name) => ({ name, inputSchema: { type: 'object' } })))} } }) + '\\n');
  }
});
`);
  return p;
}

test('a server that answers and exits at once still passes: stdout is drained after the exit', async () => {
  // The answer to tools/list and process.exit in the same tick: the parent can see 'exit' before the last line.
  const p = server('quick.mjs', ['a']);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace("+ '\\n');\n  }", "+ '\\n');\n    if (m.method === 'tools/list') process.exit(0);\n  }"));
  assert.match(fs.readFileSync(p, 'utf8'), /process\.exit\(0\)/, 'the fixture exits right after answering');
  const r = await smokeStart({ entry: p, expect: ['a'] });
  assert.equal(r.ok, true, r.detail);
});

test('a server that lists every expected tool passes', async () => {
  const r = await smokeStart({ entry: server('good.mjs', ['a', 'b', 'c']), expect: ['a', 'b'] });
  assert.equal(r.ok, true, r.detail);
  assert.deepEqual(r.tools, ['a', 'b', 'c']);
});

test('a server that drops one expected tool fails and names it', async () => {
  const r = await smokeStart({ entry: server('short.mjs', ['a']), expect: ['a', 'b'] });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ['b']);
  assert.match(r.detail, /does not list b/);
});

test('a server that crashes at start fails with its stderr (a bundle that throws while it loads)', async () => {
  const p = path.join(dir, 'crash.mjs');
  fs.writeFileSync(p, `throw new Error('Dynamic require of "crypto" is not supported');\n`);
  const r = await smokeStart({ entry: p, expect: ['a'] });
  assert.equal(r.ok, false);
  assert.match(r.detail, /exited \(code 1\) before listing its tools/);
  assert.match(r.stderr, /Dynamic require of "crypto" is not supported/);
});

test('a server that never answers fails at the timeout', async () => {
  const p = path.join(dir, 'silent.mjs');
  fs.writeFileSync(p, `setInterval(() => {}, 1000);\n`);
  const r = await smokeStart({ entry: p, expect: ['a'], timeoutMs: 800 });
  assert.equal(r.ok, false);
  assert.match(r.detail, /no tools\/list answer within 800 ms/);
});

test('a missing dist fails and says how to build it', async () => {
  const r = await smokeStart({ entry: path.join(dir, 'nope', 'index.js'), expect: ['a'] });
  assert.equal(r.ok, false);
  assert.match(r.detail, /is missing: build it with npm run setup/);
});

test('the connector env carries no NELEUS_ secret from the parent, only what the runtime names', () => {
  process.env.NELEUS_GRC_API_KEY = 'parent-secret';
  try {
    const env = connectorEnv('grc-write');
    assert.equal(env.NELEUS_GRC_API_KEY, undefined);
    assert.equal(env.NELEUS_SIDECAR_URL, 'http://127.0.0.1:9', 'the sidecar is a dead port, never a live one');
  } finally { delete process.env.NELEUS_GRC_API_KEY; }
});

test('a malformed extension read file is skipped with its reason; the core reads and the good extension stay', async () => {
  const { extensionAnalyticsReads } = await import('../../packages/shared/analytics-read-catalogue.mjs');
  const { expectedTools } = await import('./connector-smoke.mjs');
  const root = path.join(dir, 'tree');
  const declare = (name, body) => {
    fs.mkdirSync(path.join(root, 'addons', name, 'brain'), { recursive: true });
    fs.writeFileSync(path.join(root, 'addons', name, 'brain', 'analytics-read.json'), body);
  };
  declare('a-bad-json', '{ not json');
  declare('b-bad-entry', JSON.stringify([{ name: 'read_fine', description: 'x', route: '/api/fine' }, { name: 'DROP TABLE', description: 'x', route: '/api/x' }]));
  declare('c-good', JSON.stringify([{ name: 'read_good', description: 'x', route: '/api/good', params: { limit: { type: 'integer' } } }]));
  declare('d-dup', JSON.stringify([{ name: 'read_good', description: 'again', route: '/api/again' }]));
  const skipped = [];
  const reads = extensionAnalyticsReads(root, { onSkip: (file, reason) => skipped.push([path.basename(path.dirname(path.dirname(file))), reason]) });
  assert.deepEqual(reads.map((r) => r.name), ['read_good'], 'a file with one bad entry contributes nothing, not a partial set');
  assert.deepEqual(skipped.map(([ext]) => ext), ['a-bad-json', 'b-bad-entry', 'd-dup']);
  assert.match(skipped[1][1], /malformed read "DROP TABLE"/);
  assert.match(skipped[2][1], /read "read_good" is declared twice/);
  // The smoke expects exactly what the connector will register: the core three plus the good extension.
  const origError = console.error;
  console.error = () => {};
  try { assert.deepEqual(await expectedTools(root, 'analytics-read'), ['read_nodes', 'read_node', 'read_graph', 'read_good']); }
  finally { console.error = origError; }
});

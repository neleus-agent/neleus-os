/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// grc_create_node never creates a node in a human-owned terminal status. Drives the BUILT dist/index.js over stdio
// with the sidecar on a dead port (9): the refusal must come from the connector itself, before any request leaves,
// so it is told apart from "sidecar unreachable". Run: npm test (after npm run build).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

/** Start the connector, initialize, call grc_create_node with `args`, and return the tool result. */
function createNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ENTRY], {
      env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, NELEUS_SIDECAR_URL: 'http://127.0.0.1:9', NELEUS_GRC_API_KEY: 'test-key-never-sent' },
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    const timer = setTimeout(() => { child.kill(); reject(new Error('no answer within 10 s')); }, 10000);
    let buf = '';
    const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
    child.stdout.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1);
        if (msg.id === 1) {
          send({ method: 'notifications/initialized' });
          send({ id: 2, method: 'tools/call', params: { name: 'grc_create_node', arguments: args } });
        } else if (msg.id === 2) { clearTimeout(timer); child.kill(); resolve(msg.result); }
      }
    });
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  });
}

const base = { domainCode: 'RISK', layerCode: 'RISK', name: 'a risk', orgUnit: undefined };

for (const status of ['CLOSED', 'RISK_ACCEPTED', 'DELETED', 'closed']) {
  test(`a create in the human-owned terminal status ${status} is refused by the connector`, async () => {
    const r = await createNode({ ...base, statusValue: status });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /an agent may not create a node in the human-owned terminal state/);
    assert.doesNotMatch(r.content[0].text, /sidecar unreachable|not verified as this installation's/, 'refused before any request');
  });
}

// Past the terminal-status guard the next stop is the API's proof of identity, which nothing on port 9 can give.
test('a create in a working status goes on to the sidecar (here unproven): the guard is narrow', async () => {
  const r = await createNode({ ...base, statusValue: 'OPEN' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /not verified as this installation's[\s\S]*nothing was sent/);
});

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Proves the runtime-gate plugin's before_tool_call handler against a fake broker.
// The REFUSAL cases are the point: a gate proven only on its allow path is not proven.
//   node tools/test-runtime-gate.mjs
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import plugin, { gateDecision, assertGateVerdict } from '../runtime-gate/index.mjs';

// The plugin first asks the listener to prove it is the brain (a challenged GET /api/health, keyed by the gate
// token); the fake broker answers that the way the brain does, so each case below reaches the verdict it tests.
// The refusal of an unproven listener has its own guard test.
const { BRAIN_CHALLENGE_HEADER, brainProofHeaders } = createRequire(import.meta.url)('../packages/shared/brain-loopback.cjs');

const EVENT = { toolName: 'run_command', params: { command: 'ls' } };
const CTX = { runId: 'r1', agentId: 'ava', sessionId: 's1', sessionKey: 'neleus-s1' };

async function withGate(handler, fn) {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/api/health') {
      res.writeHead(200, brainProofHeaders({ gate: 'test-token' }, req.headers[BRAIN_CHALLENGE_HEADER])); res.end('{}'); return;
    }
    handler(req, res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.NELEUS_RUNTIME_GATE_URL = `http://127.0.0.1:${server.address().port}/internal/runtime-gate`;
  process.env.NELEUS_RUNTIME_GATE_TOKEN = 'test-token';
  try { return await fn(); } finally { await new Promise((r) => server.close(r)); }
}

const json = (body) => (req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

const cases = [
  ['registers exactly the declared hook set, each with a finite explicit timeout', async () => {
    const calls = [];
    plugin.register({ on: (name, h, opts) => calls.push([name, typeof h, opts]) });
    // Assert the SET, not a count. The count form ("exactly one hook registration") went red the
    // moment the prompt-context hook was added, and a count is the wrong invariant anyway: what
    // matters is that the plugin registers PRECISELY the hooks we reviewed. An extra name is an
    // unreviewed surface running inside the wall; a missing name is a control that silently stopped
    // firing. Both are caught here; adding a hook is a deliberate edit of this line.
    const byName = new Map(calls.map(([name, , opts]) => [name, opts]));
    assert.deepEqual(
      [...byName.keys()].sort(),
      ['before_prompt_build', 'before_tool_call'],
      'the plugin must register exactly the reviewed hook set'
    );
    assert.equal(byName.size, calls.length, 'no hook may be registered twice');
    for (const [name, handlerType] of calls.map(([n, t]) => [n, t])) {
      assert.equal(handlerType, 'function', `${name} handler must be a function`);
    }
    // Assert the CONTRACT, not a magic number: a hard-coded timeout goes stale the moment the write-path
    // budget moves. The invariant that actually matters: the hook timeout must be FINITE (an
    // unbounded hook hangs the turn instead of denying it) and strictly ABOVE the fetch budget, so the
    // broker call is what fails and the model receives our reason rather than an opaque host abort.
    const fetchBudget = Number(process.env.NELEUS_RUNTIME_GATE_TIMEOUT_MS || 130000);
    const toolOpts = byName.get('before_tool_call');
    assert.ok(Number.isFinite(toolOpts?.timeoutMs), `timeoutMs must be finite, got ${toolOpts?.timeoutMs}`);
    assert.ok(
      toolOpts.timeoutMs > fetchBudget,
      `hook timeout ${toolOpts.timeoutMs} must exceed the fetch budget ${fetchBudget}`
    );
    // before_prompt_build is not a wall — it injects system context — but an unbounded hook stalls
    // every turn's prompt build just as hard, so it carries the same finite-timeout obligation.
    const promptOpts = byName.get('before_prompt_build');
    assert.ok(
      Number.isFinite(promptOpts?.timeoutMs) && promptOpts.timeoutMs > 0,
      `before_prompt_build timeoutMs must be finite and positive, got ${promptOpts?.timeoutMs}`
    );
    assert.equal(plugin.id, 'neleus-deny-policy');
  }],

  ['allows on {"decision":"allow"}', async () => {
    let seen = null;
    const r = await withGate((req, res) => {
      let b = ''; req.on('data', (d) => (b += d));
      req.on('end', () => { seen = { body: JSON.parse(b), token: req.headers['x-neleus-gate-token'] }; json({ decision: 'allow' })(req, res); });
    }, () => gateDecision(EVENT, CTX));
    assert.equal(r, undefined, 'allow must return undefined');
    assert.equal(seen.token, 'test-token');
    assert.deepEqual(seen.body, { tool: 'run_command', input: { command: 'ls' }, ctx: CTX });
  }],

  ['blocks on deny, carrying the broker reason', async () => {
    const r = await withGate(json({ decision: 'deny', reason: 'not allow-listed' }), () => gateDecision(EVENT, CTX));
    assert.equal(r.block, true);
    assert.match(r.blockReason, /not allow-listed/);
  }],

  ['blocks on HTTP 500', async () => {
    const r = await withGate((req, res) => { res.writeHead(500); res.end('boom'); }, () => gateDecision(EVENT, CTX));
    assert.equal(r.block, true);
    assert.match(r.blockReason, /HTTP 500/);
  }],

  ['blocks on an unparseable body', async () => {
    const r = await withGate((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('not json'); }, () => gateDecision(EVENT, CTX));
    assert.equal(r.block, true);
  }],

  ['blocks when the gate is unreachable', async () => {
    // Bind then close, so the port is real but refuses.
    const dead = http.createServer();
    await new Promise((r) => dead.listen(0, '127.0.0.1', r));
    const port = dead.address().port;
    await new Promise((r) => dead.close(r));
    process.env.NELEUS_RUNTIME_GATE_URL = `http://127.0.0.1:${port}/internal/runtime-gate`;
    process.env.NELEUS_RUNTIME_GATE_TOKEN = 'test-token';
    const r = await gateDecision(EVENT, CTX);
    assert.equal(r.block, true);
    assert.match(r.blockReason, /unreachable/);
  }],

  ['blocks when the env is missing', async () => {
    delete process.env.NELEUS_RUNTIME_GATE_URL;
    delete process.env.NELEUS_RUNTIME_GATE_TOKEN;
    const r = await gateDecision(EVENT, CTX);
    assert.equal(r.block, true);
    assert.match(r.blockReason, /not set/);
  }],

  ['a verdict that is not the exact contract becomes a deny', async () => {
    assert.equal(assertGateVerdict(undefined), undefined, 'undefined stays allow');
    const deny = { block: true, blockReason: 'no' };
    assert.equal(assertGateVerdict(deny), deny, 'the exact deny shape passes through');
    for (const bad of [{ blocked: true }, { block: 'true' }, {}, { block: true }, null, 0, 'deny', [], { block: false }]) {
      const r = assertGateVerdict(bad);
      assert.equal(r?.block, true, `${JSON.stringify(bad)} must become a deny`);
      assert.equal(typeof r.blockReason, 'string');
    }
  }],
];

let failed = 0;
for (const [name, fn] of cases) {
  try { await fn(); console.log(`  ok   ${name}`); }
  catch (err) { failed += 1; console.log(`  FAIL ${name}\n       ${err.message}`); }
}
console.log(failed ? `\n${failed} failing` : `\n${cases.length} passing`);
process.exitCode = failed ? 1 : 0;

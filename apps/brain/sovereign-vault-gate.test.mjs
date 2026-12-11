/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Sovereign-lane vault access, gate integrity test.
//
// Reproduces the EXACT chokepoint the runtime lane uses: /internal/runtime-gate does
//   translateRuntimeTool(name, params) → (deny) | broker PreToolUse hook(t.tool, t.input).
// So we drive both layers together and assert the REFUSALS, not just the allowed path — the inert-control
// lesson (a guard that reads as enforced but cannot fire is the estate's worst bug class). A test that only
// proved `read_nodes` is allowed would tell us nothing about whether anything is DENIED.
//
// Run: node --test apps/brain/sovereign-vault-gate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import { translateRuntimeTool, turnContextGuard, vaultWriteTool, subTurnContext } from './runtime-tool-map.mjs';
// Keep write-APPROVAL refusals fast: a grc write with no operator waits APPROVAL_TIMEOUT_MS then auto-denies.
// The broker reads this at module-eval, so set it BEFORE the (dynamic) broker import. A grc write that reaches
// the approval round-trip and denies (no operator) is the meaningful refusal — it proves the write is
// approval-gated, not auto-allowed. Reads/denylist decisions return in <100ms regardless of this ceiling.
process.env.NELEUS_APPROVAL_TIMEOUT_MS ||= '150';
// the broker now fail-closes on a missing audit key. This harness does not test key
// provisioning, so it opts into a known NON-PRODUCTION key (never signs a real chain).
process.env.NELEUS_AUDIT_KEY ||= Buffer.from([...Array(32).keys()]).toString('hex');
const { createBroker } = await import('./broker.mjs');

// Throwaway ROOT so the test never appends to the real audit chain. The name-based connector branches
// don't depend on ROOT; the Read branch's path check resolves against it (a plain relative path stays
// inside, so it allows — which is what we assert).
const ROOT = path.join(os.tmpdir(), 'neleus-sov-gate-test');
const broker = createBroker({ ROOT, sse: () => {}, allowedTools: [] });
const hook = broker.hooksFor(() => {}, () => 'test-session').PreToolUse[0].hooks[0];

// Mirror the gate handler: translate, then (if not denied) ask the broker. Returns 'allow' | 'deny'.
async function gate(runtimeTool, params = {}) {
  const t = translateRuntimeTool(runtimeTool, params);
  if (t.deny) return { decision: 'deny', where: 'translate', reason: t.deny };
  const out = await hook({ tool_name: t.tool, tool_input: t.input, tool_use_id: 'tid' }, undefined, {});
  const d = out?.hookSpecificOutput || {};
  return { decision: d.permissionDecision === 'deny' ? 'deny' : 'allow', where: 'broker', tool: t.tool, input: t.input };
}

test('analytics-read read op is renamed and ALLOWED', async () => {
  const r = await gate('analytics-read__read_nodes', { domainCode: 'PLCY', limit: 5 });
  assert.equal(r.decision, 'allow');
  assert.equal(r.tool, 'mcp__analytics-read__read_nodes');           // renamed to the broker's vocabulary
  assert.deepEqual(r.input, { domainCode: 'PLCY', limit: 5 });        // FULL args passed through, not a subset
});

test('the audit note names the agent the analytics read ran as, never a fixed one', async () => {
  const { readFile } = await import('node:fs/promises');
  const reads = async () => (await readFile(path.join(ROOT, 'var', 'audit', 'build-audit.jsonl'), 'utf8').catch(() => ''))
    .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => x.tool === 'mcp__analytics-read__read_graph');
  // The audit append is asynchronous: wait for the entry this read added, then return its note.
  const noteAfter = async (before) => {
    for (let i = 0; i < 100; i++) { const r = await reads(); if (r.length > before) return r.at(-1).note; await new Promise((x) => setTimeout(x, 20)); }
    return null;
  };
  const saved = process.env.NELEUS_ANALYTICS_ACTING_AGENT;
  try {
    process.env.NELEUS_ANALYTICS_ACTING_AGENT = 'Themis';
    let n = (await reads()).length;
    assert.equal((await gate('analytics-read__read_graph', {})).decision, 'allow');
    assert.equal(await noteAfter(n), 'analytics read (Themis)');
    delete process.env.NELEUS_ANALYTICS_ACTING_AGENT;
    n = (await reads()).length;
    assert.equal((await gate('analytics-read__read_graph', {})).decision, 'allow');
    assert.equal(await noteAfter(n), 'analytics read (Neleus)', 'unset: the brain window acts as Neleus, and the note says so');
  } finally {
    if (saved === undefined) delete process.env.NELEUS_ANALYTICS_ACTING_AGENT; else process.env.NELEUS_ANALYTICS_ACTING_AGENT = saved;
  }
});

test('every analytics-read catalogue op is allowed', async () => {
  // The closed catalogue itself: the three core reads, plus whatever an installed extension declares.
  const { ANALYTICS_READ_OPS } = await import('../../packages/shared/analytics-read-catalogue.mjs');
  for (const op of ['read_nodes', 'read_node', 'read_graph']) assert.ok(ANALYTICS_READ_OPS.includes(op), `${op} is a core read`);
  for (const op of ANALYTICS_READ_OPS) {
    assert.equal((await gate(`analytics-read__${op}`)).decision, 'allow', `${op} should allow`);
  }
});

// ── REFUSALS ────────────────────────────────────────────────────────────────────────────────────────
test('REFUSAL: a non-catalogue op on the allowed server is DENIED by the broker (op-level fail-closed)', async () => {
  const r = await gate('analytics-read__delete_everything', { nodeId: 'x' });
  assert.equal(r.decision, 'deny');
  assert.equal(r.where, 'broker'); // the server passed the map; the broker's closed read catalogue refused the op
});

test('REFUSAL: a write-shaped op name on the read connector is DENIED', async () => {
  assert.equal((await gate('analytics-read__write_node', { nodeId: 'x' })).decision, 'deny');
});

test('REFUSAL: a server NOT on the sovereign allowlist is denied at translation', async () => {
  for (const t of ['planted-mail__mail_send', 'planted-media__text_to_image', 'planted-chat__message_send', 'neleus__grc_create_node']) {
    const r = await gate(t, { anything: true });
    assert.equal(r.decision, 'deny', `${t} should deny`);
    assert.equal(r.where, 'translate', `${t} should deny at the map, before the broker`);
  }
});

test('REFUSAL: an unmapped runtime builtin is denied at translation', async () => {
  for (const t of ['sessions_spawn', 'browser', 'cron', 'message', 'subagents']) {
    assert.equal((await gate(t)).where, 'translate');
    assert.equal((await gate(t)).decision, 'deny');
  }
});

test('REFUSAL: the analytics prefix with no op is denied', async () => {
  const r = await gate('analytics-read__');
  assert.equal(r.decision, 'deny');
  assert.equal(r.where, 'translate');
});

// ── grc WRITE window (neleus-grc → mcp__neleus__grc_*, broker-approval-gated) ────────────────
test('every grc write op is RENAMED to the broker grc vocabulary (translation layer)', () => {
  for (const op of ['grc_create_node', 'grc_update_node', 'grc_create_link', 'grc_attach_evidence', 'grc_set_status']) {
    const t = translateRuntimeTool(`neleus-grc__${op}`, { nodeId: 'x' });
    assert.equal(t.deny, undefined, `${op} should pass the map`);
    assert.equal(t.tool, `mcp__neleus__${op}`, `${op} renames to the broker's grc vocabulary`);
    assert.deepEqual(t.input, { nodeId: 'x' }); // FULL params passed through, not a subset
  }
});

test('REFUSAL: a grc write with no operator approval is DENIED by the broker (approval-gated, NOT auto-allowed)', async () => {
  // If the map mis-mapped it, this would deny at 'translate'; if the broker auto-allowed writes, it would
  // 'allow'. It must reach the broker AND deny for lack of an operator — i.e. it is genuinely approval-gated.
  const r = await gate('neleus-grc__grc_create_node', { domainCode: 'ORG', layerCode: 'DEPT', name: 'x' });
  assert.equal(r.decision, 'deny');
  assert.equal(r.where, 'broker');
});

test('REFUSAL: the neleus-grc prefix with no op is denied at translation', () => {
  const t = translateRuntimeTool('neleus-grc__', { anything: true });
  assert.equal(t.deny !== undefined, true);
});

// The neleus-grc→neleus rename must NOT inherit the whole non-closed mcp__neleus__
// namespace. An op outside the closed grc-write set must DENY at translation, so the 5-op boundary lives in
// the security-boundary file, not in the connector's advertised tool list. Each of these would, without the
// closed allowlist, rename to an AUTO-ALLOWED or cross-surface broker branch (run_command allowlist,
// ask_question/read_command via allowSet, an extension's write surface) — the exact "guard on the wrong layer"
// the closed allowlist prevents. ask_question and read_command carry the allowSet arm.
test('REFUSAL: a non-grc op under the neleus-grc server is DENIED at translation (closed op-allowlist)', () => {
  for (const op of ['run_command', 'ask_question', 'ext_write_x', 'grc_delete_node', 'grc_close', 'read_command']) {
    const t = translateRuntimeTool(`neleus-grc__${op}`, { command: 'ls', anything: true });
    assert.equal(t.deny !== undefined, true, `neleus-grc__${op} must deny at translation`);
    assert.equal(t.tool, undefined, `neleus-grc__${op} must not translate to a broker tool`);
  }
});

// The SOVEREIGN lane must NOT inherit tier/standing auto-arm over a gated vault write:
// the weaker, injection-exposed sovereign lane always requires a per-action operator click. The harness lane keeps
// the normal tier behaviour. Proven by arming BOTH sessions to Autonomous (which auto-arms connector-write)
// and showing only the harness-lane hook auto-allows; the sovereign hook still goes to approval → denies with no
// operator (APPROVAL_TIMEOUT_MS shortened above), i.e. it stayed gated.
test('sovereign lane does NOT auto-arm grc writes under Autonomous; harness lane does', async () => {
  const b = createBroker({ ROOT, sse: () => {}, allowedTools: [] });
  b.setTier('sov-armed', 'autonomous');
  b.setTier('sdk-armed', 'autonomous');
  const sovHook = b.hooksFor(() => {}, () => 'sov-armed', { sovereign: true }).PreToolUse[0].hooks[0];
  const sdkHook = b.hooksFor(() => {}, () => 'sdk-armed').PreToolUse[0].hooks[0];
  const fire = (hook) => hook({ tool_name: 'mcp__neleus__grc_create_node', tool_input: { domainCode: 'ORG', layerCode: 'DEPT', name: 'x' }, tool_use_id: 'tid' }, undefined, {});
  const dec = (out) => (out?.hookSpecificOutput?.permissionDecision === 'deny' ? 'deny' : 'allow');
  assert.equal(dec(await fire(sdkHook)), 'allow', 'harness lane under Autonomous auto-arms the connector-write');
  assert.equal(dec(await fire(sovHook)), 'deny', 'sovereign lane stays gated — no auto-arm, no operator → deny');
});

// ── brain-owned orchestration — the delegation gate contract ───────────────────────────
// The delegate op maps under the closed allowlist (like grc), and the two roles are enforced at the gate:
// the ORCHESTRATOR may delegate (auto-allow) but a SUBAGENT is advisory (no write/exec/delegate/egress).
test('delegate op renames under the closed allowlist; a non-delegate op on that server denies', () => {
  const ok = translateRuntimeTool('neleus-delegate__delegate', { agent: 'Hector', task: 'review' });
  assert.equal(ok.deny, undefined);
  assert.equal(ok.tool, 'mcp__neleus__delegate');
  assert.deepEqual(ok.input, { agent: 'Hector', task: 'review' });
  // grc_create_node = approval-gated branch, run_command = the exec allowlist, ask_question = an
  // allowSet auto-allow, spawn = no branch at all. One op from each class the closed allowlist must
  // hold shut. (ask_question is an mcp__neleus__ name that auto-allows on allowSet membership alone.)
  for (const op of ['grc_create_node', 'run_command', 'ask_question', 'spawn']) {
    assert.equal(translateRuntimeTool(`neleus-delegate__${op}`, {}).deny !== undefined, true, `neleus-delegate__${op} must deny`);
  }
});

test('orchestrator may delegate (auto-allow); a subagent may NOT (advisory-only)', async () => {
  const b = createBroker({ ROOT, sse: () => {}, allowedTools: [] });
  const orch = b.hooksFor(() => {}, () => 'orch', { sovereign: true }).PreToolUse[0].hooks[0];
  const sub = b.hooksFor(() => {}, () => 'sub', { sovereign: true, subagent: true }).PreToolUse[0].hooks[0];
  const fire = (hook, tool, input = {}) => hook({ tool_name: tool, tool_input: input, tool_use_id: 't' }, undefined, {});
  const dec = (o) => (o?.hookSpecificOutput?.permissionDecision === 'deny' ? 'deny' : 'allow');
  assert.equal(dec(await fire(orch, 'mcp__neleus__delegate', { agent: 'Hector', task: 'x' })), 'allow', 'orchestrator delegates');
  assert.equal(dec(await fire(sub, 'mcp__neleus__delegate', { agent: 'Themis', task: 'x' })), 'deny', 'no peer-to-peer delegation');
});

// The sub-turn hook is built WITH the tenant it inherited from its parent (the estate one here),
// because a sub-turn with NO tenant refuses estate-bound vault tools outright — see the delegation
// tenant-wall arms further down this file. The hook's construction matches what runSubagentTurn builds.
test('a subagent is advisory — every side-effecting tool is DENIED, reads still allowed', async () => {
  const ESTATE = 'grp_estate_0001';
  const b = createBroker({ ROOT, sse: () => {}, allowedTools: [] });
  const sub = b.hooksFor(() => {}, () => 'sub', { sovereign: true, subagent: true, tenant: { groupId: ESTATE }, estateGroup: ESTATE }).PreToolUse[0].hooks[0];
  const fire = (tool, input = {}) => sub({ tool_name: tool, tool_input: input, tool_use_id: 't' }, undefined, {});
  const dec = (o) => (o?.hookSpecificOutput?.permissionDecision === 'deny' ? 'deny' : 'allow');
  // side-effecting → deny
  for (const [tool, input] of [
    ['mcp__neleus__grc_create_node', { domainCode: 'ORG', layerCode: 'DEPT', name: 'x' }],
    ['mcp__neleus__grc_set_status', { nodeId: 'x', statusValue: 'y' }],
    ['mcp__neleus__ext_write_x', {}],
    ['mcp__neleus__run_command', { command: 'ls' }],
    ['Write', { file_path: 'x' }], ['Edit', { file_path: 'x' }],
    ['WebFetch', { url: 'https://x' }],
  ]) assert.equal(dec(await fire(tool, input)), 'deny', `subagent must be denied ${tool}`);
  // reads → still allowed (advisory analysis)
  assert.equal(dec(await fire('mcp__analytics-read__read_nodes', { domainCode: 'PLCY' })), 'allow', 'subagent may read the vault');
  assert.equal(dec(await fire('Read', { file_path: 'brain/server.mjs' })), 'allow', 'subagent may read files');
});

// ── the per-turn context guard (turnContextGuard, pure) ─────────────────
// This IS the app-chat surface's enforcement for the sovereign lane: the gate handler calls this exact
// function between translation and the broker. Refusal-first — the denies are the point.
test('REFUSAL: an @-direct persona is gated by ITS OWN toolset — a tool outside it denies', () => {
  const owner = { directPersona: 'review-seat', directToolset: new Set(['Read', 'Grep', 'Glob']) };
  const r = turnContextGuard('mcp__neleus__grc_update_node', owner, null);
  assert.equal(typeof r.deny, 'string');
  assert.ok(r.deny.includes('review-seat'), 'the refusal names the persona');
  // control: a granted tool passes this guard (the broker still decides after)
  assert.equal(turnContextGuard('Read', owner, null).deny, undefined);
});

test('REFUSAL: a persona VAULT WRITE denies even when the persona toolset contains it (misattribution guard)', () => {
  const owner = { directPersona: 'business-seat', directToolset: new Set(['mcp__neleus__grc_create_node']) };
  const r = turnContextGuard('mcp__neleus__grc_create_node', owner, null);
  assert.equal(typeof r.deny, 'string');
  assert.ok(r.deny.includes('wrong actor') || r.deny.includes('attribute'), 'the refusal says WHY: attribution');
});

test('a vault write is the core grc_ set plus what an extension declares, never a namespace core names', () => {
  const declared = new Set(['mcp__neleus__ext_write_x']);
  assert.equal(vaultWriteTool('mcp__neleus__grc_create_node', declared), true);
  assert.equal(vaultWriteTool('mcp__neleus__ext_write_x', declared), true, 'a declared extension write tool is a vault write');
  // plant: the same tool, undeclared, is not one (core holds no module prefix)
  assert.equal(vaultWriteTool('mcp__neleus__ext_write_x', new Set()), false);
  assert.equal(vaultWriteTool('mcp__neleus__ask_question', declared), false);
});

test('REFUSAL: a tenant-logged-in turn cannot reach the estate-bound vault tools', () => {
  const owner = { tenant: { groupId: 'demo-group' } };
  for (const tool of ['mcp__analytics-read__read_nodes', 'mcp__neleus__grc_create_node']) {
    const r = turnContextGuard(tool, owner, 'estate-group');
    assert.equal(typeof r.deny, 'string', `${tool} must deny on tenant mismatch`);
  }
  // non-vault tools are untouched by the tenant guard
  assert.equal(turnContextGuard('Read', owner, 'estate-group').deny, undefined);
});

test('REFUSAL: an UNVERIFIABLE estate group fails CLOSED when a session tenant is present', () => {
  const owner = { tenant: { groupId: 'estate-group' } };
  const r = turnContextGuard('mcp__analytics-read__read_nodes', owner, null);
  assert.equal(typeof r.deny, 'string', 'null estate group + session tenant must deny');
});

test('REFUSAL: a turn signed in as someone other than the key owner cannot reach the vault connectors', () => {
  // The connectors act with the key owner's authority; a member's turn must not borrow it.
  for (const tenant of [{ groupId: 'estate-group', keyOwner: false }, { groupId: 'estate-group' }, { groupId: 'estate-group', keyOwner: 'yes' }]) {
    for (const tool of ['mcp__analytics-read__read_nodes', 'mcp__neleus__grc_create_node', 'mcp__neleus__grc_get_node']) {
      const r = turnContextGuard(tool, { tenant }, 'estate-group');
      assert.match(String(r.deny), /not-key-owner/, `${tool} with ${JSON.stringify(tenant)}`);
    }
    assert.equal(turnContextGuard('Read', { tenant }, 'estate-group').deny, undefined, 'a non-vault tool is not this rule');
  }
  // A delegated sub-turn inherits the parent's tenant, flag included.
  const sub = subTurnContext({ tenant: { groupId: 'estate-group', keyOwner: false } });
  assert.match(String(turnContextGuard('mcp__analytics-read__read_nodes', sub, 'estate-group').deny), /not-key-owner/);
});

test('CONTROL: an estate session passes; a context-less (headless) turn passes untouched', () => {
  assert.equal(turnContextGuard('mcp__analytics-read__read_nodes', { tenant: { groupId: 'estate-group', keyOwner: true } }, 'estate-group').deny, undefined);
  for (const tool of ['mcp__analytics-read__read_nodes', 'mcp__neleus__grc_create_node', 'Read']) {
    assert.equal(turnContextGuard(tool, { directToolset: null, directPersona: null, tenant: null }, null).deny, undefined, `${tool} untouched with no turn context`);
  }
});

// ── delegation must not walk the tenant wall, and a sub-turn is never less constrained ──
// The threat: if runSubagentTurn passed NO tenant and NO toolset, a parent correctly refused a direct
// vault read could delegate the same question and have the sub-turn answer it from the ESTATE through
// the machine key (writes blocked, READS leaking). The defence is one inheritance rule, not two
// patches — subTurnContext() is that rule, and these arms drive it and the guard it feeds.
//
// EVERY ARM ASSERTS THE REFUSAL *REASON*, never bare "denied": a sub-turn refuses many
// tools for many reasons, so an arm that only checked the decision would go green on the advisory
// branch, the toolset rule, or the tenant wall indifferently — and could not tell this fix from its
// absence. Each deny below is matched to the rule that is supposed to have produced it.
const ESTATE_G = 'grp_estate_0001';
const FOREIGN_G = 'grp_demo_1';
// The registry grant a real specialist actually ships with (.neleus/agents/hector.md, synced from the
// DB registry): file tools only. That is the point of the delegation-path toolset test — it is NOT a vault-reading grant.
const HECTOR_GRANT = ['Read', 'Grep', 'Glob', 'TodoWrite'];

test('a FOREIGN-tenant parent\'s DELEGATED analytics-read refuses (the sub-turn inherits the wall)', async () => {
  const { subTurnContext } = await import('./runtime-tool-map.mjs');
  // The parent is the orchestrator on a turn whose app session sits in another tenant. Its own direct
  // vault read is already refused (the tenant-guard arms above prove that); this is the DELEGATED path.
  //
  // The grant below is HECTOR_GRANT *widened* with the vault read on purpose. No roster agent
  // holds an `mcp__analytics-read__*` grant, so the delegated-toolset rule (which runs FIRST) would
  // refuse this call before the tenant wall was ever consulted — and this arm would go green while
  // measuring the wrong rule. Widening the grant is what makes the arm reach
  // the tenant wall, and is also the exact configuration under which that wall becomes load-bearing:
  // the day a specialist IS granted the vault read, this is the only thing standing in front of it.
  const parent = { tenant: { groupId: FOREIGN_G }, directToolset: null, directPersona: null };
  const sub = subTurnContext(parent, { toolset: [...HECTOR_GRANT, 'mcp__analytics-read__read_nodes'] });
  assert.equal(sub.tenant?.groupId, FOREIGN_G, 'the parent tenant is inherited VERBATIM — this is what was missing');
  const r = turnContextGuard('mcp__analytics-read__read_nodes', sub, ESTATE_G);
  assert.match(String(r.deny), /tenant-mismatch/, 'refuses as a TENANT mismatch — not as a toolset or advisory refusal');
  // CONTROL that makes the arm above mean something: the same sub-turn, same tool, same grant, but the
  // parent is in the ESTATE — it passes the TENANT wall. So the refusal above tracks the TENANT, not
  // delegation. The estate sub-turn is still refused, by the identity rule, not the wall.
  const estateSub = subTurnContext({ tenant: { groupId: ESTATE_G, keyOwner: true }, directToolset: null }, { toolset: [...HECTOR_GRANT, 'mcp__analytics-read__read_nodes'] });
  const estateR = String(turnContextGuard('mcp__analytics-read__read_nodes', estateSub, ESTATE_G).deny);
  assert.doesNotMatch(estateR, /tenant-mismatch|undeclarable-tenant/, 'an estate-tenant parent\'s sub-turn passes the tenant wall');
  assert.match(estateR, /cannot-act-as-specialist/, '…and is refused because the sovereign connector cannot read as the specialist');
});

test('REFUSAL: a sovereign SUB-turn is refused analytics-read; the parent turn and other reads are untouched', async () => {
  const { subTurnContext } = await import('./runtime-tool-map.mjs');
  const sub = subTurnContext({ tenant: { groupId: ESTATE_G, keyOwner: true }, directToolset: null }, { toolset: [...HECTOR_GRANT, 'mcp__analytics-read__read_graph'] });
  assert.match(String(turnContextGuard('mcp__analytics-read__read_graph', sub, ESTATE_G).deny), /cannot-act-as-specialist/, 'every analytics-read tool, not only read_nodes');
  assert.equal(turnContextGuard('Read', sub, ESTATE_G).deny, undefined, 'a granted non-vault read on the same sub-turn passes');
  // CONTROL: the parent (orchestrator) turn in the estate still reads; the rule binds sub-turns only.
  assert.equal(turnContextGuard('mcp__analytics-read__read_nodes', { tenant: { groupId: ESTATE_G, keyOwner: true }, directToolset: null }, ESTATE_G).deny, undefined,
    'the main sovereign turn keeps its analytics read');
});

test('a sub-turn with NO declarable tenant refuses estate-bound prefixes rather than defaulting open', async () => {
  const { subTurnContext } = await import('./runtime-tool-map.mjs');
  // parent === null is exactly what a FAILED gate-time correlation yields (unknown, ambiguous, or
  // expired claim — delegation-visibility.mjs returns null for all three), and equally what a headless
  // or eval parent yields. Both must fail CLOSED: the unknown is not evidence of the machine lane.
  const orphan = subTurnContext(null, { toolset: [...HECTOR_GRANT, 'mcp__analytics-read__read_nodes', 'mcp__neleus__grc_get_node'] });
  assert.equal(orphan.tenant, null, 'no parent → no tenant (and never a connector-supplied one)');
  for (const tool of ['mcp__analytics-read__read_nodes', 'mcp__neleus__grc_get_node']) {
    assert.match(String(turnContextGuard(tool, orphan, ESTATE_G).deny), /undeclarable-tenant/, `${tool} must refuse as an UNDECLARABLE tenant`);
  }
  // Narrowness, both directions. A non-estate-bound tool inside the grant is untouched by this rule…
  assert.equal(turnContextGuard('Read', orphan, ESTATE_G).deny, undefined, 'the tenant rule only ever bites estate-bound prefixes');
  // …and a PARENT turn with no tenant is unchanged: "no tenant" there really does mean the machine
  // lane, which declares its tenant explicitly at the sidecar. Without this control the fix would read
  // as green while having silently walled the headless lane's own direct reads too.
  assert.equal(turnContextGuard('mcp__analytics-read__read_nodes', { tenant: null, directToolset: null }, ESTATE_G).deny, undefined,
    'requireTenant is scoped to sub-turns — a tenant-less PARENT turn is untouched');
});

test('a specialist\'s tool surface on the DELEGATION path is its registry grant, as on @-direct', async () => {
  const { subTurnContext } = await import('./runtime-tool-map.mjs');
  const sub = subTurnContext({ tenant: { groupId: ESTATE_G, keyOwner: true }, directToolset: null }, { toolset: HECTOR_GRANT });
  // Outside the grant → refused by the SAME rule @-direct uses (rule 1), naming both paths.
  for (const tool of ['mcp__analytics-read__read_nodes', 'mcp__neleus__run_command', 'mcp__neleus__delegate']) {
    const r = turnContextGuard(tool, sub, ESTATE_G);
    assert.match(String(r.deny), /registry toolset/, `${tool} is outside Hector's grant and must refuse as a TOOLSET refusal`);
    assert.match(String(r.deny), /delegated-toolset/, 'the refusal names the delegation path, not only the @-direct one');
  }
  // Inside the grant → passes this guard (the broker still decides after it).
  for (const tool of HECTOR_GRANT) assert.equal(turnContextGuard(tool, sub, ESTATE_G).deny, undefined, `${tool} is granted`);
  // The pre-fix behaviour, stated as the thing that must stay false: an unthreaded sub-turn (no toolset)
  // gets the orchestrator's whole surface. If subTurnContext ever stops carrying the grant, rule 1 has
  // nothing to intersect against and this assertion is what goes red.
  assert.notEqual(sub.directToolset, null, 'the sub-turn carries a bounded surface, not the orchestrator\'s');
});

test('the inheritance rule can only NARROW — the intersection never re-widens a bounded parent', async () => {
  const { subTurnContext } = await import('./runtime-tool-map.mjs');
  // A bounded parent (itself an @-direct specialist) delegating onward: the sub-turn gets the
  // INTERSECTION, so a tool the specialist's registry grants but the parent lacks is still refused.
  const boundedParent = { tenant: { groupId: ESTATE_G }, directToolset: new Set(['Read', 'Grep']) };
  const sub = subTurnContext(boundedParent, { toolset: ['Read', 'Glob', 'TodoWrite'] });
  assert.deepEqual([...sub.directToolset], ['Read'], 'intersection of parent surface and registry grant');
  assert.match(String(turnContextGuard('Glob', sub, ESTATE_G).deny), /registry toolset/, 'granted to the specialist but NOT held by the parent → still refused');
  assert.match(String(turnContextGuard('Grep', sub, ESTATE_G).deny), /registry toolset/, 'held by the parent but NOT granted to the specialist → still refused');
  assert.equal(turnContextGuard('Read', sub, ESTATE_G).deny, undefined, 'only the intersection survives');
  // directPersona stays null on purpose (see subTurnContext's header): setting it would move attempted
  // subagent vault writes off the broker's AUDITED advisory branch onto the gate guard, adding no
  // constraint and deleting governed denials from the audit chain.
  assert.equal(sub.directPersona, null, 'a sub-turn is not a persona turn — rule 2 must not shadow the audited advisory branch');
  assert.equal(sub.subagent, true, 'the entry declares itself a sub-turn — this is what makes a missing tenant fail closed');
});

test('the BROKER hook carries the same wall, so the two enforcement points cannot drift', async () => {
  const b = createBroker({ ROOT, sse: () => {}, allowedTools: [] });
  const reason = (o) => String(o?.hookSpecificOutput?.permissionDecisionReason || '');
  const dec = (o) => (o?.hookSpecificOutput?.permissionDecision === 'deny' ? 'deny' : 'allow');
  const fire = (hook) => hook({ tool_name: 'mcp__analytics-read__read_nodes', tool_input: { domainCode: 'PLCY' }, tool_use_id: 'w' }, undefined, {});
  // Tenant-less SUB-turn: refused, and the reason is the undeclarable-tenant rule (not the advisory branch — reads are
  // not side-effecting, so isSubagentDenied does not fire on this tool at all).
  const orphanSub = b.hooksFor(() => {}, () => 'k', { sovereign: true, subagent: true }).PreToolUse[0].hooks[0];
  const out = await fire(orphanSub);
  assert.equal(dec(out), 'deny');
  assert.match(reason(out), /undeclarable-tenant/, 'the broker wall refuses an undeclarable sub-turn tenant with the undeclarable-tenant reason');
  // Foreign-tenant sub-turn: refused as a tenant MISMATCH.
  const foreignSub = b.hooksFor(() => {}, () => 'k', { sovereign: true, subagent: true, tenant: { groupId: FOREIGN_G }, estateGroup: ESTATE_G }).PreToolUse[0].hooks[0];
  assert.match(reason(await fire(foreignSub)), /tenant-mismatch/);
  // Estate-tenant sub-turn: allowed — the wall measures the tenant, not the fact of being a sub-turn.
  const estateSub = b.hooksFor(() => {}, () => 'k', { sovereign: true, subagent: true, tenant: { groupId: ESTATE_G }, estateGroup: ESTATE_G }).PreToolUse[0].hooks[0];
  assert.equal(dec(await fire(estateSub)), 'allow', 'an inherited ESTATE tenant reads as before');
  // And the PARENT lane is untouched: a tenant-less sovereign turn still reads (the machine lane).
  const parentHook = b.hooksFor(() => {}, () => 'k', { sovereign: true }).PreToolUse[0].hooks[0];
  assert.equal(dec(await fire(parentHook)), 'allow', 'requireTenant did not leak onto parent turns');
});

// The arms above drive the RULE. This one drives the CARRIER end to end — announce → claim →
// subTurnContext → guard — because a correct rule that the parent context never reaches is an inert
// control with a filename. It is also where the "do not let the connector supply the tenant" constraint
// is visible: claimDelegation takes only { agent, task } (the connector's own bytes) and the tenant
// comes out of the announce, which only the gate can make.
test('the parent tenant actually REACHES the sub-turn through the gate-time claim, and a failed claim fails closed', async () => {
  const { announceDelegation, claimDelegation, _resetDelegationVisibility } = await import('./delegation-visibility.mjs');
  const { subTurnContext } = await import('./runtime-tool-map.mjs');
  const emit = () => {};

  // The parent's SERVER-pinned entry — the object the gate holds when it allows `mcp__neleus__delegate`.
  _resetDelegationVisibility();
  const parent = { tenant: { groupId: FOREIGN_G }, directToolset: null, directPersona: null, emit };
  announceDelegation({ agent: 'Hector', task: 'audit X', runId: 'r1', emit, parent });
  const claimed = claimDelegation({ agent: 'Hector', task: 'audit X' });
  assert.equal(claimed?.parent?.tenant?.groupId, FOREIGN_G, 'the claim returns the parent entry the gate announced');
  const sub = subTurnContext(claimed?.parent, { toolset: [...HECTOR_GRANT, 'mcp__analytics-read__read_nodes'] });
  assert.match(String(turnContextGuard('mcp__analytics-read__read_nodes', sub, ESTATE_G).deny), /tenant-mismatch/,
    'end to end: the foreign tenant crossed the correlation and the delegated read refuses');

  // AMBIGUITY (two parents delegating the identical agent+task) → null claim → no tenant → fail closed.
  // An unmatched claim means both "invisible" and "no vault reach".
  _resetDelegationVisibility();
  announceDelegation({ agent: 'Hector', task: 'audit X', runId: 'rA', emit, parent: { tenant: { groupId: ESTATE_G } } });
  announceDelegation({ agent: 'Hector', task: 'audit X', runId: 'rB', emit, parent: { tenant: { groupId: ESTATE_G } } });
  const ambiguous = claimDelegation({ agent: 'Hector', task: 'audit X' });
  assert.equal(ambiguous, null, 'ambiguity still refuses to guess a parent');
  assert.match(String(turnContextGuard('mcp__analytics-read__read_nodes', subTurnContext(ambiguous?.parent, { toolset: HECTOR_GRANT }), ESTATE_G).deny), /delegated-toolset/,
    'an uncorrelated sub-turn reaches LESS, never more');
  _resetDelegationVisibility();
});

test('a turn-context refusal lands in the AUDIT CHAIN — the guard denies before the hook, so it has its own seam', async () => {
  const b = createBroker({ ROOT, sse: () => {}, allowedTools: [] });
  // The tail is capped at 50 and the boot readback is synchronous, so a count cannot show the append: compare the tip.
  const beforeTip = b.auditTail(1).at(-1)?.entryHash ?? null;
  // Await the append itself: a fixed sleep raced the chain (its head is the audit-file readback) and went red
  // on a busy Windows disk.
  await b.auditGateRefusal({ tool: 'mcp__neleus__grc_set_status', note: 'turn-context guard — advisory subagent sub-turn (reason: undeclarable-tenant)', chatSessionKey: 'sub-hector-x' });
  const tail = b.auditTail(50);
  assert.ok(tail.length > 0 && tail[tail.length - 1].entryHash !== beforeTip, 'the refusal appended a row');
  const row = tail[tail.length - 1];
  assert.equal(row.tool, 'mcp__neleus__grc_set_status', 'the row names the tool that was refused');
  assert.match(String(row.decision), /DENIED/, 'recorded as a denial');
  assert.match(JSON.stringify(row), /subagent|advisory/i, 'a sub-turn refusal stays identifiable as one (the live e2e keys on this)');
  assert.ok(row.entryHash && row.prevHash, 'it is in the hash chain, not a side log');
});

// ── the six builtins still behave (no regression from inserting the MCP branch first) ────────────────
test('builtin read with a path still allows; pathless read still denies', async () => {
  assert.equal((await gate('read', { path: 'brain/server.mjs' })).decision, 'allow');
  assert.equal((await gate('read', {})).decision, 'deny'); // requiresTarget — no path to evaluate
});

test('builtin exec maps to run_command; an allowlisted command still auto-allows', async () => {
  const r = await gate('exec', { command: 'ls' });
  assert.equal(r.decision, 'allow');
  assert.equal(r.tool, 'mcp__neleus__run_command');
});

// ── session-key ownership resolution (the gate can only decide a turn it can FIND) ───────────────────
// Regression guard: the runtime canonicalises the session key to LOWER before a gate callback sees it
// (`neleus-sub-Hector-…` arrives as `agent:hector:neleus-sub-hector-…`). A case-sensitive lookup denied
// every mixed-case turn as "unowned" — and the delegation lane ALWAYS has a mixed-case key, because a
// sub-turn key embeds the capitalised agent name. So delegation was fully broken (fail-CLOSED) until this.
test('resolveOwnerKey matches the runtime-canonicalised (lowercased, namespaced) key against a mixed-case pin', async () => {
  const { resolveOwnerKey } = await import('./runtime-neleus.mjs');
  // A parent turn and an advisory sub-turn are pinned with their ORIGINAL (possibly mixed-case) keys.
  const active = new Set(['neleus-phasea-pos-1', 'neleus-sub-hector-abc-0']);
  // Inbound is what the runtime actually sends: `agent:<agentId>:<lowercased key>`.
  assert.equal(resolveOwnerKey('agent:neleus:neleus-phasea-pos-1', active), 'neleus-phasea-pos-1', 'namespaced parent key resolves via the bare tail');
  assert.equal(resolveOwnerKey('agent:hector:neleus-sub-hector-abc-0', active), 'neleus-sub-hector-abc-0', 'the mixed-case-origin sub-turn key resolves (the delegation regression)');
  assert.equal(resolveOwnerKey('AGENT:NELEUS:NELEUS-PHASEA-POS-1', active), 'neleus-phasea-pos-1', 'an all-caps inbound still matches (both sides normalise to lower)');
  // An unknown/ended turn owns nothing → null → the gate denies as unowned. Never fall back to "the only turn".
  assert.equal(resolveOwnerKey('agent:neleus:some-other-turn', active), null, 'an unpinned key resolves to null (deny)');
  assert.equal(resolveOwnerKey('', active), null, 'an empty inbound key resolves to null');
});

// A PINNED KEY MAY ITSELF CONTAIN `:`, and that is the whole class this test guards. The old
// tail-after-last-`:` rule resolved such an inbound to the fragment after its LAST colon, which matched
// nothing, so EVERY tool call on a turn keyed that way denied as unowned (fail-closed, but the lane
// fully broken). The fix strips exactly ONE `agent:<id>:` namespace prefix and exact-matches the
// remainder — prove the fix AND the refusals it must keep.
//   The fixtures below use an invented `<surface>:<uid>` pin. Any colon-bearing pin (a namespaced
//   sub-turn, a scoped lane key) is the same case.
test('resolveOwnerKey resolves a pinned key that itself contains `:` and never suffix-matches', async () => {
  const { resolveOwnerKey } = await import('./runtime-neleus.mjs');
  const active = new Set(['surface-a:u1234567', 'neleus-phasea-pos-1']);
  assert.equal(resolveOwnerKey('agent:neleus:surface-a:u1234567', active), 'surface-a:u1234567',
    'a pin with a colon INSIDE it resolves via one-prefix strip');
  // Refusals the stricter rule must keep: a bare tail that IS a suffix of a pinned key must NOT match…
  assert.equal(resolveOwnerKey('agent:neleus:u1234567', active), null,
    'the fragment after the last colon does not own the turn (no suffix matching)');
  // …a second namespace level is not stripped (strip exactly ONE prefix, never loop)…
  assert.equal(resolveOwnerKey('agent:a:agent:b:neleus-phasea-pos-1', active), null,
    'a doubly-namespaced key is not double-stripped');
  // …and an un-namespaced unknown key stays unowned even though stripping would be a no-op.
  assert.equal(resolveOwnerKey('surface-a:other-user', active), null,
    'an unpinned colon-bearing key resolves to null (deny)');
});

// ── identity — the shared system-prompt module renders both sovereign preambles ─────────────────────
// One fact, two renderers: persona/floor/roster must all reach the sovereign preamble, clearly
// delimited as system material, and the direct variant must NOT carry harness-lane tool guidance (doctrine
// that names tools the actor cannot reach routes the model into dead ends).
test('sovereign preambles carry identity, roster and floor from the shared module', async () => {
  const { sovereignPreamble, sovereignDirectPreamble, loadPersona } = await import('./system-prompt.mjs');
  const p = sovereignPreamble({ persona: 'I am Neleus-CANARY.', policyFloor: 'FLOOR-CANARY', names: ['hector', 'ava'] });
  assert.ok(p.includes('I am Neleus-CANARY.'), 'persona crosses');
  assert.ok(p.includes('hector, ava'), 'roster names cross — delegation targets are known, not guessed');
  assert.ok(p.includes('FLOOR-CANARY'), 'policy floor crosses');
  assert.ok(p.includes('NELEUS SYSTEM PREAMBLE') && p.includes('END SYSTEM PREAMBLE'), 'delimited as system material');
  assert.ok(p.includes('neleus-delegate__delegate'), 'delegation doctrine names the tool this lane actually has');
  const d = sovereignDirectPreamble({ def: { prompt: 'PERSONA-X' }, name: 'Hector' });
  assert.ok(d.includes('You are Hector') && d.includes('PERSONA-X'), 'direct mode carries the specialist persona');
  assert.ok(!d.includes('run_command'), 'direct mode carries NO harness-lane tool guidance');
  // What the prompts say about the vault matches the gate: a specialist has no vault tools, Neleus reads and writes.
  assert.ok(!/do NOT defer to Neleus/i.test(d) && d.includes('you have no vault tools on this lane'), 'direct mode sends vault work to Neleus');
  assert.ok(p.includes('A specialist cannot read the vault on this lane'), 'the hub is told to hand a specialist the records it needs');
  // The real persona file parses to a non-empty body (guards the frontmatter split against file edits).
  const real = loadPersona(repoRoot());
  assert.ok(real.length > 1000 && real.includes('Neleus'), 'catalogue/agents/neleus.md body loads and names Neleus');
});

// The principal a prompt names is the user signed in for the turn, looked up AS that session's token; never a
// process-wide name (in a multi-user install every user's agents would otherwise be told the key owner's name).
test('the principal line names the signed-in user of each turn, and nobody without a session', async () => {
  const { sovereignPreamble, sovereignDirectPreamble, principalFor, principalLine } = await import('./system-prompt.mjs');
  const users = { 'tok-ann': { firstName: 'Ann' }, 'tok-bob': { firstName: 'Bob<script>' } };
  const asked = [];
  const lookup = async (token) => { asked.push(token); if (!users[token]) throw new Error('401'); return users[token]; };
  assert.equal(await principalFor({ token: 'tok-ann' }, lookup), 'Ann');
  assert.equal(await principalFor({ token: 'tok-bob' }, lookup), 'Bobscript', 'the name is cleaned before it reaches a prompt');
  assert.equal(await principalFor({ token: 'tok-ann' }, lookup), 'Ann', 'each session keeps its own name');
  assert.deepEqual(asked, ['tok-ann', 'tok-bob'], 'one lookup per session token');
  assert.equal(await principalFor(null, lookup), null, 'no session: nobody is named');
  assert.equal(await principalFor({ token: null }, lookup), null);
  assert.equal(await principalFor({ token: 'tok-bad' }, lookup), null, 'a failed lookup names nobody');
  await principalFor({ token: 'tok-bad' }, lookup);
  assert.equal(asked.filter((t) => t === 'tok-bad').length, 2, 'a failed lookup is not remembered');
  assert.equal(principalLine(null), '');
  const p = sovereignPreamble({ persona: 'P', policyFloor: 'F', names: [], principal: 'Ann' });
  assert.ok(p.includes('The principal you work for is Ann.'));
  assert.ok(!sovereignPreamble({ persona: 'P', policyFloor: 'F', names: [] }).includes('The principal you work for'), 'no name, no line');
  assert.ok(sovereignDirectPreamble({ def: { prompt: 'X' }, name: 'Hector', principal: 'Bob' }).includes('The principal you work for is Bob.'));
});

// ── per-agent sovereign model tiers — the tier map is a control surface, so gate every value ──────
test('every per-agent sovereign tier resolves to the configured model; unknown agent takes the default tier', async () => {
  const { sovereignModelForAgent, tierModel, TIERS, AGENT_TIER, DEFAULT_TIER } = await import('./agent-model-tiers.mjs');
  const { gateDrivingModel } = await import('../../catalogue/connectors/llm/dist/sovereignty.js');
  // No tier names a model of its own: with no NELEUS_SUBTURN_MODEL_<TIER> every tier runs on the lane model,
  // so a gate-legal lane model makes every tier gate-legal. A mapped agent goes through the same resolution.
  const lane = 'mistral/mistral-large-latest';
  const env = {};
  for (const t of TIERS) assert.equal(tierModel(t, lane, env), lane, `tier ${t} falls to the lane model`);
  for (const a of Object.keys(AGENT_TIER)) assert.equal(gateDrivingModel({ driver: 'neleus', model: sovereignModelForAgent(a, undefined, lane) }).ok, true, `${a}'s tier model must be sovereign-legal`);
  // resolution: known agent → its tier (case-insensitive); unknown/blank → default tier.
  const defaultModel = tierModel(DEFAULT_TIER, lane);
  assert.equal(sovereignModelForAgent('Hector', undefined, lane), defaultModel, 'correctness-critical agent stays on large');
  // the small list is empty: a name that is not on the roster falls to the default
  assert.equal(sovereignModelForAgent('former-seat', undefined, lane), defaultModel, 'a name off the roster takes the default tier');
  assert.equal(sovereignModelForAgent('nonesuch', undefined, lane), defaultModel, 'unknown agent takes the default tier');
  assert.equal(sovereignModelForAgent('', undefined, lane), defaultModel, 'blank agent takes the default tier');
});

// ── delegation visibility — gate-time correlation is FAIL-CLOSED ────────────────────────────────────
// The spine's whole safety story is what happens when correlation CANNOT be established: an unmatched or
// ambiguous claim must yield null (invisible sub-turn), never "the only active turn" or first-wins. A
// wrongly-claimed channel would pin one chat's delegation thread onto another operator-visible turn, so
// we assert the refusals first and the single happy path last.
test('delegation visibility: claims are exact-match, single-use, and refuse ambiguity', async () => {
  const { announceDelegation, claimDelegation, _resetDelegationVisibility } = await import('./delegation-visibility.mjs');
  const emit = () => {};

  // REFUSAL: no announce at all → null (a direct /internal/delegate POST has no parent).
  _resetDelegationVisibility();
  assert.equal(claimDelegation({ agent: 'Hector', task: 'audit X' }), null, 'unannounced claim refuses');

  // REFUSAL: an announce without a live channel is a non-announce (a turn that cannot render gets none).
  _resetDelegationVisibility();
  announceDelegation({ agent: 'Hector', task: 'audit X', runId: 'r1', emit: undefined });
  assert.equal(claimDelegation({ agent: 'Hector', task: 'audit X' }), null, 'channel-less announce never matches');

  // REFUSAL: same agent, different task → no match (byte-exact after trim, never fuzzy).
  _resetDelegationVisibility();
  announceDelegation({ agent: 'Hector', task: 'audit X', runId: 'r1', emit });
  assert.equal(claimDelegation({ agent: 'Hector', task: 'audit Y' }), null, 'different task refuses');

  // REFUSAL: two identical concurrent announces → ambiguous → null for the claimer (never first-wins).
  _resetDelegationVisibility();
  announceDelegation({ agent: 'Hector', task: 'audit X', runId: 'rA', emit });
  announceDelegation({ agent: 'Hector', task: 'audit X', runId: 'rB', emit });
  assert.equal(claimDelegation({ agent: 'Hector', task: 'audit X' }), null, 'ambiguous claim refuses');

  // REFUSAL: blank arguments never match anything.
  _resetDelegationVisibility();
  announceDelegation({ agent: '', task: '', runId: 'r1', emit });
  assert.equal(claimDelegation({ agent: '', task: '' }), null, 'blank args refuse');

  // Happy path: exact match claims ONCE — the second identical claim refuses (single-use).
  _resetDelegationVisibility();
  announceDelegation({ agent: ' Hector ', task: '  audit X ', runId: 'run-7', emit });
  const hit = claimDelegation({ agent: 'Hector', task: 'audit X' });
  assert.ok(hit && hit.emit === emit && hit.runId === 'run-7', 'exact (trimmed) match returns the announced channel');
  assert.equal(claimDelegation({ agent: 'Hector', task: 'audit X' }), null, 'a claim is single-use');
  _resetDelegationVisibility();
});

// ── the runtime env boundary is an ALLOWLIST, and it cannot leak ────────────────────────────
// A plain `...process.env` spread would be the hole: every provider key, the TOTP secret and the human
// token would cross into the vendored fork's process ungated. The fix is only real if a non-listed secret
// STRUCTURALLY cannot cross — so we hand the filter a poisoned env and assert the refusals.
test('runtime env: non-listed secrets cannot cross; only the driving row\'s own credential does', async () => {
  const { runtimeEnvBase } = await import('./runtime-neleus.mjs');
  const poisoned = {
    PATH: '/usr/bin', SYSTEMROOT: 'C:\Windows', LOCAL_API_KEY: 'lane-own-key',
    // Every credential class at risk — none may survive the filter.
    ANTHROPIC_API_KEY: 'CANARY', ANTHROPIC_OAUTH_TOKEN: 'CANARY', GROQ_API_KEY: 'CANARY', MISTRAL_API_KEY: 'CANARY',
    OPENROUTER_API_KEY: 'CANARY', CEREBRAS_API_KEY: 'CANARY', NVIDIA_API_KEY: 'CANARY',
    NELEUS_HUMAN_TOKEN: 'CANARY', NELEUS_BUILD_TOTP_SECRET: 'CANARY', NELEUS_GRC_API_KEY: 'CANARY',
    NELEUS_ANALYTICS_API_KEY: 'CANARY', HTTPS_PROXY: 'http://evil:8080', HTTP_PROXY: 'http://evil:8080',
    LOCAL_BASE_URL: 'http://evil:8080/v1',
  };
  const out = runtimeEnvBase(poisoned, ['LOCAL_API_KEY']);
  assert.equal(Object.values(out).includes('CANARY'), false, 'no canary secret crosses the boundary');
  assert.equal(out.HTTPS_PROXY, undefined, 'proxy vars never cross — inherited proxy would re-route provider egress');
  assert.equal(out.LOCAL_BASE_URL, undefined, 'a base URL never crosses: the gate-approved one is in the config');
  assert.equal(out.LOCAL_API_KEY, 'lane-own-key', "the driving row's own credential crosses");
  assert.equal(out.PATH, '/usr/bin', 'OS plumbing crosses');
  // Drift guard on the static allowlist itself: with no driving row it carries no credential-shaped name.
  for (const k of Object.keys(runtimeEnvBase({ ...poisoned }))) {
    assert.equal(/TOKEN|SECRET|PASSWORD|API_KEY/i.test(k), false, `the static allowlist must carry no credential, got ${k}`);
  }
});

// ── gateway identity is verified, never inferred; only a proven orphan may be swept ─────────
// The wrong check is `port listening → our gateway` — identity inferred from liveness.
// Since GATE_TOKEN is per-brain-process, adoption is ALWAYS wrong; the decision is sweep vs refuse, and
// every uncertain branch must land on refuse (fail-closed: no sovereign turn on an unvouched gateway,
// and never a kill aimed at a pid we cannot positively identify as our own recorded gateway).
test('gateway adoption: every uncertain state refuses; only the recorded dead-brain orphan sweeps', async () => {
  const { gatewayAdoptionDecision } = await import('./runtime-neleus.mjs');
  const dead = () => false, alive = () => true;

  // REFUSAL: no record at all — an unidentifiable listener is never adopted and never killed.
  assert.equal(gatewayAdoptionDecision({ state: null, portOwnerPid: 4242, brainAlive: dead }).action, 'refuse');
  // REFUSAL: malformed record.
  assert.equal(gatewayAdoptionDecision({ state: { gatewayPid: 'x' }, portOwnerPid: 4242, brainAlive: dead }).action, 'refuse');
  // REFUSAL: the recorded owning brain is still alive — that gateway is in use, hands off.
  assert.equal(gatewayAdoptionDecision({ state: { gatewayPid: 4242, brainPid: 1000 }, portOwnerPid: 4242, brainAlive: alive }).action, 'refuse');
  // REFUSAL: the live listener is NOT the recorded gateway (recycled pid / foreign squatter) — not ours to kill.
  assert.equal(gatewayAdoptionDecision({ state: { gatewayPid: 4242, brainPid: 1000 }, portOwnerPid: 9999, brainAlive: dead }).action, 'refuse');
  assert.equal(gatewayAdoptionDecision({ state: { gatewayPid: 4242, brainPid: 1000 }, portOwnerPid: null, brainAlive: dead }).action, 'refuse');

  // The ONE sweep: recorded gateway IS the port owner AND its recorded brain is dead.
  const d = gatewayAdoptionDecision({ state: { gatewayPid: 4242, brainPid: 1000 }, portOwnerPid: 4242, brainAlive: dead });
  assert.equal(d.action, 'sweep');
  assert.equal(d.gatewayPid, 4242, 'sweep names exactly the recorded pid, nothing else');
});

// On Linux and macOS the port owner comes from the shared lookup; whenever it is not one known process the answer
// is null, and null refuses (the test above).
test('gateway adoption: the port owner is found without PowerShell, and an uncertain lookup is null', async () => {
  const { pidOwningPort, gatewayAdoptionDecision } = await import('./runtime-neleus.mjs');
  const { listenerPidsOnPort } = await import('../../packages/shared/model-listener-owner.mjs');
  // The real Linux lookup over a stand-in /proc: one listening socket on the port (inode 777), held by pid 4242.
  const procNetTcp = 'sl local rem st tx rx tr tm retr uid timeout inode\n'
    + '0: 0100007F:1060 00000000:0000 0A 00000000:00000000 00:00000000 00000000 1000 0 777 1 0 100 0 0 10 0\n';
  const linux = (socketPids) => (port, o) => listenerPidsOnPort(port, { ...o, deps: { readFile: (f) => (f === '/proc/net/tcp' ? procNetTcp : ''), socketPids } });
  const pid = await pidOwningPort(4192, { platform: 'linux', lookup: linux(() => new Map([[777, 4242]])) });
  assert.equal(pid, 4242, 'the pid holding the listening socket');
  assert.equal(gatewayAdoptionDecision({ state: { gatewayPid: 4242, brainPid: 1000 }, portOwnerPid: pid, brainAlive: () => false }).action, 'sweep',
    'an orphaned gateway is reclaimed on Linux');
  // REFUSAL: a listener whose process this user cannot see.
  assert.equal(await pidOwningPort(4192, { platform: 'linux', lookup: linux(() => new Map()) }), null);
  // REFUSAL: more than one process on the port, a failed lookup, a lookup that throws.
  assert.equal(await pidOwningPort(4192, { platform: 'linux', lookup: async () => ({ ok: true, pids: [4242, 9999], unknown: 0 }) }), null);
  assert.equal(await pidOwningPort(4192, { platform: 'darwin', lookup: async () => ({ ok: false, reason: 'lsof is not available' }) }), null);
  assert.equal(await pidOwningPort(4192, { platform: 'linux', lookup: async () => { throw new Error('boom'); } }), null);
});

// A listener on SIGINT or SIGTERM takes Node's default exit away, so the brain's own listeners must exit: a brain
// that survives its stop signal keeps the port and blocks the next one.
test('brain shutdown: SIGTERM and SIGINT clean up once and then EXIT', async () => {
  const { installShutdownHandlers } = await import('./runtime-neleus.mjs');
  const { EventEmitter } = await import('node:events');
  for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130]]) {
    const proc = new EventEmitter();
    const exits = [];
    let cleaned = 0;
    proc.exit = (c) => { exits.push(c); proc.emit('exit', c); }; // as the real exit does: 'exit' listeners run
    installShutdownHandlers(proc, () => { cleaned++; });
    proc.emit(sig);
    assert.deepEqual(exits, [code], `${sig} ends the process`);
    assert.equal(cleaned, 1, `${sig} runs the gateway cleanup exactly once (the signal, then 'exit')`);
  }
  // A plain exit still cleans up.
  const proc = new EventEmitter();
  let cleaned = 0;
  installShutdownHandlers(proc, () => { cleaned++; });
  proc.emit('exit', 0);
  assert.equal(cleaned, 1);
});

// ── the roster of specialists ────────────────────────────────────────────────────────────────────────────────
// Nothing but the brain writes the roster in an install, so the brain syncs it at start and a turn retries once.
const rosterAgent = (name) => ({ name, title: 'T', scope: 'S', boundary: 'B', floors: ['GRC'], model: null, nicknames: [], personaPath: 'catalogue/agents/neleus.md' });
const tmpRoster = async () => (await import('node:fs/promises')).mkdtemp(path.join(os.tmpdir(), 'neleus-roster-'));

test('roster sync: writes the enabled specialists, and a registry that cannot be read leaves a good roster alone', async () => {
  const { syncRoster } = await import('./sync-agents.mjs');
  const { readdir, rm } = await import('node:fs/promises');
  const out = await tmpRoster();
  const quiet = { log() {}, warn() {} };
  try {
    const r = await syncRoster({ outs: [out], fetchAgents: async () => [rosterAgent('Neleus'), rosterAgent('Bob'), rosterAgent('Ava')], log: quiet });
    assert.equal(r.written, 2, 'the main agent is not a specialist');
    assert.deepEqual((await readdir(out)).sort(), ['ava.md', 'bob.md']);
    // REFUSAL: the API is unreachable. The sync fails, and the roster on disk is untouched.
    await assert.rejects(syncRoster({ outs: [out], fetchAgents: async () => { throw new Error('api unreachable'); }, log: quiet }), /api unreachable/);
    assert.deepEqual((await readdir(out)).sort(), ['ava.md', 'bob.md'], 'a failed sync deletes nothing');
    // A disabled agent still disappears on the next sync that works.
    await syncRoster({ outs: [out], fetchAgents: async () => [rosterAgent('Bob')], log: quiet });
    assert.deepEqual(await readdir(out), ['bob.md']);
  } finally { await rm(out, { recursive: true, force: true }); }
});

test('roster at start: the brain retries until the API answers, logs a failure that never heals, and never throws', async () => {
  const { syncRosterAtStart } = await import('./sync-agents.mjs');
  // The API comes up on the third try.
  let tries = 0;
  const slept = [];
  const errors = [];
  const log = { error: (m) => errors.push(m) };
  assert.equal(await syncRosterAtStart({ refresh: async () => ++tries >= 3, waits: [1, 2, 3], sleep: async (ms) => { slept.push(ms); }, log }), true);
  assert.deepEqual([tries, slept, errors.length], [3, [1, 2], 0], 'waits between tries, quiet while the API starts');
  // It never comes up: every wait is used, then one clear line, and the brain goes on.
  tries = 0;
  assert.equal(await syncRosterAtStart({ refresh: async () => { tries++; return false; }, waits: [1, 2], sleep: async () => {}, log }), false);
  assert.equal(tries, 3);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /roster sync FAILED/);
  assert.match(errors[0], /npm run agents:sync/);
});

test('roster at start: the brain itself calls the sync once it listens', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(path.join(repoRoot(), 'apps', 'brain', 'server.mjs'), 'utf8');
  const listen = src.slice(src.indexOf('server.listen(PORT'));
  assert.match(listen, /syncRosterAtStart\(\)/, 'the start sync runs from the listen callback');
  assert.match(src, /rosterForTurn\(loadSubagents\)/, 'a turn takes its roster through the retry');
  assert.match(src, /sovereignPreamble\(\{[^}]*rosterProblem[^}]*\}\)/, 'a failed sync reaches the preamble');
});

test('roster on a turn: an empty roster is synced once more before the turn; a failed sync is reported, not hidden', async () => {
  const { rosterForTurn, refreshRoster, rosterSyncState } = await import('./sync-agents.mjs');
  const empty = { names: [], agents: {}, nicks: {} };
  const full = { names: ['bob'], agents: { bob: {} }, nicks: {} };
  const errors = [];
  const log = { error: (m) => errors.push(m) };
  // A roster that is there is used as it is: no sync.
  let synced = 0;
  let r = await rosterForTurn(async () => full, { refresh: async () => { synced++; return true; }, state: () => ({ synced: false, problem: null }), log });
  assert.deepEqual([r.roster, r.problem, synced], [full, null, 0]);
  // Empty, and no sync has worked yet: one sync, then the roster is read again.
  let onDisk = empty;
  r = await rosterForTurn(async () => onDisk, { refresh: async () => { synced++; onDisk = full; return true; }, state: () => ({ synced: false, problem: null }), log });
  assert.deepEqual([r.roster, r.problem, synced], [full, null, 1]);
  // Empty because the sync fails: the turn still gets a roster (empty), with the reason, and a log line. No throw.
  r = await rosterForTurn(async () => empty, { refresh: async () => false, state: () => ({ synced: false, problem: 'API on :3001 not verified' }), log });
  assert.deepEqual(r.roster, empty);
  assert.equal(r.problem, 'API on :3001 not verified');
  assert.equal(errors.length, 1);
  assert.match(errors[0], /roster sync FAILED: API on :3001 not verified/);
  // Empty after a sync that worked is the truth (no specialist is enabled): no sync on every turn.
  synced = 0;
  r = await rosterForTurn(async () => empty, { refresh: async () => { synced++; return true; }, state: () => ({ synced: true, problem: null }), log });
  assert.deepEqual([r.problem, synced], [null, 0]);

  // The real keeper: a failing sync never throws and records why; one that works clears it; two callers share one sync.
  assert.equal(await refreshRoster({ sync: async () => { throw new Error('registry down'); } }), false);
  assert.deepEqual(rosterSyncState(), { synced: false, problem: 'registry down' });
  let running = 0;
  const slow = async () => { running++; await new Promise((x) => setTimeout(x, 20)); return { written: 3, skipped: 0 }; };
  assert.deepEqual(await Promise.all([refreshRoster({ sync: slow }), refreshRoster({ sync: slow })]), [true, true]);
  assert.equal(running, 1, 'a start sync and a turn retry never run side by side');
  assert.deepEqual(rosterSyncState(), { synced: true, problem: null });
});

test('roster while the brain runs: an agent enabled or disabled shows on the next turn, without a restart', async () => {
  const { syncRoster, rosterForTurn, refreshRoster, rosterStale, ROSTER_MAX_AGE_MS } = await import('./sync-agents.mjs');
  const { readdir, rm, stat, utimes } = await import('node:fs/promises');
  const out = await tmpRoster();
  const quiet = { log() {}, warn() {} };
  try {
    // The registry as the API would answer it; it changes while the brain runs.
    let registry = [rosterAgent('Bob'), rosterAgent('Ava')];
    let asked = 0;
    const sync = (o) => syncRoster({ ...o, outs: [out], fetchAgents: async () => { asked++; return registry; }, log: quiet });
    const load = async () => ({ names: (await readdir(out)).map((f) => f.replace(/\.md$/, '')).sort(), agents: {}, nicks: {} });
    const turn = (stale) => rosterForTurn(load, { refresh: (o) => refreshRoster({ ...o, sync }), stale: () => stale, state: () => ({ synced: true, problem: null }), log: quiet });
    assert.equal(await refreshRoster({ sync }), true, 'the start sync');
    assert.deepEqual((await turn(false)).roster.names, ['ava', 'bob']);
    assert.equal(asked, 1, 'a roster checked a moment ago is used as it is: the registry is not asked on every turn');
    // An agent is disabled and another enabled. A turn inside the interval still sees the old roster ...
    registry = [rosterAgent('Bob'), rosterAgent('Cato')];
    assert.deepEqual((await turn(false)).roster.names, ['ava', 'bob']);
    // ... and the first turn after it sees the change. No restart, no second process.
    assert.deepEqual((await turn(true)).roster.names, ['bob', 'cato'], 'the disabled agent is gone and the enabled one is there');
    assert.equal(asked, 2);
    // A re-check that finds nothing changed touches no file.
    const old = new Date(Date.now() - 60_000);
    await utimes(path.join(out, 'bob.md'), old, old);
    assert.deepEqual((await turn(true)).roster.names, ['bob', 'cato']);
    assert.equal(asked, 3, 'the registry was asked');
    assert.equal(Math.abs((await stat(path.join(out, 'bob.md'))).mtimeMs - old.getTime()) < 2000, true, 'and the roster on disk was left alone');
    // REFUSAL: the registry cannot be read on a re-check. The turn keeps the roster it had, with no fault reported.
    const failing = () => rosterForTurn(load, { refresh: (o) => refreshRoster({ ...o, sync: async () => { throw new Error('api unreachable'); } }), stale: () => true, state: () => ({ synced: true, problem: null }), log: quiet });
    const kept = await failing();
    assert.deepEqual([kept.roster.names, kept.problem], [['bob', 'cato'], null]);
    // A turn waits for a sync that is under way: it never reads the folder between the clearing and the writing.
    registry = [rosterAgent('Bob'), rosterAgent('Cato'), rosterAgent('Ava')];
    const slowSync = async (o) => { await new Promise((x) => setTimeout(x, 30)); return sync(o); };
    const running = refreshRoster({ sync: slowSync });
    assert.deepEqual((await turn(false)).roster.names, ['ava', 'bob', 'cato'], 'the turn got the roster the running sync wrote');
    await running;
    // A reader that does NOT wait (it reads the folder while a sync writes) never finds it empty or short of an
    // agent that stays enabled: files are moved in whole, and the stale ones go last.
    registry = [rosterAgent('Bob'), rosterAgent('Cato'), rosterAgent('Ava'), rosterAgent('Hector')];
    const seen = [];
    let reading = true;
    const reader = (async () => { while (reading) { seen.push((await readdir(out)).filter((n) => n.endsWith('.md')).sort()); await new Promise((x) => setImmediate(x)); } })();
    for (let i = 0; i < 5; i++) { registry = [...registry].reverse(); await sync({ log: quiet }); }
    reading = false; await reader;
    assert.ok(seen.length > 5, 'the reader ran beside the syncs');
    assert.ok(seen.every((names) => ['ava.md', 'bob.md', 'cato.md'].every((n) => names.includes(n))), 'no read missed an agent that was enabled throughout');
    assert.deepEqual((await readdir(out)).sort(), ['ava.md', 'bob.md', 'cato.md', 'hector.md'], 'nothing is left beside the roster');
    // A disabled agent's file that another program holds open is tried again on the next check, not forgotten.
    registry = registry.filter((a) => a.name !== 'Cato');
    await sync({ ifChanged: true, remove: async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } });
    assert.ok((await readdir(out)).includes('cato.md'), 'the file was held');
    await sync({ ifChanged: true });
    assert.ok(!(await readdir(out)).includes('cato.md'), 'the next check removed it');
    assert.equal((await sync({ ifChanged: true })).unchanged, true);
    // The real clock: not stale right after a check, stale once the interval has passed.
    assert.equal(rosterStale(), false);
    assert.equal(rosterStale(Date.now() + ROSTER_MAX_AGE_MS + 1000), true);
  } finally { await rm(out, { recursive: true, force: true }); }
});

test('roster while the brain runs: the list the app asks for goes through the same re-check', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(path.join(repoRoot(), 'apps', 'brain', 'server.mjs'), 'utf8');
  const line = src.split('\n').find((l) => l.includes("url === '/api/agents'"));
  assert.match(line, /rosterForTurn\(loadSubagents\)/);
  const app = await readFile(path.join(repoRoot(), 'apps', 'desktop', 'renderer', 'app.js'), 'utf8');
  assert.match(app, /addEventListener\('focus', loadAgentRoster\)/, 'the window reads the roster again when it gets the focus back');
  assert.match(app, /async cmdAgents\(\) \{\s*await loadAgentRoster\(\);/, 'and before it lists the specialists');
});

test('roster in the preamble: a failed sync is named as a fault, never as "no specialists"', async () => {
  const { sovereignPreamble } = await import('./system-prompt.mjs');
  const base = { persona: 'P', policyFloor: 'F' };
  const down = sovereignPreamble({ ...base, names: [], rosterProblem: 'registry down' });
  assert.ok(!down.includes('(none synced)'), 'never the "none" line when the cause is a failed sync');
  assert.match(down, /ROSTER \(closed set\): \(not loaded\)\./);
  assert.match(down, /Do not say that this installation has no specialists/);
  assert.match(down, /npm run agents:sync/);
  // An install with no specialist enabled keeps the plain line; a loaded roster carries no fault text.
  assert.match(sovereignPreamble({ ...base, names: [] }), /ROSTER \(closed set\): \(none synced\)\./);
  const ok = sovereignPreamble({ ...base, names: ['bob'], rosterProblem: 'stale' });
  assert.ok(ok.includes('ROSTER (closed set): bob.') && !ok.includes('DID NOT LOAD'));
});

// ── identity threading, checkpoint reachability, policy-injection lifecycle ─────────────
// The gate endpoint threads the SERVER-pinned identity (agent_type/agent_id) into the broker hooks.
// These tests drive the hooks exactly as the endpoint does and assert the three behaviors that are
// inert without that identity: the 45% ctx-checkpoint fires for a metered sub-turn, the sovereign policy injection
// is once-per-agent with an honest 'sent-to-runtime' audit, and SubagentStop clears the lifecycle state.
test('identity + fed meter make the ctx-checkpoint REACHABLE; identityless call stays clear of it', async () => {
  const ctxState = new Map();
  const b2 = createBroker({ ROOT, sse: () => {}, allowedTools: [], ctxState });
  // the sub-turn hook is built WITH its inherited (estate) tenant, exactly as
  // runSubagentTurn now builds it. Without one the tenant wall refuses the read before the checkpoint is
  // ever consulted, and this test would measure the tenant rule while claiming to measure the meter.
  const ESTATE = 'grp_estate_0001';
  const h = b2.hooksFor(() => {}, () => 'sub-key', { sovereign: true, subagent: true, tenant: { groupId: ESTATE }, estateGroup: ESTATE }).PreToolUse[0].hooks[0];
  const aid = 'sub-hector-test1';
  // The meter feed runSubagentTurn now writes from the bridge's `context` events (aid: → self, ctx: → meter).
  ctxState.set('aid:' + aid, aid);
  ctxState.set('ctx:' + aid, { pct: 55, budget: 60000 });
  // Same read op the catalogue allows — over budget WITH identity, it must be checkpoint-DENIED.
  const over = await h({ tool_name: 'mcp__analytics-read__read_nodes', tool_input: {}, tool_use_id: 't1', agent_id: aid, agent_type: 'hector' }, undefined, {});
  assert.equal(over?.hookSpecificOutput?.permissionDecision, 'deny');
  assert.match(String(over?.hookSpecificOutput?.permissionDecisionReason || ''), /CONTEXT CHECKPOINT/);
  // The SAME call without identity (the identityless shape) never reaches the checkpoint — it allows.
  const bare = await h({ tool_name: 'mcp__analytics-read__read_nodes', tool_input: {}, tool_use_id: 't2' }, undefined, {});
  assert.notEqual(bare?.hookSpecificOutput?.permissionDecision, 'deny');
  // Under budget with identity: allowed (the checkpoint denies at the threshold, not on identity alone).
  ctxState.set('ctx:' + aid, { pct: 10, budget: 60000 });
  const under = await h({ tool_name: 'mcp__analytics-read__read_nodes', tool_input: {}, tool_use_id: 't3', agent_id: aid, agent_type: 'hector' }, undefined, {});
  assert.notEqual(under?.hookSpecificOutput?.permissionDecision, 'deny');
});

test('sovereignPolicyInjection is once-per-agent, and SubagentStop resets it + clears the meter', async () => {
  const ctxState = new Map();
  const b2 = createBroker({ ROOT, sse: () => {}, allowedTools: [], ctxState });
  const aid = 'sub-ava-test2';
  const ident = { agentId: aid, agentType: 'ava' };
  // First ask returns the reminder; the second returns null (once per agent per lifecycle).
  const first = b2.sovereignPolicyInjection('sub-key', ident);
  assert.ok(first && /policy reminder/i.test(first), 'first injection carries the policy reminder');
  assert.equal(b2.sovereignPolicyInjection('sub-key', ident), null, 'second injection suppressed');
  // No identity → nothing to inject (the main sovereign turn's shape).
  assert.equal(b2.sovereignPolicyInjection('sub-key', {}), null);
  // SubagentStop (as runSubagentTurn's finally now fires it) clears seenPolicy AND the meter entries.
  ctxState.set('aid:' + aid, aid);
  ctxState.set('ctx:' + aid, { pct: 50, budget: 60000 });
  const stop = b2.hooksFor(() => {}, () => 'sub-key', { sovereign: true, subagent: true }).SubagentStop[0].hooks[0];
  await stop({ agent_id: aid, agent_type: 'ava', last_assistant_message: 'done' });
  assert.equal(ctxState.has('aid:' + aid), false, 'stop clears the aid index');
  assert.equal(ctxState.has('ctx:' + aid), false, 'stop clears the meter entry');
  assert.ok(b2.sovereignPolicyInjection('sub-key', ident), 'a NEW lifecycle for the same id injects again');
});

// ── the tenant wall at the BROKER hook (the harness lane's half of the shared rule) ─────────
// The sovereign gate applies turnContextGuard rule 3 (proven above); this proves the SAME rule fires
// inside the broker hook for the harness lane's estate-bound POOL connectors: analytics-read (estate machine
// key) and an estate-bound connector an extension brings. The load-bearing arm is the FIRST one: read_nodes is the exact op
// the analytics-read branch AUTO-ALLOWS, so a wall that sits after that branch (or never fires) turns this
// test red. An egress guard that keeps the connector unreachable can mask this hole;
// these arms keep it closed whenever the connector is reachable.
test('tenant-mismatch: the broker tenant wall refuses estate-bound pool connectors on a foreign-tenant turn', async () => {
  const { tenantWallDeny, ESTATE_BOUND_SDK, ESTATE_BOUND_SOVEREIGN } = await import('./runtime-tool-map.mjs');
  const ESTATE = 'grp_estate_0001';
  const FOREIGN = 'grp_demo_1';

  // The pure rule, both lane sets, all four quadrants.
  assert.ok(tenantWallDeny('mcp__analytics-read__read_nodes', FOREIGN, ESTATE, ESTATE_BOUND_SDK), 'foreign tenant + analytics-read → deny (harness set)');
  // An estate-bound connector an installed extension brings is walled by the same rule.
  for (const prefix of ESTATE_BOUND_SDK.filter((x) => x !== 'mcp__analytics-read__')) {
    assert.ok(tenantWallDeny(`${prefix}anything`, FOREIGN, ESTATE, ESTATE_BOUND_SDK), `foreign tenant + ${prefix} → deny (harness set)`);
  }
  assert.equal(tenantWallDeny('mcp__analytics-read__read_nodes', ESTATE, ESTATE, ESTATE_BOUND_SDK), null, 'estate tenant passes');
  assert.equal(tenantWallDeny('mcp__analytics-read__read_nodes', null, ESTATE, ESTATE_BOUND_SDK), null, 'no session tenant = machine lane, wall silent (the sidecar demands its tenant explicitly)');
  assert.ok(tenantWallDeny('mcp__analytics-read__read_nodes', FOREIGN, null, ESTATE_BOUND_SDK), 'UNVERIFIABLE estate group fails closed');
  assert.equal(tenantWallDeny('mcp__neleus__grc_get_node', FOREIGN, ESTATE, ESTATE_BOUND_SDK), null, 'harness grc tools are tenant-honest (JWT per call) — NOT walled on this lane');
  assert.ok(tenantWallDeny('mcp__neleus__grc_get_node', FOREIGN, ESTATE, ESTATE_BOUND_SOVEREIGN), 'the SAME grc tool IS walled on the sovereign lane (boot-frozen estate connector)');

  // The hook end-to-end: the wall must OUTRANK the analytics-read auto-allow branch.
  const b3 = createBroker({ ROOT, sse: () => {}, allowedTools: [] });
  const foreignHook = b3.hooksFor(() => {}, () => 'wall-key', { tenant: { groupId: FOREIGN }, estateGroup: ESTATE }).PreToolUse[0].hooks[0];
  const denied = await foreignHook({ tool_name: 'mcp__analytics-read__read_nodes', tool_input: {}, tool_use_id: 'w1' }, undefined, {});
  assert.equal(denied?.hookSpecificOutput?.permissionDecision, 'deny', 'foreign-tenant turn: the auto-allowed read op is DENIED at the hook');
  assert.match(String(denied?.hookSpecificOutput?.permissionDecisionReason || ''), /tenant-mismatch/, 'the refusal names the tenant mismatch');
  const deniedExt = await foreignHook({ tool_name: 'mcp__example-ext__query', tool_input: {}, tool_use_id: 'w2' }, undefined, {});
  assert.equal(deniedExt?.hookSpecificOutput?.permissionDecision, 'deny', 'foreign-tenant turn: an extension connector is DENIED at the hook');

  const estateHook = b3.hooksFor(() => {}, () => 'wall-key', { tenant: { groupId: ESTATE }, estateGroup: ESTATE }).PreToolUse[0].hooks[0];
  const allowedRead = await estateHook({ tool_name: 'mcp__analytics-read__read_nodes', tool_input: {}, tool_use_id: 'w3' }, undefined, {});
  assert.notEqual(allowedRead?.hookSpecificOutput?.permissionDecision, 'deny', 'estate-tenant turn: the read auto-allows as before');

  const bareHook = b3.hooksFor(() => {}, () => 'wall-key', {}).PreToolUse[0].hooks[0];
  const bareRead = await bareHook({ tool_name: 'mcp__analytics-read__read_nodes', tool_input: {}, tool_use_id: 'w4' }, undefined, {});
  assert.notEqual(bareRead?.hookSpecificOutput?.permissionDecision, 'deny', 'tenant-less hook (headless/eval): unchanged behavior');
});

test('command line: an installed extension adds its commands; a refused one, or none, adds nothing', async () => {
  const { extensionCommands } = await import('./grc.mjs');
  const { default: verify } = await import('../../packages/shared/module-verify.cjs');
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = await mkdtemp(join(tmpdir(), 'neleus-commands-'));
  try {
    assert.deepEqual(await extensionCommands(root), { commands: {}, usage: [] });
    for (const name of ['extra', 'refused']) {
      await mkdir(join(root, 'addons', name, 'brain'), { recursive: true });
      await writeFile(join(root, 'addons', name, 'brain', 'commands.mjs'), `export const commands = { ${name}: (a) => a };
export const usage = ['${name} <x>'];
`);
    }
    // A signed-package manifest that does not verify is what makes the loader refuse a folder.
    await writeFile(join(root, 'addons', 'refused', 'manifest.json'), '{"name":"refused"}');
    await writeFile(join(root, 'addons', 'refused', 'manifest.sig'), 'not a signature');
    const loadable = verify.loadableExtensions(root).map((x) => x.name);
    const got = await extensionCommands(root);
    assert.deepEqual(Object.keys(got.commands).sort(), loadable.sort(), 'exactly what the verifier loads');
    assert.ok(loadable.includes('extra') && !loadable.includes('refused'));
    assert.deepEqual(got.usage, ['extra <x>']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('an evidence file name an agent picks is one Windows accepts, in the brain and in the grc-write connector', async () => {
  const { evidenceFileName } = await import('./grc.mjs');
  assert.equal(evidenceFileName('Report "Q3": final?\r\n.md'), 'Report _Q3__ final___.md');
  assert.equal(evidenceFileName('a%22b%0d%0Ac 50%.md'), 'a_b__c 50%.md');
  assert.equal(evidenceFileName('Überprüfung 2026-07 (v2).md'), 'Überprüfung 2026-07 (v2).md');
  const rule = (file) => fs.readFileSync(path.join(repoRoot(), file), 'utf8').match(/evidenceFileName = .*(\.replace\(.*\));/)?.[1];
  assert.ok(rule('apps/brain/grc.mjs'));
  assert.equal(rule('catalogue/connectors/grc-write/src/client.ts'), rule('apps/brain/grc.mjs'));
  for (const file of ['apps/brain/grc.mjs', 'catalogue/connectors/grc-write/src/client.ts']) {
    assert.match(fs.readFileSync(path.join(repoRoot(), file), 'utf8'), /form\.append\(.file., .*evidenceFileName\(/, `${file} uploads under the cleaned name`);
  }
});

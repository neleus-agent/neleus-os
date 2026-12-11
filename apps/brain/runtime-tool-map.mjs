/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { extensionEstateBoundPrefixes, extensionToolNames } from './extensions.mjs';
// Runtime→broker tool translation. This is a SECURITY BOUNDARY, not a convenience shim.
//
// Why it exists: the broker decides by TOOL NAME — Read, Write, Grep,
// mcp__*. The Neleus Runtime speaks
// a DIFFERENT vocabulary: lowercase `read`, `write`, `exec`. None of those match any broker branch, so
// with an allowing fallthrough every runtime tool call would be allowed — including a read of a real .env
// shipped to a model provider. The broker would not be bypassed; it would be asked a question in a language
// it does not speak. The broker's terminal is DEFAULT-DENY, but this map stays load-
// bearing: the broker's branches read the harness lane's names and argument fields, so an untranslated
// call would still be judged with its security-relevant argument unread (point 2 below).
//
// So two translations happen here, and BOTH are load-bearing:
//   1. the tool NAME, so the right broker branch fires at all;
//   2. the security-relevant ARGUMENT, because the branches read `file_path` and `command`. A perfect
//      name match with an unread argument is the same defect one layer down: `deniedPath(undefined)`
//      is false, so an unmapped path argument reads as "no path" and sails through.
//
// DEFAULT DENY. An unmapped tool name is refused, not passed through. The runtime ships many more
// tools than are mapped below (message, cron, gateway, sessions_spawn, browser, …) and each one needs
// a deliberate decision about which broker rule governs it. Until someone makes that decision, the
// answer is no. Adding a row here is a governance act.

/**
 * Extract the first non-empty string among a set of candidate field names. Aliases are listed because
 * we are reading another product's argument shapes; a rename upstream must degrade to DENY (no value
 * found) rather than to ALLOW (value silently absent).
 */
const pick = (obj, ...keys) => {
  for (const k of keys) {
    const v = obj?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
};

// Content fields are taken verbatim (never trimmed): the bytes judged are the bytes written.
const rawText = (obj, ...keys) => {
  for (const k of keys) { const v = obj?.[k]; if (typeof v === 'string') return v; }
  return '';
};
// The runtime's edit takes edits[] of {oldText,newText} (sometimes sent as a JSON string), or a legacy
// top-level oldText/newText it appends to that list. Every replacement it would apply is forwarded.
const EDIT_JOIN = '\n…\n';
function editArgs(p) {
  let list = p?.edits;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = []; } }
  const edits = (Array.isArray(list) ? list : []).map((e) => ({
    old_string: rawText(e, 'oldText', 'old_string', 'oldString'),
    new_string: rawText(e, 'newText', 'new_string', 'newString'),
  }));
  const oldTop = rawText(p, 'oldText', 'old_string', 'oldString');
  const newTop = rawText(p, 'newText', 'new_string', 'newString');
  if (oldTop || newTop) edits.push({ old_string: oldTop, new_string: newTop });
  return {
    file_path: pick(p, 'path', 'file_path', 'filePath'),
    old_string: edits.map((e) => e.old_string).join(EDIT_JOIN),
    new_string: edits.map((e) => e.new_string).join(EDIT_JOIN),
    edits,
  };
}

// MCP servers the SOVEREIGN (runtime) lane may reach, as a CLOSED allowlist: a Map from the server's
// SANITIZED runtime name (the runtime emits MCP tool names as `<server>__<op>` with NO `mcp__` prefix —
// see vendor/openclaw-runtime/src/agents/agent-bundle-mcp-names.ts) to the BROKER PREFIX its ops rename
// under. A server not named here is denied exactly like an unmapped builtin — adding one is a deliberate
// governance act, same rule as a row below.
//
// The runtime name and the broker prefix are DELIBERATELY allowed to differ. The grc write tools live in
// the broker's `mcp__neleus__grc_*` vocabulary (broker.mjs GRC_WRITE_TOOLS), but the standalone connector
// that hosts them for the runtime is named `neleus-grc` — a DISTINCT name from the harness lane's in-proc
// `neleus` server, so `neleus-grc__grc_set_status` → `mcp__neleus__grc_set_status` reaches the broker's
// approval-gated grc branch, while a bare `neleus__X` (which the runtime cannot emit — no such server is
// declared to it) still denies at translation. The connector exposes ONLY the five grc_* ops, so the only
// names that can arrive are the five the broker already approval-gates; anything else default-denies.
//
// Each value is `{ prefix, ops }`:
//   • prefix — the broker vocabulary to rename this server's ops under (`mcp__<prefix>__<op>`).
//   • ops    — a CLOSED op-allowlist enforced HERE (fail-closed), or `null` to defer the op decision to the
//              broker. Use `null` ONLY when the broker owns a closed catalogue for that prefix; otherwise the
//              op set MUST live here, because the map is the security boundary and a passthrough to a
//              non-closed broker namespace would let a future connector op silently widen reach.
//
// Three servers ship today (the third, `neleus-delegate`, is described beside DELEGATE_OPS below):
//   • `analytics-read` → `analytics-read`, ops:null — Ava's READ-ONLY vault window. The broker's
//     own `mcp__analytics-read__` branch IS a closed catalogue (isAnalyticsReadOp fail-closes any non-read
//     op), so re-enumerating the ops here would be redundant.
//   • `neleus-grc` → `neleus`, ops:{the 5 grc writes} — the governed WRITE tools. CRITICAL: unlike
//     analytics-read, the broker prefix `neleus` is NOT a closed namespace — `mcp__neleus__` is dispatched
//     across many branches, several of which AUTO-ALLOW (run_command allowlist, ask_question/read_command
//     via allowSet, an extension's tools are their own write surface). So a bare passthrough would make the 5-op boundary
//     rest on the connector's advertised tool list rather than on this security boundary — the
//     "guard on the wrong layer" class. The closed op-allowlist below denies
//     any op outside the five, so a future/edited/compromised connector tool cannot reach run_command,
//     ask_question, an extension's tool, or an ungoverned grc_* op — it fail-closes here, before the broker.
// The gating stays TWO layers: this map answers "may the lane reach this server, and is the op in its closed
// set?", and the broker's grc branch answers "approve/deny this specific governed write". We RENAME
// `<server>__<op>` → `mcp__<prefix>__<op>` and pass the FULL params through unchanged, because a connector
// branch reads the whole tool_input, not just a file_path/command — extracting a subset here would blind the
// broker to the very args it gates on. That is why MCP tools are NOT modelled as RUNTIME_TOOL_MAP rows
// (which extract a narrow arg): a passthrough must preserve everything.
export const GRC_WRITE_OPS = new Set([
  'grc_create_node', 'grc_update_node', 'grc_create_link', 'grc_attach_evidence', 'grc_set_status',
]);
// Delegation (brain-owned orchestration) — the sovereign `neleus-delegate` connector exposes a
// single `delegate` op that renames to the broker's `mcp__neleus__delegate`. Same closed-allowlist discipline
// as grc: the broker prefix `neleus` is non-closed, so the one-op set is enforced HERE (fail-closed) — a
// future connector op cannot widen reach into run_command/ask_question/an extension's tools/grc under this prefix.
export const DELEGATE_OPS = new Set(['delegate']);
export const RUNTIME_MCP_SERVERS = new Map([
  ['analytics-read', { prefix: 'analytics-read', ops: null }],
  ['neleus-grc', { prefix: 'neleus', ops: GRC_WRITE_OPS }],
  ['neleus-delegate', { prefix: 'neleus', ops: DELEGATE_OPS }],
]);

/**
 * `requiresTarget` marks the tools whose whole gate IS the argument: a read or a write with no path we
 * can find must refuse, because the broker would otherwise evaluate an empty target and allow it.
 * Grep/Glob stay `requiresTarget:false` — but NOT because a pathless search is harmless. It is not: a
 * pathless (or '.'-scoped) traversal roots at the workspace and reaches .env/secrets without naming them
 * The broker's read branch evaluates the TRAVERSAL SCOPE itself (deniedScope) and
 * refuses a root-level or protected-ancestor scope on BOTH lanes, so the decision lives at the single
 * policy point rather than being duplicated here. Flipping these to `requiresTarget:true` would only
 * force the model to type '.', which the broker refuses anyway.
 */
export const RUNTIME_TOOL_MAP = {
  read: { broker: 'Read', requiresTarget: true, args: (p) => ({ file_path: pick(p, 'path', 'file_path', 'filePath', 'filename') }) },
  grep: { broker: 'Grep', requiresTarget: false, args: (p) => ({ file_path: pick(p, 'path', 'file_path'), pattern: pick(p, 'pattern', 'query') }) },
  glob: { broker: 'Glob', requiresTarget: false, args: (p) => ({ file_path: pick(p, 'path', 'file_path'), pattern: pick(p, 'pattern', 'glob') }) },
  // A write or edit forwards WHAT it writes as well as where: the approval card shows it and the key-shaped
  // content floor judges it. A path alone made the card blind and the floor run on nothing.
  write: { broker: 'Write', requiresTarget: true, args: (p) => ({ file_path: pick(p, 'path', 'file_path', 'filePath'), content: rawText(p, 'content', 'text', 'data') }) },
  edit: { broker: 'Edit', requiresTarget: true, args: (p) => editArgs(p) },
  // Shell maps to run_command, NOT to Bash: Bash is hard-disallowed and never reaches the hook, so
  // mapping there would route exec at a branch that does not exist. run_command is the gated rung —
  // command denylist, allowlist, then operator approval.
  // The runtime's working directory (`workdir`) becomes the broker's `cwd`, so the broker judges the folder the
  // command would run in. The fields that choose where or how it runs (another host or node, elevation, the
  // security and ask modes, extra environment) are not a model's to set: an exec that carries one is refused.
  exec: { broker: 'mcp__neleus__run_command', requiresTarget: true, refuse: execFieldRefusal, args: (p) => execArgs(p) },
};

// The runtime strips a trailing `</arg_value>` followed by one or more '>' from these values before it uses them
// (a malformed tool-call encoding some models emit); the broker must see the value the runtime will act on.
const XML_ARG_VALUE_SUFFIX = /<\/arg_value>>+$/;
const stripArgValueSuffix = (v) => (typeof v === 'string' ? v.replace(XML_ARG_VALUE_SUFFIX, '') : v);
function execArgs(p) {
  const cwd = pick({ workdir: stripArgValueSuffix(p?.workdir) }, 'workdir');
  return { command: pick(p, 'command', 'cmd', 'script'), ...(cwd ? { cwd } : {}) };
}
export const EXEC_FOREIGN_FIELDS = Object.freeze(['host', 'elevated', 'security', 'ask', 'node', 'env']);
const setValue = (v) => {
  if (v === undefined || v === null || v === false) return false;
  if (typeof v === 'string') return stripArgValueSuffix(v).trim() !== '';
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true;
};
function execFieldRefusal(p) {
  const set = EXEC_FOREIGN_FIELDS.filter((k) => setValue(p?.[k]));
  return set.length ? `runtime "exec" carried ${set.map((k) => `"${k}"`).join(', ')}, which a model may not set (where and how a command runs is not the model's choice); denied.` : null;
}

/**
 * Per-turn context guard — pure, so the gate test drives the SHIPPED
 * rule, not a mirror of it. Runs AFTER translation (broker vocabulary) and BEFORE the broker hook.
 * Three rules, each fail-closed, each only ever narrowing:
 *
 *  1. @-direct persona toolset: a direct-addressed specialist is gated by ITS OWN registry
 *     toolset — harness-lane parity with opts.allowedTools. A tool outside the grant refuses outright
 *     instead of riding the process-wide allowed set to an approval card.
 *  2. Persona vault writes: the grc connector's acting-agent is boot-frozen (Neleus), so a
 *     persona write would be attributed to the WRONG actor.
 *     Refuse rather than misattribute.
 *  3. Tenant guard: the lane's vault connectors are estate-bound (boot-frozen env). A turn
 *     whose app session sits in another tenant — or one whose estate group cannot be verified — must
 *     not reach them: reads would answer from the estate, writes would land in it.
 *
 * `owner` is the SERVER-pinned turn entry ({ directToolset?, directPersona?, tenant? });
 * `estateGroup` is the machine key's own groupId (null = unverifiable → rule 3 fails closed).
 * Returns `{ deny: <reason> }` or `{}` — it cannot approve anything.
 */
// A vault write: the core's grc_ tools, plus the in-process tools installed extensions declare through the
// seam (api.tools names are vault-write tools). Core names no module's tool namespace.
const EXTENSION_WRITE_TOOLS = new Set(extensionToolNames());
export function vaultWriteTool(tool, extensionWrites = EXTENSION_WRITE_TOOLS) {
  return tool.startsWith('mcp__neleus__grc_') || extensionWrites.has(tool);
}
export function turnContextGuard(tool, owner, estateGroup) {
  if (owner?.directToolset && !owner.directToolset.has(tool)) {
    // The same rule binds on BOTH paths a specialist can run on: @-direct and delegation.
    // Only the wording differs, because on the delegation path there is no "@" the operator typed.
    const who = owner.directPersona ? `@${owner.directPersona}`
      : (owner.subagent ? 'the delegated specialist' : 'this specialist');
    return { deny: `${who} does not hold the "${tool}" tool — a specialist is gated by ITS OWN registry toolset, not the orchestrator's, whether it was addressed directly or delegated to (reasons: persona-toolset, delegated-toolset).` };
  }
  if (owner?.directPersona && owner.directPersona !== 'neleus'
      && vaultWriteTool(tool)) {
    return { deny: `Vault writes on a direct @${owner.directPersona} turn are refused: this lane cannot attribute the write to ${owner.directPersona} (it would be recorded as Neleus — wrong actor). Ask Neleus to do it, or use the app.` };
  }
  // on a SUB-turn the absence of a tenant is not "the machine lane", it is a value we
  // could not establish; requireTenant turns that unknown into a refusal for estate-bound tools.
  const wall = tenantWallDeny(tool, owner?.tenant?.groupId, estateGroup, ESTATE_BOUND_SOVEREIGN, { requireTenant: !!owner?.subagent });
  if (wall) return { deny: wall };
  // This lane's vault connectors are started once with the machine key and carry no per-call user, so they act
  // with the KEY OWNER's authority. On a turn signed in as anyone else they would read the owner's floor and
  // record the owner as the human behind a write. Refused unless the turn's user IS the key owner; a lookup that
  // could not establish it (keyOwner not true) refuses too. No session at all is the machine lane, unchanged.
  if (owner?.tenant && ESTATE_BOUND_SOVEREIGN.some((p) => tool.startsWith(p)) && owner.tenant.keyOwner !== true) {
    return { deny: `"${tool}" acts with the machine key owner's authority on this lane, and the signed-in user is not that owner (reason: not-key-owner). Vault reads and writes for this account go through the app itself, which acts as you.` };
  }
  // the sovereign lane's analytics-read is a boot-frozen stdio connector that reads as the
  // main agent, so a delegated sub-turn cannot carry its own identity into it. Refuse, never read as Neleus.
  // After the tenant wall, so a tenant refusal keeps its own reason (the gate test measures that wall).
  if (owner?.subagent && tool.startsWith('mcp__analytics-read__')) {
    return { deny: `A delegated specialist cannot use "${tool}" on this lane: the analytics connector cannot act as the specialist, and it must not read as Neleus on its behalf (reason: cannot-act-as-specialist).` };
  }
  return {};
}

/**
 * THE INHERITANCE RULE — **a sub-turn is never LESS constrained than its parent.**
 *
 * A sub-turn can be under-constrained in more than one way (no tenant, no toolset), so what is enforced is
 * the rule, not a patch per field: this function is the SINGLE place a delegated sub-turn's governing context is built,
 * so a future field added to a parent turn's context has one obvious place to be inherited in.
 *
 * `parent` is the parent turn's SERVER-pinned entry, recovered by gate-time correlation
 * (delegation-visibility.mjs). It is never supplied by the delegate connector — that argument is
 * model-reachable, and a model-controllable tenant is worse than no tenant wall at all.
 *
 * - `tenant` is INHERITED verbatim. A parent that could not be correlated (unknown or ambiguous claim)
 *   yields null, which `turnContextGuard`'s requireTenant then refuses on for estate-bound prefixes —
 *   the accepted trade-off: a headless/eval sub-turn refuses vault reads. Availability sacrificed
 *   for confidentiality.
 * - `directToolset` is the INTERSECTION of the parent's surface and the specialist's own registry grant,
 *   so the sub-turn can only ever be narrower than either. The orchestrator's own surface is unbounded
 *   (`directToolset: null`), so in practice this is the specialist's grant — which is the point: without
 *   it the per-agent grant is a governance artifact that does not bind on this lane.
 * - `directPersona` is DELIBERATELY left null. Setting it would fire `turnContextGuard` rule 2 (persona
 *   vault writes) at the gate, ahead of — and therefore instead of — the broker's `isSubagentDenied`
 *   branch, which is the AUDITED refusal for exactly those tools. It would add no constraint (a subagent
 *   already holds no write tools) and would move a governed denial out of the audit chain.
 */
export function subTurnContext(parent, { toolset = null } = {}) {
  const own = toolset ? new Set(toolset) : null;
  const inherited = parent?.directToolset instanceof Set ? parent.directToolset : null;
  const directToolset = (own && inherited) ? new Set([...own].filter((t) => inherited.has(t)))
    : (own || inherited || null);
  return { subagent: true, tenant: parent?.tenant || null, directToolset, directPersona: null };
}

// ── The tenant wall, ONE rule for both lanes ────────────────────────────────────────────
// A connector is "estate-bound" when it answers from the estate REGARDLESS of the turn's app session:
// its credential is a machine key (or a raw DB socket) with no per-call session leg, so on a turn whose
// session sits in another tenant, reads would answer from the estate and writes would land in it. WHICH
// connectors those are differs per lane, so the sets are declared here — next to the rule — and the rule
// itself is shared: a second hand-written copy in the broker is how the sovereign gate and the harness hook
// would drift apart.
//   • Sovereign lane: the grc connector is boot-frozen estate (env at pool spawn) → grc + analytics-read.
//   • harness lane: the in-process vault tools forward the app session's JWT per call (tenant-honest)
//     — but the POOL connectors have no session leg: analytics-read rides the estate machine key, and an
//     extension may declare its own estate-bound prefixes. Those are the wall's harness set.
// Fail-closed: an unverifiable estate group refuses rather than guesses. No tenant on the turn = the
// machine lane (headless/eval), which declares its tenant explicitly at the sidecar.
export const ESTATE_BOUND_SOVEREIGN = ['mcp__analytics-read__', 'mcp__neleus__grc_'];
export const ESTATE_BOUND_SDK = ['mcp__analytics-read__', ...extensionEstateBoundPrefixes()];
// `requireTenant` flips the meaning of a MISSING tenant from "the machine lane, wall
// silent" to "a value we could not establish, refuse". It is set for DELEGATED sub-turns only: a
// sub-turn's tenant is inherited by gate-time correlation, and a correlation that failed is
// indistinguishable from a parent that genuinely had none — so the unknown fails closed rather than
// reading the estate through the machine key. On a PARENT turn nothing changes: no tenant there really
// does mean the machine lane, which declares its tenant explicitly at the sidecar.
export function tenantWallDeny(tool, tenantGroupId, estateGroup, boundPrefixes, { requireTenant = false } = {}) {
  if (!boundPrefixes.some((p) => tool.startsWith(p))) return null;
  if (!tenantGroupId) {
    if (!requireTenant) return null;
    return `This delegated sub-turn carries no declarable tenant, so an estate-bound vault tool would answer from the ESTATE through the machine key no matter which tenant the parent turn sits in (reason: undeclarable-tenant). A sub-turn must never be less constrained than its parent, so the unknown is refused rather than defaulted open. Ask Neleus to run the vault read on the parent turn and hand you the result.`;
  }
  if (estateGroup && tenantGroupId === estateGroup) return null;
  return `The app is logged into a different tenant than this lane's vault connectors serve (estate-bound machine key). Vault reads/writes here would silently use the WRONG tenant (reason: tenant-mismatch) — use the app's own GUI for tenant data.`;
}

/**
 * Translate one runtime tool call into the broker's vocabulary.
 * Returns `{ tool, input }` to be decided by the broker, or `{ deny: <reason> }`. Never returns
 * something that means "allow" — this function cannot approve anything, only narrow what gets asked.
 */
export function translateRuntimeTool(toolName, params) {
  const raw = String(toolName || '').trim();
  if (!raw) return { deny: 'runtime tool call carried no tool name' };

  // MCP-sourced tool? The runtime names these `<server>__<op>` (no `mcp__` prefix). Match a CLOSED set of
  // allowed servers CASE-SENSITIVELY on the emitted (sanitized) server name, and rename to the broker's
  // `mcp__<brokerPrefix>__<op>` (the prefix may differ from the runtime server name — see RUNTIME_MCP_SERVERS).
  // The op is whatever follows; hand the FULL params over. The op is NOT validated here on purpose — that is
  // the broker connector-branch's closed catalogue (e.g. isAnalyticsReadOp, or GRC_WRITE_TOOLS approval), so a
  // bogus op like `analytics-read__delete_everything` or an ungated `neleus-grc__whatever` still fail-closes
  // there (approval-gated grc ops are enumerated; anything else default-denies at broker.mjs terminal). This
  // check must run BEFORE the lowercase builtin lookup, because a server name may carry case the builtins do
  // not (and none of the six builtins contain `__`, so there is no collision to worry about). The two server
  // prefixes are non-overlapping, so iteration order does not matter.
  for (const [server, { prefix: brokerPrefix, ops }] of RUNTIME_MCP_SERVERS) {
    const prefix = `${server}__`;
    if (raw.startsWith(prefix)) {
      const op = raw.slice(prefix.length);
      if (!op) return { deny: `runtime MCP tool "${raw}" carried no operation after the "${prefix}" server prefix — denied.` };
      // Closed op-allowlist (when the broker prefix is not itself a closed namespace). Fail-closed: the
      // security boundary is HERE, not the connector's advertised tool list, so an op outside the set cannot
      // reach an auto-allowed or cross-surface broker branch under the "${brokerPrefix}" prefix.
      if (ops && !ops.has(op)) {
        return { deny: `runtime MCP op "${op}" is not in the closed allowlist for server "${server}" — denied. It maps onto the broker's non-closed "${brokerPrefix}" namespace, so the op set is enforced here (fail-closed); widening it is a deliberate governance act in brain/runtime-tool-map.mjs.` };
      }
      return { tool: `mcp__${brokerPrefix}__${op}`, input: (params && typeof params === 'object') ? params : {} };
    }
  }

  const name = raw.toLowerCase();
  const row = RUNTIME_TOOL_MAP[name];
  if (!row) {
    // The runtime ships its own subagent-spawn builtins (`sessions_spawn`, …). They stay DENIED — a
    // native-spawned sub-session's key is one we never pinned in ACTIVE, so its every tool call would
    // deny as unowned anyway — but a bare "no mapping" deny leaves a weaker driving model guessing. Ship
    // the correction IN the payload: name the one supported delegation tool so the model self-routes to it
    // instead of burning the turn on a tool that cannot work here. Still a deny; only the reason is useful.
    if (/spawn|subagent|^task$|delegat/i.test(name)) {
      return { deny: `Delegation on the governed lane is NOT done with "${name}". Call the tool named exactly "neleus-delegate__delegate" with { "agent": "<specialist name>", "task": "<the full task>" }. It runs that specialist as an advisory sub-turn and returns their answer for you to relay.` };
    }
    return { deny: `runtime tool "${name}" has no mapping onto a Neleus broker rule, so it cannot be governed — denied by default. Mapping it is a deliberate governance decision (brain/runtime-tool-map.mjs).` };
  }
  const p = params && typeof params === 'object' ? params : {};
  const refused = row.refuse?.(p);
  if (refused) return { deny: refused };
  const input = row.args(p);
  if (row.requiresTarget) {
    const target = input.file_path || input.command || '';
    if (!target) {
      return { deny: `runtime "${name}" carried no readable path/command argument, so the broker could not evaluate what it would act on — denied.` };
    }
  }
  return { tool: row.broker, input };
}

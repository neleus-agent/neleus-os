/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The permission broker. Security-critical control plane for agent builds from the web.
// An operator-APPROVED Write/Edit APPLIES for real (NELEUS_BUILD_DRYRUN=1 makes every write a no-op).
//
// Gate = a **PreToolUse hook** (not canUseTool): it fires for EVERY tool call — including the read tools the harness would
// otherwise auto-allow — and overrides bypass/default permission. It can be async, so it awaits the human approval
// round-trip. (canUseTool is skipped for auto-approved read tools, which is why the read-secret denylist must live here.)
//
// What this does (and deliberately does NOT do):
//  • Read/Grep/Glob → denied if the path is on the secret/scope denylist — closes the live exfil path even with
//    build mode OFF. Safe reads are allowed silently.
//  • Write/Edit → full human approval round-trip (SSE `permission_request` → POST decision → resolve). An
//    operator APPROVE returns `allow` → the harness applies the real write (audited `result:'applied'` + before-hash);
//    DENY/timeout → `deny`. Build mode is MFA-gated; the path is workspace-confined + denylist-checked first.
//  • Anything not in the allow-list / known-safe set (incl. mcp__ write tools) → default-deny.
//  • Every approved/denied/auto-denied action → a hash-chained audit entry.
//
// Honest Stage-B scope: writes APPLY, but only Write/Edit/NotebookEdit — `Bash`/`KillShell` stay hard-disallowed
// (enabling them needs OS containment first). Audit sink = LOCAL hash-chained JSONL + optional off-box copy.
// NELEUS_BUILD_DRYRUN=1 reverts approve→no-op.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync, existsSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyTotp, generateSecret, otpauthURI } from './totp.mjs';
import { CMD_DENY, execDenied } from '../../packages/shared/cmd-denylist.mjs';
// The egress destination floor is a SHARED module, not a private copy. A copy private to this file
// would leave every other egress site in the estate (a user-supplied URL among them) without the
// check. Same reason cmd-denylist.mjs is shared: one definition, or it drifts.
import { privateDestination, resolvedPrivateDestination } from '../../packages/shared/egress-floor.mjs';
import { extensionPolicyFor, extensionToolNames, extensionEgressHosts, extensionDenyPaths } from './extensions.mjs';
import { isAnalyticsReadOp } from '../../packages/shared/analytics-read-catalogue.mjs';
import { analyticsActingAgent } from './analytics-agent.mjs';
// The tenant wall is ONE shared rule (runtime-tool-map.mjs, pure, import-free), applied by
// the sovereign gate with its lane's estate-bound set and by THIS hook with the harness lane's. A second
// hand-written copy here is how the two lanes would drift apart.
import { tenantWallDeny, ESTATE_BOUND_SOVEREIGN, ESTATE_BOUND_SDK } from './runtime-tool-map.mjs';
import { knowledgeWall } from './knowledge-wall.mjs';
import { readBuildAuditChain, appendAuditEntry, recoverTornTail, auditPaths } from './build-audit-verify.mjs';
import { hardenSecretFile } from '../../packages/shared/harden-secret-file.cjs';
import moduleVerify from '../../packages/shared/module-verify.cjs';
import { loopbackOwnerGuard } from '../../packages/shared/model-listener-owner.mjs';

const READ_TOOLS = new Set(['Read', 'Grep', 'Glob']);
const WRITE_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit', 'MultiEdit']);
// WebSearch is deliberately NOT in this set. It is egress twice over (the query leaves the box; the
// results are untrusted ingress), so listing it as "known safe" would let every search sail through
// the allowSet with zero gate and zero audit. It has its own
// egress branch in the hook, same kind as WebFetch. (WebFetch stays listed only for allowSet completeness;
// its branch also fires first, so neither name ever reaches the allowSet auto-allow.)
const KNOWN_SAFE = new Set(['WebFetch', 'Agent', 'Task', 'TodoWrite', 'ToolSearch', 'ExitPlanMode']); // legit non-file tools
const DANGER_META = new Set(['SlashCommand']); // non-mcp, non-file tools that can still do more than read/orchestrate
// The hook's terminal fallthrough is DEFAULT-DENY. With a terminal `return ALLOW()`, a tool NAME the
// broker does not recognise would read as a silent yes: a cross-lane call (the runtime's lowercase
// `read`/`write`/`exec` matches no branch) would become an approval.
// This is the ONLY set of non-mcp built-in tool names that legitimately fall through to the
// end benignly — everything with real reach (file writes, shell, egress, every mcp__ tool, powerful meta
// tools) is decided by an explicit branch above. `BashOutput` reads a background shell's output; it is
// inert here (Bash/KillShell are hard-disallowed before the hook runs, so no such shell exists) but it is
// a read-only introspection built-in, so it is named rather than denied. Adding a name here is a
// deliberate governance act — the same rule the runtime tool-map states (brain/runtime-tool-map.mjs).
const BENIGN_BUILTINS = new Set(['BashOutput']);

export const BROKER_DISALLOWED = ['Bash', 'KillShell']; // built-in shell stays hard-off; agents use run_command (gated) instead.

// Agent shell execution. The built-in Bash is disabled; agents call the custom `run_command`
// tool (mcp__neleus__run_command), and THIS broker gates it: a hard denylist blocks destructive/exfil
// commands outright; a tight allowlist auto-runs clearly safe read-only introspection + tests; anything
// else needs a one-click operator approval (same round-trip as Write). The operator always sees the exact
// command. Lists are deliberately conservative — when unsure, it falls through to approval, not auto-run.
// Falling off the read-only allowlist ALSO means falling under the build-mode window. A shell
// can write, so "not provably read-only" is treated as a write and requires the same armed window Write/Edit
// requires — otherwise the build gate covers two tool names rather than the capability it claims to govern.
export const RUN_COMMAND_TOOL = 'mcp__neleus__run_command';
// GRC vault write — the brain's GRC write tools land changes
// into the shared `neleus_grc` vault via the sidecar (machine key + X-AI provenance): create a node, update
// its fields, create a typed cross-domain link, attach evidence, or transition its status. Each is gated as
// a connector-write: a one-click operator approval by default, arm-able in Balanced/Autonomous (low-risk:
// an internal, EU-sovereign, fully-audited write — no external send, no spend). Must be branch-handled
// BEFORE the allowSet auto-allow (they are also in the harness lane's allowed tools so Neleus can call them).
export const GRC_WRITE_TOOLS = new Set([
  'mcp__neleus__grc_create_node',
  'mcp__neleus__grc_update_node',
  'mcp__neleus__grc_create_link',
  'mcp__neleus__grc_attach_evidence',
  'mcp__neleus__grc_set_status',
]);
// In-process vault-write tools an installed extension adds to the brain's own server. Each is decided by the
// policy its extension registered; a delegated specialist may not call any of them (isSubagentDenied).
export const EXTENSION_WRITE_TOOLS = new Set(extensionToolNames());
// Delegation (brain-owned sovereign orchestration) — Neleus (the hub) hands a scoped task to a
// specialist sub-turn. Broker-gated: auto-allow + audit for the ORCHESTRATOR (parity with the harness lane's Task
// tool, which is allow-listed), DENIED for a subagent (no peer-to-peer; hub-and-spoke). The sub-turn it starts
// is itself fully gated as an advisory subagent.
export const DELEGATE_TOOL = 'mcp__neleus__delegate';

// ── A delegated sub-turn acts as ITS OWN agent at the sidecar ──
// The in-process vault tools build their sidecar call from the TURN's context, which names the
// main agent. Because the main agent mirrors its human, a subagent's read riding that name would
// inherit the human's full role. So this hook, which sees which subagent made each tool call, records
// it against the call's tool_use_id; the tool handler receives the same id from the harness as
// `extra.toolUseId` and acts as that subagent. Nothing here is visible to, or settable by,
// the model. A sub-turn call without a readable agent type is recorded as an unknown agent, which the
// sidecar refuses: fail closed. Entries are taken once and expire.
const SUB_TURN_TTL_MS = 10 * 60_000;
const subTurnActors = new Map(); // tool_use_id -> { agent, at }
export function noteSubTurnActor(toolUseId, agent) {
  const now = Date.now();
  if (subTurnActors.size > 2000) for (const [k, v] of subTurnActors) if (now - v.at > SUB_TURN_TTL_MS) subTurnActors.delete(k);
  subTurnActors.set(String(toolUseId), { agent: String(agent), at: now });
}
/** 'main', the subagent's type, or null when this hook never saw the call. Single use. */
export function takeSubTurnActor(toolUseId) {
  if (!toolUseId) return null;
  const hit = subTurnActors.get(String(toolUseId));
  if (!hit) return null;
  subTurnActors.delete(String(toolUseId));
  return Date.now() - hit.at > SUB_TURN_TTL_MS ? null : hit.agent;
}
// Tools a delegated SUBAGENT (advisory) may NOT call: any vault write, delegation, file write, shell
// exec, or web egress. Reads (analytics-read catalogue, Read/Grep/Glob, BashOutput) are intentionally absent —
// they proceed to their normal gated branches (keeping the path denylist + read catalogues). This is the
// per-session enforcement of "subagents hold no write tools" on the sovereign lane, whose shared gateway would
// otherwise expose the full tool surface to every session.
// Egress classification — ONE answer to "does this call leave the box?", shared by the subagent floor,
// the exec gate and the audit notes so the egress surfaces can never drift apart (one surface
// with a branch, another with only a comment). `net-exec` marks a shell command whose VERB reaches the
// network (transfer/remote/lookup/package tools) — such a command needs the 'egress' arm on top of 'exec',
// because an exec-only standing arm was never consent to egress. The verb list is deliberately about
// network REACH, not destructiveness (CMD_DENY owns that), and a miss here still falls to the operator
// prompt via the allowlist floor — this classifier only ever NARROWS an auto-approval.
// `gh` is on the auto-allow floor for READ-ONLY subcommands, but every one of them is an authenticated
// GitHub API call — it leaves the box. Classifying it here does NOT change what auto-allows (the allowlist
// floor is consulted first); it makes the egress VISIBLE in the audit line, closing for exec the same
// "egress that leaves no trace" gap the WebFetch/WebSearch branches close.
const CMD_NET_VERB = /(?:^|[\s;&|(])(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|ssh|scp|sftp|telnet|nc|ncat|nslookup|resolve-dnsname|test-netconnection|ping|npx|winget|choco|gh|git\s+(?:fetch|pull|push|clone|ls-remote|remote|submodule)|npm\s+(?:install|i|ci|update|publish|view|search|audit)|pip3?\s+(?:install|download))\b/i;
export function egressKind(tool, ti = {}) {
  if (tool === 'WebFetch') return 'webfetch';
  if (tool === 'WebSearch') return 'websearch';
  if (tool === RUN_COMMAND_TOOL && CMD_NET_VERB.test(String(ti?.command ?? ''))) return 'net-exec';
  return null;
}
// Every DESTINATION an egress-classified call will reach, so the destination floor can be applied ONCE, at
// the classifier, instead of per-branch. A floor living in the WebFetch branch would let
// `curl http://169.254.169.254/` via run_command walk straight past it — a floor shaped like one tool
// name rather than like the capability.
// WebSearch returns [] deliberately: its destination is the search provider, not a caller-chosen host.
// HONEST SCOPE: this reads URLs, IP literals and host[:port][/path] tokens out of a command. A token without a
// scheme counts when it can only be a destination: a bracketed IPv6, a dotted IPv4 (127.0.0.1, 0177.0.0.1), a hex
// IPv4, a name the floor refuses on sight (localhost, *.local), a short IPv4 form with a port or a path (127.1:3001/x,
// 2130706433/x), a host with a port (localhost:4180/api) and a dotted name with a path (evil.example/x). A short
// number alone (`ping -c 4`, `--max-time 0.5`), a package@version and a relative output path stay out.
// It does NOT parse shell grammar (CMD_CODE_CARRIER already refuses anything that could hide a second command
// from an auto-approval), and a host it cannot see still faces the full existing ladder — the floor only ever NARROWS, exactly as
// egressKind's own note says. Over-refusing a token that merely looks like a private IP is the safe
// direction and lands on an operator prompt, never on silent breakage.
export function egressHosts(tool, ti = {}) {
  const kind = egressKind(tool, ti);
  if (kind === null || kind === 'websearch') return [];
  if (kind === 'webfetch') {
    try { return [new URL(ti.url || ti.URL || '').hostname]; } catch { return []; }
  }
  const hosts = [];
  for (const raw of String(ti?.command ?? '').split(/\s+/)) {
    const tok = raw.replace(/^["']+|["']+$/g, '');
    if (!tok) continue;
    const url = tok.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#\s]+)/i);
    if (url) { hosts.push(url[1].replace(/^[^@]*@/, '').replace(/:\d+$/, '')); continue; }
    const bracketed = tok.match(/^(?:[^@\s]*@)?\[([0-9a-f:.]+)\](?::\d+)?(?:[/?#].*)?$/i); // [::1]:4180, [::ffff:127.0.0.1]/x
    if (bracketed) { hosts.push(bracketed[1]); continue; }
    // scp user@10.0.0.5:/x, nc 10.0.0.1 4444, curl localhost:4180/api/health, wget 10.0.0.1/x, curl 127.1:3001/x
    const hostish = tok.match(/^([^@\s]*@)?([a-z0-9][a-z0-9._-]*)(:\d+)?((?:[/?#]|:[/~]).*)?$/i);
    if (!hostish) continue;
    const [, at, host, port, rest] = hostish;
    const ipv4 = /^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){3}$/i;   // 127.0.0.1, 0177.0.0.1, 0x7f.0.0.1
    const shortV4 = /^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+)){0,2}$/i; // 127.1, 2130706433, 0x7f000001
    if (ipv4.test(host) || /^0x[0-9a-f]+$/i.test(host)) hosts.push(host);
    else if (shortV4.test(host)) { if ((port || rest) && !at) hosts.push(host); }
    else if (privateDestination(host) || port || (rest && host.includes('.'))) hosts.push(host);
  }
  return hosts;
}
// Key-shaped CONTENT must not be persisted from the agent lane, even
// under an approved or standing-approved write: a harvested credential written to disk outlives the
// session that harvested it. Tight, prefix-anchored classes only — entropy heuristics false-positive
// on hashes and fixtures, and a noisy gate is how a control joins the inert list. Returns the class
// label (for an honest deny message) or null. Scans NEW content only — an edit that REMOVES a key
// (old_string carries it, new_string doesn't) is cleanup and must stay possible.
export function keyShapedContent(s) {
  const t = String(s ?? '');
  const CLASSES = [
    ['private-key block', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
    ['AWS access-key-id', /\bAKIA[0-9A-Z]{16}\b/],
    ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{22,}\b/],
    ['Slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
    ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
    ['OpenAI-style secret key', /\bsk-[A-Za-z0-9]{40,}\b/],
    ['Neleus machine key', /\bomni_[A-Za-z0-9]{16,}\b/],
  ];
  for (const [label, re] of CLASSES) if (re.test(t)) return label;
  return null;
}
export function isSubagentDenied(tool) {
  return tool === 'Write' || tool === 'Edit'
    || tool === RUN_COMMAND_TOOL
    || egressKind(tool) !== null   // WebFetch AND WebSearch — egress is egress
    || tool === DELEGATE_TOOL
    || GRC_WRITE_TOOLS.has(tool)
    || EXTENSION_WRITE_TOOLS.has(tool);
}
// CMD_DENY (destructive/exfil patterns) is the shared, canonical denylist — also used by the renderer's
// `!` user-command floor (packages/shared/cmd-denylist.mjs), so the two paths can never drift.
// The allowlist is READ-ONLY verbs whose ARGUMENTS cannot carry code or reach the network. The
// metacharacter guard below is
// necessary but not sufficient, because several verbs are themselves code carriers via their own args
// with NO shell metacharacter — so the gate sits at verb+argument-shape, not just the string.
// Deliberately EXCLUDED, each falls through to the operator prompt:
//   git fetch/pull/clone/ls-remote/remote — accept a remote/URL, so `git fetch 'ext::sh -c …'` is arbitrary
//     `sh -c` via git's ext:: transport helper (full RCE), a plain URL is unaudited egress, and `remote
//     add/set-url` is persistence. git branch/tag create or delete refs (writes).
//   npm run <script> / ci / test — execute shell: `run` = arbitrary package.json script the caller names;
//     `ci` runs dependency install lifecycle scripts (`npm ci --registry=evil` = supply-chain RCE); `test`
//     runs the repo test script. Only the read-only queries (ls/list/outdated/--version) stay on the floor.
//   node --test <file> — EXECUTES the referenced file; only --version/--check parse without running.
// The kept verbs take only paths/flags, never a remote/URL/script, so no argument carries code or egress.
const CMD_ALLOW = [
  /^git\s+(status|log|diff|show|rev-parse|ls-files|ls-tree|describe|--version)\b/i,
  /^gh\s+(pr\s+(list|view|status|checks|diff)|repo\s+view|run\s+(list|view)|--version)\b/i, // read-only GitHub; `gh auth` always asks the operator (some of its forms print the token)
  /^npm\s+(ls|list|--version|-v)\b/i,
  // node: exactly `node --version`, or `node --check <one file>` with no other flag (a preload such as -r,
  // --import, --require, --loader or --env-file would run or read something before the check).
  /^node\s+--version\s*$/i, /^node\s+--check\s+[^\s-]\S*\s*$/i, /^npx\s+--version\b/i,
  /^(ls|dir|pwd|whoami|date|echo|hostname)\b/i,
];
// tsc is handled by a CLOSED SAFE-FLAG ALLOWLIST rather than a CMD_ALLOW prefix:
// tsc has an OPEN, growing set of diagnostic flags that WRITE a file despite --noEmit
// (--generateTrace / --generateCpuProfile / --incremental+--tsBuildInfoFile, each proven to create/truncate an
// arbitrary absolute path outside the exec cwd). Blocklisting them is a losing race. So `npx tsc`
// auto-allows ONLY when --noEmit is present AND every flag is in this small read-only set; ANY other flag
// falls through to the operator prompt. (git/npm keep the enumerated write/egress blocklist: their write
// surface is small and closed — --output*, --registry — against a LARGE set of legitimate read-only flags,
// where the asymmetry favours a blocklist. tsc is the opposite: few safe flags, open write set → allowlist.)
const TSC_SAFE_FLAG = /^(?:--noEmit|--pretty|--noErrorTruncation|--strict|--skipLibCheck)$/;
function isSafeTscInvocation(t) {
  // t has already passed CMD_CODE_CARRIER (no shell metacharacter), so a whitespace split is faithful.
  const toks = t.split(/\s+/);
  if (!/^npx$/i.test(toks[0]) || !/^tsc$/i.test(toks[1] || '')) return false;
  let hasNoEmit = false;
  for (let i = 2; i < toks.length; i++) {
    const tok = toks[i];
    // FILE-INDIRECTION guard: a @response-file or a -p/--project tsconfig can define WRITE
    // directives (--generateCpuProfile, incremental+tsBuildInfoFile) the broker never sees — so a visible-flag
    // allowlist would NOT hold over EFFECTIVE flags. Refuse both → operator prompt. `-p`/`--project` are simply
    // absent from TSC_SAFE_FLAG (caught below); @file is a bare token, so reject it explicitly. No estate script
    // uses either form, so the read-only floor (`npx tsc --noEmit [--pretty …]`) is unaffected.
    if (tok.startsWith('@')) return false;                     // response file — can carry arbitrary flags
    // A bare token is NOT always a path. Every flag in TSC_SAFE_FLAG is a
    // BOOLEAN, and tsc's command-line parser accepts an explicit `true`/`false` as that flag's VALUE and
    // consumes it — so `npx tsc --noEmit false` sets hasNoEmit while turning emit back ON, and the floor
    // would auto-allow a project-wide .js write. The broker cannot see which flag a bare word binds to, so
    // it must not vouch for one: refuse and let it fall to the operator prompt. (Refusing on the token
    // alone keeps this correct whatever tsc's parser does — we decline to guess either way.)
    if (/^(?:true|false)$/i.test(tok)) return false;            // boolean-flag VALUE, not a path
    if (!tok.startsWith('-')) continue;                        // a bare path only typechecks under --noEmit
    const flag = tok.includes('=') ? tok.slice(0, tok.indexOf('=')) : tok;
    if (!TSC_SAFE_FLAG.test(flag)) return false;               // any other flag (incl. -p/--project) → prompt
    if (flag === '--noEmit') hasNoEmit = true;
  }
  return hasNoEmit;   // bare `npx tsc` (no --noEmit) EMITS JS files, so it must prompt too
}
// A kept read-only verb can
// still WRITE a file or REACH the network through its own value-flag, with NO shell metacharacter, so
// neither CMD_CODE_CARRIER nor the verb allowlist can see it. Concretely: `git {diff,log,show}
// --output=<path>` opens (truncates) any path — even absolute, outside the exec cwd — before diffing;
// `npm … --registry=<url>` egresses to an attacker host; `tsc --generateTrace <dir>` writes a trace dir.
// Reject these value-flags outright so such a command falls through to the operator prompt. Enumerated (a
// small, auditable set) rather than "any --flag" so genuine read-only flags (--oneline, --noEmit, -p) still
// auto-allow. Long forms only — the short -o collides with `ls -o` and git's -O orderfile is a read.
const CMD_WRITE_OR_EGRESS_FLAG = /(?:^|\s)(?:--output(?:-directory|-dir)?|--generateTrace|--registry)\b/i;
export function execHasWriteOrEgressFlag(cmd) { return CMD_WRITE_OR_EGRESS_FLAG.test(String(cmd ?? '')); }
// The STRUCTURAL half of the exec floor. Every CMD_ALLOW pattern is ^-anchored but
// UNTERMINATED and is tested against the whole command string, which is then handed verbatim to a real
// shell — so without this guard an allowlisted word used as a PREFIX auto-allows everything chained after
// it (`ls; python -c …`, `echo x | bash`, `echo pwned > ~/.bashrc`, `ls $(whoami)`). We do NOT parse-and-
// clear each segment (a parser is one more surface an injection can fool); we simply refuse to auto-allow
// anything that CAN carry a second command or a side effect, and let it fall through to the operator prompt
// (which already works). Rejected carriers: ; & | < > ` $ ( ) { } and newlines/CR. Backslash is intentionally
// NOT rejected (Windows paths). The read-only workflow floor (ls, git status, git log --oneline, pwd,
// npx tsc --noEmit) contains none of these, so it is untouched. Exported so a test can import it.
const CMD_CODE_CARRIER = /[;&|<>`$(){}\n\r]/;
export function execHasCodeCarrier(cmd) { return CMD_CODE_CARRIER.test(String(cmd ?? '')); }
// The shell verbs on the floor (ls, dir, echo ...) also read PowerShell drives that are not files: `ls env:`,
// `dir Env:\NELEUS_AUDIT_KEY`, `variable:`, `HKCU:`, `cert:`. The terminal inherits the app's environment, so
// such a read can print a key. A token naming a drive of two or more letters (quoted or not, any case, also
// after `-Path:`) keeps the command off the floor; it then asks the operator. One-letter drives (C:) stay.
export function execReadsShellDrive(cmd) {
  const t = String(cmd ?? '').trim();
  return /^(?:ls|dir|pwd|whoami|date|echo|hostname)\b/i.test(t) && /(?:^|[\s'"=:,])[A-Za-z][A-Za-z0-9_]+:/.test(t.replace(/^\S+/, ''));
}
const deniedCommand = (c) => execDenied(c);
const allowedCommand = (c) => {
  const t = String(c ?? '').trim();
  if (execHasCodeCarrier(t) || execHasWriteOrEgressFlag(t) || execReadsShellDrive(t)) return false;
  if (/^npx\s+tsc\b/i.test(t)) return isSafeTscInvocation(t);   // closed safe-flag allowlist (not a prefix)
  return CMD_ALLOW.some((re) => re.test(t));
};
// Re-export the shared denylist check for defense-in-depth: the run_command tool handler hard-blocks
// denylisted commands itself, so a destructive command never runs even if the hook were bypassed.
export { execDenied };

// The vendored runtime rewrites a file tool's path argument INSIDE execute, after this gate has judged it: a
// trailing '</arg_value>' followed by one or more '>' is stripped, then a hallucinated Office extension
// ('.docodex', '.xlscodex', ...) becomes '.docx', '.pptx' or '.xlsx'. The exec tool strips the same suffix from
// its command, and every path-shaped exec token is judged through pathForms, so that lane sees the stripped form
// too. These are exact ports of the runtime's stripMalformedXmlArgValueSuffix and
// normalizeFileToolPathParam (its agent-tools params module), every regex and the extension map included, so
// the path the gate judges includes the path the tool opens. A guard test holds them byte-identical.
const XML_ARG_VALUE_SUFFIX_RE = /<\/arg_value>>+$/;
const HALLUCINATED_OFFICE_PATH_EXTENSION_RE = /\.(doc|ppt|xls)(?:odex|codex|xodex|xcodex)$/i;
const OFFICE_EXTENSION_BY_FAMILY = { doc: '.docx', ppt: '.pptx', xls: '.xlsx' };
export function stripMalformedXmlArgValueSuffix(value) {
  return value.includes('</arg_value>') ? value.replace(XML_ARG_VALUE_SUFFIX_RE, '') : value;
}
export function normalizeFileToolPathParam(value) {
  return stripMalformedXmlArgValueSuffix(value).replace(HALLUCINATED_OFFICE_PATH_EXTENSION_RE,
    (match, family) => OFFICE_EXTENSION_BY_FAMILY[family.toLowerCase()] ?? match);
}

// The operator-approval window: how long an interactive permission_request waits for a human before it
// auto-denies (awaitOperator). Exported + env-tunable because the SOVEREIGN runtime lane's gate timeouts
// must be sized ABOVE it (runtime-neleus.mjs derives NELEUS_RUNTIME_GATE_TIMEOUT_MS = this + margin), so a
// gated write on that lane can actually wait for the click instead of the 4s gate fetch denying first.
// Keeping this the single source means the two can never drift out of agreement.
export const APPROVAL_TIMEOUT_MS = Number(process.env.NELEUS_APPROVAL_TIMEOUT_MS || 120000);

const ALLOW = () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } });
// ALLOW variant that REWRITES the tool args before dispatch (the hook result's updatedInput).
const ALLOW_WITH = (updatedInput) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput } });
const DENY = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });

// Data-class floor — the broker AUTHORITATIVELY raises an offload's data_class to at
// least the floor BEFORE the mcp__llm connector sees it, so an agent cannot under-declare below it (unlike
// the connector's `?? default`, which a declared-LOW value bypasses). Ordinal: public<internal<confidential<
// restricted. Floor = NELEUS_LLM_DATA_CLASS_FLOOR, else LLM_DEFAULT_DATA_CLASS (the connector floor, so ONE
// env sets both), else 'confidential' (GRC-safe). The connector's vault-ID escalation + host-pinned gate
// then run on top (defense in depth).
export const DATA_CLASS_RANK = { public: 0, internal: 1, confidential: 2, restricted: 3 };
export const DATA_CLASS_FLOOR = (() => {
  const raw = String(process.env.NELEUS_LLM_DATA_CLASS_FLOOR ?? process.env.LLM_DEFAULT_DATA_CLASS ?? 'confidential').trim().toLowerCase();
  return raw in DATA_CLASS_RANK ? raw : 'confidential';
})();
// Pure decision (exported so it can be tested on its own): given a declared class (may be absent/unknown/mixed-case) and
// a floor, return the class to INJECT when declared is below the floor, else null (leave the args untouched).
// Absent/unknown ranks below every real class, so an untagged offload is always raised to the floor.
export function raiseToFloor(declared, floor = DATA_CLASS_FLOOR) {
  const d = String(declared ?? '').trim().toLowerCase();
  const dRank = d in DATA_CLASS_RANK ? DATA_CLASS_RANK[d] : -1;
  const fRank = DATA_CLASS_RANK[floor] ?? DATA_CLASS_RANK.confidential;
  return dRank < fRank ? floor : null;
}

// Tier/standing policy — hoisted to module scope + exported so the CI fitness functions can assert the
// invariant directly (infra-act is never auto-armable). Pure functions of their args; no closure use.
// Kinds an operator can standing-arm ("approve all like this"). NB: 'infra-act' is DELIBERATELY ABSENT
// — a destructive infra act must never be blanket-approved; setStanding rejects it.
export const STANDING_KINDS = ['write', 'exec', 'egress', 'connector-write'];
// The tier matrix: which kinds a tier IMPLICITLY auto-approves. The `!highRisk` carve-outs are the
// floors that stay gated even in Autonomous. infra-act returns false FIRST, for every tier — the machine
// form of "Tier-3 can never inherit Tier-1/2 auto-approval".
export function tierArms(tier, kind, highRisk) {
  if (kind === 'infra-act') return false;                                 // NEVER tier-auto-armed, any tier
  if (tier === 'autonomous') {
    if (kind === 'write' || kind === 'connector-write') return !highRisk; // highRisk stays gated
    if (kind === 'exec' || kind === 'egress') return true;                // denylist/allowlist remain the floor
    return false;
  }
  if (tier === 'balanced') return kind === 'connector-write' && !highRisk; // only low-risk connector sends
  return false;                                                            // guarded arms nothing
}

export function createBroker({ ROOT, sse, allowedTools = [], installMode = 'full', ctxState = new Map(), execRoot = process.env.NELEUS_WORKSPACE || ROOT, sinkOwnerCheck = loopbackOwnerGuard('audit copy endpoint') }) {
  // The folder the desktop runs an agent's command in: its workspace (NELEUS_WORKSPACE when set), the repository
  // otherwise. A command's cwd and its relative paths are judged where they will resolve, under this folder; the
  // file denylist itself guards ROOT, so a workspace outside ROOT fails closed (see the run_command branch).
  const EXEC_ROOT = path.resolve(String(execRoot || ROOT));
  // Context-checkpoint threshold (% of a subagent's governance budget) past which the PreToolUse hook
  // DENIES new work, forcing a hand-back. ctxState is metered by server.mjs (same process). Env-overridable.
  const CTX_GATE_PCT = Number(process.env.NELEUS_CTX_GATE_PCT || 45);
  // Terse binding-policy reminder injected once, on a subagent's first PostToolUse (the full floor is
  // already baked into its system prompt by sync-agents.mjs; this is the model-visible "you did receive it" beat).
  const POLICY_REMINDER = 'NELEUS policy reminder: you hold no vault-write tools — return the typed envelope your persona names, status leading, for Neleus to persist; at ~45% context, stop and hand back; never approve your own output; escalate unknowns rather than guessing.';
  const seenPolicy = new Set(); // agent_id → policy already injected (first-tool-only)
  // The log, and its anchor outside var/ (build-audit-verify.mjs says what each one proves).
  // The same paths as auditPaths(ROOT), which the verifier uses.
  const AUDIT_DIR = path.join(ROOT, 'var', 'audit');
  const AUDIT_FILE = path.join(AUDIT_DIR, 'build-audit.jsonl');
  const AUDIT_ANCHOR = auditPaths(ROOT).anchor;
  // The build-audit HMAC key is REQUIRED from the
  // environment (root .env, gitignored) with NO in-code fallback. With a committed default
  // literal, a code-exec bug could read
  // the key straight from the source and FORGE audit entries — code-exec + audit-forgery composed. Fail-closed:
  // an absent key throws at broker construction (brain boot) rather than silently signing with a known key.
  // Rotation: stop the brain, run node apps/brain/build-audit-verify.mjs --set-aside (the log and its anchor move
  // aside; the log stays verifiable under the old key), set a new NELEUS_AUDIT_KEY, start again: the next entry is a
  // GENESIS under the new key. Test harnesses set a known
  // non-production key at their top.
  const AUDIT_KEY = process.env.NELEUS_AUDIT_KEY;
  if (!AUDIT_KEY) {
    throw new Error('NELEUS_AUDIT_KEY is required (fail-closed): the build-audit HMAC chain refuses to run with a default/committed key. Set it in the root .env (gitignored): setup writes one when it creates that file; otherwise add NELEUS_AUDIT_KEY=<64 hex characters> by hand.');
  }
  // A short or typed key (a word, a placeholder) is guessable, so the chain it signs proves nothing: the key
  // must be 32 random bytes written as 64 hex characters, the shape setup writes.
  if (!/^[0-9a-f]{64}$/i.test(AUDIT_KEY)) {
    throw new Error('NELEUS_AUDIT_KEY must be 64 hex characters (32 random bytes), the shape setup writes (fail-closed): generate one with `node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"`.');
  }
  // 64 hex characters typed by hand (all zeros, one byte repeated, a short pattern) have the shape and none of
  // the secrecy. A random 32-byte key has about 30 distinct byte values; under 12 it is a pattern, not a key.
  if (new Set(Buffer.from(AUDIT_KEY, 'hex')).size < 12) {
    throw new Error('NELEUS_AUDIT_KEY is a low-entropy pattern (too few distinct bytes), not a generated key (fail-closed): generate one with `node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"`.');
  }
  // Off-machine audit copy: POST each finalized (already HMAC-chained) entry to an append-only endpoint the operator
  // configures (NELEUS_AUDIT_SINK_URL). OFF by default: with no URL nothing is sent anywhere. It protects the history
  // against a local edit or delete of past entries (the endpoint holds an independent copy the chain verifies). It does
  // not stop forged NEW entries, because the signing key is still local. Best-effort with a bounded retry buffer; never
  // throws into the agent loop.
  const SINK_URL = process.env.NELEUS_AUDIT_SINK_URL || '';
  const SINK_TOKEN = process.env.NELEUS_AUDIT_SINK_TOKEN || '';
  // Transport options (both off by default; the default is a Bearer token and one JSON object per request):
  //  - SINK_AUTH, if set, is used verbatim as the `authorization` header (e.g. `Basic <base64>` for an endpoint that
  //    does not take Bearer). Falls back to `Bearer ${SINK_TOKEN}` when unset.
  //  - SINK_WRAP_ARRAY=1 wraps the single chained entry as `[entry]` for an endpoint that wants an array.
  const SINK_AUTH = process.env.NELEUS_AUDIT_SINK_AUTH || '';
  const SINK_WRAP_ARRAY = process.env.NELEUS_AUDIT_SINK_WRAP_ARRAY === '1';
  const sinkQueue = [];       // FIFO of entries pending remote delivery (preserves seq order for chain verification)
  let sinkBusy = false;
  // An operator-APPROVED Write/Edit APPLIES (the harness performs the real
  // write) instead of the dry-run no-op. Operational kill-switch back to dry-run without a code change: NELEUS_BUILD_DRYRUN=1.
  // Everything upstream applies either way — denylist + workspace-confinement + build-mode (MFA) + per-write operator approval
  // all still gate it; Bash/KillShell stay hard-disallowed.
  const APPLY_WRITES = process.env.NELEUS_BUILD_DRYRUN !== '1';
  const STAGE = APPLY_WRITES ? 'B' : 'A';
  const allowSet = new Set([...allowedTools, ...KNOWN_SAFE]);
  const PENDING = new Map();                 // toolUseID → { approve, deny }
  // "Approve all like this" — standing operator approvals by KIND. When a kind is armed, matching requests
  // auto-approve (still AUDITED) instead of prompting, until the operator disarms it (or the brain restarts
  // — a fresh process starts clean). This NEVER widens the hard floors: the destructive-command denylist,
  // secret/scope path denylist, workspace confinement, build-mode-for-writes and Bash/KillShell-off all
  // still apply before any standing check. Kinds: 'write' | 'exec' | 'egress' | 'connector-write'.
  // STANDING_KINDS + tierArms are hoisted to module scope (exported for the fitness functions).
  const standing = new Set();                  // GLOBAL/legacy "approve all" (the current top-bar chip) — app-wide
  // NOTE: there is deliberately NO global build flag. If `buildActiveFor` unioned one in, a single
  // global arm would make
  // EVERY chat writable and no per-chat "Build off" click could clear it: the disarm button would be inert.
  // Write capability is held solely on the chat's own session (`sess(key).build`).
  // The chain's tip lives in the file, not here: every append re-reads it under the lock (appendAuditEntry), so
  // a second writer on this checkout cannot fork it. `seq` = the last seq this broker wrote or read.
  let seq = 0, chain = Promise.resolve(); // appends serialized in this process
  let recent = [];                            // last N audit entries, for the UI
  // What the boot read found in the log: 'absent', 'verified' or 'unverified' (set at construction, below).
  let auditChain = { state: 'pending', reason: null };

  // ── Per-chat autonomy ──────────────────────────────────────────────────────────────────────────
  // Each chat session carries its own { tier, standing, build }, keyed by the chat's sessionKey (the
  // `getKey()`/`fileKey` already threaded into the hook). The hook merges GLOBAL ∪ per-session ∪ tier so
  // the app-wide standing chip keeps working alongside the per-chat controls.
  // Hard floors (denylist, workspace confinement, Bash-off, highRisk carve-outs) are untouched.
  const TIERS = ['guarded', 'balanced', 'autonomous'];
  const DEFAULT_TIER = 'guarded';              // factory floor
  let userDefaultTier = null;                  // operator default from the Settings GUI; layered above factory
  // Build-window ceilings (independent of tier). BUILD_IDLE_MS is the sliding
  // idle deadline refreshed on every authorised write (touchBuildWindow); BUILD_MAX_MS is the absolute
  // hard ceiling from arm time that no amount of activity can extend. A window is ACTIVE only while BOTH
  // hold. tier=autonomous does not auto-open a write window (see setTier).
  const BUILD_IDLE_MS = 15 * 60 * 1000;         // 15 min of inactivity closes the window
  const BUILD_MAX_MS = 4 * 60 * 60 * 1000;      // 4 h absolute cap from arm, activity notwithstanding
  const sessions = new Map();                  // sessionKey → { tier, standing:Set, build:{active,expiresAt} }
  function sess(key) {
    const k = key || '__default__';
    let s = sessions.get(k);
    if (!s) { s = { tier: userDefaultTier || DEFAULT_TIER, standing: new Set(), tainted: false, build: { active: false, expiresAt: 0, hardExpiresAt: 0, id: null } }; sessions.set(k, s); }
    return s;
  }
  // SESSION TAINT — once a chat has INGESTED untrusted content (a fetched web page,
  // search results, external mail, the comms inbox), a prompt injection may be steering the model, so
  // nothing auto-arms any more: every subsequent gated action needs its own per-action operator click —
  // the same demotion the sovereign lane gets unconditionally. Reads and the read-only command floor are
  // unaffected; taint narrows ARMING only, so it can never widen anything. Per-session and in-memory
  // (a restart clears it, like build windows and standing arms). The flip is audited once per session so
  // the demotion is visible in the trail, and the ingestion source is named.
  const taintSession = (key, source) => {
    const s = sess(key);
    if (s.tainted) return;
    s.tainted = true;
    audit({ decision: 'SESSION-TAINTED', tool: '-', target: source, result: 'no-op', actor: 'policy', chatSessionKey: key || '__default__', note: 'untrusted content ingested — tier/standing auto-arm disabled for this chat; per-action approval from here on' });
  };
  // tierArms is hoisted to module scope (exported for the fitness functions); infra-act returns false first.
  // Effective auto-approve for (chat, kind): manual standing (global OR per-session) ∪ tier-derived.
  // NOTE: makeHook shadows this with a lane-aware `armed` that forces FALSE on the SOVEREIGN lane
  // — a weaker, injection-exposed model never inherits tier/standing auto-arm
  // over a gated action; it always requires a per-action operator click. This base form is the harness-lane rule.
  const armedBase = (key, kind, highRisk) => standing.has(kind) || sess(key).standing.has(kind) || tierArms(sess(key).tier, kind, highRisk);

  // A window is ACTIVE only while it is armed AND before BOTH the sliding idle deadline (expiresAt) and the
  // absolute hard ceiling (hardExpiresAt). `?? Infinity` catches only null/undefined, NOT 0 — which is what
  // we want: a legacy/reset record with hardExpiresAt:0 stays inert, and no ACTIVE window ever carries
  // hardExpiresAt:0 because enterBuildSession always stamps a real hard ceiling. So the `0 vs ?? Infinity`
  // subtlety is safe: 0 means "never armed", not "no ceiling".
  const sessBuildActive = (s) => s.build.active && Date.now() < Math.min(s.build.expiresAt, s.build.hardExpiresAt ?? Infinity);
  const buildActiveFor = (key) => sessBuildActive(sess(key));                    // per-chat, and ONLY per-chat
  // Honest-denial helper: is ANY session OTHER than `exceptKey` currently armed? Lets the write-gate tell the
  // operator "build is off HERE, but armed on a different session" instead of a flat "off" that reads as a bug
  // when they can see another chat building. Read-only; never widens the gate.
  const anyBuildArmed = (exceptKey) => {
    const ex = exceptKey || '__default__';
    for (const [k, s] of sessions) { if (k !== ex && sessBuildActive(s)) return true; }
    return false;
  };
  // Slide the idle deadline forward on each AUTHORISED write, but never past the hard ceiling. No-op unless
  // the window is currently active (a closed/expired window must not be silently revived by a late write).
  const touchBuildWindow = (key) => {
    const s = sess(key);
    if (!sessBuildActive(s)) return;
    s.build.expiresAt = Math.min(Date.now() + BUILD_IDLE_MS, s.build.hardExpiresAt);
    s.build.lastWriteAt = Date.now();
  };
  // A distinct id per arming WINDOW, so an audit entry says which grant authorised the write. The
  // window's expiresAt is not an identity: it reads 0 after a disarm (silently attributing the
  // write to the global window) and collides outright for two chats armed in the same millisecond.
  const newBuildWindowId = () => 'bw_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);

  // Build-mode step-up MFA (TOTP). Secret persisted to the gitignored secrets/ folder. `confirmed` flips on
  // the first successful code so the QR/secret keeps showing until enrolment is proven (no lock-out);
  // see the two-predicate note below. Env var overrides for
  // out-of-band provisioning. NB: this is a build-mode step-up *inside the brain*; MFA at the network perimeter is the
  // stronger hardening. In dry-run (NELEUS_BUILD_DRYRUN=1), even past MFA, writes are no-ops.
  const MFA_FILE = path.join(ROOT, 'secrets', 'build-totp.json');
  //
  // This load is SYNCHRONOUS and its failure modes are told apart. A one-line fire-and-forget read with
  // a bare catch would carry two separate downgrades:
  //   (a) a build-enter arriving before the read resolved would see an unenrolled
  //       broker and arm with NO code — with the enrolment on disk the whole time;
  //   (b) a catch that swallows every error alike makes an unreadable or corrupt secret (EACCES, EISDIR, a
  //       truncated write, a half-restored backup) read as "never enrolled" and relaxes the gate.
  // Both share one shape: the control cannot tell "no second factor was ever set up" from "I cannot
  // see the second factor", and resolves the ambiguity in the ATTACKER's favour. So there are three
  // states, not two — enrolled · never-enrolled · UNREADABLE — and the third REFUSES rather than relaxes.
  // Reading it synchronously at construction is what removes the race outright: the enrolment is known
  // before the broker object exists, so there is no window in which a caller can observe the pending one.
  // ENOENT is the only benign miss. A file that exists but carries no usable secret is NOT an unenrolled
  // operator — it is an enrolment record we cannot read, and it fails closed with the rest.
  let mfa = { secret: process.env.NELEUS_BUILD_TOTP_SECRET || null, confirmed: !!process.env.NELEUS_BUILD_TOTP_SECRET };
  let mfaUnreadable = false;
  if (!mfa.secret) {
    try {
      const onDisk = JSON.parse(readFileSync(MFA_FILE, 'utf8'));
      if (onDisk && typeof onDisk.secret === 'string' && onDisk.secret) mfa = { secret: onDisk.secret, confirmed: !!onDisk.confirmed };
      else mfaUnreadable = true; // present, parsed, but not an enrolment
    } catch (err) {
      if (err?.code !== 'ENOENT') mfaUnreadable = true; // unreadable/corrupt ≠ never enrolled
    }
  }
  // The TOTP secret is a credential like the audit key and the loopback token: owner-only, on both platforms.
  const persistMfa = async () => { try { await mkdir(path.dirname(MFA_FILE), { recursive: true }); await writeFile(MFA_FILE, JSON.stringify(mfa), { mode: 0o600 }); hardenSecretFile(MFA_FILE); } catch { /* best-effort */ } };
  // Two predicates, deliberately not one. ENFORCEMENT keys on the SECRET's existence; `confirmed` only
  // records that the operator has proved they can generate a code, and so only decides whether the QR
  // keeps being shown. As one predicate they would be an inert control: a secret minted through
  // enroll() is unconfirmed until its first valid code, so a gate keyed on `confirmed` would never
  // demand that code, the secret would stay unconfirmed forever,
  // and the only way to arm MFA at all would be the env var. Separating them
  // also means a FAILED persist cannot downgrade the gate: the secret is enforced from the
  // moment it exists, whether or not we managed to write the flag back.
  const mfaRequired = () => !!mfa.secret;
  const isEnrolled = () => !!(mfa.secret && mfa.confirmed);
  // The one word status() and the gate both speak, so the chip cannot say "no MFA needed" while the gate refuses.
  const mfaEnrolment = () => (mfaUnreadable ? 'unreadable' : isEnrolled() ? 'enrolled' : mfaRequired() ? 'pending-first-code' : 'never-enrolled');
  async function enroll() {
    // Refusing here is the load-bearing half: enroll() mints a fresh secret whenever it sees none, so
    // treating an unreadable file as "no secret" would let anyone who can make the file unreadable
    // enrol THEMSELVES over the existing factor — and be handed the new secret in the response.
    if (mfaUnreadable) return { error: 'mfa-unreadable', enrolled: false };
    if (isEnrolled()) return { enrolled: true };
    if (!mfa.secret) { mfa = { secret: generateSecret(), confirmed: false }; await persistMfa(); }
    return { enrolled: false, secret: mfa.secret, otpauth: otpauthURI(mfa.secret) }; // re-shown until first code proves it
  }

  // Load the existing chain tip/seq so the audit survives restarts, and verify the whole file while doing so
  // (build-audit-verify.mjs). Read SYNCHRONOUSLY at construction, like the MFA enrolment above: no audit()
  // and no build-mode arm can run before the prior tip and the verdict are known, so there is no boot race in
  // which an entry starts a new chain or an arm slips past an unverified log.
  // No file is a first run. A file that exists but cannot be read or does not verify is LOUD, never a quiet
  // new chain: it is reported on stderr and in status(), build mode is refused (enterBuildSession), and the
  // condition is the next entry. That entry continues from the last entry that parsed, so the log is appended
  // to, never rewritten, and the defect stays visible to every later verify until the person sets the file
  // aside by hand (node apps/brain/build-audit-verify.mjs --set-aside). A log that is missing, empty or shorter
  // than its anchor (secrets/) is unverified the same way. One defect is repaired instead of refused: a torn tail
  // (only the last line is cut short, a crash mid-append). Its bytes move to a side file beside the log, the log is
  // cut back to its last whole entry, the repair is the next entry (length and sha256 of the moved bytes), and
  // build mode stays available.
  {
    const r = readBuildAuditChain(AUDIT_FILE, AUDIT_KEY, { anchorFile: AUDIT_ANCHOR });
    seq = r.seq; recent = r.recent;
    auditChain = { state: r.state, reason: r.reason || null };
    if (r.state === 'torn-tail') {
      let torn = null;
      try { torn = recoverTornTail(AUDIT_FILE, AUDIT_KEY, { anchorFile: AUDIT_ANCHOR }); } catch (e) { auditChain = { state: 'unverified', reason: `${r.reason} It could not be repaired: ${e?.message || e}` }; }
      if (torn) {
        auditChain = { state: 'verified', reason: null };
        console.warn(`[audit] ${r.reason} Its ${torn.length} bytes were moved to ${torn.side}; the log continues from its last whole entry.`);
        audit({ decision: 'AUDIT-TORN-TAIL-REPAIRED', tool: '-', target: path.relative(ROOT, torn.side), result: 'recorded', note: `a cut-short last line (${torn.length} bytes, sha256 ${torn.sha256}) was moved to the side file; the log continues from its last whole entry`, actor: 'brain' });
      } else if (auditChain.state === 'torn-tail') {
        // Another writer repaired it first: take its verdict.
        const again = readBuildAuditChain(AUDIT_FILE, AUDIT_KEY, { anchorFile: AUDIT_ANCHOR });
        seq = again.seq; recent = again.recent;
        auditChain = { state: again.state === 'torn-tail' ? 'unverified' : again.state, reason: again.reason || null };
      }
    }
    if (auditChain.state === 'unverified') {
      console.error(`[audit] ${auditChain.reason} Build mode is refused until it does. See why: node apps/brain/build-audit-verify.mjs`);
      audit({ decision: 'AUDIT-CHAIN-UNVERIFIED', tool: '-', target: path.relative(ROOT, AUDIT_FILE), result: 'recorded', note: auditChain.reason, actor: 'brain' });
    }
  }

  // Drain the sink queue in order. Stops on the first failed POST (leaves it + the rest queued to retry later) so the
  // remote chain never gets a hole. Bounded buffer; an overflow drop is logged, never silent.
  // An endpoint on this machine (a plain-http loopback URL) gets the entries and the token only when every process
  // on its port runs as this OS user; another account's process that took the port first gets nothing, the entries
  // stay queued, and the reason is logged once. A remote endpoint is not checked here.
  let sinkRefusalSaid = null;
  async function flushSink() {
    if (!SINK_URL || sinkBusy || sinkQueue.length === 0) return;
    sinkBusy = true;
    try {
      const notOurs = await sinkOwnerCheck(SINK_URL);
      if (notOurs) {
        if (notOurs !== sinkRefusalSaid) { sinkRefusalSaid = notOurs; console.warn(`[audit-sink] ${notOurs}`); }
        return;
      }
      sinkRefusalSaid = null;
      while (sinkQueue.length) {
        const entry = sinkQueue[0];
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 5000);
        let ok = false;
        try {
          const authHeader = SINK_AUTH || (SINK_TOKEN ? `Bearer ${SINK_TOKEN}` : '');
          const r = await fetch(SINK_URL, { method: 'POST', signal: ctrl.signal,
            headers: { 'content-type': 'application/json', ...(authHeader ? { authorization: authHeader } : {}) },
            body: JSON.stringify(SINK_WRAP_ARRAY ? [entry] : entry) }); // single object by default; [entry] only when SINK_WRAP_ARRAY=1
          ok = r.ok;
        } catch { /* network/timeout → retry later */ } finally { clearTimeout(t); }
        if (ok) sinkQueue.shift(); else break;
      }
    } finally { sinkBusy = false; }
  }
  function enqueueSink(e) {
    if (!SINK_URL) return;
    sinkQueue.push(e);
    if (sinkQueue.length > 1000) { const d = sinkQueue.shift(); console.warn(`[audit-sink] buffer overflow — dropped seq ${d?.seq} (remote unreachable too long)`); }
    flushSink();
  }
  if (SINK_URL) setInterval(flushSink, 30000).unref?.(); // periodic retry so queued entries flush even with no new audit

  // The one append: under the lock beside the log, chained to the tip ON DISK (not a tip this process remembers),
  // then the anchor moves to it. A log that no longer continues its anchor (deleted, emptied or cut short while this
  // brain ran) turns the verdict to unverified at once, so build mode is refused from here on.
  function appendEntry(entry) {
    const { entry: e, anchorMismatch } = appendAuditEntry({
      file: AUDIT_FILE, anchorFile: AUDIT_ANCHOR, key: AUDIT_KEY, harden: hardenSecretFile,
      make: (prevSeq) => ({ seq: prevSeq + 1, timestamp: new Date().toISOString(), stage: STAGE, installMode, dryRun: !APPLY_WRITES, ...entry }),
    });
    seq = e.seq;
    if (anchorMismatch && auditChain.state !== 'unverified') {
      auditChain = { state: 'unverified', reason: `${AUDIT_FILE} no longer continues its anchor (it was deleted, emptied or cut short while the brain ran).` };
      console.error(`[audit] ${auditChain.reason} Build mode is refused until it is set aside.`);
    }
    recent.push(e); if (recent.length > 50) recent.shift();
    enqueueSink(e); // off-box copy (best-effort, default-off)
    return e;
  }
  function audit(entry) {
    chain = chain.then(async () => {
      try { appendEntry(entry); } catch { /* never throw into the agent loop */ }
    });
    return chain;
  }
  // The hook's own audit() adds the turn's member to the rows a person's decision produces, then writes through
  // this. An entry without a member keeps the shape it always had, so the chain reads the same for those.
  const auditRow = audit;
  const byUser = (by) => (by ? { userId: String(by) } : {});
  // Guessing the build-mode code is bounded. After BAD_CODE_LIMIT wrong codes inside BAD_CODE_WINDOW_MS a member's
  // further attempts are refused, right code or wrong, until those wrong codes are older than the window. A
  // refused attempt is not counted, so the refusal ends on its own. Kept in memory: a restart clears it.
  const BAD_CODE_LIMIT = 5;
  const BAD_CODE_WINDOW_MS = 5 * 60 * 1000;
  const badCodes = new Map(); // member id ('' when the caller names none) -> times of the recent wrong codes
  const recentBadCodes = (by) => (badCodes.get(by ? String(by) : '') || []).filter((t) => Date.now() - t < BAD_CODE_WINDOW_MS);
  // Audit-entry-is-a-precondition. Unlike audit() (fire-and-forget; swallows fs errors so it never
  // throws into the agent loop), auditStrict AWAITS the hash-chain append and REJECTS if it fails, so a
  // verify_*/act_* is refused fail-closed when its record can't be written. "It ran" ⇒ "it's recorded",
  // never the reverse. On failure the shared chain is kept alive (so later audit() calls still work) while
  // the returned promise rejects to the caller (a seq number may be skipped — acceptable for fail-closed).
  function auditStrict(entry) {
    const result = chain.then(async () => appendEntry(entry)); // THROWS on failure → caller DENYs (fail-closed)
    chain = result.catch(() => {}); // keep the serialized chain resolved for the next entry
    return result;                  // rejection propagates to the ops branch → DENY
  }
  const clipForAudit = (s) => { s = String(s ?? ''); return s.length > 4000 ? s.slice(0, 4000) + ' …' : s; };
  // Content fingerprint of a workspace-relative target. Returns `null` when the file is absent (so an absent→present
  // change is distinguishable from a content edit). Used to close the approve→apply TOCTOU (see the TOCTOU note in the write branch).
  const fileHash = async (target) => {
    try { return createHmac('sha256', AUDIT_KEY).update(await readFile(path.resolve(ROOT, target), 'utf8')).digest('hex'); }
    catch { return null; } // absent (or unreadable) → file-absent marker
  };

  // Path denylist: resolve the path against the workspace, confine to the workspace, block
  // secrets/.git/credentials, plus the entries installed extensions add (api.denyPaths).
  // An unexpanded leading `~` would walk straight around this wall: path.resolve(ROOT,
  // '~/.aws/credentials') yields <ROOT>/~/.aws/credentials — LEXICALLY inside the workspace, so the
  // confinement check passes; and the needles/gitignore layers then test that fictional path rather
  // than the real one. The tool on the other side does not share the confusion: the vendored fs tools
  // expand `~` to the OS home before opening the file.
  // So the broker would vouch for a path that is never the path being read.
  //
  // Expanded HERE, inside deniedPath, and deliberately not at the call sites: expansion per call site
  // (the exec lane expanding in execPathViolation, the read/write lanes not) is how
  // one lane ends up protected and the other open. One expansion the whole wall shares cannot drift
  // apart. execPathViolation keeps its own expansion — it is redundant, and redundant is the
  // right posture for a wall.
  const HOME = process.env.USERPROFILE || process.env.HOME || '';
  const expandHome = (s) => (HOME && /^~(?:[/\\]|$)/.test(s) ? HOME + s.slice(1) : s);
  // The two state roots, named explicitly. They ARE covered by ignoredProtected() as well — but
  // that layer degrades to 'unavailable' when there is no .git directory and no readable .gitignore,
  // which is precisely a packaged client install: the deployment where this matters most loses the
  // protection silently. Named on the RELATIVE path rather than added to NEEDLES because a substring
  // needle would both miss a bare `var` read (no trailing separator) and match `variables.ts`.
  const PROTECTED_ROOTS = ['.neleus-runtime', 'var'];
  // The path the TOOL opens, not the string the agent wrote. The runtime strips a leading '@', turns
  // Unicode spaces into plain ones, decodes a file:// URL and expands '~' before it opens anything; and
  // Windows itself opens a file through its 8.3 short name (ENV~1 is .env), drops a ':stream' suffix to
  // reach the file it belongs to, and trims trailing dots and spaces from each name. A check on the
  // written string alone vouches for a path that is never the one read. So every spelling the open can
  // land on is checked, including the real path of the longest existing prefix (realpath.native resolves
  // short names, junctions and symlinks); the path is denied when ANY of them is. null = unresolvable.
  const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
  const IS_WIN = process.platform === 'win32';
  let ROOT_REAL = null;
  const rootReal = () => { if (ROOT_REAL === null) { try { ROOT_REAL = realpathSync.native(ROOT); } catch { ROOT_REAL = path.resolve(ROOT); } } return ROOT_REAL; };
  function realOf(abs) {
    const rest = [];
    for (let cur = abs; ;) {
      try {
        const r = realpathSync.native(cur);
        return rest.length ? path.join(r, ...rest.reverse()) : r;
      } catch { /* not there (yet): try its parent */ }
      const up = path.dirname(cur);
      if (up === cur) return abs;
      rest.push(path.basename(cur));
      cur = up;
    }
  }
  // Both the written string and the runtime-normalised one (normalizeFileToolPathParam above) are judged, and
  // the written string's forms come first: a caller that takes forms[0] still gets the path as written.
  function pathForms(p) {
    const raw = String(p ?? '');
    const forms = new Set();
    for (const s of new Set([raw, normalizeFileToolPathParam(raw)])) {
      const f = spellingForms(s);
      if (f === null) return null;
      for (const x of f) forms.add(x);
    }
    return [...forms];
  }
  function spellingForms(p) {
    let s = p;
    if (s.startsWith('@')) s = s.slice(1);
    s = s.replace(UNICODE_SPACES, ' ');
    if (/^file:/i.test(s)) { try { s = fileURLToPath(s); } catch { return null; } }
    s = expandHome(s);
    if (!s) return [];
    let abs; try { abs = path.resolve(ROOT, s); } catch { return null; }
    const forms = new Set([abs]);
    if (IS_WIN) {
      const drive = /^(?:[a-z]:|\\\\[^\\]+\\[^\\]+)/i.exec(abs)?.[0] ?? '';
      const segs = abs.slice(drive.length).split('\\').map((g) => { const t = g.split(':')[0].replace(/[. ]+$/, ''); return t || g; });
      forms.add(drive + segs.join('\\'));
    }
    // A real path under the real root is judged as the same path under ROOT; one that left it is outside.
    const rr = rootReal();
    for (const f of [...forms]) {
      const r = realOf(f);
      const rel = path.relative(rr, r);
      forms.add(rel.startsWith('..') || path.isAbsolute(rel) ? r : path.join(ROOT, rel));
    }
    return [...forms];
  }
  // The file tools' argument is a PATH, so spellings that only exist to reach a file under another name are
  // refused outright rather than resolved: a URL, an alternate data stream, an 8.3 short-name segment, a UNC
  // share, and the runtime-stripped '@' prefix. So is any character no Windows file name may hold
  // (< > " | ? * and the ASCII control characters): such a string never names a real file as written, and the
  // runtime rewrites some of them away (a '</arg_value>>' tail) before it opens the path.
  function fileArgRefusal(p) {
    const s = String(p ?? '').replace(UNICODE_SPACES, ' ');
    if (!s) return null;
    if (/[<>"|?*\x00-\x1f\x7f]/.test(s)) return 'a character no file name may hold (< > " | ? * or a control character)';
    if (s.startsWith('@')) return "a leading '@' (the tool strips it, so the path read is not the path written)";
    if (/^file:/i.test(s)) return 'a file: URL (pass a plain workspace path)';
    if (/^(?:\\\\|\/\/)/.test(s)) return 'a network (UNC) path';
    if (/:/.test(s.replace(/^[a-z]:/i, ''))) return "a ':' after the drive (an alternate data stream)";
    if (s.split(/[\\/]/).some((g) => /~\d/.test(g))) return "a '~<digit>' short-name segment (pass the long name)";
    return null;
  }
  function deniedPath(p) {
    const forms = pathForms(p);
    if (forms === null) return true;
    return forms.some((f) => deniedLexical(f));
  }
  function deniedLexical(p) {
    const s = expandHome(String(p ?? ''));
    if (!s) return false;
    let abs; try { abs = path.resolve(ROOT, s); } catch { return true; }
    const rel = path.relative(ROOT, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return true; // outside the workspace
    const relLow = rel.split(path.sep).join('/').toLowerCase();
    if (PROTECTED_ROOTS.some((r) => relLow === r || relLow.startsWith(r + '/'))) return true;
    // The needles match the path BELOW the workspace root, never the root's own name: anything outside the
    // root was refused just above, and matching the absolute path denied every read in a workspace whose
    // location happens to contain a needle (an install under .../secrets/ or a user called "secretary").
    const low = '/' + relLow;
    const NEEDLES = ['.env', '.mcp.json', '.claude.json', '/.git/',
      '/sessions/', '/.ssh/', 'credential', 'secret', '.anthropic'];
    if (NEEDLES.some((n) => low.includes(n.toLowerCase()))) return true;
    // Entries an installed extension adds (api.denyPaths): needles matched as above, and patterns
    // tested against the workspace-relative path.
    const extra = extensionDenyPaths();
    if (extra.needles.some((n) => low.includes(n))) return true;
    if (extra.patterns.some((re) => re.test(relLow))) return true;
    // The needles above are an ENUMERATED list, and an enumerated list only knows the locations
    // someone already thought of, so the NEXT secret location starts readable. The derived
    // rule beneath them: in this estate a secret is GITIGNORED BY CONSTRUCTION (secrets/, .env,
    // var/, .neleus-runtime/, uploads/ — state, never tracked code), and git already maintains that
    // answer for its own reasons — so "untracked-by-design" is the secret-bearing class, computed
    // from configuration that must already be correct, never hand-listed here.
    return ignoredProtected(abs);
  }

  // The ignored-entry index behind ignoredProtected(). Built lazily and memoized per broker instance (same
  // cadence argument as scopeBlock below: ignore rules change at repo-hygiene cadence, the brain
  // restarts far more often). Sources, in order of fidelity:
  //   1. `git ls-files --others --ignored --exclude-standard --directory` — git's own verdict;
  //      wholly-ignored dirs come back collapsed (`var/`), stray ignored files individually.
  //   2. No .git (a packaged install): a parse of the root .gitignore — plain dir/file lines;
  //      negation and glob lines are not interpreted.
  //   3. Neither → 'unavailable': the needle belt above stays the whole protection, which is
  //      exactly the baseline — the derived layer only ever ADDS denial, never removes it.
  // node_modules is the one exception: dependency SOURCE is legitimately readable, and its risk
  // class (supply chain) is governed at install/lockfile time, not the read lane.
  let ignoredBlock = null; // Set<rel lowercase, dirs with trailing '/'> | 'unavailable'
  function buildIgnoredBlock() {
    const drop = (e) => e === 'node_modules/' || e.endsWith('/node_modules/');
    try {
      if (existsSync(path.join(ROOT, '.git'))) {
        const out = execFileSync('git', ['-C', ROOT, 'ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
          { timeout: 15000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }).toString('utf8');
        const set = new Set();
        for (const raw of out.split('\0')) {
          const e = raw.trim().replace(/\\/g, '/').toLowerCase();
          if (e && !drop(e)) set.add(e);
        }
        return set;
      }
    } catch { /* fall through to the .gitignore parse */ }
    try {
      const set = new Set();
      for (const raw of readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split('\n')) {
        const line = raw.trim();
        // Skipping `!` lines can OVER-protect: a re-included file under an ignored dir line
        // (`logs/` … `!logs/keep.log`) stays denied here though git would serve it. Accepted for
        // the no-git (packaged) posture — over-protection fails loud at the read, never silently open.
        if (!line || line.startsWith('#') || line.startsWith('!') || /[*?\[]/.test(line)) continue;
        const e = line.replace(/^\//, '').replace(/\\/g, '/').toLowerCase();
        if (!e || drop(e.endsWith('/') ? e : e + '/')) continue;
        set.add(e.replace(/\/$/, ''));       // file form (a bare `.env` line ignores the file)
        set.add(e.replace(/\/$/, '') + '/'); // dir form (same line ignores a directory too)
      }
      return set;
    } catch { return 'unavailable'; }
  }
  function ignoredProtected(abs) {
    if (ignoredBlock === null) ignoredBlock = buildIgnoredBlock();
    if (ignoredBlock === 'unavailable') return false; // needles-only baseline — never fail-open BELOW it
    const rel = path.relative(ROOT, abs).split(path.sep).join('/').toLowerCase();
    if (!rel || rel.startsWith('..')) return false;   // confinement itself is decided above, not here
    if (ignoredBlock.has(rel) || ignoredBlock.has(rel + '/')) return true;
    for (let i = rel.indexOf('/'); i > -1; i = rel.indexOf('/', i + 1)) {
      if (ignoredBlock.has(rel.slice(0, i + 1))) return true; // inside a collapsed ignored dir
    }
    return false;
  }

  // The TRAVERSAL-SCOPE guard. deniedPath() vets the ARGUMENT of a read, but Grep and
  // Glob act on a SUBTREE rooted at that argument — or at the workspace root when no path is given at all.
  // A scope that merely CONTAINS a protected entry returns its content without ever naming it:
  // `Grep(pattern, path:'.')` resolves to ROOT, matches no needle, and reads `.env` and `secrets/` lines
  // back. Rejecting only an empty path closes NOTHING (path:'.' is the same hole), and a static "root only"
  // rule leaks too — apps/api/.env is a real in-tree secret a scope of `apps/` reaches. So the guard is
  // built from where protected entries actually LIVE: one bounded walk of the workspace collects every
  // entry deniedPath() refuses and records each ancestor directory that can reach one. A scope in that set
  // denies. Built lazily on first use and memoized for the process lifetime (secrets locations move at
  // repo-restructure cadence, and the brain restarts far more often than that); if the walk overruns its
  // directory budget, every directory scope denies — fail-closed, never fail-blind. A subtree past the depth
  // bound denies locally (itself + its ancestors), the same fail-closed rule scoped to what went unseen.
  let scopeBlock = null;      // Set<lowercased rel dir> whose traversal reaches a protected entry ('' = ROOT)
  let scopeWalkClean = false; // true only when the walk completed inside its bounds
  const SCOPE_WALK_SKIP = new Set(['node_modules']);   // vendored trees: huge, and their own denied entries still match at their real paths via deniedPath on direct reads
  function buildScopeBlock() {
    const block = new Set(['']); // the root always blocks — it reaches everything by definition
    let dirs = 0, truncated = false;
    const stack = [{ abs: ROOT, rel: '', depth: 0 }];
    while (stack.length) {
      const { abs, rel, depth } = stack.pop();
      if (++dirs > 40000) { truncated = true; continue; }
      if (depth > 8) {
        // Too deep to index: fail closed LOCALLY. A scope at or above this dir could reach an entry the walk
        // never saw, so the dir and its whole ancestor chain block; siblings stay searchable. A global flag
        // here would let one deep tree (a Python .venv, a vendored runtime) switch off
        // Grep/Glob for every agent for the life of the brain.
        for (let r = rel; ; ) { block.add(r.toLowerCase()); if (!r) break; const i = r.lastIndexOf('/'); r = i < 0 ? '' : r.slice(0, i); }
        continue;
      }
      let entries; try { entries = readdirSync(abs, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        const eAbs = path.join(abs, e.name);
        const eRel = rel ? `${rel}/${e.name}` : e.name;
        // A dir like `.git` or `sessions` only matches its needle WITH a trailing separator — test both.
        if (deniedLexical(eAbs) || (e.isDirectory() && deniedLexical(eAbs + path.sep))) {
          if (e.isDirectory()) block.add(eRel.toLowerCase()); // scoping AT the protected dir denies too
          for (let r = rel; ; ) { block.add(r.toLowerCase()); if (!r) break; const i = r.lastIndexOf('/'); r = i < 0 ? '' : r.slice(0, i); }
          continue; // never descend into a protected entry
        }
        if (e.isDirectory() && !e.isSymbolicLink() && !SCOPE_WALK_SKIP.has(e.name)) {
          stack.push({ abs: eAbs, rel: eRel, depth: depth + 1 });
        }
      }
    }
    scopeWalkClean = !truncated;
    return block;
  }
  function deniedScope(p) {
    if (!scopeBlock) scopeBlock = buildScopeBlock();
    // Judged on every spelling the search can root at (pathForms), so '@.' is the root it is.
    const forms = pathForms(String(p ?? '').trim() || '.');
    if (!forms || !forms.length) return 'unresolvable scope';
    for (const abs of forms) {
      const rel = path.relative(ROOT, abs);
      if (rel.startsWith('..') || path.isAbsolute(rel)) return 'outside the workspace';
      if (!scopeWalkClean) return 'scope index incomplete (fail-closed)';
      const key = rel.split(path.sep).join('/').toLowerCase();
      if (scopeBlock.has(key)) {
        return key ? `a traversal from ${key}/ reaches a protected entry` : 'the workspace root (a root-wide search reaches .env/secrets without naming them)';
      }
    }
    return null;
  }
  // The literal directory prefix of a Glob pattern, or null when there is nothing safe to lift.
  // Stops at the first segment carrying a glob metacharacter and always leaves the last segment as the
  // pattern. Never lifts a `..`, `~`, absolute or drive-prefixed pattern: those stay on the pathless refusal.
  function liftPatternPrefix(pattern) {
    const s = String(pattern ?? '').replace(/\\/g, '/');
    if (!s || s.startsWith('/') || s.startsWith('~') || /^[a-z]:/i.test(s)) return null;
    const segs = s.split('/');
    if (segs.some((g) => g === '..')) return null;
    const lit = [];
    for (let i = 0; i < segs.length - 1; i++) {
      const g = segs[i];
      if (!g || g === '.' || /[*?[\]{}!]/.test(g)) break;
      lit.push(g);
    }
    if (!lit.length) return null;
    return { path: lit.join('/'), pattern: segs.slice(lit.length).join('/') };
  }
  // Up to 8 child folders of a refused scope that the guard itself would allow for this seat
  // (not in scopeBlock, not a denied path, not behind the knowledge wall). Discloses only names of folders
  // a search may already reach; nothing when the scope is outside the workspace or the index is incomplete.
  function cleanChildren(p, atype, tool) {
    if (!scopeBlock || !scopeWalkClean) return [];
    let abs; try { abs = path.resolve(ROOT, String(p ?? '').trim() || '.'); } catch { return []; }
    const rel = path.relative(ROOT, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) return [];
    const base = rel.split(path.sep).join('/');
    let entries; try { entries = readdirSync(abs, { withFileTypes: true }); } catch { return []; }
    const out = [];
    for (const e of entries) {
      if (out.length >= 8) break;
      if (!e.isDirectory() || e.isSymbolicLink() || SCOPE_WALK_SKIP.has(e.name)) continue;
      const cRel = base ? `${base}/${e.name}` : e.name;
      if (scopeBlock.has(cRel.toLowerCase()) || deniedPath(cRel) || deniedPath(cRel + '/')) continue;
      if (atype && knowledgeWall(cRel, atype, tool)) continue;
      out.push(cRel);
    }
    return out.sort();
  }

  // The EXEC half of the traversal-scope guard. An allowlisted read-only verb (`git log`, `ls`) and an armed or
  // operator-approved shell command both take PATH ARGUMENTS the denylist never saw: `git log -- .env`,
  // `Get-Content secrets\owner-password`, `Copy-Item .env D:\`. Apply the read invariant to every
  // non-flag token: a command that NAMES a protected or out-of-workspace path refuses outright — parity
  // with the Read/Write lanes, where approval cannot override the denylist either. Fail-closed on false
  // positives (a bare word like `secret` resolves under ROOT and matches a needle): the deny message says
  // how to rephrase, and a blocked read of a protected path is never the accident we mind.
  // SHELL-EXPANSION PARITY. CMD_CODE_CARRIER refuses the
  // characters that can carry a SECOND command, but it deliberately keeps the ones that merely REWRITE a
  // token — quotes, backslash (Windows paths), `~`, and the glob set. The shell performs quote removal,
  // backslash unescaping and tilde expansion AFTER this check, so a needle test on the literal token is
  // blind to `.e""nv` / `.e\nv` (→ .env) and to `~/.ssh` (→ outside the workspace). Stripping only the
  // OUTER quotes leaves exactly that blind spot.
  // So: test the raw token AND a de-obfuscated variant with every quote and backslash removed. The variant
  // is used for DETECTION ONLY — never for execution — so a real Windows path (C:\Users\x → C:Usersx)
  // simply resolves to a harmless non-needle and cannot false-positive. A leading `~` is expanded first,
  // which lands the token outside ROOT and trips the existing confinement check. Glob metacharacters are
  // refused outright on a path-shaped token, for the same reason `isSafeTscInvocation` refuses an
  // @response-file: the broker cannot see what the token will become, so it must not vouch for it.
  // HOME/expandHome are declared above deniedPath — the expansion is shared with
  // the read/write lanes rather than living only here.
  // `cwdAbs` is the absolute directory the command will run in (the exec root joined with run_command's own cwd).
  // A relative token is judged where the shell will resolve it, under that directory, and also under the root, so
  // `Get-Content grc-api-key` run in `secrets` is seen as `secrets/grc-api-key`.
  // Every path-shaped value is judged, not only bare words: the value a flag carries (`-Path:C:\x`,
  // `-LiteralPath:..\..`, `--file=x`; a value given as the next token is a bare word and judged anyway), and each
  // element of a PowerShell comma list (`ls README.md,C:\Users`). A UNC path (\\host\share, //host/share) and
  // another user's home (`~name`) are refused outright.
  const execPathViolation = (cmd, cwdAbs = EXEC_ROOT) => {
    for (const raw of String(cmd).split(/\s+/).slice(1)) {
      let tok = raw.replace(/^["']+|["']+$/g, '');
      if (!tok) continue;
      if (tok.startsWith('-')) {
        const m = /^-{1,2}[A-Za-z][\w-]*[:=](.+)$/.exec(tok);
        if (!m) continue;                                       // a bare flag carries no path
        tok = m[1];
      }
      for (const part of tok.split(',')) {
        const v0 = part.replace(/^["']+|["']+$/g, '');
        if (!v0) continue;
        if (/^(?:\\\\|\/\/)/.test(v0)) return v0;               // UNC: another machine
        if (/^~[^\\/]/.test(v0)) return v0;                     // ~name: another user's home
        if (/[*?[\]]/.test(v0)) return v0;                      // glob: expands to paths we cannot see
        const variants = new Set([v0]);
        const deQuoted = v0.replace(/["'\\]/g, '');
        if (deQuoted) variants.add(deQuoted);
        for (const v of variants) {
          const expanded = HOME && /^~(?:[/\\]|$)/.test(v) ? HOME + v.slice(1) : v;
          if (deniedPath(expanded)) return v0;
          if (!path.isAbsolute(expanded) && deniedPath(path.resolve(cwdAbs, expanded))) return v0;
        }
      }
    }
    return null;
  };

  // The card is clipped (clipForAudit), so its first line names the full length and a hash of what will be
  // written: a long payload cannot hide its tail behind a harmless head.
  const bodyTag = (s) => `(${s.length} chars, sha256 ${createHash('sha256').update(s).digest('hex').slice(0, 16)})`;
  function previewOf(tool, input) {
    if (tool === 'Write') { const c = String(input?.content ?? ''); return `WRITE → ${input?.file_path} ${bodyTag(c)}\n\n${c}`; }
    if (tool === 'Edit') { const n = String(input?.new_string ?? ''); return `EDIT → ${input?.file_path} ${bodyTag(n)}\n\n- ${String(input?.old_string ?? '')}\n+ ${n}`; }
    return `${tool} → ${input?.file_path ?? input?.notebook_path}\n\n${clipForAudit(JSON.stringify(input ?? {}))}`;
  }
  // The protected class: a path that changes what this installation trusts or what code it loads at boot (the trust
  // file and the module-* verifier, the development and extension-kind markers, every extension folder, this broker
  // and the three extension loaders). A write to it is always high-risk and is never armed, by a standing approval or
  // by a tier: every one is a per-action prompt that names the class. Unresolvable reads as protected (fail closed).
  const TRUST_CLASS = "changes the installation's trust or loads code at boot";
  const TRUST_FILES = new Set(['apps/brain/broker.mjs', 'apps/brain/extensions.mjs', 'apps/api/src/extensions/index.ts', 'apps/desktop/main/extensions.cjs']);
  function trustPath(p) {
    const forms = pathForms(p);
    if (forms === null) return true;
    return forms.some((f) => trustLexical(f));
  }
  function trustLexical(p) {
    let rel; try { rel = path.relative(ROOT, path.resolve(ROOT, expandHome(String(p ?? '')))).split(path.sep).join('/').toLowerCase(); } catch { return true; }
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false; // the root itself, or outside it (deniedPath refuses that)
    const parts = rel.split('/');
    const base = parts[parts.length - 1];
    if (base === moduleVerify.DEV_MARKER || base === moduleVerify.KIND_MARKER) return true;
    // An extension folder: modules/, addons/ and every kind the verifier discovers (module-verify.cjs extensionKinds).
    if (parts[0] === 'modules' || parts[0] === 'addons' || (parts.length > 1 && moduleVerify.extensionKinds(ROOT).some((k) => k.toLowerCase() === parts[0]))) return true;
    if (/^packages\/shared\/module-[^/]*$/.test(rel)) return true; // module-trust.json, module-verify.cjs and its types
    return TRUST_FILES.has(rel);
  }
  const execTrustToken = (cmd) => {
    for (const raw of String(cmd).split(/\s+/).slice(1)) {
      const tok = raw.replace(/["'\\]/g, '');
      if (tok && !tok.startsWith('-') && trustPath(tok)) return raw;
    }
    return null;
  };
  const highRisk = (tool, target) => tool === 'NotebookEdit' || tool === 'MultiEdit' || /\.(git|env|key|pem)\b/i.test(String(target)) || trustPath(target);

  // Generic operator round-trip: emits a `permission_resolved` SSE and resolves the operator's decision string.
  // The CALLER maps that to the harness result + audit (write-dry-run vs egress have different approve semantics).
  // `userId` = the member whose turn asks (null on the machine lane): only that member's decision settles it (resolve).
  function awaitOperatorAs(res, id, signal, userId) {
    return new Promise((resolve) => {
      const settle = (decision) => {
        if (!PENDING.has(id)) return; PENDING.delete(id);
        clearTimeout(timer); try { signal?.removeEventListener?.('abort', onAbort); } catch {}
        sse(res, { type: 'permission_resolved', id, decision });
        resolve(decision);
      };
      const timer = setTimeout(() => settle('AUTO-DENIED'), APPROVAL_TIMEOUT_MS);
      const onAbort = () => settle('AUTO-DENIED');
      if (signal) { if (signal.aborted) return settle('AUTO-DENIED'); try { signal.addEventListener?.('abort', onAbort); } catch {} }
      PENDING.set(id, { approve: () => settle('APPROVED'), deny: () => settle('DENIED'), auto: () => settle('AUTO-DENIED'), userId: userId || null });
    });
  }

  // Egress allowlist for WebFetch (deny-by-default for the host; non-allowlisted hosts need operator approval).
  const EGRESS_ALLOW = (process.env.NELEUS_EGRESS_ALLOWLIST
    || ['github.com,githubusercontent.com,raw.githubusercontent.com,wikipedia.org,developer.mozilla.org,stackoverflow.com,npmjs.com,nodejs.org', ...extensionEgressHosts()].join(','))
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const egressAllowed = (host) => !!host && EGRESS_ALLOW.some((d) => host === d || host.endsWith('.' + d));

  // The PreToolUse hook — authoritative gate, fires for every tool. Returns an allow/deny permission decision.
  // opts: { sovereign?, subagent? }. `sovereign` = the runtime (sovereign) lane. `subagent` = this hook governs a
  // DELEGATED sub-turn (a specialist Neleus handed work to), which is ADVISORY-ONLY (see the deny below).
  function makeHook(res, getKey, opts = {}) {
    const { sovereign = false, subagent = false, tenant = null, estateGroup = null } = opts;
    // THE TURN'S MEMBER. The server resolves who the turn's session token belongs to and pins it on the turn's
    // context (a sub-turn inherits its parent's): the user id, and whether the API reports an administrator. No
    // member is the machine lane. Every approval this hook raises is bound to that id, and every row a person's
    // decision produces carries it.
    const userId = typeof tenant?.userId === 'string' && tenant.userId ? tenant.userId : null;
    const userIsAdmin = tenant?.admin === true;
    const awaitOperator = (r, id, signal) => awaitOperatorAs(r, id, signal, userId);
    const audit = (entry) => auditRow(userId && /^operator/.test(String(entry?.actor || '')) ? { ...entry, userId } : entry);
    // Build mode belongs to the member who armed it. A write (and a command that counts as one) on a turn of any
    // other member is refused, and so is one on a turn of a member who is not an administrator: the window was
    // opened by one person's second factor and does not pass to the next person who signs in.
    const buildOwnerRefusal = (key) => {
      if ((sess(key).build.armedBy ?? null) !== userId) return 'Build mode on this chat was armed by another member. It stays read-only for this turn.';
      if (userId && !userIsAdmin) return 'Build mode is available to administrators. The agent is read-only on this turn.';
      return null;
    };
    // Lane-aware arming + taint demotion. On the SOVEREIGN (runtime) lane, NOTHING auto-arms —
    // every gated action (grc/connector writes, file writes, exec, egress) requires a per-action operator
    // click, regardless of the session's tier or any standing "approve all".
    // On ANY lane, a TAINTED session (untrusted content ingested — see taintSession) stops auto-arming the
    // same way: the operator can still approve each action, but a possibly-injected turn no longer inherits
    // blanket consent granted before the injection arrived. Both demotions can only make a lane MORE gated,
    // never less: auto-ALLOW decisions (reads, denylist, the command floor) don't consult `armed`.
    const armed = (key, kind, hr) => !sovereign && !sess(key).tainted && armedBase(key, kind, hr);
    return async (input, _toolUseID, ctx) => {
      const chatKey = typeof getKey === 'function' ? getKey() : getKey;
      const tool = input?.tool_name || '';
      const ti = input?.tool_input || {};
      const id = input?.tool_use_id || _toolUseID || `t_${seq}`;
      const signal = ctx?.signal;
      // ── Hub-and-spoke doctrine: a delegated SUBAGENT is ADVISORY. It reads and
      // analyses, then returns a STRUCTURED PAYLOAD for Neleus — the sole vault-writer AND sole delegator — to
      // act on. Enforced HERE, per-session, because the sovereign gateway exposes ONE tool surface to every
      // session (a sub-turn could otherwise call grc-write/delegate that the shared config declares). So on a
      // subagent turn we DENY every side-effecting or authority-expanding tool (vault writes, delegate,
      // file Write/Edit, shell exec, web egress); reads fall THROUGH to their normal branches so the path
      // denylist + read catalogues still apply. This also makes the sub-turn write-identity question moot: a
      // subagent cannot write, so only Neleus (acting as Neleus) ever mutates the vault — MIN(human,Neleus).
      if (subagent && isSubagentDenied(tool)) {
        audit({ decision: 'AUTO-DENIED', tool, target: '', result: 'blocked-by-policy', note: 'subagent advisory-only', actor: 'policy', chatSessionKey: chatKey });
        return DENY('Subagents are advisory — you hold no write/exec/delegate/egress tools. Do your analysis with reads and return a structured payload (findings / recommendation / evidence-refs) for Neleus to act on.');
      }
      // ── THE TENANT WALL — before every connector branch, so no auto-allow can outrank it.
      // A turn carrying an app session in a foreign tenant must not reach the ESTATE-BOUND connectors:
      // analytics-read rides the estate machine key, and an extension's estate-bound connectors likewise have no
      // per-call session leg, so "reads answer from the estate" is not a risk, it is what they do. The
      // in-process vault tools are NOT in this set on the harness lane: they forward the session's JWT
      // per call and act in the logged-in tenant. An egress guard that refuses loopback can mask this hole
      // by accident (analytics-read never connects at all);
      // a working connector without this wall would open cross-tenant reads via a side door.
      {
        // On a DELEGATED sub-turn a missing tenant is an unknown, not "the machine lane";
        // requireTenant refuses it. Same rule the sovereign gate applies via turnContextGuard, so the two
        // enforcement points cannot drift (they call one function).
        const wall = tenantWallDeny(tool, tenant?.groupId, estateGroup, sovereign ? ESTATE_BOUND_SOVEREIGN : ESTATE_BOUND_SDK, { requireTenant: subagent });
        if (wall) {
          audit({ decision: 'AUTO-DENIED', tool, target: '', result: 'blocked-by-policy', note: `tenant wall (session tenant ${tenant?.groupId ? tenant.groupId.slice(0, 8) + '…' : '?'} ≠ estate)`, actor: 'policy', chatSessionKey: chatKey });
          return DENY(wall);
        }
      }
      // standing "approve all" auto-approve (used by exec/egress/connector branches; writes handle their own).
      const standingAllow = (t, target, note, extra = {}) => { audit({ decision: 'AUTO-APPROVED', tool: t, target, result: 'allowed', note: 'standing: ' + note, actor: 'operator-standing', chatSessionKey: chatKey, ...extra }); return ALLOW(); };

      // CONTEXT CHECKPOINT GATE. Fires only for a SUBAGENT call (`agent_id` is set only inside a subagent,
      // never the main thread). Past its context budget, DENY every new work-expanding tool (TodoWrite is exempt
      // so it can still write a final checklist), forcing the subagent to return a progress payload to Neleus —
      // the sole vault-writer — for persistence. The 45% is a HARNESS constant, never the model's self-estimate.
      const atype = String(input?.agent_type || '').toLowerCase();
      // Remember which subagent made this call, for the vault tool handler (see noteSubTurnActor).
      // Main-thread calls are recorded too, as 'main', so a missing entry can be told apart from one.
      if (input?.tool_use_id) noteSubTurnActor(input.tool_use_id, input?.agent_id ? (atype || 'unidentified-subagent') : 'main');
      if (input?.agent_id && atype && tool !== 'TodoWrite') {
        // Per-INSTANCE lookup: resolve this subagent's spawn (Agent tool_use id) via the aid
        // index the PostToolUse resolver maintains, then read that instance's own meter entry. Same-type
        // parallel siblings do not share (or mutually mask/delete) one budget entry.
        const inst = ctxState.get('aid:' + input.agent_id);
        const cx = inst ? ctxState.get('ctx:' + inst) : null;
        if (cx && cx.pct >= CTX_GATE_PCT) {
          audit({ decision: 'AUTO-DENIED', tool, target: atype, result: 'blocked-by-policy', note: `ctx-checkpoint ${cx.pct}%`, actor: 'policy', chatSessionKey: chatKey });
          return DENY(`CONTEXT CHECKPOINT — you (${atype}) are at ~${cx.pct}% of your ${cx.budget}-token working budget. Stop starting new work now. Return a concise structured progress payload (done / in-progress / next-steps / open-questions / evidence-refs) as your final message so Neleus persists it to the vault and hands the remainder to a fresh agent.`);
        }
      }

      // Dual-principal audit attribution. `agent_type`/`agent_id` are populated by the
      // harness ONLY for a sub-agent's tool call (never the main thread — same signal the ctx-gate above uses), so
      // when a sub-agent is the actor we record WHICH agent acted ALONGSIDE the human operator: a standing-armed
      // write by one agent is distinguishable from a write by another. The `actor` field (the human on-behalf-of)
      // is KEPT unchanged. For a human-direct call both are absent → `acting` is `{}`, so the audit-entry shape
      // is byte-for-byte identical to an entry without attribution (no impact on the hash chain for those
      // entries). Hoisted above the read branch: reads audit too, and "which agent read what"
      // is half the value of recording them.
      const acting = (atype || input?.agent_id)
        ? { actingAgent: atype || null, actingAgentId: input?.agent_id ? String(input.agent_id) : null }
        : {};

      // THE EGRESS FLOOR, applied at the CLASSIFIER rather than in any one tool's branch.
      // It sits here, above every egress branch and above every arm/approval path, because a floor that
      // lives in a branch protects one tool name: with this check inside
      // `if (tool === 'WebFetch')`, `curl http://169.254.169.254/` via run_command would walk past it on an
      // operator's exec arm. Keying on egressKind() means a FUTURE
      // egress surface inherits the floor the moment it is classified as egress, which is what keeps
      // the floor complete. Private, loopback and link-local destinations are refused OUTRIGHT — not
      // approvable, not armable — so no click reaches the metadata endpoint, the local control plane
      // (:4180 brain, :3001 sidecar) or the LAN. Hardening checks beat allow rules; that ordering is the point.
      if (egressKind(tool, ti) !== null) {
        for (const h of egressHosts(tool, ti)) {
          const why = await resolvedPrivateDestination(h);
          if (!why) continue;
          audit({ decision: 'AUTO-DENIED', tool, target: h, result: 'blocked-by-policy', note: `ssrf floor: ${why}`, actor: 'policy', ...acting, chatSessionKey: chatKey });
          return DENY(`Egress to ${h} refused — ${why}. Private, loopback and link-local destinations are blocked outright; this is not approvable.`);
        }
      }

      if (READ_TOOLS.has(tool)) {
        // Literal-prefix lift. A pathless Glob whose pattern starts with plain
        // directory segments (`apps/api/src/**/*.ts`) asked for that subtree, not the root: move the
        // segments into `path` and run EVERY check below on the rewritten input, so the lift can only
        // yield a scope the seat could have passed itself. Glob only: a Grep `glob` filter is matched by
        // ripgrep against the walked paths, so lifting it would change what matches.
        const lift = tool === 'Glob' && !ti.path ? liftPatternPrefix(ti.pattern) : null;
        const rin = lift ? { ...ti, path: lift.path, pattern: lift.pattern } : ti;
        const liftNote = lift ? '; scope lifted from pattern' : '';
        const p = rin.file_path ?? rin.path ?? '';                 // Glob/Grep pattern alone isn't a path
        const pRefused = fileArgRefusal(p);
        if (pRefused) { audit({ decision: 'AUTO-DENIED', tool, target: p, result: 'blocked-by-policy', note: `path spelling: ${pRefused}`, actor: 'policy', ...acting, chatSessionKey: chatKey }); return DENY(`That path is on the secret/scope denylist — ${pRefused} is refused.`); }
        if (p && deniedPath(p)) { audit({ decision: 'AUTO-DENIED', tool, target: p, result: 'blocked-by-policy', actor: 'policy', ...acting, chatSessionKey: chatKey }); return DENY('That path is on the secret/scope denylist — read-only invariant.'); }
        // Knowledge wall: a subagent reads its own knowledge folder and knowledge/shared/,
        // never another seat's. The hub (no agent_type) is not walled.
        if (p && atype) {
          let rel = '';
          try { rel = path.relative(ROOT, pathForms(p)[0]).split(path.sep).join('/'); } catch { /* deniedPath already refused unresolvable paths */ }
          const wall = knowledgeWall(rel, atype, tool);
          if (wall) { audit({ decision: 'AUTO-DENIED', tool, target: p, result: 'blocked-by-policy', note: `knowledge wall: ${wall}`, actor: 'policy', ...acting, chatSessionKey: chatKey }); return DENY(`Knowledge wall — ${wall}.`); }
        }
        // Grep/Glob search a SUBTREE; the argument check above never saw what is
        // inside it. Read is exempt: it opens exactly the one path already vetted.
        if (tool !== 'Read') {
          const scope = deniedScope(p);
          if (scope) {
            audit({ decision: 'AUTO-DENIED', tool, target: p || '(pathless)', result: 'blocked-by-policy', note: `read scope: ${scope}${liftNote}`, actor: 'policy', ...acting, chatSessionKey: chatKey });
            // Name the allowed child folders, so the seat retries once instead of guessing.
            const kids = cleanChildren(p, atype, tool);
            const hint = kids.length ? ` Allowed folders here: ${kids.join(', ')}.` : ' No child folder here is searchable; Read a known file instead.';
            return DENY(`Search scope refused — ${scope}. Pass the narrowest folder as the ${tool} path argument, never inside the pattern.${hint}`);
          }
        }
        // The ALLOW is audited too. A trail that records only refusals shows every read that
        // never happened and none that did; observability of the allow path is what makes the taint and
        // scope guards above provable after the fact.
        audit({ decision: 'AUTO-ALLOWED', tool, target: p || `(pathless ${tool})`, result: 'allowed', note: `read${liftNote}`, actor: 'policy', ...acting, chatSessionKey: chatKey });
        return lift ? ALLOW_WITH(rin) : ALLOW();
      }

      if (WRITE_TOOLS.has(tool)) {
        const target = ti.file_path ?? ti.notebook_path ?? '';
        const tRefused = fileArgRefusal(target);
        if (tRefused) { audit({ decision: 'AUTO-DENIED', tool, target, result: 'blocked-by-policy', note: `path spelling: ${tRefused}`, actor: 'policy', ...acting, chatSessionKey: chatKey }); return DENY(`Target path denied (outside workspace or protected) — ${tRefused} is refused.`); }
        if (deniedPath(target)) { audit({ decision: 'AUTO-DENIED', tool, target, result: 'blocked-by-policy', note: 'denied path', actor: 'policy', ...acting, chatSessionKey: chatKey }); return DENY('Target path denied (outside workspace or protected).'); }
        // Key-shaped content never persists from the agent lane. Sits ABOVE the
        // build window and both approval paths on purpose: approval cannot override the denylist,
        // and the same parity holds here. New content only (ti.old_string exempt — removing a key
        // is cleanup). The classifier is exported so a test can drive it.
        // MultiEdit's payload lives in edits[].new_string — a
        // three-field join covers only Write/Edit/NotebookEdit, so without the edits[] leg one of
        // the four WRITE_TOOLS shapes would slip the gate.
        const keyClass = keyShapedContent([ti.content ?? '', ti.new_string ?? '', ti.new_source ?? '',
          ...(Array.isArray(ti.edits) ? ti.edits.map((e) => e?.new_string ?? '') : [])].join('\n'));
        if (keyClass) {
          audit({ decision: 'AUTO-DENIED', tool, target, result: 'blocked-by-policy', note: `key-shaped content: ${keyClass}`, actor: 'policy', ...acting, chatSessionKey: chatKey });
          return DENY(`Write refused — the content carries ${keyClass}-shaped material, and harvested credentials are never persisted from the agent lane. A legitimate fixture is landed by the operator directly, not through an agent write.`);
        }
        // Single-principal seam: chatKey === fileKey === the turn's sessionKey by construction, so a per-chat
        // stage-1 check IS the write-principal boundary here. A cross-key ATTRIBUTE mechanism (stage-2 origin/
        // principal threading) is deliberately NOT present — it is a fail-open no-op in this architecture
        // (sub-agent writes are already denied upstream, and no delegated write can land on a different key).
        // It would be needed ONLY IF a delegated write could ever land on a foreign key.
        if (!buildActiveFor(chatKey)) {
          audit({ decision: 'AUTO-DENIED', tool, target, result: 'blocked-by-policy', note: 'build mode off', actor: 'policy', ...acting, chatSessionKey: chatKey });
          // Honest denial: keep the /build mode is off/i substring (tests + operators key off it), and only
          // when ANOTHER session is armed append the qualifier so the message can't read as a bug.
          return DENY(anyBuildArmed(chatKey)
            ? 'Build mode is off for this chat — the agent is read-only here (build is armed on a different session).'
            : 'Build mode is off — the agent is read-only.');
        }
        const notOwner = buildOwnerRefusal(chatKey);
        if (notOwner) {
          audit({ decision: 'AUTO-DENIED', tool, target, result: 'blocked-by-policy', note: 'build mode armed by another member, or the turn is not an administrator\'s', actor: 'policy', ...acting, chatSessionKey: chatKey });
          return DENY(notOwner);
        }
        // Standing approval ("approve all like this" for writes) — auto-apply without prompting. Build mode +
        // the path denylist + workspace confinement above still gate it; there's no human-review window so
        // the TOCTOU re-check is moot (the harness applies immediately after ALLOW).
        const trustWrite = trustPath(target);
        if (!trustWrite && armed(chatKey, 'write', highRisk(tool, target))) {
          if (!APPLY_WRITES) { audit({ decision: 'AUTO-APPROVED', tool, target, preview: clipForAudit(previewOf(tool, ti)), result: 'no-op', stage: 'A', dryRun: true, actor: 'operator-standing', ...acting, note: 'standing: writes (dry-run)', chatSessionKey: chatKey, buildSessionId: sess(chatKey).build.id || null }); return DENY('✓ Standing-approved in dry-run — recorded, NOT applied.'); }
          audit({ decision: 'AUTO-APPROVED', tool, target, preview: clipForAudit(previewOf(tool, ti)), result: 'applied', stage: 'B', dryRun: false, actor: 'operator-standing', ...acting, note: 'standing: writes', chatSessionKey: chatKey, buildSessionId: sess(chatKey).build.id || null });
          touchBuildWindow(chatKey);   // authorised write → slide the idle deadline (capped at the hard ceiling)
          return ALLOW();
        }
        // TOCTOU — fingerprint the target AS THE OPERATOR REVIEWS IT (at permission_request time). `null` = file-absent
        // (the preview is a create). This `reviewedHash` is the picture the operator approves; we re-check it at apply
        // time. Kick the read off in parallel with the prompt (don't `await` before registering the operator wait, so an
        // early decision can't race the PENDING registration); we only need the value once the operator has APPROVED.
        const reviewedHashP = fileHash(target);
        sse(res, { type: 'permission_request', id, kind: 'write', tool, target, preview: clipForAudit(previewOf(tool, ti)), highRisk: highRisk(tool, target), ...(trustWrite ? { riskClass: TRUST_CLASS } : {}) });
        const d = await awaitOperator(res, id, signal);
        if (d === 'APPROVED') {
          if (!APPLY_WRITES) { // operational revert (NELEUS_BUILD_DRYRUN=1) — record, do not apply
            audit({ decision: 'APPROVED', tool, target, preview: clipForAudit(previewOf(tool, ti)), result: 'no-op', stage: 'A', dryRun: true, actor: 'operator', ...acting, chatSessionKey: chatKey, buildSessionId: sess(chatKey).build.id || null });
            return DENY('✓ Approved in dry-run (NELEUS_BUILD_DRYRUN=1) — recorded, NOT applied.');
          }
          // APPLY. Close the approve→apply TOCTOU: re-read the target NOW and compare to what the operator
          // reviewed. If it changed (content edit, or absent→present meaning this "create" would now silently overwrite),
          // DENY — the operator approved a stale picture. Only ALLOW (→ the harness performs the write) when at-apply == reviewed.
          const reviewedHash = await reviewedHashP;
          const applyHash = await fileHash(target);
          if (applyHash !== reviewedHash) {
            audit({ decision: 'DENIED', tool, target, preview: clipForAudit(previewOf(tool, ti)), result: 'blocked-by-policy', note: 'toctou: target changed since review', actor: 'policy', ...acting, chatSessionKey: chatKey, buildSessionId: sess(chatKey).build.id || null, reviewedHash, applyHash });
            return DENY('Target changed since you reviewed it — re-propose. (The file on disk no longer matches the preview you approved.)');
          }
          // at-apply state matches the reviewed picture. `beforeHash` keeps the existing audit field (== reviewedHash here).
          audit({ decision: 'APPROVED', tool, target, preview: clipForAudit(previewOf(tool, ti)), result: 'applied', stage: 'B', dryRun: false, actor: 'operator', ...acting, chatSessionKey: chatKey, buildSessionId: sess(chatKey).build.id || null, beforeHash: applyHash, reviewedHash });
          touchBuildWindow(chatKey);   // authorised write → slide the idle deadline (capped at the hard ceiling)
          return ALLOW();
        }
        audit({ decision: d, tool, target, result: 'blocked-by-policy', actor: 'operator', ...acting, chatSessionKey: chatKey });
        return DENY(d === 'AUTO-DENIED' ? 'Approval timed out / interrupted → auto-denied.' : '✗ Denied by operator.');
      }

      if (tool === 'WebFetch') { // egress — allowlisted host runs; otherwise the operator must approve the host
        let host = ''; try { host = new URL(ti.url || ti.URL || '').hostname.toLowerCase(); } catch {}
        // Every ALLOW below also (1) AUDITS — an allowlisted fetch must not leave the box without
        // a trace — and (2) TAINTS the session: whatever comes back is untrusted
        // ingress, so blanket auto-arm consent stops at the first fetch (see taintSession).
        // The host-allowlist shortcut is SUSPENDED once the session is tainted:
        // a GET to an allowlisted host still carries attacker-chosen bytes out in the URL, so after
        // untrusted ingress every fetch — allowlisted or not — needs the operator's click. The first
        // fetch of a clean session keeps the frictionless path; it is also the fetch that taints.
        if (egressAllowed(host) && !sess(chatKey).tainted) {
          audit({ decision: 'AUTO-ALLOWED', tool: 'WebFetch', target: host, result: 'allowed', note: 'egress (allowlisted host)', actor: 'policy', ...acting, chatSessionKey: chatKey });
          taintSession(chatKey, `WebFetch:${host}`);
          return ALLOW();
        }
        if (armed(chatKey, 'egress', false)) { const r = standingAllow('WebFetch', host || (ti.url || ''), 'egress'); taintSession(chatKey, `WebFetch:${host || '?'}`); return r; }
        sse(res, { type: 'permission_request', id, kind: 'egress', tool: 'WebFetch', target: host || (ti.url || ''), preview: String(ti.url || ti.URL || ''), highRisk: false });
        const d = await awaitOperator(res, id, signal);
        if (d === 'APPROVED') { audit({ decision: 'APPROVED', tool: 'WebFetch', target: host, result: 'allowed', note: 'egress', actor: 'operator', chatSessionKey: chatKey }); taintSession(chatKey, `WebFetch:${host || '?'}`); return ALLOW(); }
        audit({ decision: d, tool: 'WebFetch', target: host, result: 'blocked-by-policy', note: 'egress', actor: 'operator', chatSessionKey: chatKey });
        return DENY(`Egress to ${host || 'that host'} denied — not on the allowlist.`);
      }

      // WebSearch is never a silent KNOWN_SAFE allow (that would mean no gate and no audit).
      // It is egress twice over — the QUERY leaves the box (an exfil channel a few hundred characters
      // wide, writable by anything that can steer the model), and the RESULTS are untrusted ingress. Gated
      // as the same 'egress' kind as WebFetch: armable in the tiers that arm egress, a one-click operator
      // approval otherwise, audited on every outcome, and every allow taints the session.
      if (tool === 'WebSearch') {
        const q = String(ti.query ?? ti.q ?? '').slice(0, 300);
        if (armed(chatKey, 'egress', false)) { const r = standingAllow('WebSearch', q || '(no query)', 'egress (search)'); taintSession(chatKey, 'WebSearch'); return r; }
        sse(res, { type: 'permission_request', id, kind: 'egress', tool: 'WebSearch', target: q || '(no query)', preview: String(ti.query ?? ti.q ?? ''), highRisk: false });
        const d = await awaitOperator(res, id, signal);
        if (d === 'APPROVED') { audit({ decision: 'APPROVED', tool: 'WebSearch', target: q, result: 'allowed', note: 'egress (search)', actor: 'operator', chatSessionKey: chatKey }); taintSession(chatKey, 'WebSearch'); return ALLOW(); }
        audit({ decision: d, tool: 'WebSearch', target: q, result: 'blocked-by-policy', note: 'egress (search)', actor: 'operator', chatSessionKey: chatKey });
        return DENY(d === 'AUTO-DENIED' ? 'Search approval timed out / interrupted → denied.' : '✗ Search denied by the operator.');
      }

      if (tool === RUN_COMMAND_TOOL) { // gate agent shell execution (must precede the allowSet auto-allow)
        const cmd = String(ti.command ?? '').trim();
        if (!cmd) return DENY('Empty command.');
        // The working directory is part of what runs: it is shown with the command (audit target, approval card)
        // and judged like a path argument, so a cwd that is protected or outside the workspace is refused.
        const cwd = String(ti.cwd ?? '').trim();
        const shown = cwd ? `${cmd}   [cwd: ${cwd}]` : cmd;
        const tgt = shown.length > 300 ? shown.slice(0, 297) + '…' : shown;
        // The cwd resolves under the exec root (where the desktop runs the command), not under ROOT. When the two
        // differ the file denylist cannot vouch for that folder, so a directory outside ROOT is refused.
        const rootAbs = path.resolve(ROOT);
        const cwdAbs = path.resolve(EXEC_ROOT, expandHome(cwd.replace(/["']/g, '')) || '.');
        const cwdRel = path.relative(rootAbs, cwdAbs);
        const cwdOutside = cwdRel.startsWith('..') || path.isAbsolute(cwdRel);
        if (cwdOutside || (cwd && cwdAbs !== rootAbs && deniedPath(cwdAbs))) {
          audit({ decision: 'AUTO-DENIED', tool: 'run_command', target: tgt, result: 'blocked-by-policy', note: 'denied working directory', actor: 'policy', chatSessionKey: chatKey });
          return DENY(cwd
            ? `The working directory (${cwd}) is a protected or out-of-workspace path; run the command from the workspace instead.`
            : `Commands run in ${EXEC_ROOT}, which is outside the workspace the broker guards (${rootAbs}); the command was not run.`);
        }
        if (deniedCommand(cmd)) { audit({ decision: 'AUTO-DENIED', tool: 'run_command', target: tgt, result: 'blocked-by-policy', note: 'command denylist', actor: 'policy', chatSessionKey: chatKey }); return DENY('That command is blocked by policy (destructive or exfiltration pattern). Propose a safer approach.'); }
        // BEFORE the allowlist floor, so `git log -- .env` cannot ride an allowlisted
        // verb into a secret, and BEFORE the arm/approval ladder, so no consent overrides the denylist
        // (parity with the Read/Write lanes).
        const badTok = execPathViolation(cmd, cwdAbs);
        if (badTok) {
          audit({ decision: 'AUTO-DENIED', tool: 'run_command', target: tgt, result: 'blocked-by-policy', note: `denied path in argument (${badTok})`, actor: 'policy', chatSessionKey: chatKey });
          return DENY(`Command names a protected or out-of-workspace path (${badTok}) — the secret/scope denylist applies to exec arguments too. If the token is not really a path, rephrase the command so it does not look like one.`);
        }
        // The auto-allow floor is consulted BEFORE the egress arm below, which is correct — the floor is a
        // closed read-only set and must not need an arm. But two of its members reach the network anyway
        // (`gh <read>` hits the GitHub API; `npx tsc` fetches the package when the bin is not locally
        // resolvable), so auto-allowing silently would let egress off the box with no trace. We keep the
        // allow and MARK it, so the audit says which floor decisions left the machine.
        if (allowedCommand(cmd)) {
          const floorEgress = egressKind(tool, ti) === 'net-exec';
          audit({ decision: 'AUTO-ALLOWED', tool: 'run_command', target: tgt, result: 'allowed', note: floorEgress ? 'command allowlist (egress)' : 'command allowlist', actor: 'policy', chatSessionKey: chatKey });
          return ALLOW();
        }
        // Egress classification — a network-verb command needs the 'egress' arm ON TOP of 'exec':
        // an exec-only standing arm was never consent to leave the box. Falls to the operator otherwise.
        const netExec = egressKind(tool, ti) === 'net-exec';
        // The write gate must be WRITE-shaped, not Write/Edit-shaped. Everything above this
        // line is PROVABLY read-only: `deniedCommand` removed the destructive set, and `allowedCommand` is a
        // small CLOSED floor that already refuses any code carrier (;&|<>`$(){}) and any write/egress
        // value-flag. So a command reaching HERE is, by construction, not provably read-only — and a shell's
        // write surface is unbounded (`> file`, Set-Content, a here-string, `git apply`, `sed -i`, an
        // arbitrary script). We cannot enumerate it, which is exactly the reasoning behind the
        // allowlist on tsc: when the safe set is small and closed and the unsafe set is open, allowlist.
        // Therefore: treat "not provably read-only" as a WRITE and require the same armed build window the
        // Write/Edit lane requires — BEFORE the standing/tier arm and BEFORE the operator prompt, mirroring
        // the write branch exactly. Without this, tier=autonomous would arm `exec` unconditionally (tierArms),
        // so shell writes would flow freely while Write/Edit were refused — the gate would cover two tool
        // names instead of the capability, and tier alone could authorise a file mutation with no build
        // window open.
        if (!buildActiveFor(chatKey)) {
          audit({ decision: 'AUTO-DENIED', tool: 'run_command', target: tgt, result: 'blocked-by-policy', note: 'build mode off', actor: 'policy', chatSessionKey: chatKey });
          return DENY(anyBuildArmed(chatKey)
            ? 'Build mode is off for this chat — this command is not on the read-only floor, so it counts as a write (build is armed on a different session).'
            : 'Build mode is off — this command is not on the read-only floor, so it counts as a write. Arm Build mode to run it.');
        }
        const notOwner = buildOwnerRefusal(chatKey);
        if (notOwner) {
          audit({ decision: 'AUTO-DENIED', tool: 'run_command', target: tgt, result: 'blocked-by-policy', note: 'build mode armed by another member, or the turn is not an administrator\'s', actor: 'policy', chatSessionKey: chatKey });
          return DENY(notOwner);
        }
        const trustTok = execTrustToken(cmd);
        if (!trustTok && armed(chatKey, 'exec', false) && (!netExec || armed(chatKey, 'egress', false))) { touchBuildWindow(chatKey); return standingAllow('run_command', tgt, netExec ? 'exec (network egress)' : 'exec', { buildSessionId: sess(chatKey).build.id || null }); } // approve-all (the denylist above still blocks destructive)
        sse(res, { type: 'permission_request', id, kind: 'exec', tool: 'run_command', target: tgt, preview: shown, highRisk: true, egress: netExec, ...(trustTok ? { riskClass: TRUST_CLASS } : {}) });
        const d = await awaitOperator(res, id, signal);
        if (d === 'APPROVED') { touchBuildWindow(chatKey); audit({ decision: 'APPROVED', tool: 'run_command', target: tgt, result: 'allowed', note: netExec ? 'operator approved exec (network egress)' : 'operator approved exec', actor: 'operator', chatSessionKey: chatKey, buildSessionId: sess(chatKey).build.id || null }); return ALLOW(); }
        audit({ decision: d, tool: 'run_command', target: tgt, result: 'blocked-by-policy', note: 'exec', actor: 'operator', chatSessionKey: chatKey });
        return DENY(d === 'AUTO-DENIED' ? 'Command approval timed out / interrupted → denied.' : '✗ Command denied by the operator.');
      }

      // GRC vault write — grc_create_node / grc_update_node /
      // grc_create_link / grc_attach_evidence / grc_set_status land changes in the shared neleus_grc vault
      // via the sidecar. Each is a connector-write: reads have no tool here, so every call is a write →
      // operator approval (arm-able in Balanced/Autonomous; low-risk internal write, no send/spend). Must
      // precede the allowSet auto-allow below (the tools are in the harness lane's allowed tools).
      if (GRC_WRITE_TOOLS.has(tool)) {
        const op = tool.replace('mcp__neleus__', '');
        const nm = String(ti?.name ?? '').slice(0, 120);
        const target =
          op === 'grc_create_node' ? `${ti?.domainCode ?? '?'}/${ti?.layerCode ?? '?'}: ${nm || '(unnamed)'}`
          : op === 'grc_create_link' ? `${ti?.sourceNodeId ?? '?'} —[${ti?.linkType ?? 'RELATES_TO'}]→ ${ti?.targetNodeId ?? '?'}`
          : op === 'grc_set_status' ? `${ti?.nodeId ?? '?'} → ${ti?.statusValue ?? '?'}`
          : op === 'grc_attach_evidence' ? `${ti?.nodeId ?? '?'}: ${String(ti?.fileName ?? '(file)').slice(0, 80)}`
          : `${ti?.nodeId ?? '?'}`; // grc_update_node
        if (armed(chatKey, 'connector-write', false)) return standingAllow(tool, target, 'connector-write');
        sse(res, { type: 'permission_request', id, kind: 'connector-write', tool: op, target, preview: clipForAudit(JSON.stringify(ti ?? {})), highRisk: false });
        const d = await awaitOperator(res, id, signal);
        if (d === 'APPROVED') { audit({ decision: 'APPROVED', tool, target, result: 'allowed', note: `grc ${op} approved`, actor: 'operator', chatSessionKey: chatKey }); return ALLOW(); }
        audit({ decision: d, tool, target, result: 'blocked-by-policy', note: `grc ${op}`, actor: 'operator', chatSessionKey: chatKey });
        return DENY(d === 'AUTO-DENIED' ? 'Approval timed out / interrupted → denied.' : '✗ Denied by the operator.');
      }

      // Delegation (brain-owned sovereign orchestration) — Neleus hands a scoped task to a
      // specialist sub-turn. For the ORCHESTRATOR this auto-allows + audits (parity with the harness lane's
      // allow-listed Task tool); a SUBAGENT never reaches here (denied above by isSubagentDenied — no
      // peer-to-peer, hub-and-spoke). The sub-turn it spawns is itself gated as an advisory subagent, so
      // delegation expands reach only into read-only analysis, never ungoverned action. Must precede the
      // allowSet auto-allow below.
      if (tool === DELEGATE_TOOL) {
        const target = `${ti?.agent ?? '?'}: ${String(ti?.task ?? '').slice(0, 80)}`;
        audit({ decision: 'AUTO-ALLOWED', tool, target, result: 'allowed', note: 'delegate (orchestrator)', actor: 'policy', chatSessionKey: chatKey });
        return ALLOW();
      }

      // Connectors and in-process tools an installed extension brings: the policy that extension registered
      // decides. It is handed the same primitives the core branches use and nothing else, so it can allow, ask
      // the operator or deny, and every path is audited. Without a registered policy such a tool falls through
      // to the default-deny below. Must precede the allowSet auto-allow (extension tools are allow-listed).
      {
        const policy = extensionPolicyFor(tool);
        if (policy) {
          return policy.decide({ tool, ti, id, res, signal, chatKey, audit, auditStrict, ALLOW, ALLOW_WITH, DENY, armed, standingAllow, sse, awaitOperator, clipForAudit, taintSession });
        }
      }

      // Connector: model providers (Bob) — one OpenAI-compatible surface over the provider rows the
      // installation configured, for offloading a generation. Tools are `run` (a completion — no
      // destructive/exfil surface), `list_models` and `list_providers` (reads). The connector enforces
      // per-provider sovereignty itself (scope, host allow-list, loopback pin, data class). Auto-allow + audit.
      if (tool.startsWith('mcp__llm__')) {
        const op = tool.replace('mcp__llm__', '');
        // Layer-1 floor injection: for a `run` offload, authoritatively raise data_class to at
        // least the floor before dispatch — an agent physically cannot under-declare below it. Absent/unknown
        // class counts as below the floor. `list_models`/`list_providers` carry no content → plain allow.
        if (op === 'run') {
          const inject = raiseToFloor(ti.data_class);
          if (inject) {
            audit({ decision: 'AUTO-ALLOWED', tool, target: op, result: 'allowed', note: `llm run — data_class floor raised ${String(ti.data_class ?? '').trim().toLowerCase() || '(unset)'}→${inject}`, actor: 'policy', chatSessionKey: chatKey });
            return ALLOW_WITH({ ...ti, data_class: inject });
          }
        }
        audit({ decision: 'AUTO-ALLOWED', tool, target: op, result: 'allowed', note: 'llm generate/read', actor: 'policy', chatSessionKey: chatKey });
        return ALLOW();
      }

      // Connector: analytics-read — a READ-ONLY window on the governed vault via the sidecar, as the agent
      // analyticsActingAgent() names (X-Acting-Agent-Id, so that agent's Lock-B read scope + field masking
      // apply); the audit note names the same agent. The whole surface is reads/aggregates (nodes/graph, plus any read an installed extension declares), so an op in
      // the CLOSED read catalogue auto-allows + audits; anything else fail-closed DENIES (no write can ever
      // exist here by omission). Must precede the allowSet/mcp default-deny.
      if (tool.startsWith('mcp__analytics-read__')) {
        const op = tool.replace('mcp__analytics-read__', '');
        if (isAnalyticsReadOp(op)) {
          audit({ decision: 'AUTO-ALLOWED', tool, target: op, result: 'allowed', note: `analytics read (${analyticsActingAgent()})`, actor: 'policy', chatSessionKey: chatKey });
          return ALLOW();
        }
        audit({ decision: 'AUTO-DENIED', tool, target: op, result: 'blocked-by-policy', note: 'analytics op not in read catalogue', actor: 'policy', chatSessionKey: chatKey });
        return DENY(`${tool} is not in the analytics-read catalogue (read-only; default-deny).`);
      }

      if (allowSet.has(tool)) return ALLOW();
      if (BENIGN_BUILTINS.has(tool)) return ALLOW();
      // DEFAULT DENY. Every tool with real reach is decided by an
      // explicit branch above (file writes, shell, egress, all mcp__ tools, powerful meta tools); anything
      // still unrecognised here is a tool NAME the broker cannot reason about, and an ungoverned tool is
      // refused, not waved through. An unmapped name must never read as permission — that default is how
      // a secret gets exposed. If a new benign built-in legitimately reaches here, add it to
      // BENIGN_BUILTINS (a deliberate governance act) rather than adding a blanket allow.
      const note = (tool.startsWith('mcp__') || DANGER_META.has(tool)) ? 'not allow-listed' : 'unrecognised tool (default-deny)';
      audit({ decision: 'AUTO-DENIED', tool, target: '', result: 'blocked-by-policy', note, actor: 'policy', chatSessionKey: chatKey });
      return DENY(`${tool} is not allow-listed for this broker (default-deny). If it is legitimate, add it to the right branch or allowlist in brain/broker.mjs — a deliberate governance decision.`);
    };
  }

  // SubagentStop BACKSTOP. Fires when any subagent ends (even if it died or skipped a clean
  // hand-back). Guarantees a governed record of its final state: audits its last message + budget status
  // into the hash-chained trail, signals the UI, and resets its ctx meter + first-tool flag. SOFT ONLY —
  // never returns a block, so a legitimately-finished subagent is never trapped in a stop-loop.
  function makeSubagentStop(res, getKey) {
    return async (input) => {
      const chatKey = typeof getKey === 'function' ? getKey() : getKey;
      const atype = String(input?.agent_type || '').toLowerCase();
      const aid = input?.agent_id;
      // Per-INSTANCE meter + cleanup: only THIS subagent's entries go; a still-running
      // same-type sibling keeps its own meter (a per-type delete would un-gate siblings).
      const inst = aid ? ctxState.get('aid:' + aid) : null;
      const cx = inst ? ctxState.get('ctx:' + inst) : null;
      const over = !!(cx && cx.pct >= CTX_GATE_PCT);
      audit({ decision: over ? 'CHECKPOINT-OVERRUN' : 'SUBAGENT-STOP', tool: 'SubagentStop', target: atype || 'subagent', result: 'recorded', note: cx ? `ctx ${cx.pct}%` : 'no-meter', preview: clipForAudit(String(input?.last_assistant_message || '')), actor: 'policy', chatSessionKey: chatKey });
      if (over) sse(res, { type: 'agent_checkpoint', name: atype, pct: cx.pct });
      if (aid) ctxState.delete('aid:' + aid);
      if (inst) {
        ctxState.delete('ctx:' + inst);
        for (const [k, v] of ctxState) if (v === inst && k.startsWith('tu:')) ctxState.delete(k); // drop this instance's join index
      }
      if (input?.agent_id) seenPolicy.delete(input.agent_id);
      return {}; // never block
    };
  }

  // FIRST-TOOL POLICY INJECTION. On a subagent's first PostToolUse, inject a terse binding-policy
  // reminder via the one harness channel that adds model-visible text (`additionalContext`), and audit the
  // delivery so "policy was in this agent's context before it kept acting" is provable. Once per agent_id.
  function makePostHook(res, getKey) {
    return async (input, _toolUseID) => {
      const chatKey = typeof getKey === 'function' ? getKey() : getKey;
      const aid = input?.agent_id;
      // agent_id → instance resolver. The hook's `agent_id` never appears on the harness stream,
      // so join on the inner tool_use id: server.mjs indexes every subagent tool_use block ('tu:<id>' →
      // Agent tool_use id) as it streams; the first PostToolUse whose id is already indexed pins the
      // mapping ('aid:'). Post-side (not pre-) because the stream can lag the PreToolUse callback.
      if (aid && !ctxState.has('aid:' + aid)) {
        const inst = ctxState.get('tu:' + String(input?.tool_use_id || _toolUseID || ''));
        if (inst) ctxState.set('aid:' + aid, inst);
      }
      if (!aid || seenPolicy.has(aid)) return {};
      seenPolicy.add(aid);
      audit({ decision: 'POLICY-INJECTED', tool: 'PostToolUse', target: String(input?.agent_type || '').toLowerCase() || 'subagent', result: 'delivered', actor: 'policy', chatSessionKey: chatKey });
      return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: POLICY_REMINDER } };
    };
  }

  return {
    BROKER_DISALLOWED,
    // Register as: opts.hooks = broker.hooksFor(res, () => fileKey)
    hooksFor: (res, getKey, opts = {}) => ({
      PreToolUse: [{ hooks: [makeHook(res, getKey, { sovereign: !!opts.sovereign, subagent: !!opts.subagent, tenant: opts.tenant || null, estateGroup: opts.estateGroup || null })] }],
      PostToolUse: [{ hooks: [makePostHook(res, getKey)] }],   // first-tool policy injection
      SubagentStop: [{ hooks: [makeSubagentStop(res, getKey)] }], // checkpoint backstop
    }),
    // The sovereign-lane counterpart of the first-tool policy injection. The vendored runtime cannot apply the harness's
    // PostToolUse additionalContext, but its before_prompt_build hook delivers plugin text into a TRUE
    // system position (appendSystemContext). Same seenPolicy once-per-agent semantics as makePostHook.
    // The audit result is 'sent-to-runtime', NOT 'delivered': our HTTP
    // response feeds the runtime's prompt builder, and no ack can prove application — the audit
    // vocabulary must not convert that unknown into a confident answer.
    sovereignPolicyInjection(chatKey, { agentId, agentType } = {}) {
      if (!agentId || seenPolicy.has(agentId)) return null;
      seenPolicy.add(agentId);
      audit({ decision: 'POLICY-INJECTED', tool: 'PromptBuild', target: String(agentType || 'subagent').toLowerCase(), result: 'sent-to-runtime', actor: 'policy', chatSessionKey: chatKey });
      return POLICY_REMINDER;
    },
    // The sovereign gate's turn-context guard (runtime-tool-map.turnContextGuard) refuses
    // BEFORE the PreToolUse hook is ever called, so without this seam every refusal it makes would leave no
    // audit row at all: a cross-tenant read attempt, or a specialist reaching outside its grant, would be denied
    // and then forgotten. Worse, because the guard knows the sub-turn's toolset, attempted subagent vault
    // WRITES are refused there rather than in the broker's audited advisory branch — which would silently
    // drop governed denials from the chain. This is the seam that keeps them in it. Same fire-and-forget
    // audit() the hook's own AUTO-DENIED rows use; the caller has already decided to deny, so nothing here
    // can change an outcome. Returns the append promise (it never rejects) so a test can await the row
    // instead of sleeping; the server ignores it.
    auditGateRefusal({ tool, note, chatSessionKey }) {
      return audit({ decision: 'AUTO-DENIED', tool: String(tool || '-'), target: '', result: 'blocked-by-policy', note: String(note || 'turn-context guard'), actor: 'policy', chatSessionKey });
    },
    // A declared runtime connector that failed its boot check (runtime-connector-health.mjs), recorded on the turn
    // that ran without it, so the chain shows which turns lacked which tools and why. Returns the append promise.
    auditConnectorDown({ server, detail, chatSessionKey }) {
      return audit({ decision: 'CONNECTOR-DOWN', tool: `mcp__${String(server || '-')}__*`, target: String(server || '-'), result: 'unavailable', note: String(detail || '').slice(0, 500), actor: 'policy', chatSessionKey });
    },
    // A decision settles an approval only when it comes from the member whose turn asked (`by` = that member's user
    // id; null on both sides is the machine lane). Anyone else's is refused, recorded, and changes nothing.
    resolve(id, decision, by = null) {
      const p = PENDING.get(id); if (!p) return false;
      if (p.userId !== (by || null)) {
        audit({ decision: 'APPROVAL-REFUSED', tool: '-', target: String(id), result: 'blocked-by-policy', note: 'the decision did not come from the member whose turn asked', actor: 'policy', ...byUser(by) });
        return false;
      }
      if (decision === 'approve') p.approve(); else p.deny();
      return true;
    },
    // The member signed out (or another one signed in): nothing held for them outlives that. Every pending approval
    // settles as auto-denied, every build window closes, every standing approval is dropped and every chat's tier,
    // and the default, goes back to the factory tier. What a chat ingested (its taint) is kept: that only narrows.
    memberTeardown(by = null) {
      const pending = [...PENDING.values()];
      for (const p of pending) p.auto();
      let closed = 0;
      for (const [key, s] of sessions) {
        if (s.build.active) { closed++; this.exitBuildSession(key, by); }
        s.standing.clear(); s.tier = DEFAULT_TIER;
      }
      standing.clear(); userDefaultTier = null;
      audit({ decision: 'MEMBER-TEARDOWN', tool: '-', target: '-', result: 'no-op', actor: 'policy', note: `${pending.length} pending approval(s) denied, ${closed} build window(s) closed, standing approvals and tiers reset`, ...byUser(by) });
      return { denied: pending.length, closed };
    },
    // Standing "approve all like this" — arm/disarm an auto-approve kind (persists until disarmed or restart).
    // `by` (here and on the tier and build calls below) = the user id of the member who made the change; it is
    // recorded on the row.
    setStanding(kind, on, sessionKey, by = null) {
      const k = String(kind || '');
      const s = sess(sessionKey);
      if (!STANDING_KINDS.includes(k)) return { error: 'unknown kind', kinds: [...s.standing] };
      if (on) s.standing.add(k); else s.standing.delete(k);
      audit({ decision: on ? 'STANDING-ARM' : 'STANDING-DISARM', tool: '-', target: k, result: 'no-op', actor: 'operator', chatSessionKey: sessionKey || '__default__', ...byUser(by) });
      return { kinds: [...s.standing] };
    },
    standingStatus(sessionKey) { return { kinds: [...sess(sessionKey).standing] }; },
    // Per-chat tier. setTier writes a chat's override; tierStatus reads the resolved tier;
    // setUserDefaultTier writes the operator default (Settings GUI), layered above the factory floor.
    setTier(sessionKey, tier, by = null) {
      const t = String(tier || '').toLowerCase();
      if (!TIERS.includes(t)) return { error: 'unknown tier', tier: sess(sessionKey).tier };
      const s = sess(sessionKey); const prev = s.tier; s.tier = t;
      // DECOUPLE — tier does not auto-OPEN a write window. Autonomy (what auto-approves) and build mode
      // (whether writes are possible AT ALL) are orthogonal: opening a write window as a side-effect of
      // a tier click would be a surprise grant. Selecting a tier sets ONLY the tier. The one lifecycle tie we
      // keep is the safe direction: LEAVING autonomous disarms any window that is open, via the sole
      // disarm-writer (exitBuildSession), so a tier downgrade can never leave a wider gate behind it.
      if (prev === 'autonomous' && t !== 'autonomous') this.exitBuildSession(sessionKey, by);
      audit({ decision: 'TIER-SET', tool: '-', target: t, result: 'no-op', actor: 'operator', chatSessionKey: sessionKey || '__default__', note: `${prev}→${t}`, ...byUser(by) });
      return this.tierStatus(sessionKey);
    },
    tierStatus(sessionKey) { const s = sess(sessionKey); const active = sessBuildActive(s); return { tier: s.tier, standing: [...s.standing], build: { active, expiresAt: active ? Math.min(s.build.expiresAt, s.build.hardExpiresAt ?? Infinity) : 0 }, userDefault: userDefaultTier, factory: DEFAULT_TIER }; },
    setUserDefaultTier(tier, by = null) {
      const t = String(tier || '').toLowerCase();
      if (!TIERS.includes(t)) return { error: 'unknown tier', userDefault: userDefaultTier };
      const prev = userDefaultTier; userDefaultTier = t;
      audit({ decision: 'TIER-DEFAULT-SET', tool: '-', target: t, result: 'no-op', actor: 'operator', note: `${prev || DEFAULT_TIER}→${t}`, ...byUser(by) });
      return { userDefault: userDefaultTier, factory: DEFAULT_TIER };
    },
    enroll,
    // Per-chat build mode — arms/disarms sess(key).build, mirroring setTier/setStanding. There is no global
    // counterpart: this IS the write gate. MFA step-up is REQUIRED: a broker with
    // no TOTP secret refuses to arm until enroll() has minted one, and every arm needs a valid code. Arming on
    // confirmation alone when never enrolled would leave every fresh install (which starts unenrolled) ungated.
    // Every agent write still needs a per-edit human Approve/Deny on top, and Bash/KillShell stay disabled.
    //
    // A key of '' / null / undefined all resolve to the broker's `__default__` session (see sess()). That is
    // the pane which has not yet been given a session key by the brain; it is a REAL session like any other,
    // never a wildcard, so arming it grants nothing to any other chat.
    // SOLE active-writer for s.build. ttlMs is the initial sliding idle deadline; hardTtlMs is the absolute
    // ceiling from arm. BOTH are clamped to BUILD_MAX_MS so no caller (or test) can arm a window that outlives
    // the hard cap. NO origin/principal param: chatKey === fileKey === sessionKey by construction, so there is
    // no cross-key write to attribute (see the write-gate seam comment) — a stage-2 principal guard would be a
    // fail-open no-op, so there is none. `by` is the member who arms: the window records it (armedBy) and the write
    // gate serves that member's turns only (buildOwnerRefusal).
    enterBuildSession(sessionKey, code, ttlMs = BUILD_IDLE_MS, hardTtlMs = BUILD_MAX_MS, by = null) {
      const denyEnter = (note, error) => {
        audit({ decision: 'BUILD-DENIED', tool: '-', target: '-', result: 'blocked-by-policy', note, actor: 'operator', chatSessionKey: sessionKey || '__default__', ...byUser(by) });
        return { error };
      };
      // Fail CLOSED on the third state. An enrolment we cannot read is not an absent one, and the only
      // safe reading of "there may be a second factor and I can't see it" is to refuse the arm outright.
      if (mfaUnreadable) return denyEnter('mfa enrolment unreadable', 'mfa-unreadable');
      // A log that does not verify is not one to add build-mode writes to: refused until the person resolves it.
      if (auditChain.state === 'unverified') return denyEnter('build-audit chain cannot be verified', 'audit-chain-unverified');
      // Never enrolled is refused too. enroll() mints the secret; the first valid code arms.
      if (!mfa.secret) return denyEnter('mfa not enrolled', 'mfa-not-enrolled');
      if (mfaRequired() && recentBadCodes(by).length >= BAD_CODE_LIMIT) return denyEnter('too many bad MFA codes', 'too-many-attempts');
      if (mfaRequired() && !verifyTotp(mfa.secret, code)) {
        badCodes.set(by ? String(by) : '', [...recentBadCodes(by), Date.now()]);
        return denyEnter('bad MFA code', 'invalid-code');
      }
      badCodes.delete(by ? String(by) : '');
      // First code that verifies completes the enrolment — the `confirmed` flip described at the MFA
      // load above. Persist is best-effort BY DESIGN: it only stops the QR being
      // re-shown, and the gate above already enforces on the secret alone, so losing it costs a
      // cosmetic re-scan and never a downgrade.
      if (mfaRequired() && !mfa.confirmed) { mfa = { ...mfa, confirmed: true }; void persistMfa(); }
      const s = sess(sessionKey); const now = Date.now();
      s.build = {
        active: true, armedAt: now, windowStart: now,
        expiresAt: now + Math.min(ttlMs, BUILD_MAX_MS),
        hardExpiresAt: now + Math.min(hardTtlMs, BUILD_MAX_MS),
        lastWriteAt: now, id: newBuildWindowId(), armedBy: by || null,
      };
      audit({ decision: 'BUILD-ENTER', tool: '-', target: '-', result: 'no-op', actor: 'operator', chatSessionKey: sessionKey || '__default__', note: mfaRequired() ? 'mfa-ok' : 'no-mfa', buildSessionId: s.build.id, ...byUser(by) });
      return this.status(sessionKey);
    },
    exitBuildSession(sessionKey, by = null) {
      const s = sess(sessionKey); const was = s.build.id;
      s.build = { active: false, expiresAt: 0, hardExpiresAt: 0, id: null };
      audit({ decision: 'BUILD-EXIT', tool: '-', target: '-', result: 'no-op', actor: 'operator', chatSessionKey: sessionKey || '__default__', buildSessionId: was || null, ...byUser(by) });
      return this.status(sessionKey);
    },
    // status() reports the gate for ONE chat, resolved through the very same predicate the write gate
    // consults — so what the Build button shows and what the broker enforces cannot drift apart. Called
    // with no key it reports the `__default__` session (the keyless pane), NOT a global flag: there isn't
    // one, and reporting a different thing than we enforce is how a control goes quietly inert.
    status(sessionKey) {
      const s = sess(sessionKey);
      const active = buildActiveFor(sessionKey);
      // Project the EFFECTIVE (hard-ceiling-clamped) expiry so the renderer chip can never show more time than
      // the gate will honor — displayed == enforced.
      // `mfaEnrolment` carries the third state to the surface. `enrolled` alone could only ever say
      // true/false, and reporting `enrolled:false` for an UNREADABLE secret would have the chip invite an
      // arm the gate is about to refuse — displayed ≠ enforced, which is the drift this whole method exists
      // to prevent. `canArm` is the gate's own answer, so a caller never has to re-derive it and get it wrong.
      return { active, expiresAt: active ? Math.min(s.build.expiresAt, s.build.hardExpiresAt ?? Infinity) : 0, buildSessionId: active ? s.build.id : null, stage: STAGE, dryRun: !APPLY_WRITES, enrolled: isEnrolled(), mfaEnrolment: mfaEnrolment(), mfaRequired: mfaRequired(), canArm: !mfaUnreadable && auditChain.state !== 'unverified', auditChain: auditChain.state, auditChainReason: auditChain.reason };
    },
    // With `ofUser`, only the rows that name that member: what a member who is not an administrator may read.
    auditTail(limit = 30, ofUser = null) { return (ofUser ? recent.filter((e) => e.userId === String(ofUser)) : recent).slice(-limit); },
  };
}

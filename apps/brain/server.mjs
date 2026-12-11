#!/usr/bin/env node
/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus brain — the Chief Executive Agent orchestrator, one rolling session per chat.
// Runs in the repo cwd, reads the enabled roster from `.neleus/agents/*` (synced from the DB registry by
// sync-agents.mjs) and delegates to that spine. The sovereign lane is its own; any other driving harness is
// an installed extension's, reached through the neutral harness seam (./extensions.mjs).
//
//   node apps/brain/server.mjs            → http://127.0.0.1:4180  (POST /api/neleus, SSE)
//   NELEUS_MODEL=<model-id> NELEUS_PORT=4180 node apps/brain/server.mjs
import http from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import { parseFrontmatter } from '../../packages/shared/agent-catalogue.mjs';
// The sovereign lane is the brain's own. Any other driving harness, every connector beyond the core's and every
// tool beyond the vault's is brought by an installed extension (./extensions.mjs) and is absent without it.
import { extensionToolNames, buildExtensionTools, loadExtensionHarness, extensionHarnessInfo, brainExtensions, loadExtensionRoutes, ROSTER_DIR, HARNESS_LANE } from './extensions.mjs';
import { z } from 'zod';
import { createBroker, BROKER_DISALLOWED, RUN_COMMAND_TOOL, GRC_WRITE_TOOLS, execDenied, APPROVAL_TIMEOUT_MS } from './broker.mjs';
import { actxFor } from './subturn-actx.mjs';
import { resolveInstallMode, agentFloorsAllowed } from '../../packages/shared/install-mode.mjs';
import { createNode as grcCreateNode, updateNode as grcUpdateNode, createLink as grcCreateLink, attachEvidence as grcAttachEvidence, setStatus as grcSetStatus, resolveParent as grcResolveParent, getByOmnitrexId as grcGetByOmnitrexId, DEFAULT_MODEL as GRC_MODEL, whoami as grcWhoami, whoamiFor as grcWhoamiFor } from './grc.mjs';

// the ESTATE tenant (the machine key's own groupId), resolved once and cached. The
// sovereign gate compares an app session's tenant against this to refuse vault tools on turns logged
// into another tenant (the lane's connectors are estate-bound; see the gate handler). null = not yet
// resolvable — the guard treats that as "cannot verify" and fails CLOSED when a session names a tenant.
let estateGroupCache = null;
async function estateGroupId() {
  if (estateGroupCache) return estateGroupCache;
  try { const me = await grcWhoami(); estateGroupCache = me.groupId; } catch (e) {
    console.error('[neleus-brain] estateGroupId unresolved (sidecar /api/auth/me):', e?.message || e);
    return null;
  }
  return estateGroupCache;
}
// Whether the user signed in for a turn is the machine key's owner: the sovereign lane's vault connectors act
// as that owner, so the turn-context guard refuses them for anyone else. Any failure answers false (fail closed).
let keyOwnerIdCache = null;
async function sessionIsKeyOwner(token) {
  try {
    if (!keyOwnerIdCache) keyOwnerIdCache = (await grcWhoami())?.id || null;
    const user = await grcWhoamiFor(token);
    return !!(keyOwnerIdCache && user?.id && user.id === keyOwnerIdCache);
  } catch (e) {
    console.error('[neleus-brain] key-owner check unresolved (sidecar /api/auth/me):', e?.message || e);
    return false;
  }
}
import { checkCitations, citationMarker } from './citation-check.mjs';
// The binding operating-policy floor for Neleus itself. Subagents get theirs baked into the
// synced roster files (POLICY_FLOOR, same source file); Neleus gets this one appended to its
// system prompt below. Side-effect-free import: sync-agents.mjs only runs its sync when invoked directly.
import { NELEUS_POLICY_FLOOR, syncRosterAtStart, rosterForTurn } from './sync-agents.mjs';
// Driving-model sovereignty gate. Imported from the llm connector rather than reimplemented here so the
// brain and the OpenClaw runtime share ONE gate — a fork is how you get a control that reads
// as enforced on one lane and is absent on the other. Needs the connector built
// (`npm run setup` builds it) — the same dist the MCP registration already spawns; no build, no brain, by design.
import { gateDrivingModel, drivingDriver, drivingCatalogue } from '../../catalogue/connectors/llm/dist/sovereignty.js';
// What drives the sovereign lane, derived from the installation's configuration (no model is preselected).
import { sovereignLaneModel, sovereignProviderInfo, providerRows, providerScope, notConfiguredHowto } from './driving-config.mjs';
// The sovereign driving lane, the default (NELEUS_BRAIN_DRIVER unset or neleus). Its gate endpoint below is
// always mounted, whichever lane a turn runs on.
import { runNeleusRuntimeTurn, gateDecider, activeGateKeys, GATE_TOKEN, writeGateTokenFile, eraseSovereignChat, eraseSovereignSessions, gatewayKeyFor, eraseDetachedGenerations, probeDeclaredConnectors } from './runtime-neleus.mjs';
import { runtimeConnectorHealth } from './runtime-connector-health.mjs'; // /api/health names a runtime connector that does not start
// Delegation visibility — the shared gate-time correlation spine (announce at ALLOW, claim at
// /internal/delegate, fail-closed on zero or ambiguous matches). See brain/delegation-visibility.mjs.
import { announceDelegation, claimDelegation } from './delegation-visibility.mjs';
import { loadPersona, sovereignPreamble, sovereignDirectPreamble, principalFor, principalLine } from './system-prompt.mjs';
import { translateRuntimeTool, turnContextGuard, subTurnContext } from './runtime-tool-map.mjs';
import { sovereignModelForAgent } from './agent-model-tiers.mjs';
import { gateRequestedDriver, SOVEREIGN_LANE } from './driver-select.mjs';
import { sessionLane, resolveLaneBinding, resolveRequiredLane } from './lane-lock.mjs'; // floor > lock > request
import { gateChatModel, ctxLimitFor, chatModelCatalogue } from './chat-model-select.mjs'; // per-turn model request + honest per-model limits
// Durable chat sessions + the per-key session lock. Side-effect-free module (no port, no SDK) so
// a test can drive the SHIPPED functions rather than a re-implementation.
import { readSession, readSessionAny, resolveResume, appendEvent, appendTurn, appendTurnStart, finalizeTurn, listSessions, renameSession, deleteSession, searchSessions, sovereignGenOf, bumpSovereignGen, resetLane, sessionAllowed, sessionFor, chatKeyAllowed } from './session-store.mjs';
// Loopback callers must authenticate; port possession is not identity. The shared
// CJS module is the one contract (header name, token file path, constant-time compare) for the
// brain, Electron main, tools and eval alike.
import { LOOPBACK_HEADER, MEMBER_HEADER, MEMBER_ADMIN_HEADER, mintLoopbackToken, writeLoopbackToken, tokenEquals, BRAIN_CHALLENGE_HEADER, brainProofHeaders, loopbackHostAllowed } from '../../packages/shared/brain-loopback.cjs';

const ROOT = repoRoot();
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* no .env → DB-backed features degrade */ }
// Resolved AFTER .env loads: the import-time INSTALL_MODE export is evaluated before this line (ES imports
// are hoisted), so a mode stamped only in .env was ignored whenever the parent process did not carry it.
const INSTALL_MODE = resolveInstallMode(process.env);

// A driving harness other than the sovereign lane exists only where an installed extension offers one for this
// environment. Loaded eagerly, so a harness that is offered but broken fails at start-up, not mid-turn.
// A harness is neutral to core: { runTurn(spec) -> { events, interrupt } } (the spec and events: see the turn).
const harness = await loadExtensionHarness(process.env);
console.log(`[neleus-brain] extensions: ${brainExtensions.length ? brainExtensions.join(', ') : 'none'}; ${harness ? 'an extension harness is loaded' : 'sovereign lane only'}`);
// The brain's in-process tools are plain descriptors; a harness turns them into its own tool servers.
// A handler receives (args, { toolUseId }): the calling tool use, which actxFor needs for sub-turn identity.
const tool = (name, description, shape, handler) => ({ name, description, shape, handler });

const PORT = Number(process.env.NELEUS_PORT ?? 4180);
// Per-boot loopback secret. Minted now, but the token FILE is written only in the
// listen callback below: a duplicate boot dies on EADDRINUSE (the port is the mutex) and must never clobber the
// live brain's token file on its way down.
const LOOPBACK_TOKEN = mintLoopbackToken();
// The desktop that spawns this brain hands it the token through the environment so it can check the brain's
// proof before it sends anything. Out of the environment now: every process this brain starts inherits it, and
// none of them is a loopback client.
delete process.env.NELEUS_LOOPBACK_TOKEN;
// The harness lane's model: configured, else what the installed harness declares. The core names none.
const MODEL = process.env.NELEUS_MODEL ?? extensionHarnessInfo().find((h) => h.defaultModel)?.defaultModel ?? '';
const CTX_LIMIT = Number(process.env.NELEUS_CTX_LIMIT || 1000000); // fallback context window for the meter
// The append-only per-session event log (sessions/<key>.jsonl). Ships DARK: OFF means the .json
// path alone is written, unchanged. ON additionally appends each renderable event as it happens, so a
// hard-kill mid-turn keeps everything that already streamed instead of losing the whole trail.
const EVENTLOG = process.env.NELEUS_EVENTLOG === '1';
// Context-checkpoint enforcement. Subagents inherit the 1M window, so a *physical*
// 45% would be ~450k — too loose to mean "checkpoint". SUBAGENT_CTX_BUDGET is a deliberately-small GOVERNANCE
// envelope: a subagent past ~45% of it (≈90k) has almost certainly lost focus and must hand back its progress.
// `ctxState` is a shared in-memory meter the broker hook reads in the SAME process (zero IPC) to DENY new
// work past budget. It is keyed per INSTANCE (the spawning Agent tool_use id), never per agent type —
// same-type parallel siblings must not share one budget entry. The hook side only knows its own `agent_id`,
// which never appears on the stream side, so the map also carries two index key kinds the broker uses to
// resolve agent_id → instance (join on inner tool_use ids; see broker.mjs). Both thresholds env-overridable.
//   'ctx:<agentToolUseId>' → { ctxIn, pct, budget }   (meter entry, written here at the stream)
//   'tu:<innerToolUseId>'  → agentToolUseId           (written here; every tool_use block a subagent emits)
//   'aid:<agent_id>'       → agentToolUseId           (written by the broker's PostToolUse resolver)
const SUBAGENT_CTX_BUDGET = Number(process.env.NELEUS_SUBAGENT_CTX_BUDGET || 200000);
const ctxState = new Map();

// Neleus holds the orchestration tools; writes/egress route through the broker; Bash/KillShell stay off.
// `run_command` is available but gated by the broker hook (allowlist / approval / denylist).
const ALLOWED = ['WebSearch', 'WebFetch', 'Agent', 'Task', 'TodoWrite', RUN_COMMAND_TOOL, ...GRC_WRITE_TOOLS, ...extensionToolNames(), 'mcp__neleus__stop_command', 'mcp__neleus__read_command', 'mcp__neleus__ask_question'];
// `AskUserQuestion` is hard-off until the elicitation round-trip exists: the brain has no
// answer path and the renderer has no `tool_input` render for it, so a call would silently stall the turn.
// Disabling it forces Neleus (and any subagent) to surface choices as plain text instead.
const DISALLOWED = [...BROKER_DISALLOWED, 'AskUserQuestion'];

// ---- persisted, resumable sessions (sessions/<key>.json) ----
// These live in ./session-store.mjs: server.mjs binds a port on import, so nothing could test the
// session lock against the shipped code here. That module is importable on its own, so a test can
// exercise the concurrency guarantee where it actually lives.
const readJson = async (req) => { let raw = ''; for await (const c of req) raw += c; try { return JSON.parse(raw || '{}'); } catch { return {}; } };

// Neleus's operating contract = its persona body + a delegation directive naming the live subagents.
const PERSONA = loadPersona(ROOT); // one persona source for BOTH lanes (brain/system-prompt.mjs)
// Load the synced subagents (ROSTER_DIR/*.md, written from the DB registry by sync-agents.mjs) and build
// the roster map a turn hands its lane, so delegation sees the real roster.
// Latency: re-reading and re-parsing the roster (dozens of .md files) on EVERY turn is wasteful, so cache the
// parsed result keyed on the agents directory's mtime: re-scan only when the dir changes (sync-agents
// adding/removing/renaming files bumps it). NB an in-place rewrite of an EXISTING .md does not bump the
// directory mtime — such an edit is picked up on the next add/remove/rename or brain restart.
let subagentsCache = null; // { mtimeMs, value }
async function loadSubagents() {
  const dir = path.join(ROOT, ...ROSTER_DIR.split('/'));
  let dirMtime = -1;
  try { dirMtime = (await stat(dir)).mtimeMs; } catch { /* dir missing → cache the empty roster under -1 */ }
  if (subagentsCache && subagentsCache.mtimeMs === dirMtime) return subagentsCache.value;
  let files = [];
  try { files = (await readdir(dir)).filter((f) => f.endsWith('.md')); }
  catch { const value = { names: [], agents: {}, nicks: {} }; subagentsCache = { mtimeMs: dirMtime, value }; return value; }
  const agents = {};
  const nicks = {}; // lowercased nickname → canonical agent name, for @-mention direct addressing (e.g. @hef → hephaestus)
  for (const f of files) {
    try {
      // Strip the leading `<!-- neleus:synced -->` marker before gray-matter — a leading HTML comment
      // defeats its front-matter detection, which would silently null out tools/model/floor (and leave
      // the frontmatter inside the persona prompt). Stripping it makes fm.tools/model/floor real.
      const raw = (await readFile(path.join(dir, f), 'utf8')).replace(/^\s*<!--[\s\S]*?-->\s*/, '');
      const { data: fm, content } = parseFrontmatter(raw); // YAML only: a file whose front matter names another language is skipped
      const name = (fm.name || f.replace(/\.md$/, '')).toString();
      // Install-mode floor filter: a private-only / business-only install only sees the
      // in-floor specialists (+ the cross-floor spine). `floors` is emitted into the synced frontmatter by
      // sync-agents.mjs; a missing set FAILS CLOSED — it does not default to the spine.
      if (!agentFloorsAllowed(fm.floors, INSTALL_MODE)) continue;
      const tools = typeof fm.tools === 'string' ? fm.tools.split(',').map((t) => t.trim()).filter(Boolean) : Array.isArray(fm.tools) ? fm.tools : undefined;
      agents[name] = {
        description: (fm.description || name).toString(),
        prompt: content.trim(),
        ...(tools ? { tools } : {}),
        ...(fm.model && fm.model !== 'inherit' ? { model: fm.model } : {}),
      };
      // Nicknames → the same agent (synced from the DB registry by sync-agents.mjs). First-wins on a
      // clash, and a nickname never shadows a real agent name (the resolver checks names first).
      const nn = Array.isArray(fm.nicknames) ? fm.nicknames : fm.nicknames ? [fm.nicknames] : [];
      for (const w of nn) { const k = String(w).toLowerCase().trim(); if (k && !nicks[k]) nicks[k] = name; }
    } catch {}
  }
  const value = { names: Object.keys(agents), agents, nicks };
  subagentsCache = { mtimeMs: dirMtime, value };
  return value;
}
// ---- direct agent addressing ("@bob <task>") ----
// The named specialist runs as the PRIMARY agent for the turn (no Neleus orchestration). Its allowed
// toolset is exactly what the registry granted it — broker-gated all the same — and never Task/Agent:
// direct mode is a single specialist doing the work, not a delegator.
function directToolset(def) {
  const t = Array.isArray(def.tools) ? def.tools.filter(Boolean) : [];
  return t.length ? t : ['Read', 'Grep', 'Glob', 'TodoWrite'];
}
function sse(res, obj) { res.write(`data: ${JSON.stringify(obj)}\n\n`); }

// The model this brain would drive on the ACTIVE lane. One source of truth, because the turn path and
// the health endpoint disagreeing about which model is running is the same label≠destination defect we
// gate against elsewhere — just pointed at ourselves.
// The display name of each lane: the sovereign lane's own, and whatever an installed harness declares for its.
function laneLabels() {
  return { neleus: 'Governed', ...Object.fromEntries(extensionHarnessInfo().filter((h) => h.lane).map((h) => [h.lane, h.label || h.lane])) };
}
function laneDefaultModel(driver) {
  if (driver && driver === HARNESS_LANE) return MODEL;
  // No model is preselected: the lane drives what the installation names, else the model of its one
  // configured row, else nothing (the turn then refuses with notConfiguredHowto()).
  return sovereignLaneModel();
}
// Per-turn brain toggle: the recognised-driver set for gateRequestedDriver() is the lanes this brain runs, the
// sovereign lane and the lane an installed harness registers (HARNESS_LANE), the same set /api/health labels.
// The predicate itself lives in ./driver-select.mjs (a tested, pure security module, like runtime-tool-map).
const RECOGNISED_DRIVERS = new Set(Object.keys(laneLabels()));
const broker = createBroker({ ROOT, sse, allowedTools: ALLOWED, installMode: INSTALL_MODE, ctxState });

// ---- shell execution routed to the watchable PTY (the pty-host lives in the Electron main) ----
// The brain runs as main's child over an IPC channel. `run_command` is the only shell path (Bash is off);
// the broker hook authorises it first, then this handler ships the command to main, which runs it in a
// one-shot PTY and streams output back. process.send is absent when the brain runs standalone → degrade.
const execPending = new Map();
const readPending = new Map();
let execSeq = 0;
process.on('message', (m) => {
  if (m?.type === 'exec_result') { const r = execPending.get(m.id); if (r) { execPending.delete(m.id); r({ output: m.output ?? '', exitCode: m.exitCode ?? -1 }); } }
  else if (m?.type === 'exec_read_result') { const r = readPending.get(m.id); if (r) { readPending.delete(m.id); r(m); } }
});
function readInPty(handle) {
  return new Promise((resolve) => {
    if (typeof process.send !== 'function') return resolve({ found: false });
    const id = `r${++execSeq}`;
    readPending.set(id, resolve);
    try { process.send({ type: 'exec_read', id, handle }); }
    catch { readPending.delete(id); return resolve({ found: false }); }
    setTimeout(() => { if (readPending.has(id)) { readPending.delete(id); resolve({ found: false }); } }, 6000);
  });
}
function runInPty(command, cwd, background, sessionKey) {
  return new Promise((resolve) => {
    if (typeof process.send !== 'function') return resolve({ output: '(shell execution is only available when Neleus runs inside the desktop app)', exitCode: -1 });
    const id = `x${++execSeq}`;
    // The exec is born HERE, so its owning chat is stamped HERE. A renderer that guessed
    // the pane from "which chat is asking" would be ambiguous with a concurrent turn in another chat; main
    // translates this key to the live streamId and tags agent:exec:* at the source instead.
    try { process.send({ type: 'exec', id, command, cwd: cwd || null, sessionKey: sessionKey || null }); }
    catch { return resolve({ output: '(failed to dispatch command to the terminal host)', exitCode: -1, id }); }
    // Background: return immediately with a handle; the command keeps running and streaming to
    // the terminal block. The eventual exit_result arrives with no pending entry → harmlessly ignored.
    if (background) return resolve({ background: true, id, exitCode: null, output: '' });
    execPending.set(id, resolve);
    // Foreground timeout: don't kill it (it may just be slow) — hand back the handle so the agent can
    // stop_command it or check the terminal. The PTY's real exit later is ignored (no pending entry).
    setTimeout(() => { if (execPending.has(id)) { execPending.delete(id); resolve({ output: '', exitCode: -1, id, timedOut: true }); } }, 125000);
  });
}
function stopInPty(id) { try { process.send?.({ type: 'exec_stop', id }); return true; } catch { return false; } }

// ---- clarifying questions — the ask_question tool round-trip ----
// The custom `ask_question` tool emits an SSE the renderer turns into clickable option cards, then
// awaits the principal's answer (POST /api/neleus/answer) and returns it as the tool result so the agent
// continues. Built-in AskUserQuestion stays disabled — this is its in-app replacement.
const askPending = new Map(); // id → { answer(answerText), userId: the member whose turn asked (null: the machine lane) }
let askSeq = 0;
function askQuestion(res, questions, userId = null) {
  return new Promise((resolve) => {
    const id = `q${++askSeq}`;
    sse(res, { type: 'ask_question', id, questions });
    // Clear the 600s fallback timer when the answer arrives (otherwise it fires pointlessly
    // and pins a live timer handle per answered question for 10 minutes).
    const timer = setTimeout(() => { if (askPending.has(id)) { askPending.delete(id); resolve('(no answer — the principal did not respond in time; proceed with your best judgement or ask again succinctly)'); } }, 600000);
    askPending.set(id, { userId, answer: (answer) => { clearTimeout(timer); resolve(answer); } });
  });
}

// ---- the brain's own in-process tools ----
// A FRESH tool server per turn (a harness builds it from these descriptors). `getActx` returns the TURN's acting
// context ({ humanToken?, actingAgent? }), spread into every vault call so the app session's tenant and the @-direct
// persona reach the sidecar's wall per call. A delegated sub-turn's vault call acts as ITS OWN agent, resolved per
// call by actxFor (./subturn-actx.mjs) from the broker's record. Core wires no connector config: the sovereign lane
// spawns its own (./runtime-neleus.mjs) and an installed harness wires its own from the extension seam.
console.log(`[neleus-brain] install mode: ${INSTALL_MODE}`);
const makeNeleusMcp = (res, getKey, getActx, userId = null) => ({
  name: 'neleus',
  tools: [
    tool(
      'ask_question',
      "Ask the principal one or more multiple-choice questions and get their choice back. Use this whenever you need them to decide between concrete options before continuing — it renders clickable buttons in the surface and returns their selection as this tool's result, so you continue immediately. Prefer it over guessing on a real decision; keep the options short and mutually exclusive, and put your recommendation in the question text. For an open-ended question with no fixed options, just ask in plain prose instead.",
      { questions: z.array(z.object({
          header: z.string().optional().describe('a 1–3 word label/topic for the question'),
          question: z.string().describe('the question to put to the principal'),
          options: z.array(z.string()).describe('the concrete choices they can pick from (short, mutually exclusive)'),
          multiSelect: z.boolean().optional().describe('allow selecting more than one option'),
        })).describe('one or more multiple-choice questions') },
      async (args, extra) => {
        const questions = Array.isArray(args?.questions) ? args.questions.filter((q) => q && q.question) : [];
        if (!questions.length) return { content: [{ type: 'text', text: '(no question provided)' }] };
        const answer = await askQuestion(res, questions, userId);
        return { content: [{ type: 'text', text: answer }] };
      },
    ),
    tool(
      'run_command',
      "Run a shell command on the operator's machine in a watchable terminal and return its stdout/stderr and exit code. On Windows the command runs under PowerShell (not cmd/bash) and is delivered via -EncodedCommand: your string reaches PowerShell EXACTLY as written — `$vars`, quotes and escapes are passed through literally (no extra shell layer re-parses them), so write plain PowerShell syntax, and the exit code returned is the payload's real exit code. Use it for git, npm, running tests, builds, listing files, etc. The built-in Bash tool is disabled — this is the only way to run commands. Commands are policy-gated: clearly-safe read-only ones run automatically, anything else asks the operator for one-click approval, and destructive commands are blocked. Run ONE command per call, read the output, then iterate. For long-running commands (dev servers, file watchers) set background:true — it returns immediately with a handle and keeps streaming to the terminal; stop it later with stop_command.",
      { command: z.string().describe('the exact command line to run, e.g. "git status" or "npm test"'), cwd: z.string().optional().describe('working directory relative to the repo root (optional; defaults to the workspace root)'), background: z.boolean().optional().describe('run without waiting — for servers/watchers that do not exit; returns a handle to stop later') },
      async (args, extra) => {
        const command = String(args?.command ?? '').trim();
        if (execDenied(command)) return { content: [{ type: 'text', text: `[blocked by policy] "${command}" matches a destructive/exfiltration pattern and was not run.` }] };
        const r = await runInPty(command, args?.cwd ? String(args.cwd) : null, !!args?.background, getKey());
        if (r.background) return { content: [{ type: 'text', text: `Started "${command}" in the background (handle: ${r.id}). It keeps running and streams to the terminal block; stop it with stop_command("${r.id}").` }] };
        const note = r.timedOut ? `\n(still running after 120s — left running as ${r.id}; call stop_command("${r.id}") to end it, or set background:true next time)` : '';
        return { content: [{ type: 'text', text: `$ ${command}\n[exit ${r.exitCode}]\n${r.output && r.output.length ? r.output : '(no output)'}${note}` }] };
      },
    ),
    tool(
      'stop_command',
      'Stop a background (or still-running) command started by run_command, identified by the handle it returned.',
      { handle: z.string().describe('the handle returned by run_command, e.g. "x3"') },
      async (args, extra) => {
        const id = String(args?.handle ?? '').trim();
        if (!id) return { content: [{ type: 'text', text: '(no handle given)' }] };
        stopInPty(id);
        return { content: [{ type: 'text', text: `Sent stop to ${id}.` }] };
      },
    ),
    tool(
      'read_command',
      'Read the recent output and running/exit status of a command started by run_command, by its handle. Use it to check on a background command (a dev server, a test watcher) without stopping it.',
      { handle: z.string().describe('the handle returned by run_command, e.g. "x3"') },
      async (args, extra) => {
        const handle = String(args?.handle ?? '').trim();
        if (!handle) return { content: [{ type: 'text', text: '(no handle given)' }] };
        const r = await readInPty(handle);
        if (!r.found) return { content: [{ type: 'text', text: `No command found for handle ${handle} (it may have scrolled out of the recent log).` }] };
        const status = r.running ? 'running' : `exited ${r.exitCode}`;
        return { content: [{ type: 'text', text: `[${handle} — ${status}]\n${r.output && r.output.length ? r.output : '(no output yet)'}` }] };
      },
    ),
    // GRC vault write — create a node in the shared neleus_grc vault via the sidecar,
    // so an agent action lands in the vault (Search + audit-log) badged as agent-authored
    // (aiGenerated=true + model + this chat's session). Broker-gated as a connector-write (operator
    // approval; arm-able in Balanced/Autonomous). This is how agents record their joint project work.
    tool(
      'grc_create_node',
      "Create a node in the shared GRC vault (neleus_grc), the system of record the whole team reads in the desktop app. Use it to record project/org work as a tracked node (e.g. an ORG holding/entity/department, a portfolio project). It writes through the sidecar as an agent action: it appears in the desktop app's Search and the audit-log badges it as AI-authored. The operator approves the write. Provide domainCode + layerCode that are ENABLED for the tenant; non-root layers need a parent (its omnitrexId or id).",
      {
        domainCode: z.string().describe('domain code, e.g. "ORG" (must be enabled for the tenant)'),
        layerCode: z.string().describe('layer code within the domain, e.g. "HOLD", "ENTY", "DEPT"'),
        name: z.string().describe('human name for the node'),
        sourceId: z.string().optional().describe('external/client id (required for EXTERNAL golden-source domains like ORG; auto-derived from the name if omitted)'),
        parent: z.string().optional().describe('parent node as an omnitrexId (e.g. "<TENANT>-HOLD-<7 digits>") or raw id — required for non-root layers'),
        description: z.string().optional().describe('optional description'),
        statusValue: z.string().optional().describe('optional status value valid for the layer'),
        recordClass: z.enum(['RECORD', 'CONTROLLED_DOCUMENT']).optional().describe('governance class. CONTROLLED_DOCUMENT = the node carries a living working document under change-control (ISO 27001 clause 7.5) — use it for anything whose body evolves and must survive handover (findings, policies, projects). RECORD = a point-in-time record (A.5.33) that can never hold a working document. Defaults to RECORD and CANNOT be changed by an agent afterwards, so choose deliberately at create time.'),
        headId: z.string().optional().describe('user id of the ACCOUNTABLE HUMAN for this node. Set it. The sidecar refuses an agent create that resolves no live accountable human (403 NO_ACCOUNTABLE_HUMAN); omitting it falls back to the domain seat\'s human owner, which only exists for domains that have a seat.'),
      },
      async (args, extra) => {
        try {
          // resolve a parent given as an omnitrexId (or raw id) to the node id the sidecar expects
          const parentId = args?.parent ? await grcResolveParent(String(args.parent).trim()) : undefined;
          const node = await grcCreateNode(
            { domainCode: args.domainCode, layerCode: args.layerCode, name: args.name,
              sourceId: args.sourceId, parentId, description: args.description, statusValue: args.statusValue,
              recordClass: args.recordClass, headId: args.headId },
            { ...actxFor(getActx, extra), model: GRC_MODEL, sessionId: typeof getKey === 'function' ? getKey() : undefined }
          );
          return { content: [{ type: 'text', text: `✓ Created GRC node ${node.omnitrexId}: "${node.name}" [${node.domainCode}/${node.layerCode}] (id ${node.id}). It's now in the desktop app's Search and audit-log (agent-authored).` }] };
        } catch (e) {
          return { content: [{ type: 'text', text: `✗ GRC node create failed: ${e.message}` }] };
        }
      },
    ),
    // GRC vault: update an existing node's mutable fields. Broker-gated connector-write.
    tool(
      'grc_update_node',
      "Update mutable fields on an existing node in the shared GRC vault (neleus_grc): name, description, and/or notes. Writes through the sidecar as an agent action: the change appears in the desktop app and the audit-log badges it AI-authored. The operator approves the write. Pass the node's id (the id returned by grc_create_node); only the fields you provide are changed.",
      {
        nodeId: z.string().describe("the node's id (the raw id returned by grc_create_node)"),
        name: z.string().optional().describe('new human name'),
        description: z.string().optional().describe('new description'),
        notes: z.string().optional().describe('new notes'),
      },
      async (args, extra) => {
        try {
          const fields = {};
          if (args.name !== undefined) fields.name = args.name;
          if (args.description !== undefined) fields.description = args.description;
          if (args.notes !== undefined) fields.notes = args.notes;
          const node = await grcUpdateNode(String(args.nodeId).trim(), fields,
            { ...actxFor(getActx, extra), model: GRC_MODEL, sessionId: typeof getKey === 'function' ? getKey() : undefined });
          return { content: [{ type: 'text', text: `✓ Updated GRC node ${node.omnitrexId || node.id}: "${node.name}". The change is in the desktop app and audit-log (agent-authored).` }] };
        } catch (e) {
          return { content: [{ type: 'text', text: `✗ GRC node update failed: ${e.message}` }] };
        }
      },
    ),
    // GRC vault: create a TYPED, directed cross-domain link. Broker-gated connector-write.
    tool(
      'grc_create_link',
      "Create a TYPED, directed link between two nodes in the shared GRC vault (neleus_grc) — e.g. a control MONITORS a risk, a finding RAISED_BY an audit, a process RUNS_ON an asset. The link runs source→target. Writes through the sidecar as an agent action (audit-log badges it AI-authored). The operator approves the write. Pass the two node ids and the relationship type.",
      {
        sourceNodeId: z.string().describe('id of the source node (the link runs source→target)'),
        targetNodeId: z.string().describe('id of the target node'),
        linkType: z.enum(['RELATES_TO', 'CONSUMES', 'PRODUCES', 'DERIVES_FROM', 'AGGREGATES', 'PRESENTED_IN', 'MONITORS', 'RUNS_ON', 'COMPENSATES', 'RAISED_BY', 'AFFECTS', 'ESCALATES_TO', 'FED_BY', 'STORED_IN', 'GOVERNS', 'COMPUTED_BY']).describe('the directed relationship type (source→target)'),
        notes: z.string().optional().describe('optional note describing the link'),
      },
      async (args, extra) => {
        try {
          const link = await grcCreateLink(String(args.sourceNodeId).trim(), String(args.targetNodeId).trim(), args.linkType, args.notes,
            { ...actxFor(getActx, extra), model: GRC_MODEL, sessionId: typeof getKey === 'function' ? getKey() : undefined });
          return { content: [{ type: 'text', text: `✓ Linked ${args.sourceNodeId} -[${args.linkType}]-> ${args.targetNodeId} (link id ${link.id}). It's in the desktop app and audit-log (agent-authored).` }] };
        } catch (e) {
          return { content: [{ type: 'text', text: `✗ GRC link create failed: ${e.message}` }] };
        }
      },
    ),
    // GRC vault: attach inline markdown/text as EVIDENCE. Broker-gated connector-write.
    tool(
      'grc_attach_evidence',
      "Attach an inline markdown/text file as EVIDENCE to a node in the shared GRC vault (neleus_grc), e.g. an assurance record, a run log, a compliance proof. The content is uploaded as a .md/.txt attachment (category defaults to EVIDENCE). Writes through the sidecar as an agent action; it appears on the node in the desktop app. The operator approves the write.",
      {
        nodeId: z.string().describe('id of the node to attach evidence to'),
        fileName: z.string().describe('attachment file name, e.g. "assurance-2026-07.md"'),
        content: z.string().describe('the full markdown/text content of the evidence file'),
        category: z.enum(['EVIDENCE', 'DOCUMENT', 'POLICY', 'CONTRACT', 'REPORT', 'IMAGE', 'OTHER']).optional().describe('attachment category (default EVIDENCE)'),
      },
      async (args, extra) => {
        try {
          const att = await grcAttachEvidence(String(args.nodeId).trim(),
            { fileName: args.fileName, content: args.content, category: args.category || 'EVIDENCE' },
            { ...actxFor(getActx, extra), model: GRC_MODEL, sessionId: typeof getKey === 'function' ? getKey() : undefined });
          return { content: [{ type: 'text', text: `✓ Attached "${att.fileName || args.fileName}" as ${args.category || 'EVIDENCE'} to node ${args.nodeId} (attachment id ${att.id}). It's on the node in the desktop app (agent-authored).` }] };
        } catch (e) {
          return { content: [{ type: 'text', text: `✗ GRC evidence attach failed: ${e.message}` }] };
        }
      },
    ),
    // GRC vault: transition a node's status with the two-lock guard. Broker-gated connector-write.
    tool(
      'grc_set_status',
      "Transition a node's status in the shared GRC vault (neleus_grc). TWO-LOCK GUARD: this refuses to move a node that is in a human-owned terminal state (CLOSED or RISK_ACCEPTED) — those are the operator's to move, not an agent's. Accepting a risk (RISK ACCEPTED, FINDING RISK_ACCEPTED) and declaring a control EFFECTIVE are human decisions the sidecar refuses from an agent; recommend them to the operator instead. The status must be valid for the node's layer (the sidecar validates it). Writes through the sidecar as an agent action (audit-log badges it AI-authored). The operator approves the write.",
      {
        nodeId: z.string().describe('id of the node whose status to set'),
        statusValue: z.string().describe("the new status value (must be valid for the node's layer)"),
      },
      async (args, extra) => {
        try {
          const node = await grcSetStatus(String(args.nodeId).trim(), String(args.statusValue).trim(),
            { ...actxFor(getActx, extra), model: GRC_MODEL, sessionId: typeof getKey === 'function' ? getKey() : undefined });
          return { content: [{ type: 'text', text: `✓ Set status of ${node.omnitrexId || node.id} → ${node.statusValue}. The change is in the desktop app and audit-log (agent-authored).` }] };
        } catch (e) {
          return { content: [{ type: 'text', text: `✗ GRC status change failed: ${e.message}` }] };
        }
      },
    ),
    // In-process tools an installed extension adds; each is gated by the policy that extension registered.
    ...buildExtensionTools({ tool, z, getActx, getKey, actxFor, model: GRC_MODEL }),
  ],
});

// The brain is a long-lived server; a stray rejection from the harness's internal async (e.g. a query closed
// mid-flight) must NOT take the whole process down and break the session. Log and survive.
process.on('unhandledRejection', (e) => console.error('[neleus-brain] unhandledRejection:', e?.stack || e?.message || e));
process.on('uncaughtException', (e) => console.error('[neleus-brain] uncaughtException:', e?.stack || e?.message || e));

function toolLabel(n, delegate = false) {
  return delegate ? 'delegating to a specialist'
    : n === RUN_COMMAND_TOOL ? 'running a command'
    : n.startsWith('mcp__') ? `querying ${n.split('__')[1]}`
    : `using ${n}`;
}
function clip(s, max = 800) { s = String(s ?? ''); return s.length > max ? s.slice(0, max) + ` …(+${s.length - max} chars)` : s; }

// ── Brain-owned sovereign delegation ──────────────────────────────────────────────────
// Neleus (the hub) delegates a bounded task to a specialist via the `delegate` tool → the delegate connector
// POSTs /internal/delegate → here. We run the specialist as an ADVISORY sovereign SUB-TURN: a headless
// runtime turn on the sovereign model, gated by the SAME broker with { sovereign, subagent } so it is
// read-only (isSubagentDenied blocks every write/exec/delegate/egress). The specialist returns a structured
// text payload, which becomes the `delegate` tool result Neleus reads. No vendor SDK is on this path.
let subTurnSeq = 0;
function advisorySubagentPrompt(name, def, task) {
  return [
    `You are ${name}, a Neleus specialist${def.description ? ` — ${def.description}` : ''}. Neleus, the Chief Executive Agent, has DELEGATED one bounded task to you.`,
    'You are ADVISORY. You work from what Neleus put in the task below and from the files you can read. You have NO vault tools, NO write, NO shell and NO delegation tools on this lane: they are denied at the gate, so do not attempt them. Neleus is the one who reads and writes the vault.',
    // Weaker driving models tend to answer governed-data questions from memory instead of from what they
    // were given. A file the task names is read first; a vault record the task did not include is named as
    // missing, never guessed.
    'CRITICAL: base your answer on the facts in the task and on what your file tools return. If the task names a file, your FIRST action MUST be to read it. If the task turns on a vault record (a node, policy or record code) whose content Neleus did not include, never answer about it from memory or by guessing: say which record you need, so that Neleus can read it and hand it to you. If a read returns nothing, say so; do not invent a result.',
    'When you have the facts, RETURN A STRUCTURED PAYLOAD for Neleus to act on: a short findings summary, a concrete recommendation, and any evidence references (node ids / file paths). Be concise. Do not ask questions: give your best analysis with what you were given and what you read.',
    '',
    def.prompt,
    '',
    '## Your task from Neleus',
    task,
  ].join('\n');
}
async function runSubagentTurn({ name, def, task, viz = null }) {
  // The advisory sub-turn runs on the specialist's cost-appropriate SOVEREIGN tier, not always the
  // flagship. Gate the mapped model; if it is ever refused (mis-mapped / non-sovereign), fall back LOUDLY to
  // the lane default — NEVER silently run an unvetted model (a quiet fallback is the label≠destination defect).
  // SHIPS DARK behind NELEUS_AGENT_MODEL_TIERS: OFF (default) every sub-turn runs on the lane default, which is
  // the gateway's boot model — the ONLY model the current runtime serves stably on a shared gateway. Enabling
  // a per-agent model that differs from the boot model trips a runtime bundle-disposal bug (a sub-turn whose
  // model ≠ the gateway boot model has its MCP bundle disposed mid-tool-call). Once
  // the runtime serves per-session models cleanly, flip this on — the tier logic + gate + audit are ready.
  const wanted = process.env.NELEUS_AGENT_MODEL_TIERS === '1' ? sovereignModelForAgent(name, undefined, laneDefaultModel('neleus')) : laneDefaultModel('neleus');
  let gate = gateDrivingModel({ driver: 'neleus', model: wanted });
  if (!gate.ok) {
    console.error(`[neleus-brain] sub-turn model "${wanted}" for ${name} refused [${gate.code}] ${gate.reason} — falling back to the lane default`);
    gate = gateDrivingModel({ driver: 'neleus', model: laneDefaultModel('neleus') });
  }
  if (!gate.ok) throw new Error(gate.code === 'MODEL_MISSING' ? notConfiguredHowto() : `the model gate refused the sub-turn [${gate.code}]: ${gate.reason}`);
  console.error(`[neleus-brain] delegate → ${name} on ${gate.model}`);
  const subKey = `sub-${name}-${Date.now().toString(36)}-${(subTurnSeq++).toString(36)}`;
  // The sub-turn's gate: same broker, SUBAGENT role → advisory-only (reads pass; writes/exec/delegate deny).
  // It carries the FULL hook set, not just PreToolUse: SubagentStop fires below (server-side, in the
  // finally — the one place a sub-turn's end is authoritative), and the policy injection crosses via the
  // runtime's before_prompt_build (broker.sovereignPolicyInjection). Identity is pinned here so the gate
  // endpoint can thread agent_type/agent_id into every hook call — which is what makes the ctx-checkpoint
  // gate and dual-principal audit attribution real on this lane instead of inert.
  // THE INHERITANCE RULE: a sub-turn is never less constrained than its parent. The
  // parent's server-pinned entry rides the gate-time delegation claim (viz.parent — never the connector,
  // which is model-reachable); subTurnContext derives the sub-turn's tenant and tool surface from it. A
  // claim that could not be made (unknown/ambiguous/expired) yields no tenant, and the guard then refuses
  // estate-bound vault tools rather than reading the estate through the machine key.
  const subCtx = subTurnContext(viz?.parent, { toolset: directToolset(def) });
  const subEstateGroup = subCtx.tenant?.groupId ? await estateGroupId() : null;
  const hooks = broker.hooksFor(() => {}, () => subKey, { sovereign: true, subagent: true, tenant: subCtx.tenant, estateGroup: subEstateGroup });
  const decide = hooks.PreToolUse[0].hooks[0];
  const stopHook = hooks.SubagentStop[0].hooks[0];
  const identity = { agentType: name.toLowerCase(), agentId: subKey };
  const noopRes = { write() {} };
  // Delegation visibility — with a claimed parent channel the sub-turn renders as a nested thread
  // on the parent chat: agent_spawn now, one agent_step per tool the bridge actually invoked (post-
  // gate — the bridge's own `tool` events, so a denied call never counts as a step), agent_done in
  // the finally so an erroring sub-turn still seals its thread. Thread id = the parent's delegate
  // tool_use runId when the gate captured one (the harness lane's convention), else the sub key. viz null
  // (unmatched/ambiguous claim, or a direct /internal/delegate call) → every emit is skipped and the
  // sub-turn runs with no visibility at all.
  const vid = viz?.runId || subKey;
  let vizSteps = 0;
  // The meter feed. The bridge streams the runtime's own `context` events ({used, limit,
  // pct}); mirroring them into ctxState under the aid:/ctx: shape the broker's checkpoint gate reads
  // (broker.mjs) is what makes the 45% gate REACHABLE on this lane — identity alone only asks the
  // question, the meter is the answer. The aid: index maps this sub-turn's id to itself: one runtime
  // sub-turn is one instance, there is no harness spawn id to resolve through.
  const subSse = (_res, evt) => {
    if (evt.type === 'tool' && viz) { vizSteps++; try { viz.emit({ type: 'agent_step', id: vid, steps: vizSteps, label: evt.label || evt.name || 'tool' }); } catch {} }
    else if (evt.type === 'context' && Number.isFinite(evt.pct)) { ctxState.set('aid:' + subKey, subKey); ctxState.set('ctx:' + subKey, { pct: evt.pct, budget: evt.limit }); }
  };
  try { viz?.emit({ type: 'agent_spawn', id: vid, name, desc: task.slice(0, 140) }); } catch {}
  let subErr = false;
  let subFinal = '';
  try {
    const { finalText } = await runNeleusRuntimeTurn({
      res: noopRes, sse: subSse, promptText: advisorySubagentPrompt(name, def, task),
      sessionKey: subKey, model: gate.model, gatePort: PORT, decide, identity,
      promptInject: () => broker.sovereignPolicyInjection(subKey, identity),
      // the same derived context is pinned on the ACTIVE entry the gate reads, so the
      // wall stands at BOTH enforcement points (gate guard and broker hook) rather than at one of them.
      tenant: subCtx.tenant, directToolset: subCtx.directToolset, subagent: true,
    });
    subFinal = (finalText || '').trim();
    return subFinal;
  } catch (e) {
    subErr = true;
    throw e;
  } finally {
    // The SubagentStop backstop crosses HERE, not over HTTP: this finally is the one
    // authoritative "the sub-turn ended" point on this lane (success, error, or abort alike), so the
    // governed completion record needs no runtime ack to be truthful. The hook also clears
    // this agent's seenPolicy and meter entries — the same lifecycle the harness lane gets.
    try { await stopHook({ agent_id: subKey, agent_type: identity.agentType, last_assistant_message: subFinal }); } catch {}
    try { viz?.emit({ type: 'agent_done', id: vid, name, isError: subErr, steps: vizSteps }); } catch {}
    // A sub-turn's gateway session is one-shot (subKey is unique, never resumed) and keyed to
    // nothing the parent chat can find later, so a chat delete could never reach it. Its result already lives
    // in the parent's transcript; erase the runtime's copy now. Best effort: a failure is logged, not thrown.
    eraseSovereignSessions({ gwKeys: [gatewayKeyFor(subKey)] })
      .then((er) => { if (!er.ok) console.error(`[neleus-brain] sub-turn ${subKey} transcript erasure incomplete: ${er.errors.join('; ')}`); })
      .catch((e) => console.error(`[neleus-brain] sub-turn ${subKey} erasure failed: ${e?.message}`));
  }
}

// Per-session TURN LOCK — sessionKey → { turnId, at, res } of the in-flight
// turn. Two concurrent turns on one session make the CLI resume the same transcript BEFORE the first
// turn's dangling tool_use, forking the session (the first turn's work vanishes from the new branch's
// context → "confabulation"). One in-flight turn per session is the structural guarantee; the
// renderer's send-guard is only UX on top of it. A turn stops being "in flight" the moment its
// `result` arrives — release happens THERE (before the done SSE), never only after the for-await:
// the iterator's tail is the CLI process exit, which is unbounded (a lingering CLI would hold this lock
// minutes after `done` and 409 every follow-up).
const activeTurns = new Map();
const TURN_LOCK_TTL_MS = 30 * 60 * 1000; // defensive backstop only — release-at-done is the primary path
// A silent clamp (a bare `.slice(0, N)`) is the wrong shape for an
// input whose SIZE is meaningful: an evaluation grader inlines the answer plus the FULL rubric
// (well over ten thousand characters), so a small clamp discards whole rubric dimensions and the
// output schema with no error, and the answer is scored against a partial
// rubric. Such a truncation goes unnoticed because it produces a shorter but perfectly
// well-formed prompt.
// So the ceiling is large enough for legitimate long inputs, and exceeding it
// REFUSES loudly instead of quietly corrupting the turn. A prompt that is too big should fail, not
// silently become a different prompt.
const MAX_MESSAGE_CHARS = Number(process.env.NELEUS_MAX_MESSAGE_CHARS || 500_000);

async function handleNeleus(req, res) {
  const body = await readJson(req);
  const message = (body.message || '').toString();
  if (message.length > MAX_MESSAGE_CHARS) {
    console.warn(`[neleus] REFUSED oversized message: ${message.length} chars > ${MAX_MESSAGE_CHARS}`);
    res.writeHead(413, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: 'message_too_large',
      message: `Message is ${message.length} characters, over the ${MAX_MESSAGE_CHARS} ceiling. `
        + 'Refused rather than truncated — a silently shortened prompt is a different prompt.',
      limit: MAX_MESSAGE_CHARS,
      received: message.length,
    }));
    return;
  }
  const sessionKey = body.sessionKey ? String(body.sessionKey) : null;
  const resumeId = body.reset ? null : (body.resumeId ? String(body.resumeId) : null);
  // The APP SESSION travels with the turn. The desktop main forwards its sidecar session
  // ({ token, groupId, email }) so vault tools act AS the logged-in user in the LOGGED-IN tenant: the
  // token is forwarded per-call (the sidecar verifies it — the brain never trusts these fields for
  // authority, only to forward and to NARROW), and the sovereign gate refuses vault tools for turns whose
  // session sits in another tenant than the machine key's (its connectors are estate-bound). No session
  // (headless/eval callers) = the machine lane, which has to declare its tenant explicitly.
  const session = body.session && typeof body.session === 'object' ? {
    token: typeof body.session.token === 'string' && body.session.token.trim() ? body.session.token.trim() : null,
    groupId: typeof body.session.groupId === 'string' && body.session.groupId.trim() ? body.session.groupId.trim() : null,
  } : null;
  // Eval hook: force the direct-addressed agent onto a specific model, so capability benchmarks run every
  // agent on ONE model and measure AGENT quality, not model quality (an evaluation harness pins the model).
  const agentModel = body.agentModel ? String(body.agentModel) : null;
  // TURN LOCK — refuse (409-style, as a renderable SSE error) rather than race a fork on the same CLI
  // session. The message is NOT processed; the caller resends once the running turn ends.
  const requestedKey = sessionKey || resumeId;
  // Defensive STEAL — a lock whose holder is provably dead (its response socket is gone) or absurdly
  // old must never 409 forever; the new turn takes it over with a loud log line instead.
  if (requestedKey) {
    const held = activeTurns.get(requestedKey);
    if (held && (held.res?.writableEnded || held.res?.destroyed || (Date.now() - held.at) > TURN_LOCK_TTL_MS)) {
      console.error(`[neleus-brain] turn-lock STEAL on ${requestedKey}: holder ${held.turnId} is dead/stale (age ${Math.round((Date.now() - held.at) / 1000)}s) — releasing`);
      // A stolen sovereign turn may still be GENERATING in the gateway daemon (its res dying does not
      // stop the runtime-side run) — cancel it, or it interleaves the successor's transcript and its
      // eventual exit races the successor's gate entry.
      try { held.abort?.(); } catch {}
      activeTurns.delete(requestedKey);
    }
  }
  if (requestedKey && activeTurns.has(requestedKey)) {
    res.writeHead(409, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    sse(res, { type: 'error', code: 'turn_in_flight', message: 'A turn is already running in this chat — this message was NOT processed. Wait for the running turn to finish, then send it again.' });
    sse(res, { type: 'done' });
    try { res.end(); } catch {}
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });

  let curSession = resumeId || null, fileKey = sessionKey || null, finalText = '', finished = false;
  // The operator pressed Stop. The renderer's abort destroys the request, which closes
  // this response before the turn finished; that is already how the interrupt is delivered, and it is the
  // only signal distinguishing "halted on purpose" from "ran to the end". Recorded so the persisted status
  // can say so, rather than inferring completeness from whatever partial text the interrupt left behind.
  let clientAborted = false;
  let driverUsed = null; // set once the driving lane is gated; keys this turn's resume handle
  let modelUsed = null;  // the gated driving model; stamped per message for attribution
  // origin tags who opened this session; turnId keys THIS turn's persisted pair;
  // turnStarted records whether the in-progress placeholder was written (drives finalize-vs-append in finally).
  let origin = body.origin ? String(body.origin) : 'chat'; // refined to 'direct' below if this is a bare @-direct POST
  const turnId = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  // The turn's START time, threaded into every setResume-bearing persist. The turn
  // lock releases at `result` while finalize runs in the finally, so
  // an eager reset can be ACCEPTED in between; a handle write whose lane was reset after THIS moment
  // would silently restore what the accepted reset deleted (the reset notice and the old context on one
  // stream). setResume refuses it against the durable lastResetAt marker.
  const turnStartedAt = Date.now();
  // TURN LOCK acquisition — under the caller's key now, or under the freshly-minted fileKey the moment
  // `init` names a brand-new session (so a follow-up that learned the key mid-turn is also refused).
  let turnLockKey = null;
  const acquireTurnLock = (k) => { if (k && !turnLockKey) { turnLockKey = k; activeTurns.set(k, { turnId, at: Date.now(), res, userId: session?.userId || null }); } };
  // ONE release for every terminal path — idempotent, identity-checked (a lock a NEWER turn holds is
  // never stolen). It MUST run before (or with) the stream's last SSE event: a client that reacts to
  // `done` by sending its next message must find the lock free, so release-then-done is the invariant.
  const releaseTurnLock = () => { if (turnLockKey && activeTurns.get(turnLockKey)?.turnId === turnId) { activeTurns.delete(turnLockKey); turnLockKey = null; } };
  acquireTurnLock(requestedKey);
  // Announce the turn's IDENTITY as the stream's first event. Every persisted message
  // carries `turnId` (session-store appendTurnStart/finalizeTurn); unless it also reaches
  // the client, a reloading renderer has no way to tell "the in-progress placeholder I just rendered
  // from disk" apart from "the in-flight turn main is about to replay at me" — and draws both. The overlay
  // is reconciled by THIS id; without it, reconciliation can only guess by position.
  sse(res, { type: 'turn', turnId, key: fileKey });
  let turnStarted = false;
  let lastAssistantText = ''; // the last COMPLETE main-thread assistant message's text
  let lastUsage = null; // most recent main-thread request's input occupancy (real window occupancy, not the turn's cumulative total)
  // Render trail. steps[] + a text-coalescing buffer accumulate in memory and ride
  // the SINGLE finalize write (the session lock is untouched — NO per-event disk write). segBuf accrues deltas
  // between renderable steps; flushText seals it as a {k:'text'} step at each live bubble-seal point.
  // lastTodos = last TodoWrite snapshot. A hard-kill loses the trail but the text+status placeholder survives.
  const steps = [];
  let segBuf = '';
  let lastTodos = null;
  // The append-only event log, behind NELEUS_EVENTLOG (default OFF ⇒ this whole seam is
  // inert and only the .json path below is written). `persist` is the ONE place a renderable
  // event is recorded: it keeps pushing to steps[] (so the flag-OFF finalize still works, and so flag-ON
  // keeps a working fallback) AND appends to sessions/<key>.jsonl.
  // fileKey is null until `init` names a brand-new session, so events raised before that are buffered and
  // flushed in order the moment the key is known — otherwise the opening events of every NEW chat would be
  // silently dropped, which is precisely the class of bug the event log exists to kill.
  const pendingEvents = [];
  let eventTurnOpened = false;
  // `turnId` is added on the LOG copy only — steps[] keeps the exact shape the .json record persists, so with
  // the flag OFF the .json files are unaffected.
  // Everything buffers until openEventTurn() has written turn_start+user. That matters even when fileKey is
  // known upfront (an existing chat sends its sessionKey), because otherwise a pre-stream event — the
  // `direct` line, say — would be appended AHEAD of the turn_start that is supposed to scope it, and the
  // reducer's per-turn reset would then fire after the events it is meant to reset.
  const persist = (step) => {
    steps.push(step);
    if (!EVENTLOG) return;
    const ev = { turnId, ...step };
    if (eventTurnOpened && fileKey) appendEvent(fileKey, ev).catch(() => {});
    else pendingEvents.push(ev);
  };
  // Sequential await-chain, not Promise.all: appendEvent assigns seq under the per-key lock, and these must
  // land in the order they were raised.
  const flushPendingEvents = async () => {
    if (!EVENTLOG || !fileKey || !pendingEvents.length) return;
    const queued = pendingEvents.splice(0, pendingEvents.length);
    for (const ev of queued) { try { await appendEvent(fileKey, ev); } catch {} }
  };
  const openEventTurn = async () => {
    if (!EVENTLOG || !fileKey || eventTurnOpened) return;
    eventTurnOpened = true;
    try {
      await appendEvent(fileKey, { turnId, k: 'turn_start', origin, resumeId: curSession || resumeId });
      await appendEvent(fileKey, { turnId, k: 'user', text: message });
    } catch {}
    await flushPendingEvents();
  };
  const flushText = () => { if (segBuf.trim()) persist({ k: 'text', text: segBuf }); segBuf = ''; };
  // Fail loud — ONE structure guards the whole turn. Anything that throws between writeHead and the
  // stream loop (e.g. a synchronous runTurn() spawn failure) would otherwise leak a forever-open, zero-event SSE
  // (the unhandledRejection hook swallows it and server.timeout=0 never reaps it); and an event stream
  // that completes WITHOUT a result event (the harness died / was interrupted) would send no terminal event at all.
  // `sentTerminal` tracks whether done/error reached the wire; the finally backstops with an explicit
  // error+done pair so the renderer ALWAYS gets a terminal signal, stops the heartbeat and ends the res.
  let sentTerminal = false;
  // SSE heartbeat: during a long delegation the stream can be silent for minutes, indistinguishable
  // from a dead pipe. A ping every 15s makes liveness observable (renderers ignore unknown event types).
  const heartbeat = setInterval(() => { try { if (!res.writableEnded) sse(res, { type: 'ping' }); } catch {} }, 15000);
  try {
    // The brain writes the roster itself (at start, below); a turn that finds it empty before any sync worked
    // tries once more, and a failed sync reaches the preamble as a fault, not as "no specialists".
    const { roster: { names: subs, agents, nicks }, problem: rosterProblem } = await rosterForTurn(loadSubagents);

    // Direct agent addressing — "@bob <task>" routes this turn straight to that specialist (pure
    // passthrough): the named subagent runs as the PRIMARY agent, bypassing Neleus's orchestration for
    // speed. Its reply streams to the main bubble and its commands/edits surface inline, all still
    // broker-gated (the PreToolUse hook is agent-agnostic, so safety is unchanged). No sub-delegation in
    // direct mode — we omit the agents map. If the @name isn't an enabled subagent, fall through to a
    // normal Neleus turn with the text sent verbatim.
    let promptText = message, directName = null;
    {
      const m = message.match(/^@([A-Za-z][\w-]*)\s+([\s\S]+)$/);
      // Resolve @name by exact agent name first, then by nickname (e.g. @hef / @heph → hephaestus).
      if (m) { const typed = m[1].toLowerCase(); const hit = subs.find((n) => n.toLowerCase() === typed) || nicks[typed]; if (hit) { directName = hit; promptText = m[2].trim(); } }
    }
    const directDef = directName ? agents[directName] : null;
    // The acting persona travels to the sidecar wall: an @-direct turn's vault
    // calls carry X-Acting-Agent-Id = the persona (Lock B then fires on ITS grants — a persona with ORG:NONE
    // is refused), not the process-wide Neleus identity. The sidecar resolves the
    // name case-insensitively against the registry; identity can only NARROW (MIN(human, agent)).
    // The session token rides every vault call (tenant = the token's, verified
    // server-side).
    const turnActx = () => ({
      ...(directName ? { actingAgent: directName } : {}),
      ...(session?.token ? { humanToken: session.token } : {}),
    });
    // The name the prompts give the principal: the user signed in for THIS turn (none without a session).
    const principal = await principalFor(session, grcWhoamiFor);
    if (session) session.keyOwner = session.token ? await sessionIsKeyOwner(session.token) : false;
    // THE TURN'S MEMBER: who the session token belongs to, as the API answers for that token, never as the caller
    // states it. The chat, every approval the turn raises and any build window it writes under are bound to this
    // id (it rides the turn's context into the broker, and into a sub-turn). A session whose member cannot be
    // confirmed, or does not match the member the desktop names, runs no turn. No session is the machine lane.
    if (session) {
      let me = null;
      try { me = session.token ? await grcWhoamiFor(session.token) : null; } catch { me = null; }
      const stated = String(req.headers[MEMBER_HEADER] || '').trim();
      if (!me?.id || (stated && stated !== String(me.id))) { fileKey = null; throw new Error('The signed-in member could not be confirmed, so this message was not sent. Sign in again.'); }
      session.userId = String(me.id); session.admin = me.role === 'ADMIN';
    }
    const turnCaller = { userId: session?.userId || null, admin: session?.admin === true };
    { const held = activeTurns.get(turnLockKey); if (held && held.turnId === turnId) held.userId = turnCaller.userId; }
    // A chat answers to the member who started it (session-store.mjs sessionAllowed). A turn on another member's
    // chat is refused, and nothing of it is written to that chat.
    if (fileKey && !(await chatKeyAllowed(fileKey, turnCaller))) { fileKey = null; throw new Error('This chat is not available to your account, so this message was not sent. Start a new chat.'); }
    // Discriminate on the explicit origin, NEVER on a null sessionKey (a real
    // GUI new-chat also has a null key). A bare @-direct POST with no explicit tag defaults to 'direct' so it
    // doesn't pollute the chat list; everything else keeps the caller's tag (or 'chat').
    if (!body.origin && directName) origin = 'direct';

    // Driving-model gate — FAIL CLOSED. All three routes to a driving model converge on this one line (the
    // eval override `body.agentModel`, the subagent's declared model, and the process default NELEUS_MODEL),
    // so gating here gates the lane, not a sample of it. A refusal ENDS the turn: we never silently fall back
    // to a default model, because a quiet fallback is exactly how a misconfigured sovereign deployment ends
    // up reasoning on the wrong continent while the config claims otherwise.
    // Which RUNTIME drives is resolved before which MODEL, because the answer changes the default: the harness
    // lane defaults to NELEUS_MODEL (the harness's model), the sovereign lane to the configured provider-qualified
    // one. A declared per-agent model is only honoured when it is legal for the active lane — a persona may
    // declare a harness model, and handing one to the runtime would refuse every @-direct turn. We fall back
    // LOUDLY (log + a visible notice), never silently, so "which model actually ran" is never a guess.
    let driver = gateRequestedDriver(body.driver, drivingDriver(), RECOGNISED_DRIVERS); // per-turn app toggle over the env floor (fail-closed)
    // A RECOGNISED request coerced back to the floor must be SAID, not just done:
    // with an unset NELEUS_BRAIN_DRIVER the floor is 'neleus', so an installation
    // with a stale .env clicking the harness toggle would otherwise run the sovereign lane silently — approved-X-
    // but-ran-Y for the lane itself. Unrecognised junk stays silently ignored.
    const requestedLane = String(body.driver ?? '').trim().toLowerCase();
    if (requestedLane && RECOGNISED_DRIVERS.has(requestedLane) && driver !== requestedLane) {
      console.error(`[neleus-brain] requested lane "${requestedLane}" is below the deployment floor "${driver}" — turn runs on ${driver}`);
      sse(res, { type: 'notice', text: `Lane "${requestedLane}" is below this deployment's lane floor; this turn runs on ${driver}.` });
    }
    // THE BRAIN LOCK: floor > lock > request. The lane bound into the session record on
    // the chat's first persisted turn (session-store bindLane) owns every later turn. A different
    // explicit request RUNS ON THE LOCK with a notice — a lane flip is silent cross-lane amnesia
    // (per-lane resumeIds{} ⇒ fresh provider session, no transcript). A lock the deployment
    // floor cannot run is REFUSED outright: running a substitute lane under this chat's label is the
    // one-lane-under-another-lane's-label defect. Legacy records bind from their resume EVIDENCE on
    // their next turn (lane-lock.mjs sessionLane); the pane select and any
    // loopback POST both die here equally. The decisions are pure (lane-lock.mjs).
    let laneLocked = null;
    if (fileKey) { try { laneLocked = sessionLane(await readSession(fileKey)); } catch {} }
    const laneBinding = resolveLaneBinding({ locked: laneLocked, driver, floor: drivingDriver(), requested: body.driver });
    if (laneBinding.verdict === 'refused') {
      console.error(`[neleus-brain] brain-lock REFUSED the turn: ${laneBinding.reason}`);
      throw new Error(laneBinding.reason);
    }
    if (laneBinding.verdict === 'coerced') {
      console.error(`[neleus-brain] lane request overridden by the chat's lock — ${laneBinding.notice}`);
      sse(res, { type: 'notice', text: laneBinding.notice });
    }
    driver = laneBinding.lane;
    // THE CALLER'S OWN LANE FLOOR. A client may declare the lane it is willing to run on;
    // if the turn resolved to anything else it REFUSES here, before a single token reaches a provider.
    // Additive and opt-in — an absent `requireLane` leaves every branch above unchanged, so the desktop
    // app is untouched. It exists because the coercion path above only emits a NOTICE, and a notice is
    // not a control: a client that may run only on its declared lane is not protected by being *told*
    // its turn was moved onto another lane; it must never run there. Checked AFTER the lock, so it catches all
    // three ways a lane can differ from what was asked: the deployment floor, the chat's lock, and the
    // silent default of sending no `driver` at all (a client that requests
    // nothing inherits the default lane, NELEUS_BRAIN_DRIVER).
    // The decision lives in lane-lock.mjs (pure, beside
    // resolveLaneBinding) rather than inline here: a refusal seen only by a caller from
    // the outside proves a caller, not a control.
    const laneRequired = resolveRequiredLane({
      requireLane: body.requireLane, driver, floor: drivingDriver(), locked: laneLocked,
    });
    if (laneRequired.verdict === 'refused') {
      console.error(`[neleus-brain] requireLane REFUSED the turn: ${laneRequired.reason}`);
      throw new Error(laneRequired.reason);
    }
    // Resolve THIS lane's resume handle from the record, now that the lane is known. A read
    // failure must not silently start a fresh provider session on a chat that has one: that would look
    // like amnesia and read as a model fault. Fall back to the caller's handle ONLY when the record is
    // unreadable, and say so — `resolveResume` returning null on a READABLE record is a decision, not a
    // failure, and must not be second-guessed.
    let resumeFor = null;
    if (!body.reset && fileKey) {
      try {
        const rec = await readSession(fileKey);
        resumeFor = resolveResume(rec, driver);
        // An EAGER reset (POST /api/sessions/:key/reset) announces on the NEXT turn's
        // stream, whichever lane this chat is locked to (harness-lane parity: the lazy body.reset rider only
        // ever announced on the sovereign branch). Stateless read of the durable marker: it is newer
        // than the newest persisted message exactly until the first post-reset turn persists — so the
        // notice fires once, and still fires if the app crashed between the reset and this turn.
        // KNOWN-LATENT: this keys off `driver` — the LOCKED lane — so an explicit
        // reset of the chat's OTHER lane never announces. No shipped consumer passes an explicit
        // off-lock lane; a /clear UI should key its own confirmation, not rely on this.
        const resetAt = rec?.lastResetAt?.[driver];
        const msgs = Array.isArray(rec?.messages) ? rec.messages : [];
        const lastMsgAt = msgs.length ? (msgs[msgs.length - 1]?.t || 0) : 0;
        if (Number.isFinite(resetAt) && resetAt > lastMsgAt) {
          sse(res, { type: 'notice', text: 'Context was reset — this turn starts a fresh provider session; the transcript is untouched.' });
        }
      } catch (e) {
        resumeFor = resumeId || null;
        console.error('[neleus-brain] resume: record unreadable for', fileKey, e?.code || '', '— falling back to the caller-supplied handle');
      }
    }
    // curSession is what gets PERSISTED as this lane's handle, and it was seeded from the caller's
    // resumeId before the lane was known. Left alone, a turn that dies before `init` (so nothing
    // overwrites it) would file the OTHER lane's handle under this one — the very defect per-lane
    // resolution exists to close, one layer down. Re-seed it from the resolved value: null here means "this lane has no
    // handle", and setResume() writes nothing for null rather than inventing one.
    curSession = resumeFor || null;
    const laneDefault = laneDefaultModel(driver);
    // MODEL TRANSPORT: the surface may request a model per turn (body.model), honored
    // only from the locked lane's EXPLICIT catalogue (chat-model-select.mjs) and still subject to the
    // sovereignty gate below. The picker is a request; the `session` event is the truth. A refused
    // request falls back LOUDLY to the lane default. Persona turns (@-direct) keep their own model.
    const chatModel = gateChatModel({ lane: driver, requested: body.model, laneDefault });
    if (!chatModel.ok) {
      console.error(`[neleus-brain] chat-model gate: ${chatModel.notice}`);
      sse(res, { type: 'notice', text: chatModel.notice });
    }
    let drivingModel = (directName && agentModel) ? agentModel : ((directDef?.model && directDef.model !== 'inherit') ? directDef.model : chatModel.model);
    if (!gateDrivingModel({ driver, model: drivingModel }).ok && drivingModel !== laneDefault) {
      console.error(`[neleus-brain] declared model "${drivingModel}" is not drivable by the ${driver} lane — using ${laneDefault}`);
      sse(res, { type: 'notice', text: `Model "${drivingModel}" is not available on the ${driver} lane; this turn runs on ${laneDefault}.` });
      drivingModel = laneDefault;
    }
    const gate = gateDrivingModel({ driver, model: drivingModel });
    // The lane the resume handle is filed under. Deliberately `gate.driver` and not `driver`:
    // gate.driver is the value the sovereign branch below actually tests, so the key can never describe a
    // lane other than the one that ran. The rule: key off the SAME variable
    // the branch tests, never a parallel literal. Hoisted because the persistence calls run in the outer
    // finally, where `gate` is out of scope.
    driverUsed = gate.driver;
    modelUsed = gate.model; // per-message attribution + the truth echo below
    if (!gate.ok) {
      console.error(`[neleus-brain] driving-model gate REFUSED [${gate.code}] ${gate.reason}`);
      // Nothing configured is not a policy refusal but a setup step: say how to take it.
      if (gate.code === 'MODEL_MISSING' && driver === 'neleus') throw new Error(notConfiguredHowto());
      throw new Error(`driving-model gate refused this turn [${gate.code}]: ${gate.reason}`);
    }
    // Without an extension harness this brain has the sovereign lane only: a turn asking for another lane is
    // refused HERE, at the door, loudly.
    if (gate.driver !== 'neleus' && !harness) throw new Error(`This installation has no "${gate.driver}" driving harness: only the governed lane is installed. Run the turn on the governed lane (NELEUS_BRAIN_DRIVER=neleus).`);
    // The NEUTRAL turn spec a harness lane receives (the sovereign branch below takes only the broker hook).
    const opts = {
      cwd: ROOT,
      model: gate.model,
      allowedTools: directDef ? directToolset(directDef) : ALLOWED,
      disallowedTools: DISALLOWED,
      // fresh in-process tool servers (all broker-gated). Connectors are the harness's own to wire.
      toolServers: [makeNeleusMcp(res, () => fileKey, turnActx, turnCaller.userId)],
      // the turn's acting-context getter, for any tool the harness serves with per-call identity.
      actx: turnActx,
      // sovereign lane (gate.driver==='neleus') gets a NON-ARMING hook: the injection-exposed lane never inherits
      // tier/standing auto-approval over a gated write/exec — always a per-action operator click.
      // The turn's tenant context rides into the hook so the broker's tenant wall can refuse
      // the estate-bound POOL connectors (analytics-read and any an extension brings) on a foreign-tenant turn;
      // estateGroup is the machine key's own groupId (null = unverifiable → the wall fails closed).
      hooks: broker.hooksFor(res, () => fileKey, { sovereign: gate.driver === 'neleus', tenant: session, estateGroup: session?.groupId ? await estateGroupId() : null }),
      // The facts the lane builds its system prompt from; the prompt itself is the harness's.
      brief: directDef ? { kind: 'direct', name: directName, def: directDef, principal: principalLine(principal) }
        : { kind: 'orchestrate', persona: PERSONA, policyFloor: NELEUS_POLICY_FLOOR, names: subs, principal: principalLine(principal) },
      agents: directDef ? null : agents, // normal mode: the roster, so delegation sees the real specialists
      prompt: promptText,
    };
    // The resume handle is resolved FROM THE RECORD, for THIS lane, not taken from the
    // caller. Two reasons the renderer must not source it: it holds one handle for a chat that has
    // one per lane, and a stale copy of it survives across a driver flip — which is precisely how an
    // harness turn would end up resuming the sovereign runtime's transcript. resolveResume() also REFUSES a legacy
    // untagged handle to any lane but the one that produced it: starting fresh costs this turn its
    // provider-side context (the transcript is ours and is untouched), resuming the wrong thread is
    // unrecoverable. Possible only because fileKey is known before the turn starts.
    if (resumeFor) opts.resume = resumeFor;

    const board = new Map();

    if (directName) { sse(res, { type: 'direct', agent: directName }); persist({ k: 'direct', agent: directName }); } // fires pre-stream; segBuf empty so no flush needed

    // SOVEREIGN LANE. Placed AFTER the driving-model gate and after opts is built, deliberately: a
    // branch that early-returned before both would bypass the
    // gate and the broker entirely. It hands the lane two things it must not be trusted to source
    // itself — the GATED model, and the broker's own PreToolUse hook (the same function object the harness
    // lane receives, not a copy of the predicates).
    if (gate.driver === 'neleus') {
      const decide = opts.hooks.PreToolUse[0].hooks[0];
      // Turn-start parity: this lane knows its fileKey BEFORE the turn runs (the renderer
      // mints chat keys), so the in-progress placeholder is written up front — a hard kill mid-turn then
      // leaves the turn present-and-interrupted, never silently absent. The harness lane does this at `init`.
      if (fileKey && !turnStarted) { turnStarted = true; try { await appendTurnStart(fileKey, message, curSession, origin, turnId, driverUsed, modelUsed, turnStartedAt, turnCaller.userId); } catch { turnStarted = false; } }
      // Stop — the renderer abort closes this response; convert it into a REAL runtime cancel
      // (bridge → ACP session/cancel → the gateway's own chat.abort), registered BEFORE the turn is
      // awaited, mirroring the harness lane's interrupt on a closed response. The signal also rides into the
      // gate entry so a pending approval card settles AUTO-DENIED the moment the operator stops the turn
      // (awaitOperator honours it) — a post-stop Approve must never execute an action for a dead turn.
      const turnAbort = new AbortController();
      res.on('close', () => { if (!finished) { clientAborted = true; turnAbort.abort(); } });
      const held = activeTurns.get(turnLockKey);
      if (held && held.turnId === turnId) held.abort = () => turnAbort.abort();
      // Identity: the runtime has no per-session systemPrompt knob, so the SAME facts the
      // harness lane builds its system prompt from (opts.brief) cross as a labelled preamble on the prompt — persona, floor,
      // roster (so delegation targets are known, not guessed) and the @-direct persona in
      // direct mode. Advisory only; the broker gate stays the enforcement. Rendered from the shared
      // system-prompt.mjs module — one fact, two renderers, no drift.
      const preamble = directDef
        ? sovereignDirectPreamble({ def: directDef, name: directName, principal })
        : sovereignPreamble({ persona: PERSONA, policyFloor: NELEUS_POLICY_FLOOR, names: subs, principal, rosterProblem });
      // Delegation visibility — this turn's live event channel, handed to the gate registry via
      // the ACTIVE entry. A claimed sub-turn emits agent_spawn/step/done through here: SSE for the
      // live pane (the renderer's handlers are shared with the harness lane) AND persist for reopen parity, the same
      // spawn/astep/agent_done step shapes the harness lane records. try/catch because a Stop mid-subturn
      // destroys res — a late emit must be a silent no-op, never a brain crash.
      const emit = (evt) => {
        try {
          if (evt.type === 'agent_spawn') persist({ k: 'spawn', id: evt.id, name: evt.name, desc: evt.desc, parent: null });
          else if (evt.type === 'agent_step') persist({ k: 'astep', id: evt.id, label: evt.label });
          else if (evt.type === 'agent_done') persist({ k: 'agent_done', id: evt.id, name: evt.name, isError: !!evt.isError, steps: evt.steps, tokens: evt.tokens });
          sse(res, evt);
        } catch {}
      };
      // THE VERBATIM RECORD. The harness lane persists every tool call + result as
      // {k:'tool'}/{k:'result'} steps; if this lane persisted only text and delegation cards, its tool
      // results would be live-wire-only — on the lane most prone to fabricating "verbatim" tool output,
      // no durable record would exist to check a claimed quote against, making fabrication unfalsifiable
      // after the fact. This tee persists the SAME step shapes the harness lane records (same clip(), same
      // flushText() sealing so text segments order around the cards as they did live). Delegation tool
      // calls are skipped — their spawn/agent_done cards (the emit above) already carry them, exactly
      // as the harness lane skips its Task steps. Persist happens even when the socket is gone (a stopped
      // turn keeps its record); sse stays last so a write error can never drop the step.
      const delegateToolIds = new Set();
      const teeSse = (r, ev) => {
        try {
          if (ev?.type === 'delta' && typeof ev.text === 'string') segBuf += ev.text;
          else if (ev?.type === 'tool') {
            if (String(ev.name || '').toLowerCase().includes('delegate')) delegateToolIds.add(ev.id);
            else { flushText(); persist({ k: 'tool', id: ev.id, name: ev.name }); }
          } else if (ev?.type === 'tool_input') {
            const st = steps.find((s) => s.k === 'tool' && s.id === ev.id);
            if (st && st.input === undefined && ev.input !== undefined) st.input = ev.input;
          } else if (ev?.type === 'tool_result') {
            if (delegateToolIds.has(ev.id)) delegateToolIds.delete(ev.id);
            else { flushText(); persist({ k: 'result', id: ev.id, isError: !!ev.isError, result: clip(String(ev.result ?? '')) }); }
          }
        } catch {}
        sse(r, ev);
      };
      // Resolve this chat's provider-session GENERATION (persisted in our own session
      // record, so it survives brain restarts exactly as long as the gateway history it outruns).
      // `body.reset` bumps it: the sovereign lane derives its gateway key from the chat key, so reset
      // would otherwise reattach the identical history — reset on this lane would be a no-op, and the
      // in-band flake (a turn that completes as garbage) would have NO recovery short of abandoning the chat.
      // A gen-read failure falls back to 0 (the legacy key) and says so — never a refused turn.
      let sovereignGen = 0;
      if (fileKey) {
        try {
          sovereignGen = body.reset
            ? await bumpSovereignGen(fileKey, turnCaller.userId)
            : sovereignGenOf(await readSession(fileKey));
          if (body.reset) {
            // The detached generations are erased, not just left behind (see eraseDetachedGenerations).
            const er = await eraseDetachedGenerations({ chatKey: fileKey, currentGen: sovereignGen });
            if (!er.ok) console.error('[neleus-brain] erasure of the detached sovereign history incomplete for', fileKey, er.errors.join('; '));
            sse(res, { type: 'notice', text: er.ok
              ? 'Fresh governed session for this chat: provider-side context reset and its earlier copy erased; the transcript is untouched.'
              : 'Fresh governed session for this chat: provider-side context reset, but its earlier copy could not be fully erased yet; it is retried on the next reset and when the chat is deleted.' });
          }
        } catch (e) {
          console.error('[neleus-brain] sovereign-generation: unavailable for', fileKey, e?.code || '', '— running on the legacy key');
        }
      }
      let r;
      try {
        r = await runNeleusRuntimeTurn({
          res, sse: teeSse, promptText: `${preamble}\n\n${promptText}`, sessionKey: fileKey, model: gate.model, gatePort: PORT, decide, signal: turnAbort.signal, emit, sessionGen: sovereignGen,
          // An @-direct turn's PERSONA context rides the lane ticket: the gate intersects
          // every tool call against the persona's own toolset (harness-lane parity with opts.allowedTools) and
          // refuses persona vault writes it cannot attribute. The app session's tenant rides
          // too, so the gate can refuse estate-bound vault tools on a tenant-logged-in turn.
          directToolset: directDef ? new Set(directToolset(directDef)) : null,
          directPersona: directName, tenant: session,
          // A declared connector that did not start is in the audit chain for this turn.
          onConnectorsDown: (down) => { for (const f of down) broker.auditConnectorDown({ server: f.name, detail: f.detail, chatSessionKey: fileKey || '__default__' }); },
        });
      } catch (e) {
        // An UNREQUESTED sovereign failure leaves the failed exchange in the gateway's
        // persisted history; reattaching it next turn is how one flake becomes a permanently degraded
        // chat. Rotate the generation NOW so the next turn starts on a clean provider session (our own
        // transcript keeps everything). A Stop is not a flake: clientAborted turns return normally via
        // cancelled:true and never reach here, and the guard below keeps a racing abort from rotating.
        if (fileKey && !clientAborted) {
          try {
            const g = await bumpSovereignGen(fileKey, turnCaller.userId);
            console.error(`[neleus-brain] sovereign-generation: turn failed unrequested on ${fileKey} — rotated provider session to g${g} so the next turn cannot replay the failed exchange`);
          } catch (be) {
            console.error('[neleus-brain] sovereign-generation: rotation after failed turn ALSO failed for', fileKey, be?.code || '', be?.message);
          }
        }
        throw e;
      }
      finalText = r.finalText || finalText;
      // Post-turn citation check, sovereign lane only (the lane most prone to
      // inventing a policy citation to justify a refusal). Non-blocking annotator: a citation that
      // does not resolve gets a visible ⚠ marker — appended to the persisted reply and sent as a
      // live notice — never a rewritten or suppressed turn. A checker failure emits NOTHING (log
      // only): a broken checker must not smear true citations; the CI probe keeps it from going
      // inert. 404 = missing; any other lookup failure = unknown = unflagged.
      if (finalText && !r.cancelled) {
        try {
          // The tenant comes from config only (NELEUS_VAULT_TENANT_CODE in the root .env). Unset,
          // bare citations cannot be resolved, so the check is skipped rather than flag true ones.
          const tenant = (process.env.NELEUS_VAULT_TENANT_CODE || '').trim().toUpperCase();
          if (!tenant) throw new Error('citation check skipped: NELEUS_VAULT_TENANT_CODE is not set');
          const lookup = async (omnitrexId) => {
            try { const n = await grcGetByOmnitrexId(omnitrexId); return n?.id ? 'resolved' : 'missing'; }
            catch (e) { return /→ 404/.test(String(e?.message || '')) ? 'missing' : 'unknown'; }
          };
          const cc = await checkCitations(finalText, lookup, { tenant });
          if (cc.missing.length) {
            const marker = citationMarker(cc.missing);
            flushText(); // seal the reply tail first so the marker orders AFTER it on reopen
            persist({ k: 'text', text: marker });
            finalText += `\n\n${marker}`;
            sse(res, { type: 'notice', text: marker });
            console.error(`[neleus-brain] citation-check: unresolved citation(s) on ${fileKey || '(keyless)'}: ${cc.missing.join(', ')}`);
          }
        } catch (e) {
          console.error('[neleus-brain] citation-check: errored (no marker emitted):', e?.message);
        }
      }
      if (r.sessionId) { curSession = r.sessionId; if (!fileKey) fileKey = r.sessionId; }
      // The bridge's own `done` event already reached the wire, so the shared finally must not add a
      // second terminal signal. Everything else — status, steps, event log, res.end — is deliberately
      // left to that finally, so both lanes close a turn through ONE code path.
      sentTerminal = true;
      releaseTurnLock(); // the bridge's turn is complete — free the session before the finally's awaits
      return;
    }

    // HARNESS LANE. The harness reads the neutral spec and yields neutral events (without one, the assert above refused the turn).
    //   init { sessionId, model }   text { text }   thinking { text }   tool_start { id, name, delegate }
    //   assistant { ctxIn, text, toolUses: [{ id, name, input, delegate: {name, desc}|null, plan: {items}|null, wide }] }
    //   sub_turn { parent, outputTokens, ctxIn, toolUses: [{ id, name, delegate }] }   (a delegated specialist)
    //   tool_result { id, isError, text, sub }   result { text, ctxIn, cost, subtype }
    const run = harness.runTurn(opts);
    // `finished` is the discriminator: this fires on every close, including the normal end of a turn.
    // Only a close that arrives while the turn is still running is an abort.
    res.on('close', () => { if (!finished) { clientAborted = true; try { run.interrupt?.(); } catch {} } });

    for await (const ev of run.events) {
      if (ev.type === 'init') {
        if (!fileKey && requestedKey) console.warn(`[neleus-brain] fileKey was null at init despite requestedKey=${requestedKey} — a legacy caller path minted the key late; the arm re-assert on the session event covers it, but flag it as a regression signal`);
        curSession = ev.sessionId; if (!fileKey) fileKey = ev.sessionId;
        acquireTurnLock(fileKey); // TURN LOCK — a brand-new chat locks the instant its key exists
        sse(res, { type: 'session', id: ev.sessionId, key: fileKey, model: ev.model, lane: gate.driver, ctxLimit: ctxLimitFor(ev.model || gate.model, CTX_LIMIT) }); // lane+model truth every turn; the picker was only a request
        // Persist the turn the instant the key is known (before any tool work), so a
        // hard-kill mid-stream leaves it present-and-interrupted, never silently absent. Locked+atomic.
        if (!turnStarted) { turnStarted = true; try { await appendTurnStart(fileKey, message, curSession, origin, turnId, driverUsed, modelUsed, turnStartedAt, turnCaller.userId); } catch { turnStarted = false; } }
        // Open the turn in the event log at the same instant, then release anything raised before
        // the key existed (a brand-new chat's `direct` event, for one).
        await openEventTurn();
      } else if (ev.type === 'text') {
        finalText += ev.text; segBuf += ev.text; sse(res, { type: 'delta', text: ev.text }); // mirror deltas into the coalescing buffer
      } else if (ev.type === 'thinking') {
        sse(res, { type: 'thinking', text: ev.text });
      } else if (ev.type === 'tool_start') {
        sse(res, { type: 'tool', id: ev.id, name: ev.name, label: toolLabel(ev.name, ev.delegate) });
      } else if (ev.type === 'sub_turn') {
        const sub = ev.parent;
        const rec = board.get(sub);
        if (!rec) continue;
        if (ev.outputTokens) { rec.tokens += ev.outputTokens; sse(res, { type: 'agent_tokens', id: sub, tokens: rec.tokens }); }
        // SUBAGENT METER — this subagent's context OCCUPANCY, into the shared ctxState the broker gate reads.
        // Keyed by INSTANCE (`sub`, the spawning delegation's tool use id) so same-type parallel siblings never
        // share a budget entry.
        const at = String(rec.name || '').toLowerCase();
        if (ev.ctxIn) {
          const pct = Math.min(100, Math.round((ev.ctxIn / SUBAGENT_CTX_BUDGET) * 100));
          ctxState.set('ctx:' + sub, { ctxIn: ev.ctxIn, pct, budget: SUBAGENT_CTX_BUDGET });
          sse(res, { type: 'agent_ctx', id: sub, name: at, ctxIn: ev.ctxIn, pct });
        }
        for (const b of ev.toolUses) {
          ctxState.set('tu:' + b.id, sub); // index: inner tool use id → instance (broker's agent_id join)
          rec.steps++; const alabel = toolLabel(b.name, b.delegate); sse(res, { type: 'agent_step', id: sub, steps: rec.steps, label: alabel });
          persist({ k: 'astep', id: sub, label: alabel }); // one line in the nested thread body (no flush: doesn't seal the main bubble)
        }
      } else if (ev.type === 'assistant') {
        if (ev.ctxIn != null) lastUsage = ev.ctxIn; // main-thread request occupancy → context meter
        // Remember the last complete assistant message's text. finalText accumulates deltas
        // across ALL tool rounds; if the result carries no text, falling back to that
        // concatenation would duplicate every interim preamble into done.text + history.
        if (ev.text) lastAssistantText = ev.text;
        for (const b of ev.toolUses) {
          if (b.delegate) {
            board.set(b.id, { name: b.delegate.name, steps: 0, tokens: 0 });
            const sdesc = clip(b.delegate.desc, 140);
            sse(res, { type: 'agent_spawn', id: b.id, name: b.delegate.name, desc: sdesc });
            flushText(); persist({ k: 'spawn', id: b.id, name: b.delegate.name, desc: sdesc, parent: null }); // flush FIRST so intro text orders ABOVE the thread card on reopen, matching live
          }
          // Surface the agent's plan: its checklist streams to the UI.
          if (b.plan?.items) { sse(res, { type: 'todos', items: b.plan.items }); lastTodos = b.plan.items; } // last snapshot rides the finalize write
          // A diff-bearing call (`wide`) gets more room so the JSON stays parseable for a real edit.
          const toolInput = clip(JSON.stringify(b.input), b.wide ? 4000 : 800);
          sse(res, { type: 'tool_input', id: b.id, name: b.name, input: toolInput });
          // Persist a `tool` step for tools that render a line. A delegation (→ spawn) and a plan (→ todos)
          // are excluded: neither seals the streamed bubble live, so neither may flush.
          if (!b.delegate && !b.plan) { flushText(); persist({ k: 'tool', id: b.id, name: b.name, input: toolInput }); }
        }
      } else if (ev.type === 'tool_result') {
        const rec = board.get(ev.id);
        if (rec) { sse(res, { type: 'agent_done', id: ev.id, isError: ev.isError, steps: rec.steps, tokens: rec.tokens }); flushText(); persist({ k: 'agent_done', id: ev.id, name: rec.name, isError: ev.isError, steps: rec.steps, tokens: rec.tokens }); } // collapses the nested thread (seals the main bubble live)
        if (!ev.sub) { const rtext = clip(ev.text); sse(res, { type: 'tool_result', id: ev.id, isError: ev.isError, result: rtext }); flushText(); persist({ k: 'result', id: ev.id, isError: ev.isError, result: rtext }); } // delegation summary card / media re-hydrate
      } else if (ev.type === 'result') {
        finalText = ev.text ?? (lastAssistantText || finalText); // last message, not the cross-round concat
        // Context meter: occupancy, not throughput = the LAST main-thread request's input footprint.
        // The meter shows THIS model's real window, not the global 1M constant (which would lie for
        // every non-1M model). Unknown models keep the env constant.
        const used = lastUsage ?? ev.ctxIn ?? 0;
        const ctxLimit = ctxLimitFor(gate.model, CTX_LIMIT);
        sse(res, { type: 'context', used, limit: ctxLimit, pct: Math.min(100, Math.round((used / ctxLimit) * 100)) });
        // RELEASE-THEN-DONE — the turn is complete at `result` (no dangling tool use left to fork), but
        // the harness's tail (its process exit) is unbounded, so the finally may be minutes away. Free
        // the session NOW so the client's very next send is accepted.
        releaseTurnLock();
        // Spend telemetry — TEMPORARY, to be removed once the priced fraction of turns
        // has been measured. cost=null and cost=0 are distinct signals: null = the harness reported
        // nothing, 0 = it reported a real zero (subscription-notional pricing would look like either).
        console.error(`[spend-telemetry] ${JSON.stringify({ lane: gate.driver, model: gate.model, cost: ev.cost ?? null, ts: Date.now() })}`);
        sse(res, { type: 'done', subtype: ev.subtype, text: finalText, cost: ev.cost, sessionId: curSession, key: fileKey });
        sentTerminal = true;
      }
    }
  } catch (err) {
    sentTerminal = true; // the error IS the terminal signal — the finally must not double up
    releaseTurnLock(); // release precedes the terminal SSE, same invariant as the done path
    try { sse(res, { type: 'error', message: String(err?.message || err) }); } catch {}
  } finally {
    clearInterval(heartbeat); // the per-turn ping dies with the turn
    // TURN LOCK release — backstop for any path that reached neither the done, bridge nor catch release
    // (idempotent; identity-checked inside, so a lock a NEWER turn holds is never stolen). Deliberately
    // BEFORE the finalize awaits and before the !sentTerminal error+done pair below.
    releaseTurnLock();
    if (!sentTerminal) {
      // The runtime went away without a result: say so LOUDLY, then close the turn properly.
      try {
        sse(res, { type: 'error', message: 'turn ended unexpectedly (no result from the runtime)' });
        sse(res, { type: 'done' });
      } catch {}
    }
    finished = true;
    // Finalize this turn's placeholder (or append a full pair if it never started,
    // e.g. runTurn() threw before init). status drives the reopen marker: text ⇒ complete, tool-only ⇒ done,
    // no terminal reached ⇒ interrupted. (A hard taskkill skips this finally entirely → placeholder stays in-progress.)
    // A turn the OPERATOR stopped is `interrupted`, whatever text it managed to emit
    // first. The three-way test below reads the turn's own outcome, and an interrupted harness query still yields
    // a `result` carrying the partial answer — so without the clientAborted check a Stop pressed partway
    // through an answer would persist as `complete`, and the chat that had just been told "⏹ stopped"
    // would reopen saying "✓ Done": a Stop that lies on the next reopen.
    const status = clientAborted ? 'interrupted' : (finalText ? 'complete' : (sentTerminal ? 'done' : 'interrupted'));
    // Seal the trailing text segment into steps[] before the ONE finalize write. If a
    // segment was already flushed mid-turn (a bubble was sealed → live keeps the streamed text) push the
    // remaining segBuf; otherwise the turn is single-bubble and the live done-branch overwrites that sole
    // bubble with m.result, so the one trailing segment must equal finalText.
    if (steps.some((s) => s.k === 'text')) { if (segBuf.trim()) persist({ k: 'text', text: segBuf }); }
    else if (finalText) persist({ k: 'text', text: finalText });
    try {
      if (turnStarted) await finalizeTurn(fileKey, turnId, finalText, status, curSession, steps, lastTodos, driverUsed, modelUsed, turnStartedAt);
      else await appendTurn(fileKey, message, finalText, curSession, origin, status, steps, lastTodos, driverUsed, modelUsed, turnStartedAt, session?.userId || null);
    } catch {}
    // Close the turn in the event log. `todos` rides here rather than at the TodoWrite call site
    // so the log records the SAME last-snapshot semantics the .json path persists. `done` carries resumeId,
    // which is how session metadata is derived from the log alone, without a sidecar file.
    if (EVENTLOG && fileKey) {
      try {
        // A turn that died before `init` never opened in the log; open it now so the log still records that
        // it happened, rather than dropping it — the same present-and-interrupted guarantee the turn-start placeholder gives .json.
        await openEventTurn();
        await flushPendingEvents();
        if (Array.isArray(lastTodos)) await appendEvent(fileKey, { turnId, k: 'todos', items: lastTodos });
        await appendEvent(fileKey, { turnId, k: 'done', status, resumeId: curSession, text: finalText });
      } catch {}
    }
    try { res.end(); } catch {}
  }
}

const json = (res, code, obj) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(obj));
// Who a control-plane call is made for (packages/shared/brain-loopback.cjs MEMBER_HEADER): the signed-in member's
// user id and whether the API reports them an administrator, as the desktop states them from its own session.
// Neither header is the machine lane: a tool that holds the token file, which no member's chat answers to.
const callerOf = (req) => ({ userId: String(req.headers[MEMBER_HEADER] || '').trim() || null, admin: req.headers[MEMBER_ADMIN_HEADER] === '1' });
// A per-chat control (build mode, standing approvals, the tier) answers only for a chat the caller may act on
// (session-store.mjs chatKeyAllowed). Another member's chat reads as not found; so does a record that cannot be read.
const ownChat = async (req, res, key) => {
  let allowed = false;
  try { allowed = await chatKeyAllowed(key, callerOf(req)); } catch { allowed = false; }
  if (!allowed) json(res, 404, { error: 'not found' });
  return allowed;
};

// Internal routes the installed extensions contribute (extensions.mjs api.route). Loaded here, after .env; a
// broken one is logged and skipped. The brain authenticates every call to one with its GATE_TOKEN before the
// extension sees it (the dispatch at the end of the router), so an extension route has no authority of its own.
const extensionRoutes = await loadExtensionRoutes({ ROOT, env: process.env, varDir: path.join(ROOT, 'var'), log: (s) => console.log(s) });
if (extensionRoutes.length) {
  writeGateTokenFile(); // an extension route's caller reads the token from this file, never from a config
  for (const r of extensionRoutes) console.log(`[neleus-brain] extension route loaded: ${r.prefix}* (${r.owner})`);
}

const server = http.createServer((req, res) => {
  // Every route, the open health probe included, answers only a request addressed to this brain's loopback name:
  // a page that rebinds its own name to 127.0.0.1 still sends that name as Host, and is refused here.
  if (!loopbackHostAllowed(req.headers.host, PORT)) { json(res, 421, { error: 'misdirected request: the brain answers only 127.0.0.1, localhost or [::1] on its own port' }); return; }
  const url = (req.url || '').split('?')[0];
  // `build` here reports the keyless (`__default__`) session only — build mode is per chat, so there is no
  // single app-wide answer to give. Health consumers use it as a liveness probe, not as a capability check.
  // `approvalTimeoutMs` is published so a non-GUI client can state the real approval
  // window on its card instead of hardcoding a number that would silently drift from the broker's.
  // Read-only, and no client may shorten it: expiry stays the broker's decision (broker.mjs APPROVAL_TIMEOUT_MS).
  //
  // `root` is published for the same reason and closes a sharper hazard. A NON-GUI client runs in
  // whatever directory the operator happened to be standing in, and the agent does NOT: every write
  // target is resolved against THIS root (broker.mjs deniedPath — `path.resolve(ROOT, target)`), so a
  // relative `src/thing.mjs` on an approval card means <this root>/src/thing.mjs and never the
  // reader's own cwd. Nothing in the protocol said so, which makes "it edited the wrong file" a
  // conclusion an operator can reach honestly from a correct card. This is the SAME ROOT the broker
  // confines to (it is handed to createBroker), so a client showing it is showing the
  // real boundary rather than a second guess at it.
  //
  // Deliberately on the open probe rather than behind the loopback token, because the client needs it
  // BEFORE it can be useful and this endpoint already carries `build`. What it discloses to another
  // process on this machine is an absolute path — which any process that can reach 127.0.0.1:4180 can
  // already read off our own cwd. Adding a capability here would be a different decision; a location
  // is not one.
  // `driver`/`model` describe the ACTIVE lane (this deployment's floor). `sovereignLane`/`sovereignModel`
  // describe the lane a caller reaches by declaring requireLane — published because a sovereign-only
  // client must be able to name the model it will actually get WITHOUT reading the floor's model and
  // mislabelling itself (a deployment whose floor is a harness lane reports that harness's model id as
  // `model` even for a caller that can only ever run the sovereign lane).
  // `sovereignProvider` is the configured provider behind the sovereign model (null: nothing configured);
  // `drivable` the models the configuration offers; `providers` the rows Settings may configure (no keys);
  // `laneLabels` the display names the lanes declare.
  // A challenged probe is a client checking that this listener IS the brain before it sends a token, a session
  // or a prompt: answer with the proof for each secret this brain holds (packages/shared/brain-loopback.cjs) and a
  // minimal body, cheap enough for the runtime gate to ask before every tool call.
  if (url === '/api/health' && req.headers[BRAIN_CHALLENGE_HEADER] !== undefined) {
    const proof = brainProofHeaders({ loopback: LOOPBACK_TOKEN, gate: GATE_TOKEN }, req.headers[BRAIN_CHALLENGE_HEADER]);
    res.writeHead(200, { 'content-type': 'application/json', ...proof }).end(JSON.stringify({ ok: true, brain: 'neleus' }));
    return;
  }
  if (url === '/api/health') { const d = drivingDriver(); json(res, 200, { ok: true, brain: 'neleus', driver: d, model: laneDefaultModel(d), sovereignLane: SOVEREIGN_LANE, sovereignModel: laneDefaultModel(SOVEREIGN_LANE), sovereignProvider: sovereignProviderInfo(laneDefaultModel(SOVEREIGN_LANE)), drivable: drivingCatalogue(), providers: providerRows(), providerScope: providerScope(), laneLabels: laneLabels(), catalogue: chatModelCatalogue(), approvalTimeoutMs: APPROVAL_TIMEOUT_MS, root: ROOT, build: broker.status(''), runtimeConnectors: runtimeConnectorHealth() }); return; }
  // EVERYTHING except the liveness probe authenticates. /api routes (turn start,
  // permission resolve, auto-approve, tier, session history — the whole control plane) require the
  // per-boot loopback token; /internal/* routes fall through to their own GATE_TOKEN checks (their
  // callers are gateway children that hold that token, not this one). Unknown paths 401 before they
  // 404, so an unauthenticated caller cannot map the route surface. The requirement also makes every
  // browser-origin request die in CORS preflight, which this server never answers.
  if (!url.startsWith('/internal/')) {
    if (!tokenEquals(req.headers[LOOPBACK_HEADER], LOOPBACK_TOKEN)) {
      json(res, 401, { error: 'loopback token required — read var/brain-loopback-token-' + PORT });
      return;
    }
  }
  // The same roster a turn would get (re-checked against the registry when it is old), so the list the app shows follows an agent that was enabled or disabled.
  if (url === '/api/agents' && req.method === 'GET') { rosterForTurn(loadSubagents).then(({ roster }) => json(res, 200, { subagents: roster.names })).catch(() => json(res, 200, { subagents: [] })); return; }
  if (url === '/api/neleus' && req.method === 'POST') { handleNeleus(req, res); return; }
  // The sovereign lane's tool gate. The runtime calls this from its own process for EVERY tool call;
  // we answer with the same broker hook the harness lane uses, so one policy engine decides both lanes.
  // Every failure mode below is a DENY: a wrong token, an unknown session, a malformed body or a
  // thrown hook must never read as permission. The runtime treats a non-200 as a block too, so a
  // refusal survives even if this handler is the thing that is broken.
  if (url === '/internal/runtime-gate' && req.method === 'POST') {
    if (!tokenEquals(req.headers['x-neleus-gate-token'], GATE_TOKEN)) { json(res, 403, { decision: 'deny', reason: 'gate token mismatch' }); return; }
    readJson(req).then(async (b) => {
      // Opt-in trace of EVERY gate decision (allow included), so the sovereign lane's tool traffic is
      // observable end-to-end — the gate otherwise logs only denials, which makes "did the sub-turn run
      // its tools?" unanswerable from the log. Off unless NELEUS_GATE_DEBUG=1.
      const gdbg = (decision, extra = '') => { if (process.env.NELEUS_GATE_DEBUG === '1') console.error(`[gate] key=${b?.ctx?.sessionKey || '?'} tool=${b?.tool} → ${decision}${extra ? ' · ' + extra : ''}`); };
      const owner = gateDecider(String(b?.ctx?.sessionKey || ''));
      if (!owner) {
        console.error(`[neleus-brain] gate: unowned session — tool=${b?.tool} ctx=${JSON.stringify(b?.ctx)} active=${JSON.stringify(activeGateKeys())}`);
        json(res, 200, { decision: 'deny', reason: 'no active Neleus turn owns this runtime session' }); return;
      }
      const decide = owner.decide;
      // Translate into the broker's vocabulary BEFORE asking it. The broker's terminal fallthrough
      // is DEFAULT-DENY, but the translation is still load-bearing: the
      // broker's branches key on the harness lane's names and argument fields (`file_path`, `command`),
      // so an untranslated runtime call would be judged with its security-relevant argument unread
      // (the map's own header tells the full story).
      const t = translateRuntimeTool(b?.tool, b?.input);
      if (t.deny) {
        console.error(`[neleus-brain] gate: unmapped runtime tool "${b?.tool}" — denied`);
        gdbg('DENY', 'unmapped/redirect');
        json(res, 200, { decision: 'deny', reason: t.deny }); return;
      }
      // The per-turn context guard (persona toolset ∩, persona-write
      // attribution, tenant guard over the estate-bound vault connectors). The RULE lives in
      // runtime-tool-map.mjs (pure, tested); this handler only feeds it the server-pinned turn entry
      // and the resolved estate group. estateGroupId() is fetched lazily and only when a session
      // tenant is present — null (unresolvable) fails CLOSED inside the guard.
      // The guard refuses BEFORE the broker hook runs, so its denials would otherwise leave no
      // audit row. They are recorded here (the seam is fire-and-forget and cannot change the outcome):
      // a cross-tenant read attempt, or a delegated specialist reaching outside its registry grant, is a
      // governed denial and belongs in the chain like every other one.
      const ctxGuard = turnContextGuard(t.tool, owner, owner.tenant?.groupId ? await estateGroupId() : null);
      if (ctxGuard.deny) {
        gdbg('DENY', 'turn-context guard');
        console.error(`[neleus-brain] gate: turn-context refusal — tool=${t.tool} persona=${owner.directPersona || '-'} tenant=${owner.tenant?.groupId || '-'} subagent=${!!owner.subagent}`);
        try {
          broker.auditGateRefusal({
            tool: t.tool,
            note: owner.subagent ? 'turn-context guard — advisory subagent sub-turn (reason: undeclarable-tenant)' : 'turn-context guard (reason: persona-toolset or tenant-mismatch)',
            chatSessionKey: String(b?.ctx?.sessionKey || ''),
          });
        } catch {}
        json(res, 200, { decision: 'deny', reason: ctxGuard.deny });
        return;
      }
      // The turn's abort signal crosses into the hook: an approval card pending when the operator stops
      // the turn settles AUTO-DENIED (awaitOperator listens on ctx.signal) instead of staying clickable
      // for the full approval window against a turn the operator believes dead.
      // Identity crosses from the SERVER-pinned entry, never from the runtime callback:
      // agent_type/agent_id unlock the broker's ctx-checkpoint gate and dual-principal audit attribution
      // for sovereign sub-turns, and a runtime cannot claim an identity its own turn was not pinned with.
      const ident = owner.identity ? { agent_type: owner.identity.agentType, agent_id: owner.identity.agentId } : {};
      const out = await decide({ tool_name: t.tool, tool_input: t.input, tool_use_id: String(b?.ctx?.runId || ''), ...ident }, undefined, { signal: owner.signal });
      const d = out?.hookSpecificOutput || {};
      if (d.permissionDecision === 'deny') { gdbg('DENY', `broker=${t.tool}`); json(res, 200, { decision: 'deny', reason: d.permissionDecisionReason || 'denied by the Neleus broker' }); return; }
      // ALLOW-WITH-REWRITE has no representation on this transport yet, and the one broker rule that uses
      // it is the data_class floor injection — the rule that stops an agent under-declaring
      // how sensitive its text is. Allowing the UNREWRITTEN input would silently undo it, so we refuse
      // instead. Narrow by construction: it can only fire on an mcp__llm__run below the floor.
      if (d.updatedInput) {
        gdbg('DENY', 'rewrite-required');
        json(res, 200, { decision: 'deny', reason: 'the broker allowed this call only with rewritten arguments, which the runtime lane cannot yet apply — declare an accurate data_class and retry' });
        return;
      }
      // An ALLOWED delegate call is the one moment the parent turn and the delegate arguments
      // meet; announce them so the connector's /internal/delegate POST (which knows only agent+task)
      // can claim its parent's event channel. AFTER the decision on purpose: visibility is advisory
      // UI and must never precede or influence the broker's answer. owner.emit is absent on sub-turn
      // entries, so a (denied-anyway) nested delegate could never announce a channel.
      if (t.tool === 'mcp__neleus__delegate') {
        // The announce also carries the PARENT's server-pinned entry, so the sub-turn can
        // inherit its tenant and tool surface (subTurnContext). This is the only carrier available: the
        // connector's /internal/delegate POST is model-reachable, and a model-supplied tenant would be
        // worse than no tenant wall at all.
        announceDelegation({ agent: t.input?.agent, task: t.input?.task, runId: String(b?.ctx?.runId || ''), emit: owner.emit, parent: owner });
      }
      gdbg('ALLOW', `broker=${t.tool}`);
      json(res, 200, { decision: 'allow' });
    }).catch((e) => json(res, 200, { decision: 'deny', reason: `gate error: ${String(e?.message || e)}` }));
    return;
  }
  // The runtime's before_prompt_build hook asks here for per-turn SYSTEM context.
  // ADVISORY lane: the response feeds the runtime's prompt builder (appendSystemContext); enforcement
  // stays the runtime-gate wall above. An unowned/identity-less turn gets an empty append — never an
  // error — because a missing injection must degrade to "no extra context", not a failed turn.
  if (url === '/internal/runtime-gate-prompt' && req.method === 'POST') {
    if (!tokenEquals(req.headers['x-neleus-gate-token'], GATE_TOKEN)) { json(res, 403, { append: '' }); return; }
    readJson(req).then((b) => {
      const owner = gateDecider(String(b?.ctx?.sessionKey || ''));
      let append = '';
      try { append = owner?.promptInject ? (owner.promptInject() || '') : ''; } catch {}
      json(res, 200, { append });
    }).catch(() => json(res, 200, { append: '' }));
    return;
  }
  // Brain-owned delegation — the delegate connector calls this to run an ADVISORY subagent
  // sub-turn with no vendor SDK on the path. Token-authed with the same GATE_TOKEN as the runtime gate (the connector receives it
  // via its forwarded env). Returns the specialist's structured payload as the `delegate` tool result.
  if (url === '/internal/delegate' && req.method === 'POST') {
    if (!tokenEquals(req.headers['x-neleus-gate-token'], GATE_TOKEN)) { json(res, 403, { ok: false, error: 'gate token mismatch' }); return; }
    readJson(req).then(async (b) => {
      const asked = String(b?.agent || '').trim();
      const task = String(b?.task || '').trim();
      if (!asked || !task) { json(res, 200, { ok: false, error: 'delegate needs both `agent` and `task`' }); return; }
      const { agents, nicks } = await loadSubagents();
      // Resolve case-insensitively, mirroring the @-direct resolver: agent names are keyed by the synced
      // frontmatter `name` (lowercase — e.g. `hector`), but Neleus naturally addresses a specialist by its
      // display name ("Hector"). Exact key → case-insensitive name → nickname, names first so a nick never
      // shadows a real agent. Without this, every capitalised delegate target 404s the roster.
      const askedLc = asked.toLowerCase();
      const name = agents[asked] ? asked
        : (Object.keys(agents).find((n) => n.toLowerCase() === askedLc) || nicks[askedLc] || '');
      if (!name || !agents[name]) { json(res, 200, { ok: false, error: `unknown specialist "${asked}" — not in the enabled roster` }); return; }
      // Claim the parent turn's event channel announced at gate time. Matched on the RAW asked
      // name + task (the same bytes the parent's tool call carried — the connector trims, the registry
      // trims, canonicalisation happens only after). null = unknown or ambiguous → the sub-turn runs
      // all the same, invisible; correlation failure must never block or misattribute a delegation.
      const viz = claimDelegation({ agent: asked, task });
      try {
        const result = await runSubagentTurn({ name, def: agents[name], task, viz });
        json(res, 200, { ok: true, agent: name, result });
      } catch (e) {
        console.error('[neleus-brain] delegate failed:', e?.message || e);
        json(res, 200, { ok: false, error: String(e?.message || e) });
      }
    }).catch(() => json(res, 400, { ok: false, error: 'bad request' }));
    return;
  }
  if (url === '/api/neleus/permission' && req.method === 'POST') {
    // Only the member whose turn asked can settle its approval (broker.resolve); anyone else's decision is a 404.
    readJson(req).then((b) => json(res, broker.resolve(String(b.id), b.decision === 'approve' ? 'approve' : 'deny', callerOf(req).userId) ? 200 : 404, { ok: true })).catch(() => json(res, 400, { error: 'bad request' }));
    return;
  }
  // The member signed out, or another one signed in (the desktop calls this before it does anything for the next
  // one): every pending approval and question settles unanswered, build mode closes everywhere, standing approvals
  // and tiers go back to the default (broker.memberTeardown). The desktop ends the running turns itself.
  if (url === '/api/member/teardown' && req.method === 'POST') {
    for (const [id, q] of [...askPending]) { askPending.delete(id); q.answer('(no answer: the member signed out)'); }
    json(res, 200, { ok: true, ...broker.memberTeardown(callerOf(req).userId) });
    return;
  }
  if (url === '/api/neleus/answer' && req.method === 'POST') { // the principal's answer to an ask_question card
    readJson(req).then((b) => {
      const id = String(b.id || '');
      const r = askPending.get(id);
      if (!r || r.userId !== callerOf(req).userId) return json(res, 404, { error: 'no pending question' }); // only the member whose turn asked answers
      askPending.delete(id);
      r.answer(typeof b.answer === 'string' && b.answer.trim() ? b.answer : '(no choice made)');
      json(res, 200, { ok: true });
    }).catch(() => json(res, 400, { error: 'bad request' }));
    return;
  }
  // The whole tail for an administrator and for the machine lane (no member header); any other member reads only
  // the rows that name them.
  if (url === '/api/audit' && req.method === 'GET') { const c = callerOf(req); json(res, 200, broker.auditTail(30, c.admin ? null : c.userId)); return; }
  // The authoritative answer to "is this chat busy?". Main's per-turn journal is heap-only:
  // it dies with a main restart, and failStream drops it the moment the SSE socket breaks — while the
  // brain keeps running the turn and keeps holding its lock. In that state a renderer would show
  // "(interrupted)" and re-enable Send, and the resend would then bounce off `turn_in_flight`. The brain is the
  // only process that knows, so it says so. READ-ONLY BY CONSTRUCTION: no resume, no resend, no cancel —
  // recovering "busy" is a display fact, and re-running a turn whose tool calls already took effect is
  // never done from here.
  if (url === '/api/turns' && req.method === 'GET') {
    const turns = [];
    const caller = callerOf(req);
    for (const [key, t] of activeTurns) {
      if ((t?.userId || null) !== caller.userId) continue; // a member sees their own running turns, nobody else's
      // A holder whose socket is already gone is NOT busy — reporting it would strand the pane on a
      // spinner that nothing can ever clear. Same liveness test the turn-lock STEAL path uses.
      if (t?.res?.writableEnded || t?.res?.destroyed) continue;
      turns.push({ key, turnId: t.turnId, ageMs: Date.now() - t.at });
    }
    json(res, 200, { turns });
    return;
  }
  // Chat history. Keys are sanitized by sessFile(), so no path traversal via the URL.
  // Every route below answers for the caller's own chats only (session-store.mjs sessionAllowed): another member's
  // chat is not listed, not found by search, and reads, renames, resets and deletes as not found.
  if (url === '/api/sessions' && req.method === 'GET') { listSessions(callerOf(req)).then((l) => json(res, 200, { sessions: l })).catch(() => json(res, 200, { sessions: [] })); return; }
  // Operator-facing session search. MUST precede the generic
  // /api/sessions/<key> matcher below, or 'search' is read as a session key (and 404s as one).
  // Renderer-only recall surface; the broker's sessions-denylist for agents is unaffected.
  if (url === '/api/sessions/search' && req.method === 'GET') {
    const q = new URL(req.url, 'http://x').searchParams.get('q') || '';
    searchSessions(q, { caller: callerOf(req) }).then((h) => json(res, 200, { query: q, hits: h })).catch((e) => { console.error('[brain] session search failed', e?.message); json(res, 500, { error: 'search failed' }); });
    return;
  }
  if (url.startsWith('/api/sessions/')) {
    const rest = url.slice('/api/sessions/'.length);
    if (rest.endsWith('/rename') && req.method === 'POST') {
      const key = decodeURIComponent(rest.slice(0, -'/rename'.length));
      readJson(req).then(async (b) => json(res, (await sessionFor(key, callerOf(req))) && (await renameSession(key, b.title)) ? 200 : 404, { ok: true })).catch(() => json(res, 400, { error: 'bad request' }));
      return;
    }
    // The EAGER, lane-aware context reset (/clear acting NOW, durably, on the lane it
    // names). Body { lane: <the harness lane>|'neleus' }; an omitted lane resolves to the chat's LOCKED lane by the
    // same rule the turn path enforces (sessionLane, legacy evidence included), falling back to the
    // deployment floor — i.e. exactly the lane the chat's next turn would run on. Refused 409 while a
    // LIVE turn holds this chat's lock (same liveness test as /api/turns — a dead holder's corpse must
    // not block reset forever; the steal stays the turn path's job). An unreadable record is 503,
    // never a guessed lane. The reset itself is one locked atomic write (session-store resetLane):
    // handle deleted, durable lastResetAt marker, sovereign gen bump — the next turn on that lane
    // starts fresh and announces the reset on its SSE stream (see the resolveResume block above).
    if (rest.endsWith('/reset') && req.method === 'POST') {
      const key = decodeURIComponent(rest.slice(0, -'/reset'.length));
      readJson(req).then(async (b) => {
        // Validation refuses 400 (the catch below is for READ/WRITE failures only);
        // an unknown chat refuses 404 with NO record minted (nothing exists to reset, and a
        // minted '(untitled)' row in sessions.list outlives the typo that caused it).
        const laneReq = String(b?.lane ?? '').trim().toLowerCase();
        if (!key) { json(res, 400, { error: 'session key required' }); return; }
        if (laneReq && !RECOGNISED_DRIVERS.has(laneReq)) { json(res, 400, { error: `unknown lane "${laneReq}" — expected one of: ${[...RECOGNISED_DRIVERS].join(', ')}` }); return; }
        const held = activeTurns.get(key);
        if (held && !(held.res?.writableEnded || held.res?.destroyed)) {
          json(res, 409, { error: 'turn_in_flight', message: 'A turn is running in this chat — the context was NOT reset. Wait for it to finish, then reset again.' });
          return;
        }
        const rec = await sessionFor(key, callerOf(req)); // throws (non-ENOENT) → the 503 below, never a guessed lane
        if (!rec) { json(res, 404, { error: 'not found' }); return; }
        const lane = laneReq || sessionLane(rec) || drivingDriver();
        const r = await resetLane(key, lane);
        if (!r) { json(res, 404, { error: 'not found' }); return; } // deleted between read and lock
        // On the sovereign lane the detached generations are erased. The reset itself already stands
        // (durable, locked); an incomplete erasure is reported, logged, and retried by the next reset or the delete.
        const er = lane === 'neleus' ? await eraseDetachedGenerations({ chatKey: key, currentGen: r.gen }) : null;
        if (er && !er.ok) console.error('[brain] erasure of the detached sovereign history incomplete for', key, er.errors.join('; '));
        const notice = lane === 'neleus'
          ? (er.ok
            ? 'Fresh governed session for this chat: provider-side context reset and its earlier copy erased; the transcript is untouched.'
            : 'Fresh governed session for this chat: provider-side context reset, but its earlier copy could not be fully erased yet; it is retried on the next reset and when the chat is deleted.')
          : 'Context reset for this chat — the next turn starts a fresh provider session; the transcript is untouched.';
        json(res, 200, { ok: true, key, lane, gen: r.gen, at: r.at, notice, ...(er ? { erased: { ok: er.ok, files: er.files, indexEntries: er.indexEntries, replayRows: er.replayRows } } : {}) });
      }).catch((e) => { console.error('[brain] session reset failed for', rest, e?.code || '', e?.message); json(res, 503, { error: 'reset failed' }); });
      return;
    }
    const key = decodeURIComponent(rest);
    // readSessionAny prefers a .jsonl event log and falls back to the legacy .json, so reopen
    // works for both formats regardless of whether the migrator has run yet.
    // A THROWN read is not a missing session. If both answered 404 'not found', the renderer's
    // restore — which treats 'not found' as proof the chat is gone and drops the slot key for good — would let
    // one transient read error permanently lose a conversation whose file is sitting right there. Report the
    // failure as a failure (503) and let the caller keep its key and retry.
    if (req.method === 'GET') {
      readSessionAny(key)
        .then((s) => (s && sessionAllowed(s, callerOf(req)) ? json(res, 200, s) : json(res, 404, { error: 'not found' })))
        .catch((e) => { console.error('[brain] session read failed for', key, e?.code || '', e?.message); json(res, 503, { error: 'read failed' }); });
      return;
    }
    if (req.method === 'DELETE') {
      // Deleting a chat erases the sovereign runtime's copy of it (every generation, files and
      // replay rows) BEFORE our record goes. If erasure is incomplete the record is KEPT and the caller gets a
      // 500, so the chat stays visible and deletable again; a deleted record over surviving text is the defect.
      if (activeTurns.has(key)) { json(res, 409, { ok: false, error: 'a turn is in flight for this chat; stop it, then delete' }); return; }
      (async () => {
        let rec = null, unreadable = false;
        try { rec = await readSession(key); } catch { unreadable = true; /* unreadable record: erase generation 0 at least, then delete */ }
        // Another member's chat reads as not found. A record that cannot be read shows no owner, so only an
        // administrator (or the machine lane) clears it.
        const caller = callerOf(req);
        if ((rec && !sessionAllowed(rec, caller)) || (unreadable && caller.userId !== null && !caller.admin)) { json(res, 404, { ok: false }); return; }
        const er = await eraseSovereignChat({ chatKey: key, maxGen: sovereignGenOf(rec) });
        if (!er.ok) {
          console.error('[brain] sovereign transcript erasure incomplete for', key, er.errors.join('; '));
          json(res, 500, { ok: false, error: 'transcript erasure incomplete; the chat was kept so the delete can be retried' });
          return;
        }
        const ok = await deleteSession(key);
        json(res, ok ? 200 : 404, { ok, erased: { files: er.files, indexEntries: er.indexEntries, replayRows: er.replayRows } });
      })().catch((e) => { console.error('[brain] session delete failed for', key, e?.message); json(res, 500, { ok: false }); });
      return;
    }
  }
  // Build mode: the TOTP step-up that arms agent writes. Entering needs a valid code; each
  // armed write still gets a per-edit Approve/Deny round-trip (the broker's PreToolUse hook).
  if (url === '/api/build-mode/enroll' && req.method === 'POST') { broker.enroll().then((r) => json(res, r.error ? 500 : 200, r)).catch(() => json(res, 500, { error: 'enroll failed' })); return; }
  // Per-chat: `sessionKey` scopes the arm/disarm to ONE chat, exactly like /api/auto-approve and
  // /api/neleus/tier below. There is no global variant to fall back to — an omitted key is COERCED to ''
  // (the broker's `__default__` session, i.e. the pane that has no key yet), the same coercion the sibling
  // routes do. Leaving it uncoerced would let a caller arm one session and read another's state.
  if (url === '/api/build-mode') {
    if (req.method === 'GET') { const key = new URL(req.url, 'http://x').searchParams.get('sessionKey') || ''; ownChat(req, res, key).then((own) => { if (own) json(res, 200, broker.status(key)); }); return; }
    if (req.method === 'POST') {
      readJson(req).then(async (b) => {
        const key = b.sessionKey || '';
        if (!(await ownChat(req, res, key))) return;
        const by = callerOf(req).userId; // the window is armed for this member, and the row names them
        if (!b.on) return json(res, 200, broker.exitBuildSession(key, by));
        const r = broker.enterBuildSession(key, String(b.code || ''), undefined, undefined, by);
        json(res, r.error ? 401 : 200, r);
      }).catch(() => json(res, 400, { error: 'bad request' }));
      return;
    }
  }
  // Standing "approve all like this" — GET current armed kinds; POST { kind, on } to arm/disarm one.
  if (url === '/api/auto-approve') {
    if (req.method === 'GET') { const key = new URL(req.url, 'http://x').searchParams.get('sessionKey') || ''; ownChat(req, res, key).then((own) => { if (own) json(res, 200, broker.standingStatus(key)); }); return; }
    if (req.method === 'POST') {
      readJson(req).then(async (b) => { if (!(await ownChat(req, res, b.sessionKey || ''))) return; const r = broker.setStanding(b.kind, !!b.on, b.sessionKey || '', callerOf(req).userId); json(res, r.error ? 400 : 200, r); }).catch(() => json(res, 400, { error: 'bad request' }));
      return;
    }
  }
  // Per-chat autonomy tier — GET ?sessionKey=… resolves a chat's tier; POST { sessionKey, tier } sets the
  // per-chat override, or POST { userDefault:true, tier } sets the operator's default (Settings GUI).
  if (url === '/api/neleus/tier') {
    if (req.method === 'GET') { const key = new URL(req.url, 'http://x').searchParams.get('sessionKey') || ''; ownChat(req, res, key).then((own) => { if (own) json(res, 200, broker.tierStatus(key)); }); return; }
    if (req.method === 'POST') {
      readJson(req).then(async (b) => {
        const by = callerOf(req).userId;
        if (b.userDefault) { const r = broker.setUserDefaultTier(b.tier, by); return json(res, r.error ? 400 : 200, r); }
        if (!(await ownChat(req, res, b.sessionKey || ''))) return;
        const r = broker.setTier(b.sessionKey || '', b.tier, by); json(res, r.error ? 400 : 200, r);
      }).catch(() => json(res, 400, { error: 'bad request' }));
      return;
    }
  }
  // Extension routes (see loadExtensionRoutes above): after every core route, so a core route always wins.
  // Gate token FIRST, then the extension. POST only.
  const extRoute = req.method === 'POST' ? extensionRoutes.find((r) => url.startsWith(r.prefix)) : null;
  if (extRoute) {
    if (!tokenEquals(req.headers['x-neleus-gate-token'], GATE_TOKEN)) { json(res, 403, { ok: false, code: 'gate_token', error: 'gate token mismatch' }); return; }
    readJson(req).then(async (b) => { const r = await extRoute.handle(url.slice(extRoute.prefix.length), b); json(res, r.status, r.body); })
      .catch((e) => json(res, 500, { ok: false, code: 'internal', error: String(e?.message || e) }));
    return;
  }
  json(res, 404, { error: 'not found' });
});
// Without this, EADDRINUSE (a zombie brain still holding the port) surfaces as a swallowed
// uncaughtException (logged-and-survived above), leaving a zombie process that never listens. Fail loud
// and exit: the supervisor (apps/desktop/main/main.cjs) respawns cleanly once the port is actually free.
server.on('error', (e) => { console.error(`[neleus-brain] server error — cannot listen on ${PORT}:`, e?.message || e); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => {
  // Write the token file only now, as the proven port owner (see LOOPBACK_TOKEN note).
  try { writeLoopbackToken(ROOT, PORT, LOOPBACK_TOKEN); } catch (e) { console.error('[neleus-brain] could not write loopback token file:', e?.message || e); }
  console.log(`[neleus-brain] LIVE (${MODEL ? `model ${MODEL}` : 'no harness model; the sovereign lane uses its own'}) — http://127.0.0.1:${PORT}/`);
  // /api/health names a runtime connector that does not start from the first second, not from the first turn.
  probeDeclaredConnectors(PORT);
  // The roster of specialists is written from the API's agent registry here, by the brain itself: nothing else in
  // an install does it. In the background; a failure is logged and the brain keeps running.
  syncRosterAtStart().catch((e) => console.error('[neleus-brain] roster sync FAILED:', e?.message || e));
});

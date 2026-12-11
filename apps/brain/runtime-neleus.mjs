/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The sovereign driving lane, the default (NELEUS_BRAIN_DRIVER unset or neleus).
//
// Instead of an installed harness's query(), this drives the vendored Neleus Runtime
// (vendor/openclaw-runtime, an OpenClaw fork) as child processes: a long-lived local gateway daemon
// plus a per-turn ACP bridge. The bridge emits NDJSON which we translate into the SAME sse(res, …)
// events the harness lane emits, so the renderer is reused untouched.
//
// Three properties this module is responsible for, none of which the runtime gives us for free:
//
//  1. LABEL ≡ DESTINATION. The runtime would otherwise take its model from its own config, so the
//     brain's sovereignty gate could approve one model while another actually ran —
//     approved-X-but-ran-Y. We hand the gated model to the bridge, which
//     pins it onto the session and aborts the turn if the runtime does not confirm it.
//  2. ONE POLICY ENGINE. The runtime ships its own hardcoded deny-wall. Two independent policy
//     engines that must be kept in agreement forever is how a control ends up enforced on one lane
//     and absent on the other. We register an external plugin (runtime-gate/) that
//     calls back into THIS process, so every runtime tool call is decided by the SAME broker hook
//     the harness lane uses — including its interactive approval cards and its audit chain.
//  3. NELEUS OWNS THE RUNTIME CONFIG. We never read or mutate a developer's ~/.openclaw/openclaw.json:
//     a shipped install has no such file, so depending on one would make a developer's lane and the
//     product lane different things. The config below is generated, deterministic, and disposable.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import { hardenSecretFile } from '../../packages/shared/harden-secret-file.cjs';
import { modelListenerGuard, portHeldByProcessTree, listenerPidsOnPort } from '../../packages/shared/model-listener-owner.mjs';
import { APPROVAL_TIMEOUT_MS } from './broker.mjs';
import { TOOL_BINARY_SHA256 } from './sovereign-tool-pins.mjs';
import { runtimeDrivingModels, runtimeDrivingProviders, runtimeModelRef } from './driving-config.mjs';
import { analyticsActingAgent } from './analytics-agent.mjs';
import { probeRuntimeServers, refreshRuntimeServers, runtimeConnectorFailures, connectorDownNotice, connectorDownPrompt } from './runtime-connector-health.mjs';

const ROOT = repoRoot();
const RUNTIME_DIR = path.join(ROOT, 'vendor', 'openclaw-runtime');
const GATE_PLUGIN_DIR = path.join(ROOT, 'runtime-gate');
const STATE_DIR = path.join(ROOT, '.neleus-runtime');
const CONFIG_PATH = path.join(STATE_DIR, 'openclaw.json');
// The default must NOT collide with another local service: ensureGateway() treats "something is
// listening on this port" as a gateway candidate, so a taken port would point the ACP bridge at the
// wrong server and fail every turn. 4192 is clear of the sidecar API (3001) and the brain (4180).
// Override with NELEUS_RUNTIME_GW_PORT if another local service holds it.
const GW_PORT = Number(process.env.NELEUS_RUNTIME_GW_PORT || 4192);
// Where the gate token lives at rest. It is never written INTO the generated config
// as a plaintext value (at whatever mode the umask gives, in a directory anything on the box can
// read): the same invariant runtimeMcpServers states below for the GRC key, which
// is read from a file by path rather than forwarded. Because
// /internal/* is exempt from the loopback token, that one string IS the whole credential for
// POST /internal/delegate.
const GATE_TOKEN_FILE = path.join(ROOT, 'secrets', 'runtime-gate-token');
const GW_URL = `ws://127.0.0.1:${GW_PORT}/gateway`;

// One secret per brain process, handed to the gateway via env and required on every gate call. The
// gate endpoint decides policy, so an unauthenticated local caller could probe it; more importantly a
// token mismatch must FAIL CLOSED rather than quietly widen the wall.
export const GATE_TOKEN = crypto.randomBytes(24).toString('hex');

// The gateway's OWN client auth, distinct from GATE_TOKEN on purpose: GATE_TOKEN
// authorises the gateway's callbacks INTO the brain; this token authorises ws clients into the
// GATEWAY. Under `--auth none` any local process could open ws://127.0.0.1:4192/gateway and
// drive sovereign sessions — full prompts in, model turns out — with the runtime gate only
// standing between it and TOOLS. Per-boot random, crossed to the gateway via spawn env
// (OPENCLAW_GATEWAY_TOKEN — the fork's own credential seam, constant-time-compared by its
// safeEqualSecret); the ACP client reads the same env automatically, and the bridge's raw
// sessions.patch connect presents it explicitly.
export const GW_AUTH_TOKEN = crypto.randomBytes(24).toString('hex');

// Active turns, keyed by the gateway session key the bridge pins. The gateway daemon outlives any one
// turn, so a gate callback has to find the RIGHT turn's broker hook — and find nothing, hence deny, for
// a turn that has already ended.
const ACTIVE = new Map();
// The runtime namespaces the key we pin as `agent:<agentId>:<key>` before it reaches a hook, so an
// exact-match lookup finds nothing and every tool call denies as unowned. Match the pinned key first,
// then the namespaced form — never a looser rule than that: falling back to "the only active turn"
// would silently attach one chat's tool call to another chat's permissions.
//
// The runtime also LOWER-CASES the session key before it reaches us (`neleus-phaseA-1` arrives as
// `agent:neleus:neleus-phasea-1`), so an ownership lookup that respects the caller's casing denies any
// turn whose key has an uppercase letter — a fail-CLOSED break, latent until a mixed-case key appears.
// It always appears on the delegation lane: a sub-turn key is `sub-<AgentName>-…` and every agent name
// is capitalised (Hector, Ava…). We normalise BOTH sides to lower — which is exactly the runtime's own
// canonicalisation, so it can never merge two keys the runtime itself treats as distinct.
const normKey = (s) => String(s || '').toLowerCase();
// Pure matching, extracted so it is unit-testable without spawning a gateway: given the inbound (runtime-
// canonicalised) key and the set of pinned keys, return the owning key or null. Exact match first, then
// strip exactly ONE `agent:<id>:` namespace prefix (the runtime's namespacing) and exact-match the
// remainder. Both are already lower-cased, so a mixed-case pin like `neleus-sub-Hector-…` still resolves —
// the regression this guards (on the delegation lane every sub-turn key carries a capitalised agent
// name). The remainder must match WHOLE: a pinned key may itself contain `:` (a surface
// may mint `<surface>:<userId>`, pinned as `neleus-<surface>:<userId>`), so taking the tail after the LAST `:`
// would resolve those turns to a bare userId that matches nothing — every such tool call on this lane
// denied as unowned. Hence prefix-strip; never any looser rule (no suffix or
// substring matching, no "only active turn" fallback).
export function resolveOwnerKey(inboundKey, activeKeys) {
  const k = normKey(inboundKey);
  if (activeKeys.has(k)) return k;
  const stripped = k.replace(/^agent:[^:]*:/, '');
  return stripped !== k && activeKeys.has(stripped) ? stripped : null;
}
// Returns the owning turn's { decide, signal } entry (or null → deny as unowned). `signal` is the turn's
// abort signal: the gate endpoint passes it into the broker hook so a pending approval card settles
// AUTO-DENIED the moment the operator stops the turn — a post-stop Approve must never execute.
export function gateDecider(sessionKey) {
  const owner = resolveOwnerKey(sessionKey, ACTIVE);
  return owner ? ACTIVE.get(owner) : null;
}
/** Diagnostic only — what the gate WOULD accept, for when a callback arrives unowned. */
export function activeGateKeys() { return [...ACTIVE.keys()]; }

let gatewayProc = null;
let gatewayReady = null;
// The config file is written ONCE per gateway lifetime, with the model the gateway BOOTED on. Rewriting it
// while the gateway is live hot-reloads the daemon, whose reload plan disposes EVERY session's MCP bundle
// (disposeAllSessionMcpRuntimes) — which kills any in-flight sub-turn tool call with "bundle-mcp runtime
// disposed". A per-turn model must NOT go through the config; it is pinned per-session via sessions.patch
// (the bridge's --model), which is bundle-safe. So the config's default model is frozen at the boot model,
// and both are reset when the gateway exits so a fresh daemon regenerates a fresh config.
let bootModel = null;
let configWritten = false;
// the exact bytes this process wrote, so a later edit on disk is detectable (see
// assertConfigUntampered). Cleared with configWritten when the gateway exits.
let configuredBytes = null;

// Secret-file hardening lives in packages/shared/harden-secret-file.cjs. The LOOPBACK token is
// written by packages/shared/brain-loopback.cjs, which is CJS and cannot import an .mjs — so the choice
// is one shared implementation or a second hand-written copy of the icacls call. The rationale
// lives with that code, next to the callers that depend on it.

/**
 * Write this boot's gate token to a file only its owner can read, and return the PATH. The path is
 * what crosses into the generated config; the value never does.
 */
export function writeGateTokenFile() {
  fs.mkdirSync(path.dirname(GATE_TOKEN_FILE), { recursive: true });
  fs.writeFileSync(GATE_TOKEN_FILE, GATE_TOKEN, { mode: 0o600 });
  hardenSecretFile(GATE_TOKEN_FILE);
  return GATE_TOKEN_FILE;
}

function portListening(port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port }, () => { sock.destroy(); resolve(true); });
    sock.on('error', () => resolve(false));
    sock.setTimeout(timeoutMs, () => { sock.destroy(); resolve(false); });
  });
}

// The MCP servers the sovereign lane may reach, emitted into the generated config under `mcp.servers`
// (read by the runtime at agent-bundle time — src/agents/bundle-mcp-config.ts). This is the SUPPORTED way
// to give the runtime turn tools: the ACP bridge cannot pass per-session mcpServers (the translator throws),
// but a config-declared server IS bundled into the harness. Every tool it exposes still routes through our
// gate (before_tool_call → /internal/runtime-gate → broker), because it is the SAME native runtime whose
// plugin hook fires for the builtins — nothing here is ungated.
//
// analytics-read (READ) — Ava's READ-ONLY vault window (broker fail-closes any op outside its
// read catalogue). neleus-grc (WRITE) — the five governed vault writes, each broker-APPROVAL-gated
// (GRC_WRITE_TOOLS) with a two-lock guard on grc_set_status. Both are gated on the key file so the sovereign
// lane still boots clean when unprovisioned, exactly like the harness lane (brain/server.mjs connectorServers).
// CRITICAL env note: the runtime does NOT inherit the gateway's process.env into an stdio MCP child (only the
// MCP SDK's OS allowlist — PATH etc. — per src/agents/mcp-stdio-transport.ts), so any NELEUS_* var a connector
// needs must be named explicitly here. Each connector reads its own key file by path (not env): analytics-read
// the read-only secrets/analytics-read-key, neleus-grc the writer key secrets/grc-api-key. Both default the sidecar
// to :3001, so the only vars worth forwarding are the ones that OVERRIDE those defaults.
// `model` is the GATED sovereign model for this gateway boot; it is forwarded as the grc write's AI
// provenance (X-AI-Model) so the vault records WHICH model authored a mutation — never a vendor default.
/**
 * The core servers runtimeMcpServers leaves out because no key is provisioned for them: { name: detail }. They are
 * reported as down (runtime-connector-health.mjs), never silently absent.
 */
function missingCoreServers() {
  const missing = {};
  const none = (file, envName) => !fs.existsSync(path.join(ROOT, 'secrets', file)) && !process.env[envName];
  if (none('analytics-read-key', 'NELEUS_ANALYTICS_API_KEY')) missing['analytics-read'] = 'not provisioned: its key (secrets/analytics-read-key) is missing; run npm run setup';
  if (none('grc-api-key', 'NELEUS_GRC_API_KEY')) missing['neleus-grc'] = 'not provisioned: its key (secrets/grc-api-key) is missing; run npm run setup';
  return missing;
}

function runtimeMcpServers(model, gatePort) {
  const servers = {};
  const keyFile = path.join(ROOT, 'secrets', 'grc-api-key');
  const haveKeyFile = fs.existsSync(keyFile);
  const haveAnalyticsKeyFile = fs.existsSync(path.join(ROOT, 'secrets', 'analytics-read-key'));
  // Never write the API key into the generated config when a connector can read it from the file by absolute
  // path (its own preference order is env→file). Forwarding the key is only load-bearing in env-only
  // provisioning (no key file), because the stdio MCP child does NOT inherit the gateway's process.env. This
  // keeps a plaintext secret out of .neleus-runtime/ in the normal deployment — a directory
  // anything on the box can read.
  const forwardSet = (env, keys) => {
    for (const k of keys) if (process.env[k] != null && process.env[k] !== '') env[k] = process.env[k];
  };

  if (haveAnalyticsKeyFile || process.env.NELEUS_ANALYTICS_API_KEY) {
    const env = {};
    forwardSet(env, haveAnalyticsKeyFile
      ? ['NELEUS_SIDECAR_PORT', 'NELEUS_ANALYTICS_ACTING_AGENT']
      : ['NELEUS_SIDECAR_PORT', 'NELEUS_ANALYTICS_API_KEY', 'NELEUS_ANALYTICS_ACTING_AGENT']);
    // The BRAIN's own read window acts as Neleus (Neleus holds full
    // authority, so the two-lock collapses to the human's role — reads and writes cross as the
    // SAME principal; grc-write already acts as Neleus). The connector's standalone default stays
    // Ava; env still overrides for a scoped deployment. MIN(human, agent) means this can only
    // ever narrow, never escalate.
    env.NELEUS_ANALYTICS_ACTING_AGENT = analyticsActingAgent();
    servers['analytics-read'] = {
      transport: 'stdio',
      command: process.execPath,
      args: [path.join(ROOT, 'catalogue', 'connectors', 'analytics-read', 'dist', 'index.js')],
      env,
    };
  }

  if (haveKeyFile || process.env.NELEUS_GRC_API_KEY) {
    // AI provenance model for every sovereign-lane vault write. The gateway is booted with one default model
    // and reuses across turns; the bridge pins the authoritative per-turn model, so recording the boot model
    // here is a truthful sovereign-lane label (the write is broker-approved regardless). Fall through to a
    // generic sovereign marker only if somehow booted without one.
    const env = { NELEUS_GRC_AI_MODEL: model || 'neleus-sovereign' };
    // Deliberately NOT forwarding NELEUS_HUMAN_TOKEN (a human Bearer credential): the generated config is
    // JSON-written to .neleus-runtime/ on disk — a directory anything on the box can read — and a
    // plaintext human token there is arguably more sensitive than the machine key (which we keep OFF disk by
    // reading it from the key file). The injection-exposed sovereign lane acts AS Neleus with agent-only
    // authority; the sidecar falls back to the key owner as the human lock (solo owner), so MIN(human,agent)
    // still holds without elevating the human lock from a persisted secret.
    forwardSet(env, haveKeyFile
      ? ['NELEUS_SIDECAR_PORT', 'NELEUS_GRC_ACTING_AGENT', 'NELEUS_GRC_AI_SESSION']
      : ['NELEUS_SIDECAR_PORT', 'NELEUS_GRC_API_KEY', 'NELEUS_GRC_ACTING_AGENT', 'NELEUS_GRC_AI_SESSION']);
    servers['neleus-grc'] = {
      transport: 'stdio',
      command: process.execPath,
      args: [path.join(ROOT, 'catalogue', 'connectors', 'grc-write', 'dist', 'index.js')],
      env,
    };
  }

  // Delegation — Neleus's sovereign turn hands a scoped task to a specialist. The connector
  // POSTs the brain's /internal/delegate (token-authed), which runs the specialist as an ADVISORY sub-turn.
  // Declared unconditionally on the sovereign lane (it needs only the brain, not a key file); a SUBAGENT
  // sub-turn can see the tool but the broker denies `delegate` for subagents (no peer-to-peer). The brain
  // URL + the gate token are forwarded explicitly because the stdio MCP child does not inherit process.env.
  if (gatePort) {
    servers['neleus-delegate'] = {
      transport: 'stdio',
      command: process.execPath,
      args: [path.join(ROOT, 'catalogue', 'connectors', 'delegate', 'dist', 'index.js')],
      // A `delegate` call is NOT a quick RPC like the read/grc connectors — it blocks on a whole specialist
      // sub-turn (its own bridge spawn + a multi-step model turn), which routinely outlasts the runtime's
      // 60s default MCP request timeout (mcp-transport-config.ts DEFAULT_REQUEST_TIMEOUT_MS). Left at the
      // default, the runtime aborts the tool with `-32001 Request timed out` mid-sub-turn — the parent then
      // sees a failed delegation and falls back to doing the work itself, so delegation never completes.
      // Set the per-server ceiling just ABOVE the connector's own 300s AbortSignal so, on a genuine hang,
      // the connector's friendlier "timed out after 300s" surfaces as a tool result instead of a raw -32001.
      requestTimeoutMs: 330000,
      // the PATH crosses, never the token. This generated file is JSON on disk in
      // .neleus-runtime/, and the gate token is the entire credential for POST /internal/delegate
      // (which /internal/*'s loopback-token exemption leaves otherwise unauthenticated). The
      // connector reads the file itself, exactly as the GRC connector reads secrets/grc-api-key —
      // the same argument this function makes above about not writing the API key
      // here.
      env: {
        NELEUS_DELEGATE_URL: `http://127.0.0.1:${gatePort}/internal/delegate`,
        NELEUS_DELEGATE_TOKEN_FILE: writeGateTokenFile(),
      },
    };
  }
  return servers;
}

// A complete runtime config, written fresh each boot. `plugins.load.paths` is the load-bearing line:
// it registers our gate under the id `neleus-deny-policy`, which the runtime's own boot code then
// declines to install over (see runtime-gate/index.mjs for why that id is not a coincidence).
//
// Split from the writer so the controls IN the config can be asserted without writing
// the file: rewriting .neleus-runtime/openclaw.json while a gateway holds it hot-reloads the daemon
// and disposes every session's MCP bundle, so a test that had to write in order to look would either
// be unrunnable on a live box or would break the lane to check on it.
// The only plugin the sovereign gateway may load: our tool wall. No provider plugin is loaded: the models the
// lane drives reach the runtime as generic OpenAI-compatible provider entries (runtimeDrive below), so which
// vendor serves a turn is the installation's configuration, never a plugin this list would have to name.
export const RUNTIME_PLUGIN_ALLOW = Object.freeze(['neleus-deny-policy']);
// The runtime's provider entries and credential variables for this boot: the boot model plus the sub-turn
// tier models, each gated (driving-config.mjs). One function, so the config and the env cannot disagree.
export function runtimeDrive(model) {
  return runtimeDrivingProviders([model, ...runtimeDrivingModels()].filter(Boolean));
}
// A model server on this machine gets the system prompt, the conversation and every tool result, and drives the
// agent. Before a turn sends anything, every loopback base URL this gateway may drive must be held only by
// processes of the current OS user (packages/shared/model-listener-owner.mjs); otherwise the turn is refused with
// the reason. The verdict per listener pid is kept for the brain's life and re-checked when the pid changes.
const modelListeners = modelListenerGuard();
export async function modelListenerRefusal(model, check = modelListeners) {
  return check(Object.values(runtimeDrive(model).providers).map((p) => p.baseUrl));
}
export function buildRuntimeConfig(model, gatePort) {
  const drive = runtimeDrive(model);
  return {
    // reload.debounceMs is read from THIS (boot) config for the first change after boot, so an
    // edit cannot shorten it; 10s keeps the gateway inert on an edit far longer than watchConfigForTamper
    // takes to kill it. We never rewrite this file while a gateway is live, so the delay costs nothing.
    // controlUi off: the brain speaks the gateway's WebSocket protocol and never serves the runtime's
    // browser UI, so no UI route and none of its calls to third-party hosts exist on this lane.
    // enabled:false drops the UI's HTTP routes and nothing else; schema-verified (gateway.controlUi).
    gateway: { mode: 'local', bind: 'loopback', reload: { debounceMs: 10000 }, controlUi: { enabled: false } },
    agents: {
      defaults: {
        workspace: ROOT,
        skipBootstrap: true,
        model: { primary: runtimeModelRef(model) },
        // Force every turn to produce a direct reply — never a silent NO_REPLY. The runtime classifies
        // our ACP session key (`neleus-<key>`, no `:group:`/`:direct:` marker, surface not "webchat") as
        // `internal`, whose DEFAULT silent-reply policy is "allow" (shared/silent-reply-policy.ts). That
        // injects OpenClaw's channel NO_REPLY auto-reply contract into the prompt, which a weaker driving
        // model leaks as `#if/#else NO_REPLY #endif` on turn 1 and resolves to an EMPTY reply on
        // follow-up turns — the "only the first turn answers" bug. A Neleus chat turn is a direct request,
        // never a channel the agent may stay silent on, so disallow silent reply for group+internal too
        // (direct is already hard-wired disallow).
        silentReply: { group: 'disallow', internal: 'disallow' },
        // No periodic turn: a model turn starts only when a person or the hub asks for one. An interval of
        // zero switches the runtime's heartbeat off (schema-verified: agents.defaults.heartbeat.every).
        heartbeat: { every: '0m' },
      },
      list: [{ id: 'neleus', default: true, workspace: ROOT }],
    },
    // Plugins are ALLOW-listed, not deny-listed (per-name egress controls are the recurrence class).
    // The plugin list is an explicit allow-list that names exactly our gate plugin and is never empty;
    // every other bundled plugin stays off on this lane. Tested: driving-config.test.mjs asserts the
    // list is exactly ['neleus-deny-policy'].
    plugins: { enabled: true, allow: RUNTIME_PLUGIN_ALLOW, load: { paths: [GATE_PLUGIN_DIR.replace(/\\/g, '/')] } },
    // EGRESS REDUCTION. The fork checks npm for a new version at gateway
    // boot AND every 24h — a direct fetch to registry.npmjs.org, not `npm view`, so an EU mirror in .npmrc
    // does NOT redirect it. On a sovereign lane that is an unprompted call to a US host at boot, which is
    // unacceptable regardless of payload. Schema-verified key (config/zod-schema.ts),
    // so writing it cannot fail the fork's .strict() config validation.
    update: { checkOnStart: false },
    // The runtime's job scheduler is off for the same reason as the heartbeat: nothing here starts a turn
    // unattended. Schema-verified key (cron.enabled).
    cron: { enabled: false },
    // The model-pricing catalogue fetch is switched off: the runtime makes no pricing call to any
    // third-party host. Schema-verified key (models.pricing.enabled).
    //
    // `providers`: the models this boot may drive, each under its own runtime id (runtimeModelRef) as a
    // generic OpenAI-compatible endpoint at the gate-approved base URL. The key is an env REFERENCE to the
    // row's own variable, never the value, and only those variables cross into the runtime (runtimeEnv).
    models: { pricing: { enabled: false }, providers: drive.providers },
    // The runtime's own exec floor is set explicitly and closed: exec is denied at the vendored layer,
    // with ask 'always', so the runtime gate is never the only wall against prompt-injection to exec.
    // `mode` is deliberately unset: setting it alongside security/ask is
    // a schema conflict. Exec is denied on this lane; the run_command mapping in the runtime gate exists so
    // that any exec call that reaches it is still judged and audited by the broker.
    // `tools.fs.workspaceOnly` is set explicitly to true: the runtime's own read/write/edit/apply_patch
    // tools are confined to the workspace. Both keys are schema-verified, so writing them cannot fail
    // config validation.
    //
    // This is the VENDORED floor, not the wall. Our broker still decides every tool call through the
    // runtime gate; the other half (a leading `~` walking around broker.deniedPath)
    // is handled in broker.mjs. Both halves are required: either alone regresses the moment someone
    // edits the other.
    tools: { exec: { security: 'deny', ask: 'always' }, fs: { workspaceOnly: true } },
    // The fork's stock skills (browser-automation, clawhub, github, …) would otherwise be advertised into
    // every sovereign session: undeclared capability surface, unreviewed third-party prose in the
    // model context, and burned turns on tools the gate only denies. Zero the MODEL-FACING
    // skills prompt via the limits (maxSkillsInPrompt and maxSkillsPromptChars both 0). The control is
    // the limits, never an allow-list spelling: an allow-list is only ever written non-empty.
    skills: { limits: { maxSkillsInPrompt: 0, maxSkillsPromptChars: 0 } },
    // Sovereign-lane tool surface. Every tool here is still gated by the broker via the runtime
    // gate — the config declares WHICH servers exist, never that they are ungoverned. Empty {} when the
    // connector is unprovisioned, which the runtime treats as "no configured MCP servers" (harmless).
    mcp: { servers: runtimeMcpServers(model, gatePort) },
  };
}

function writeRuntimeConfig(model, gatePort) {
  // Freeze the config's default model at the FIRST caller (the gateway boot), and never rewrite the file while
  // the daemon is live — see the bootModel/configWritten note above. The per-turn model still reaches the turn
  // via the bridge's --model + sessions.patch pin; only the on-disk default is held stable so the gateway does
  // not hot-reload (and disposeAll) underneath a running sub-turn.
  if (!bootModel) bootModel = model;
  if (configWritten) return CONFIG_PATH;
  fs.mkdirSync(STATE_DIR, { recursive: true });
  // bootModel, not `model`: the FROZEN boot default is what goes on disk, per the note above.
  const bytes = JSON.stringify(buildRuntimeConfig(bootModel, gatePort), null, 2);
  fs.writeFileSync(CONFIG_PATH, bytes, { mode: 0o600 });
  // The config is not secret-BEARING, but it is policy-bearing: the tool wall it declares must be the one
  // we wrote. So the file is hardened like a secret, and assertConfigUntampered refuses any turn once its
  // bytes differ from what was generated.
  hardenSecretFile(CONFIG_PATH);
  configuredBytes = bytes;
  configWritten = true;
  return CONFIG_PATH;
}

/**
 * The config on disk must still be the config we generated.
 *
 * The gateway HOT-RELOADS this file, so an edit lands on a running daemon without anything restarting;
 * the tool wall it declares is therefore not a boot-time property that stays true. Compared before
 * every bridge spawn, which is the last moment before a turn's tool calls start flowing, and REFUSED
 * on mismatch rather than repaired — a file that changed under us is a fact about the box, not a
 * formatting problem, and silently rewriting it would erase the only evidence.
 */
/**
 * the rg/fd the runtime will EXECUTE must be the pinned binaries, not
 * merely files with the right names. .neleus-runtime/agent/bin is writable by anything on the box, and the
 * broker auto-allows grep/find as reads, so a swapped rg.exe is arbitrary code as a runtime child on the next
 * grep. Checked at gateway boot and again before every bridge spawn (the binary can change after boot, as the
 * config can). Missing, unreadable, unpinned platform or wrong hash: REFUSED, never repaired here.
 */
export function assertToolsPinned({ binDir = path.join(STATE_DIR, 'agent', 'bin'), platKey = `${process.platform}-${os.arch()}`, pins = TOOL_BINARY_SHA256 } = {}) {
  const exe = platKey.startsWith('win32') ? '.exe' : '';
  for (const bin of ['rg', 'fd']) {
    const p = path.join(binDir, bin + exe);
    if (!fs.existsSync(p)) {
      throw new Error(`runtime tool ${bin} missing at ${p}: run \`node tools/provision-sovereign-tools.mjs\` (pinned + checksum-verified) before starting the governed lane`);
    }
    const want = pins[platKey]?.[bin];
    if (!want || want === 'MINT_ME') throw new Error(`runtime tool ${bin} has no binary pin for ${platKey} in apps/brain/sovereign-tool-pins.mjs: refusing to execute an unverified binary`);
    let got;
    try { got = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
    catch (e) { throw new Error(`runtime tool ${bin} unreadable at ${p} (${e.code || e.message}): refusing`); }
    if (got !== want) throw new Error(`runtime tool ${bin} at ${p} is NOT the pinned binary (sha256 ${got.slice(0, 12)}… != ${want.slice(0, 12)}…): refusing to execute it. Inspect the file, then re-run node tools/provision-sovereign-tools.mjs`);
  }
}

/**
 * assertConfigUntampered only refuses the NEXT turn, but
 * the gateway acts on an edit by itself: a plugins.load edit restarts it onto new plugin code, a cron or
 * heartbeat edit can start an agent run that spawns stdio MCP servers, all with no turn and no brain check.
 * So the brain watches the directory (editors save by rename, which a file watch misses) and, on ANY change
 * to the bytes it wrote, tree-kills the gateway at once and latches: no respawn and no turn until the file
 * is the one we wrote again (or the brain is restarted by an operator). The edited file is kept as evidence.
 * Pure of module state so a test can drive it against a stand-in gateway. Returns a stop function.
 */
export function watchConfigForTamper({ configPath, expected, pid, onTamper }) {
  let fired = false;
  const check = () => {
    if (fired) return;
    let onDisk = null;
    try { onDisk = fs.readFileSync(configPath, 'utf8'); } catch {}
    if (onDisk === expected) return;
    fired = true;
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else { try { process.kill(-pid, 'SIGKILL'); } catch { process.kill(pid, 'SIGKILL'); } }
    } catch {}
    let evidence = null;
    if (onDisk !== null) {
      evidence = `${configPath}.tampered-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      try { fs.writeFileSync(evidence, onDisk, { mode: 0o600 }); } catch { evidence = null; }
    }
    try { onTamper?.({ deleted: onDisk === null, evidence }); } catch {}
  };
  const base = path.basename(configPath);
  const w = fs.watch(path.dirname(configPath), (_ev, name) => { if (!name || name === base) check(); });
  w.on('error', check); // a watcher that dies blind fails closed: re-check, and kill on any doubt
  return () => { try { w.close(); } catch {} };
}
let tamperLatch = null; // the bytes we wrote, held after a tamper kill until the file is those bytes again

function assertNoTamperLatch() {
  if (tamperLatch === null) return;
  let onDisk = null;
  try { onDisk = fs.readFileSync(CONFIG_PATH, 'utf8'); } catch {}
  if (onDisk === tamperLatch) { tamperLatch = null; return; }
  throw new Error('runtime config was CHANGED while the gateway was live, so the brain killed the gateway '
    + `and refuses to respawn it. Inspect ${CONFIG_PATH} and the .tampered-* copy beside it, `
    + 'then restore the file or restart the brain.');
}

function assertConfigUntampered() {
  assertNoTamperLatch();
  if (!configuredBytes) return; // nothing generated this process — nothing to vouch for
  let onDisk;
  try { onDisk = fs.readFileSync(CONFIG_PATH, 'utf8'); }
  catch (e) { throw new Error(`runtime config unreadable at ${CONFIG_PATH} (${e.code || e.message}): refusing the turn rather than running against an unknown policy file`); }
  if (onDisk !== configuredBytes) {
    throw new Error('runtime config CHANGED on disk since this gateway booted: refusing the turn. '
      + 'The runtime applies edits to this file live, and the tool wall it declares must be the one the brain wrote'
      + `. Stop the brain, inspect ${CONFIG_PATH}, and restart.`);
  }
}

// The runtime process boundary is a CREDENTIAL boundary. A `...process.env` spread
// would hand the vendored fork's daemon (and every ACP bridge) the brain's entire secret set: every
// provider key, the build-TOTP secret, the human token. The sovereignty gate governs the model LABEL
// per turn, but the credential set is the actual egress capability — so only what the runtime NEEDS
// crosses, by explicit allowlist. Deliberate omissions: HTTP(S)_PROXY/NO_PROXY (an inherited proxy
// var would silently re-route provider egress — absence is the fail-closed posture), every provider key
// but those of the rows this boot drives (runtimeDrive: gated, never by inheritance), all NELEUS_*
// beyond the runtime-gate pair set explicitly below (the MCP children already receive their own
// explicit env in runtimeMcpServers — nothing here reaches them).
const RUNTIME_ENV_ALLOWLIST = [
  // OS plumbing node cannot run without (Windows networking needs SYSTEMROOT; spawning needs COMSPEC/PATH).
  'PATH', 'PATHEXT', 'COMSPEC', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'OS',
  'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'HOME',
  'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
  // The administrator's trusted model-server accounts (account names, not a secret): the llm connector the runtime
  // starts applies the same owner check as the brain, so it must see the same list.
  'NELEUS_MODEL_SERVER_USERS',
];
// Exported for the gate test suite: the filter must be provably unable to leak a non-listed secret, and the
// static allowlist must never drift into carrying one (both are asserted as REFUSALS there). The only
// credentials that cross are `credentialEnv`: the key variables of the rows this boot drives, as
// runtimeDrive() derives them from the gated models. The base URL is not among them: it is written into the
// config at the value the gate approved, so an env override cannot move it inside the runtime.
export function runtimeEnvBase(env = process.env, credentialEnv = []) {
  const out = {};
  for (const k of [...RUNTIME_ENV_ALLOWLIST, ...credentialEnv]) if (env[k] !== undefined) out[k] = env[k];
  return out;
}
/**
 * erasure of a chat's sovereign transcripts (GDPR Art. 17). The runtime keeps its OWN copy of
 * every conversation, which the brain's session store never touched, in two places:
 *   1. agents/<agent>/sessions/: an index (sessions.json, "agent:<agent>:<gateway key>[:sub]" → sessionId) and,
 *      per sessionId, <id>.jsonl (the transcript), <id>.trajectory*.json[l], and <id>.jsonl.deleted.<ts>
 *      (the runtime's own "delete" renames the transcript instead of removing it);
 *   2. state/openclaw.sqlite: acp_replay_events (every user/agent message chunk), acp_replay_sessions, acp_sessions.
 * A chat owns the gateway keys of every generation it ran under. Everything those keys
 * reach is removed: files unlinked, index entries dropped (re-checked, because a live gateway's own save can race
 * ours), replay rows deleted with secure_delete and the WAL truncated where the gateway lets us. Returns counts and
 * errors; ok only when nothing failed, so the caller can keep the chat and let the user retry.
 */
export function gatewayKeysForChat(chatKey, maxGen = 0) {
  const out = [];
  for (let g = 0; g <= maxGen; g++) out.push(normKey(`neleus-${chatKey}${g > 0 ? `--g${g}` : ''}`));
  return out;
}
// The runtime writes BOTH shapes: "agent:<agent>:<gateway key>[:sub]" and the bare "<gateway key>[:sub]"
// (measured on a live store: both occur in volume). Either one is the chat's.
const ownedBy = (gwKeys) => (indexKey) => {
  const rest = String(indexKey).replace(/^agent:[^:]+:/, '');
  return gwKeys.some((k) => rest === k || rest.startsWith(`${k}:`));
};
export async function eraseSovereignSessions({ gwKeys, stateDir = path.join(STATE_DIR, 'state') }) {
  const owns = ownedBy(gwKeys);
  const r = { ok: false, files: 0, indexEntries: 0, replayRows: 0, errors: [] };
  const agentsDir = path.join(stateDir, 'agents');
  let agents = [];
  try { agents = fs.readdirSync(agentsDir); } catch (e) { if (e.code !== 'ENOENT') r.errors.push(`agents dir: ${e.code || e.message}`); }
  for (const agent of agents) {
    const dir = path.join(agentsDir, agent, 'sessions');
    const indexPath = path.join(dir, 'sessions.json');
    if (!fs.existsSync(indexPath)) continue;
    for (let attempt = 0; attempt < 3; attempt++) {
      let index;
      try { index = JSON.parse(fs.readFileSync(indexPath, 'utf8')); }
      catch (e) { r.errors.push(`${agent} index unreadable: ${e.code || e.message}`); break; }
      const mine = Object.keys(index).filter(owns);
      if (!mine.length) break;
      const ids = new Set();
      for (const k of mine) {
        if (index[k]?.sessionId) ids.add(String(index[k].sessionId));
        if (index[k]?.sessionFile) ids.add(path.basename(String(index[k].sessionFile)).replace(/\.jsonl$/, ''));
      }
      for (const f of fs.readdirSync(dir)) {
        if (![...ids].some((id) => id && f.startsWith(`${id}.`))) continue;
        try { fs.unlinkSync(path.join(dir, f)); r.files++; } catch (e) { r.errors.push(`${agent}/${f}: ${e.code || e.message}`); }
      }
      for (const k of mine) delete index[k];
      const tmp = `${indexPath}.${process.pid}.erase.tmp`;
      try { fs.writeFileSync(tmp, JSON.stringify(index, null, 2)); fs.renameSync(tmp, indexPath); r.indexEntries += mine.length; }
      catch (e) { try { fs.unlinkSync(tmp); } catch {} r.errors.push(`${agent} index write: ${e.code || e.message}`); break; }
    }
  }
  const dbPath = path.join(stateDir, 'state', 'openclaw.sqlite');
  if (fs.existsSync(dbPath)) {
    let db;
    try {
      const { DatabaseSync } = await import('node:sqlite'); // the runtime's own store engine, same node binary
      db = new DatabaseSync(dbPath);
      db.exec('PRAGMA busy_timeout = 10000; PRAGMA secure_delete = ON;');
      const tables = ['acp_replay_events', 'acp_replay_sessions', 'acp_sessions']
        .filter((t) => db.prepare("select 1 from sqlite_master where type='table' and name=?").get(t));
      db.exec('BEGIN IMMEDIATE');
      for (const t of tables) {
        const keys = db.prepare(`select distinct session_key k from ${t}`).all().map((x) => x.k).filter(owns);
        const del = db.prepare(`delete from ${t} where session_key = ?`);
        for (const k of keys) r.replayRows += Number(del.run(k).changes);
      }
      db.exec('COMMIT');
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* a live reader blocks truncation; secure_delete already zeroed the pages */ }
    } catch (e) {
      try { db?.exec('ROLLBACK'); } catch {}
      r.errors.push(`replay store: ${e.code || e.message}`);
    } finally { try { db?.close(); } catch {} }
  }
  r.ok = r.errors.length === 0;
  return r;
}
export function eraseSovereignChat({ chatKey, maxGen = 0, stateDir }) {
  return eraseSovereignSessions({ gwKeys: gatewayKeysForChat(chatKey, maxGen), stateDir });
}
// The gateway key a turn runs under, exported so a one-shot sub-turn can erase its own session afterwards.
export const gatewayKeyFor = (sessionKey, sessionGen = 0) => gatewayKeysForChat(sessionKey, sessionGen)[sessionGen];
// /clear means forget. After a user-requested reset bumps the chat to
// `currentGen`, every OLDER generation is erased, not only the one just detached, so a partial failure
// (or an older flake rotation) is picked up by the next reset, and by chat delete at the latest.
export function eraseDetachedGenerations({ chatKey, currentGen, stateDir }) {
  if (!chatKey || !(currentGen > 0)) return Promise.resolve({ ok: true, files: 0, indexEntries: 0, replayRows: 0, errors: [] });
  return eraseSovereignChat({ chatKey, maxGen: currentGen - 1, stateDir });
}

// this platform's binary pins as the runtime reads them (tools-manager.ts). An unpinned
// platform yields '{}', which the runtime treats as "refuse every tool" (assertToolsPinned refuses boot first).
export function toolPinsEnv({ platKey = `${process.platform}-${os.arch()}`, pins = TOOL_BINARY_SHA256 } = {}) {
  const p = pins[platKey] || {};
  return JSON.stringify({ rg: p.rg, fd: p.fd });
}
function runtimeEnv(model, gatePort) {
  const configPath = writeRuntimeConfig(model, gatePort);
  return {
    // bootModel: the credentials of the rows the config on disk names, which is the boot model's set.
    ...runtimeEnvBase(process.env, runtimeDrive(bootModel || model).credentialEnv),
    OPENCLAW_CONFIG_PATH: configPath,
    OPENCLAW_STATE_DIR: path.join(STATE_DIR, 'state'),
    NELEUS_RUNTIME_GATE_URL: `http://127.0.0.1:${gatePort}/internal/runtime-gate`,
    NELEUS_RUNTIME_GATE_TOKEN: GATE_TOKEN,
    // Gateway client auth (see GW_AUTH_TOKEN above). One env var serves both sides:
    // the gateway daemon resolves it as its required shared secret (auth-resolve.ts reads
    // OPENCLAW_GATEWAY_TOKEN), and the bridge's `openclaw acp` child auto-presents it as a client
    // (gateway/credentials.ts env resolution) — no config-file secret, nothing on disk.
    OPENCLAW_GATEWAY_TOKEN: GW_AUTH_TOKEN,
    // Size BOTH gate transports (the runtime-gate plugin's fetch/hook AND the ACP bridge's gateAllows)
    // above the broker's operator-approval window, so a gated WRITE that waits on a human click resolves
    // by the broker's own decision instead of a 4s fetch abort denying it first. Derived from the ONE
    // approval-window constant (broker.mjs) + a 10s margin so the broker's AUTO-DENIED-at-window always
    // reaches the gate before the gate itself aborts. Auto-decisions (reads, denylist) are unaffected —
    // they return in <100ms regardless of this ceiling.
    NELEUS_RUNTIME_GATE_TIMEOUT_MS: String(APPROVAL_TIMEOUT_MS + 10000),
    // The runtime's fail-closed boot assert. Invariant: the gateway accepts no tool turn unless our
    // tool wall is installed. Always '1'; there is no off value.
    NELEUS_FAIL_CLOSED: '1',
    // Install telemetry is switched off: the runtime sends no install or workspace data anywhere. This
    // switch is an env var only (no config key), so it is set here rather than in the config file.
    CLAWHUB_DISABLE_TELEMETRY: '1',
    // Offline mode: the runtime never fetches a helper binary; its grep/find tools run only the pinned
    // rg/fd. Two halves, order enforced mechanically: tools/provision-sovereign-tools.mjs installs PINNED,
    // CHECKSUM-VERIFIED binaries into STATE_DIR/agent/bin (getToolPath() checks that dir before PATH
    // and before any network), and ensureGateway() refuses to boot when they are absent — because
    // offline-without-binaries hard-breaks grep (grep.ts rejects rather than falling back).
    OPENCLAW_OFFLINE: '1',
    // the runtime re-hashes rg/fd against these pins right before each use and has no PATH
    // fallback while they are set, so a binary deleted or swapped after assertToolsPinned cannot run.
    OPENCLAW_TOOL_SHA256: toolPinsEnv(),
    OPENCLAW_AGENT_DIR: path.join(STATE_DIR, 'agent'),
    // This is not a diagnostic, it is the readiness instrument. The boot trace
    // (src/cli/startup-trace.ts) writes a stderr mark per phase from 3ms in; awaitGatewayReady's
    // inactivity watchdog feeds on those marks, so the phases the runtime is otherwise silent through
    // still read as PROGRESS instead of as a wedge. It also replaces the runtime's own self-reported
    // boot figure, which is measured from a clock that starts after its silent window and therefore
    // under-reports wall-clock by 10-40x. ~20 lines per boot.
    OPENCLAW_GATEWAY_STARTUP_TRACE: '1',
  };
}

// Lazily ensure a gateway is up. Reuses one already listening (a prior turn's), otherwise spawns and
// waits for readiness. The model is fixed per gateway boot only as a DEFAULT — the authoritative
// per-turn value is pinned by the bridge, so a stale daemon cannot silently serve the wrong model.
// Gateway identity is VERIFIED, never inferred from port liveness. GATE_TOKEN is
// per-brain-process random, so a pre-existing gateway can never serve this brain: its plugin holds a
// stale token and every tool call 403s while chat still streams (the exact crash-orphan failure). Ergo
// adoption is ALWAYS wrong; the only question is sweep-and-respawn vs refuse. We record the owner at
// spawn ({gatewayPid, brainPid}) and sweep ONLY what we can positively identify: the recorded gateway
// pid must BE the live port owner and its recorded brain must be dead. Anything else — no record, a
// live owning brain, a pid mismatch (recycled pid, foreign squatter) — REFUSES loudly. A refuse is
// fail-closed: no sovereign turn runs against a gateway whose token we cannot vouch for.
const GW_OWNER_PATH = path.join(STATE_DIR, 'gateway-owner.json');
function pidAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
// The one process listening on `port`, or null. Windows asks PowerShell; every other platform uses the shared
// lookup (packages/shared/model-listener-owner.mjs listenerPidsOnPort). Null whenever the owner is not one known
// process (a failed lookup, a listener this user cannot see, more than one process), and null refuses below.
export async function pidOwningPort(port, { platform = process.platform, lookup = listenerPidsOnPort } = {}) {
  try {
    if (platform !== 'win32') {
      const l = await lookup(port, { platform });
      return l?.ok && l.unknown === 0 && l.pids.length === 1 ? l.pids[0] : null;
    }
    const out = spawnSync('powershell', ['-NoProfile', '-Command',
      `(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess`],
      { encoding: 'utf8', windowsHide: true });
    const pid = Number(String(out.stdout || '').trim());
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch { return null; }
}
// Pure and unit-testable: what to do about a port already held at boot. Only 'sweep' may kill anything,
// and only the pid it names. PID recycling makes a dead brain's pid occasionally read as alive again —
// that misreads as "another live brain" and refuses; rare, loud, and fail-closed (never a wrong kill).
export function gatewayAdoptionDecision({ state, portOwnerPid, brainAlive }) {
  if (!state || !Number.isFinite(state.gatewayPid) || !Number.isFinite(state.brainPid)) {
    return { action: 'refuse', reason: 'no owner record for the listener — cannot vouch for its gate token' };
  }
  if (brainAlive(state.brainPid)) {
    return { action: 'refuse', reason: `another live brain (pid ${state.brainPid}) owns the gateway` };
  }
  if (!Number.isFinite(portOwnerPid) || portOwnerPid !== state.gatewayPid) {
    return { action: 'refuse', reason: `listener pid ${portOwnerPid ?? 'unknown'} is not the recorded gateway pid ${state.gatewayPid} — not ours to kill` };
  }
  return { action: 'sweep', gatewayPid: state.gatewayPid };
}

// ─── gateway readiness ──────────────────────────────────────────────────────────────
//
// WHY NOT A CONSTANT. With a single fixed 90s wait, a cold boot on a loaded box (measured at
// 340-480s; the state-dir scan alone was 82.5s) makes every sovereign turn reject at 90s, kill the
// spawn it abandoned, and start the same cold boot from scratch on the next turn — a lane that
// cannot self-heal because the retry costs more than the budget. Raising the constant is not the
// fix: any constant is either an outage on a slow box or no guard at all on a wedged one. The only
// thing worth asserting is PROGRESS — a boot still emitting is still working; a boot that has gone
// quiet is wedged, and that is true at 10s and at 400s alike.
//
// Two independent guards, therefore:
//   • an INACTIVITY watchdog — no progress signal for this long means wedged, fail now;
//   • an absolute CEILING — a boot that progresses forever is still a failure, just a slower one.
// Both are overridable for a constrained deployment; neither is the thing being tuned in normal use.
//
// MEASURED on a heavily loaded box (94% CPU, 18 node processes,
// 3.0GB free of 15.7GB), through this exact code path:
//   warm boot  →  READY at 96.8s.  A 90s constant fails that by seven percent.
//   cold boot  →  still inside `gateway-run-bootstrap` at 182s.
// The honest per-phase numbers, visible only with the boot trace turned on (see runtimeEnv):
//   cli.main.dotenv 19.5s · gateway-run-select-environment 27.2s · gateway-run-imports 1.9s —
//   57.6s before the runtime reaches bootstrap at all.
//
// ⚠ RESIDUAL, stated rather than papered over: `gateway-run-bootstrap` is ONE trace-measured phase,
// and a phase mark only emits when the phase ENDS. So for the duration of bootstrap the watchdog has
// no feed and is, in that window, a constant wearing a watchdog's clothes. 300s is sized from the
// cold-boot measurement above with headroom, not from taste. The structural fix is finer marks
// inside the vendored bootstrap path (vendor/openclaw-runtime/src/cli/run-main.ts) — until that
// lands, this budget is the weakest joint in the readiness rule and is the first thing to suspect if
// a cold boot is ever killed again.
const GW_BOOT_SILENCE_MS = Number(process.env.NELEUS_RUNTIME_GW_SILENCE_MS || 300000);
const GW_BOOT_CEILING_MS = Number(process.env.NELEUS_RUNTIME_GW_CEILING_MS || 900000);
const GW_BOOT_POLL_MS = 750;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Pure and unit-testable, in the same spirit as gatewayAdoptionDecision: given the two clocks, say
// whether to keep waiting or give up, and why. Silence is checked FIRST because when both budgets
// are blown it is the strictly more actionable diagnosis — "wedged" names a different fix than
// "slow", and the operator reads this string.
export function gatewayBootVerdict({ elapsedMs, sinceProgressMs, silenceMs, ceilingMs, lastSignal }) {
  const s = (ms) => `${(ms / 1000).toFixed(1)}s`;
  if (sinceProgressMs >= silenceMs) {
    return { action: 'fail', reason: `gateway boot made no progress for ${s(sinceProgressMs)} `
      + `(watchdog ${s(silenceMs)}) — wedged, not slow; ${s(elapsedMs)} into boot. Last signal: ${lastSignal}` };
  }
  if (elapsedMs >= ceilingMs) {
    return { action: 'fail', reason: `gateway boot exceeded the ${s(ceilingMs)} absolute ceiling while still `
      + `making progress — ${s(elapsedMs)} elapsed. Last signal: ${lastSignal}` };
  }
  return { action: 'wait' };
}

// RFC-6455 on a socket we own. Node's global WebSocket is deliberately NOT used here: on a connect
// that times out it silently RE-DIALS and leaves the abandoned TCP socket open (measured: the probe
// resolves, a second connection is then accepted, and one socket stays live indefinitely). This
// probe runs in a poll loop for as long as a cold boot lasts, so a leak per attempt would mean
// hundreds of half-open connections against the very gateway we are waiting on — a readiness check
// that degrades the thing it measures. Owning the socket makes teardown deterministic.
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// Client→server frames MUST be masked (RFC 6455 §5.3); the gateway's payloads are small JSON, so
// only the 7-bit and 16-bit length forms are ever produced here.
function wsClientFrame(text) {
  const p = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  const head = p.length < 126 ? Buffer.from([0x81, 0x80 | p.length]) : (() => {
    const h = Buffer.alloc(4); h[0] = 0x81; h[1] = 0x80 | 126; h.writeUInt16BE(p.length, 2); return h;
  })();
  const body = Buffer.from(p);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
  return Buffer.concat([head, mask, body]);
}

// One complete frame off the head of `buf`, or null if more bytes are needed. Server frames are
// unmasked, but the mask bit is honoured anyway rather than assumed away.
function wsReadFrame(buf) {
  if (buf.length < 2) return null;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let off = 2;
  if (len === 126) { if (buf.length < 4) return null; len = buf.readUInt16BE(2); off = 4; }
  else if (len === 127) { if (buf.length < 10) return null; len = Number(buf.readBigUInt64BE(2)); off = 10; }
  const maskLen = masked ? 4 : 0;
  if (buf.length < off + maskLen + len) return null;
  const body = Buffer.from(buf.subarray(off + maskLen, off + maskLen + len));
  if (masked) { const m = buf.subarray(off, off + 4); for (let i = 0; i < body.length; i++) body[i] ^= m[i % 4]; }
  return { opcode, text: body.toString('utf8'), rest: buf.subarray(off + maskLen + len) };
}

// POSITIVE readiness. Deliberately NOT a raw TCP connect: a bound port says nothing about whether the
// gateway has finished booting. Invariant: the brain sends no turn until the gateway ACCEPTS an
// authenticated operator client, the thing a turn actually needs. Wire format mirrors the ACP bridge's
// gatewayRequest (vendor/openclaw-runtime/neleus-acp-bridge.mjs): the server opens with a
// `connect.challenge` event and the first request frame must be `connect`.
//
// Returns a STAGE as well as a verdict, so a probe that gets further than the last one counts as
// progress (unreachable → upgraded → challenged → connected) rather than as another silent tick.
export function gatewayHandshake(url, token, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch { return resolve({ ok: false, stage: 'bad-url' }); }
    let stage = 'connecting';
    let settled = false;
    const sock = net.connect({ host: u.hostname, port: Number(u.port) });
    const done = (ok, s) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      try { sock.destroy(); } catch {}
      resolve({ ok, stage: s ?? stage });
    };
    const timer = setTimeout(() => done(false, `${stage} (timed out)`), timeoutMs);
    sock.on('error', () => done(false, stage === 'connecting' ? 'unreachable' : `${stage} (socket error)`));
    sock.on('close', () => done(false, `${stage} (closed)`));

    const key = crypto.randomBytes(16).toString('base64');
    sock.on('connect', () => {
      stage = 'tcp';
      sock.write(`GET ${u.pathname || '/'} HTTP/1.1\r\nHost: ${u.host}\r\n`
        + `Upgrade: websocket\r\nConnection: Upgrade\r\n`
        + `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
    });

    let buf = Buffer.alloc(0);
    let upgraded = false;
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!upgraded) {
        const i = buf.indexOf('\r\n\r\n');
        if (i < 0) return;
        const head = buf.subarray(0, i).toString('latin1');
        if (!/^HTTP\/1\.1 101/i.test(head)) return done(false, 'not-a-websocket');
        // Verifying the accept hash is what distinguishes a real ws server from anything else that
        // happens to answer 101 on this port — the whole point of not trusting the port.
        const got = /sec-websocket-accept:[ \t]*(\S+)/i.exec(head)?.[1];
        const want = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
        if (got !== want) return done(false, 'bad-websocket-accept');
        upgraded = true; stage = 'upgraded';
        buf = buf.subarray(i + 4);
      }
      for (;;) {
        const f = wsReadFrame(buf);
        if (!f) break;
        buf = f.rest;
        if (f.opcode === 0x8) return done(false, `${stage} (server closed)`);
        if (f.opcode !== 0x1) continue; // ping/pong/binary/continuation: nothing this probe needs
        let m; try { m = JSON.parse(f.text); } catch { continue; }
        if (m?.type === 'event' && m.event === 'connect.challenge') {
          stage = 'challenged';
          // Loopback backend client under the gateway's shared-token auth — the same
          // credential the bridge presents, so this probe proves the exact door a turn walks through.
          sock.write(wsClientFrame(JSON.stringify({ type: 'req', id: 'neleus-ready', method: 'connect', params: {
            minProtocol: 4, maxProtocol: 4,
            client: { id: 'gateway-client', version: '1.0.0', platform: process.platform, mode: 'backend' },
            role: 'operator', scopes: ['operator.admin'], caps: [],
            ...(token ? { auth: { token } } : {}),
          } })));
          continue;
        }
        if (m?.type === 'res' && m.id === 'neleus-ready') return done(!!m.ok, m.ok ? 'connected' : 'connect-rejected');
      }
    });
  });
}

// WHO answers on the gateway port. The handshake above sends the operator token, and the bridge sends it again with
// the whole prompt, to whatever accepts a WebSocket on GW_PORT; the accept hash proves only that it speaks WebSocket.
// The gateway takes up to minutes to bind after spawn, and in that window any local process could take the port.
// So before the handshake and before each bridge spawn, every listener on the port must be the gateway this brain
// spawned or one of its descendants (packages/shared/model-listener-owner.mjs portHeldByProcessTree). Anything else
// gets nothing. `check` replaces the lookup in tests.
export const gatewayPortRefusalText = (port) => `The runtime gateway port ${port} is held by a process this app did not start; nothing was sent.`;
export async function gatewayPortRefusal({ port = GW_PORT, rootPid, check = portHeldByProcessTree } = {}) {
  const r = await check(port, rootPid);
  if (r?.ok) return null;
  if (r?.why === 'none') return { why: 'none', text: `Nothing is listening on the runtime gateway port ${port}; nothing was sent.` };
  if (r?.why === 'lookup') return { why: 'lookup', text: `Could not tell which process holds the runtime gateway port ${port} (${r.reason}); nothing was sent.` };
  return { why: 'foreign', text: gatewayPortRefusalText(port) };
}
// The handshake, only after the port check passed for `rootPid` (the spawned gateway's pid).
export async function guardedGatewayHandshake(url, token, { rootPid, check, timeoutMs } = {}) {
  let port;
  try { port = Number(new URL(url).port); } catch { return { ok: false, stage: 'bad-url' }; }
  const refusal = await gatewayPortRefusal({ port, rootPid, check });
  if (refusal) return { ok: false, stage: `port check: ${refusal.why}`, refusal };
  return gatewayHandshake(url, token, timeoutMs);
}

// Wait for the spawned gateway to become genuinely serviceable, on progress rather than on a clock.
// PROGRESS is any of: a line on the child's stdout/stderr (the boot trace is enabled in runtimeEnv
// precisely so the quiet phases still emit), the port transitioning to listening, or a handshake
// probe reaching a further stage than the last one.
// It is ready only after the port check passed (guardedGatewayHandshake): a listener that is not the spawned process
// or its descendant fails the boot at once, and the token was never sent to it.
export async function awaitGatewayReady(proc, { port, url, token, check,
  silenceMs = GW_BOOT_SILENCE_MS, ceilingMs = GW_BOOT_CEILING_MS } = {}) {
  const t0 = Date.now();
  let lastProgress = t0;
  let lastSignal = 'spawn';
  let exitCode = null;
  const tail = [];
  const progress = (what) => { lastProgress = Date.now(); lastSignal = what; };

  const onLine = (line) => {
    const l = String(line).trim();
    if (!l) return;
    tail.push(l);
    if (tail.length > 5) tail.shift();
    progress(l.slice(0, 160));
  };
  // These readline interfaces are deliberately NEVER closed: they are what DRAINS the child's stdout
  // and stderr pipes. Detaching them after readiness would let the pipe buffers fill and block the
  // gateway on its own logging — a hang indistinguishable from the one this function exists to catch.
  readline.createInterface({ input: proc.stdout }).on('line', onLine);
  readline.createInterface({ input: proc.stderr }).on('line', onLine);
  proc.on('exit', (c) => { exitCode = c ?? -1; });

  let sawListening = false;
  let lastStage = null;
  for (;;) {
    if (exitCode !== null) {
      throw new Error(`gateway exited before ready (${exitCode}) after ${((Date.now() - t0) / 1000).toFixed(1)}s`
        + (tail.length ? ` — last output: ${tail.join(' | ')}` : ''));
    }
    const v = gatewayBootVerdict({
      elapsedMs: Date.now() - t0, sinceProgressMs: Date.now() - lastProgress,
      silenceMs, ceilingMs, lastSignal,
    });
    if (v.action === 'fail') throw new Error(v.reason + (tail.length ? `\n  last output: ${tail.join('\n  ')}` : ''));

    if (!sawListening && await portListening(port, 500)) {
      sawListening = true;
      progress(`port :${port} bound (not ready yet: waiting for the handshake)`);
    }
    if (sawListening) {
      const hs = await guardedGatewayHandshake(url, token, { rootPid: proc.pid, check });
      if (hs.refusal?.why === 'foreign') throw new Error(hs.refusal.text);
      if (hs.ok) return { ms: Date.now() - t0 };
      if (hs.stage !== lastStage) { lastStage = hs.stage; progress(`handshake reached "${hs.stage}"`); }
    }
    await sleep(GW_BOOT_POLL_MS);
  }
}

/**
 * THE one description of how this brain launches a sovereign gateway — command, argv, cwd and the
 * whole (allowlisted) environment. Exported because the alternative is a second copy: a
 * gateway-auth refusal probe that spawns its own approximation of this, with `...process.env` and
 * a pre-written config file, proves a launch shape the brain does not use. A probe that
 * builds its own subject is testing itself.
 *
 * `--auth token` (never `--auth none`): every gateway connection must present this
 * boot's GW_AUTH_TOKEN, so a local squatter can neither BE our gateway usefully (it never holds the
 * token, clients refuse it via the pid-vouched adoption above) nor USE our gateway (its connects are
 * rejected before any session is reachable).
 *
 * Note the side effect, which is the point: building the env calls writeRuntimeConfig(), so anything
 * spawned from this spec runs against a FRESHLY GENERATED config — never one left on disk by an
 * earlier boot.
 */
export function gatewaySpawnSpec({ model, gatePort, port = GW_PORT }) {
  return {
    command: process.execPath,
    args: ['openclaw.mjs', 'gateway', 'run', '--dev', '--auth', 'token',
      '--port', String(port), '--bind', 'loopback', '--force'],
    cwd: RUNTIME_DIR,
    env: runtimeEnv(model, gatePort),
  };
}

/**
 * At brain start: check the MCP servers the runtime would declare, so /api/health names a connector that does not
 * start before any turn boots the gateway. The same declaration the config gets (runtimeMcpServers); no model is
 * chosen yet, so the grc write's provenance label is its generic default. Never rejects.
 */
export function probeDeclaredConnectors(gatePort) {
  let servers = {};
  try { servers = runtimeMcpServers(null, gatePort); } catch (e) { console.error(`[neleus-brain] runtime connectors: could not list the declared servers: ${e.message}`); }
  return probeRuntimeServers(servers, { root: ROOT, missing: missingCoreServers() }).then((h) => {
    for (const [name, s] of Object.entries(h.servers)) if (!s.ok) console.error(`[neleus-brain] runtime connector ${name} DOES NOT START: ${s.detail}`);
    return h;
  }, () => null);
}

export function ensureGateway({ model, gatePort }) {
  assertNoTamperLatch(); // a tamper kill is never undone by a quiet respawn
  if (gatewayReady) return gatewayReady;
  gatewayReady = (async () => {
    if (await portListening(GW_PORT)) {
      let state = null;
      try { state = JSON.parse(fs.readFileSync(GW_OWNER_PATH, 'utf8')); } catch {}
      const d = gatewayAdoptionDecision({ state, portOwnerPid: await pidOwningPort(GW_PORT), brainAlive: pidAlive });
      if (d.action !== 'sweep') {
        throw new Error(`runtime gateway port :${GW_PORT} is held and not adoptable: ${d.reason}. `
          + 'A pre-existing gateway carries a stale gate token (every tool call would 403 while chat streams); '
          + 'stop the other brain or free the port, then retry.');
      }
      console.error(`[neleus-brain] gateway-sweep: orphaned sovereign gateway pid ${d.gatewayPid} (its brain pid ${state.brainPid} is dead) — tree-killing and respawning`);
      try {
        if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(d.gatewayPid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        else process.kill(d.gatewayPid, 'SIGKILL');
      } catch {}
      for (let i = 0; i < 20 && await portListening(GW_PORT); i++) await new Promise((r) => setTimeout(r, 250));
      if (await portListening(GW_PORT)) throw new Error(`orphan gateway sweep failed — :${GW_PORT} still held; free it manually`);
    }
    if (!fs.existsSync(path.join(GATE_PLUGIN_DIR, 'index.mjs'))) {
      throw new Error(`runtime gate plugin missing at ${GATE_PLUGIN_DIR} — refusing to start the runtime without its gate plugin`);
    }
    // the lane runs OPENCLAW_OFFLINE=1 (set in runtimeEnv), so the runtime's grep/find
    // tools hard-reject when rg/fd are absent; they never fetch a binary.
    // Assert presence HERE, fail-closed, so "offline before provisioned" is a loud boot refusal naming
    // the provision step — never a silently broken agent discovered mid-turn.
    assertToolsPinned();
    const spec = gatewaySpawnSpec({ model, gatePort });
    gatewayProc = spawn(spec.command, spec.args, {
      cwd: spec.cwd, env: spec.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    // The runtime drops an MCP server that fails to start without a word, so the brain starts each declared
    // server once itself, alongside the gateway boot, and makes a failure loud (runtime-connector-health.mjs).
    let declared = {};
    try { declared = JSON.parse(configuredBytes || '{}').mcp?.servers || {}; } catch {}
    const probing = probeRuntimeServers(declared, { root: ROOT, missing: missingCoreServers() }).then((h) => {
      for (const [name, s] of Object.entries(h.servers)) if (!s.ok) console.error(`[neleus-brain] runtime connector ${name} DOES NOT START: ${s.detail}`);
    });
    // The owner record is what lets the NEXT brain distinguish "orphan I may sweep" from
    // "live gateway I must not touch". Written before readiness on purpose: a gateway that crashes
    // mid-boot still leaves a record naming a (soon-dead) brain, which the next boot sweeps cleanly.
    try { fs.writeFileSync(GW_OWNER_PATH, JSON.stringify({ gatewayPid: gatewayProc.pid, brainPid: process.pid, at: new Date().toISOString() })); } catch {}
    const myGatewayPid = gatewayProc.pid; // pin THIS spawn's identity for the exit handler below
    // armed on the bytes this spawn boots from, before readiness: the gateway's own reload
    // watcher is live from early boot, so ours must be too.
    const expectedBytes = configuredBytes;
    const stopMyWatch = watchConfigForTamper({
      configPath: CONFIG_PATH, expected: expectedBytes, pid: myGatewayPid,
      onTamper: ({ deleted, evidence }) => {
        tamperLatch = expectedBytes;
        console.error(`[neleus-brain] ${CONFIG_PATH} ${deleted ? 'was deleted' : 'changed'} under a live gateway; killed pid ${myGatewayPid}, refusing respawn${evidence ? `; edited copy kept at ${evidence}` : ''}`);
      },
    });
    gatewayProc.on('exit', () => {
      stopMyWatch();
      gatewayProc = null; gatewayReady = null; configWritten = false; bootModel = null; configuredBytes = null;
      // Clear only OUR record — identity-checked by GATEWAY pid, not brain pid: two sibling spawns of
      // ONE brain share brainPid, and a brainPid check would let a losing sibling (port race, crash-before-
      // ready) erase the WINNING gateway's record on its way out — which leaves a live, token-valid
      // gateway unadoptable ("no owner record → refuse") for every brain after it (a record-less
      // squatter on the port). A successor brain's re-record is a different gatewayPid too,
      // so this check also keeps the original protection.
      try {
        const rec = JSON.parse(fs.readFileSync(GW_OWNER_PATH, 'utf8'));
        if (rec?.gatewayPid === myGatewayPid) fs.unlinkSync(GW_OWNER_PATH);
      } catch {}
    });
    // Readiness is (a) progress-based rather than clock-based and (b) asserted by a
    // POSITIVE authenticated handshake rather than by a log line. A log-line match is unsafe:
    // `/\bready\b/` matches whatever the runtime chooses to print, on a clock that starts
    // after its own silent window, so the brain would believe a boot time 10-40x below wall-clock.
    try {
      const { ms } = await awaitGatewayReady(gatewayProc, {
        port: GW_PORT, url: GW_URL, token: GW_AUTH_TOKEN,
      });
      // OUR clock, from OUR spawn call. This number is the one an operator should ever quote.
      console.error(`[neleus-brain] sovereign gateway ready on :${GW_PORT} after ${(ms / 1000).toFixed(1)}s (measured from spawn)`);
      await probing; // the first turn must know which connectors are down (the probe never rejects)
    } catch (e) {
      // KILL what we abandon. Rejecting while the spawn keeps booting turns a slow cold start into an
      // untracked squatter that holds the port against every retry. The
      // exit handler above then clears state + record, so the NEXT attempt starts clean instead of
      // racing a half-booted ghost.
      try {
        if (gatewayProc?.pid) {
          if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(gatewayProc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          else { try { process.kill(-gatewayProc.pid, 'SIGKILL'); } catch { gatewayProc.kill('SIGKILL'); } }
        }
      } catch {}
      throw new Error(`neleus runtime gateway did not become ready — killed the spawn; retry starts clean. ${e.message}`);
    }
  })();
  return gatewayReady;
}

/**
 * Run ONE turn through the sovereign runtime, emitting the harness lane's SSE vocabulary.
 *
 * `decide` is the broker's PreToolUse hook for this turn — the same function object the harness lane
 * uses. Passing it in (rather than importing the broker here) is what keeps this
 * lane on one policy engine instead of a second copy of the predicates.
 */
export async function runNeleusRuntimeTurn({ res, sse, promptText, sessionKey, model, gatePort, decide, signal, emit, identity = null, promptInject = null, sessionGen = 0, directToolset = null, directPersona = null, tenant = null, subagent = false, onConnectorsDown = null }) {
  if (!model) throw new Error('runtime lane requires a gated model — refusing to run on the runtime default');
  const listenerRefusal = await modelListenerRefusal(model);
  if (listenerRefusal) throw new Error(listenerRefusal);
  // The gateway addresses turns by session key; without a stable one we could not route a gate callback
  // back to this turn's broker, and the gate endpoint would (correctly) deny everything.
  // Lower-cased at the pin (and thus on `--session` too) so the key we hand the runtime is already in the
  // form it canonicalises to — the gate callback then bare-matches ACTIVE exactly, instead of relying on the
  // runtime's lowercasing lining up with a mixed-case pin. The SSE `key`/`session` events still carry the
  // caller's original `sessionKey`, so the renderer's own session map is unaffected.
  // `sessionGen` (the chat's persisted sovereign generation, session-store.mjs) folds into
  // the key so a bumped generation detaches the gateway-side history a flaked turn poisoned. Generation 0
  // derives the exact pre-existing key, so every existing chat keeps its provider context.
  const gwKey = normKey(`neleus-${sessionKey || crypto.randomUUID()}${sessionGen > 0 ? `--g${sessionGen}` : ''}`);
  await ensureGateway({ model, gatePort });
  // A declared connector that is down (runtime-connector-health.mjs; the down ones are re-checked here, all of them
  // once the last full check is a minute old) is stated, never skipped over: a line in the chat, a note to the model
  // ahead of the turn's own injection, and the caller's audit line (`onConnectorsDown`). The turn still runs: the
  // tools that did start keep working.
  await refreshRuntimeServers({ root: ROOT });
  const down = runtimeConnectorFailures();
  if (down.length) {
    try { sse(res, { type: 'notice', text: connectorDownNotice(down) }); } catch {}
    try { onConnectorsDown?.(down); } catch {}
    const own = promptInject;
    promptInject = () => [connectorDownPrompt(down), own?.()].filter(Boolean).join('\n\n');
  }

  // The entry is a per-turn OBJECT so cleanup can be identity-checked below: two turns can legally hold
  // the same gwKey in sequence (a predecessor overlapping its successor, as in a
  // Stop-then-resend chain), and an unconditional delete would let the STALE turn's exit remove the
  // LIVE turn's entry — every subsequent tool call then denies as unowned. `signal` rides along so the
  // gate endpoint can settle pending approvals AUTO-DENIED when this turn is stopped. `emit` (for
  // delegation visibility) is the turn's live event channel — the gate endpoint announces an allowed
  // delegate call on it so the resulting sub-turn can render as a nested thread on THIS turn; absent
  // (sub-turns, evals) means the turn simply gets no delegation visibility, never a substitute channel.
  // `identity` ({ agentType, agentId }, sub-turns only) is the SERVER-pinned identity the
  // gate endpoint threads into the broker hooks as input.agent_type/agent_id — sourced here, never from
  // the runtime callback, so a runtime cannot claim to be a different agent than the turn that spawned
  // it. `promptInject` (optional, () => string|null) is the turn's system-context injection, served to
  // the runtime's before_prompt_build hook via /internal/runtime-gate-prompt.
  // `directToolset` (Set of broker-vocab tool names, @-direct turns only),
  // `directPersona` (the persona name) and `tenant` (the app session's { token, groupId } or null) are
  // SERVER-pinned per-turn context for the gate endpoint: toolset intersection, persona-write
  // attribution guard, and the tenant guard over the estate-bound vault connectors.
  // `subagent` marks a DELEGATED sub-turn's entry. The gate's turn-context guard reads it
  // to make a missing tenant fail closed (on a sub-turn "no tenant" is a correlation we could not make,
  // not the machine lane) and to word a toolset refusal for the delegation path.
  const entry = { decide, signal, emit, identity, promptInject, directToolset, directPersona, tenant, subagent };
  ACTIVE.set(gwKey, entry);
  let killTimer = null;
  let aborted = false;
  try {
    // last check before this turn's tool calls start flowing: the policy file the
    // gateway is serving from must still be the one we generated. Throws (the turn fails visibly)
    // rather than repairing, so a substituted tool wall is never silently corrected away.
    assertConfigUntampered();
    assertToolsPinned(); // the binary can be swapped after boot, as the config can
    // The bridge sends the operator token and the prompt to GW_PORT: only when the port is still held by the gateway
    // this brain spawned (or its descendant). Checked at each turn, because the gateway can exit between turns.
    const portRefusal = await gatewayPortRefusal({ rootPid: gatewayProc?.pid });
    if (portRefusal) throw new Error(portRefusal.text);
    const bargs = [path.join(RUNTIME_DIR, 'neleus-acp-bridge.mjs'), '--gateway', GW_URL,
      '--cwd', ROOT, '--session', gwKey, '--model', runtimeModelRef(model)];
    const bridge = spawn(process.execPath, bargs, {
      cwd: RUNTIME_DIR, env: runtimeEnv(model, gatePort), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    // NDJSON, and stdin stays OPEN: it is the only channel by which a running turn can be reached. A
    // later {t:'cancel'} line rides the same pipe (the bridge turns it into ACP session/cancel, which
    // aborts the GATEWAY-side run — killing the bridge process alone would leave the daemon generating).
    bridge.stdin.write(JSON.stringify({ t: 'prompt', text: promptText }) + '\n');
    const onAbort = () => {
      if (aborted) return;
      aborted = true;
      try { bridge.stdin.write(JSON.stringify({ t: 'cancel' }) + '\n'); } catch {}
      // Backstop for a wedged bridge/runtime only — the bridge's own cancel path exits within ~5s. A
      // plain .kill() would orphan the acp grandchild on Windows, so tree-kill.
      killTimer = setTimeout(() => {
        try {
          if (process.platform === 'win32' && bridge.pid) spawnSync('taskkill', ['/PID', String(bridge.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          else bridge.kill('SIGKILL');
        } catch {}
      }, 8000);
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener?.('abort', onAbort, { once: true });

    // The bridge exits non-zero when it could not CONFIRM the model on the session. Surface that as a
    // failed turn rather than a quiet one — an unconfirmed model is the defect, not a warning.
    let stderr = '';
    bridge.stderr.on('data', (d) => { stderr += String(d); });

    let finalText = '', sessionId = null;
    const rl = readline.createInterface({ input: bridge.stdout });
    rl.on('line', (line) => {
      let ev; try { ev = JSON.parse(line); } catch { return; }
      try {
        handleBridgeEvent(ev);
      } catch {
        // A stopped turn's res is a destroyed socket; the bridge still flushes its last events (done:
        // 'cancelled' among them) and a throwing write here would take the whole brain down. The events
        // still matter for finalText/sessionId, which handleBridgeEvent captured before the write.
      }
    });
    function handleBridgeEvent(ev) {
      switch (ev.t) {
        case 'session': sessionId = ev.id; sse(res, { type: 'session', id: ev.id, key: sessionKey, lane: 'neleus', model }); break; // the sovereign lane states its lane+model truth too
        case 'delta': finalText += ev.text; sse(res, { type: 'delta', text: ev.text }); break;
        case 'thinking': sse(res, { type: 'thinking', text: ev.text }); break;
        case 'tool': sse(res, { type: 'tool', id: ev.id, name: ev.name, label: ev.label }); break;
        case 'tool_input': sse(res, { type: 'tool_input', id: ev.id, name: ev.name, input: ev.input }); break;
        case 'tool_result': sse(res, { type: 'tool_result', id: ev.id, isError: ev.isError, result: ev.result }); break;
        case 'agent_spawn': sse(res, { type: 'agent_spawn', id: ev.id, name: ev.name, desc: ev.desc }); break;
        case 'context': sse(res, { type: 'context', used: ev.used, limit: ev.limit, pct: ev.pct }); break;
        case 'done': finalText = ev.text || finalText; sse(res, { type: 'done', subtype: ev.subtype, text: finalText, sessionId, key: sessionKey }); break;
        case 'error': sse(res, { type: 'error', message: ev.message }); break;
        default: break;
      }
    }

    const code = await new Promise((resolve) => bridge.on('exit', resolve));
    if (killTimer) clearTimeout(killTimer);
    try { signal?.removeEventListener?.('abort', onAbort); } catch {}
    // A cancelled turn is a NORMAL outcome, whatever exit path the bridge took (clean cancel = 0; the
    // tree-kill backstop is non-zero) — the caller's clientAborted/status machinery records it as
    // interrupted. Only an UNREQUESTED failure is an error.
    if (code !== 0 && !aborted) throw new Error(`runtime turn failed (exit ${code}): ${stderr.trim().slice(-500) || 'no stderr'}`);
    return { finalText, sessionId, cancelled: aborted };
  } finally {
    // Identity-checked: delete only OUR entry. An overlapping successor turn on the same gwKey has
    // replaced it, and removing THAT one would fail-closed-kill the live turn's tools.
    if (ACTIVE.get(gwKey) === entry) ACTIVE.delete(gwKey);
  }
}

// Best-effort cleanup so a brain shutdown doesn't orphan the gateway daemon OR its stdio MCP children.
// a plain .kill() reaps only the gateway node and orphans its connector
// grandchildren on Windows; tree-kill (taskkill /T /F, synchronous — the only kind that runs on 'exit').
function killGateway() {
  try {
    if (process.platform === 'win32' && gatewayProc?.pid) spawnSync('taskkill', ['/PID', String(gatewayProc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else gatewayProc?.kill();
  } catch {}
}
// A listener on SIGINT or SIGTERM replaces Node's default (exit), so each one must end the process itself after the
// cleanup: a brain that stayed up would keep its port, and the next brain could not start. `proc` and `cleanup`
// are replaced in tests.
export function installShutdownHandlers(proc = process, cleanup = killGateway) {
  let done = false;
  const once = () => { if (!done) { done = true; cleanup(); } };
  proc.on('exit', once);
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) proc.on(sig, () => { once(); proc.exit(code); });
}
installShutdownHandlers();

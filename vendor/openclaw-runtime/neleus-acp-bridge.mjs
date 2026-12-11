/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 * Written for Neleus; not part of upstream OpenClaw.
 */
// Neleus Runtime ACP bridge (ships INSIDE the runtime so it can use the runtime's own
// @agentclientprotocol/sdk — the brain imports the runtime's bin, never its source).
//
// Drives ONE agent turn against a running Neleus Runtime gateway over ACP, and emits the
// brain's event vocabulary as newline-delimited JSON on stdout, so apps/brain/runtime-neleus.mjs
// can translate each line straight into an sse(res, …) event. All diagnostics go to stderr.
//
//   node neleus-acp-bridge.mjs --gateway ws://127.0.0.1:4192/gateway --session agent:main:key
//                              --model mistral/mistral-large-latest
//   stdin is NDJSON: the first {t:'prompt',text} line starts the turn; a later {t:'cancel'} line aborts
//   it via ACP session/cancel (the gateway's own chat.abort path), after which prompt() resolves with
//   stopReason 'cancelled' and the bridge exits 0. Keeping stdin open is what makes Stop deliverable —
//   a read-to-EOF prompt would leave no channel by which a running turn could ever be reached.
import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ClientSideConnection, PROTOCOL_VERSION, ndJsonStream } from '@agentclientprotocol/sdk';
import { proveGateBrain } from '../../runtime-gate/index.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => { const i = process.argv.indexOf(name); return i > -1 ? process.argv[i + 1] : def; };
const GATEWAY = arg('--gateway', process.env.NELEUS_RUNTIME_GW || 'ws://127.0.0.1:4192/gateway');
const SESSION = arg('--session', null);
const MODEL = arg('--model', null);
const CWD = arg('--cwd', ROOT);
// Sized to cover the broker's operator-approval window (the brain sets NELEUS_RUNTIME_GATE_TIMEOUT_MS =
// APPROVAL_TIMEOUT_MS + margin). This is the bridge's OWN gate for the runtime's exec-approval relay
// (requestPermission, execAsk:'always'); a short timeout fail-closed-denies any exec the operator pauses
// to approve. It must be sized together with the runtime-gate plugin's fetch/hook, or an approved exec on
// the sovereign lane still dies here while the broker is still awaiting the click. Default 130000
// for a standalone launch with no brain env. Still FAIL-CLOSED — abort/error/non-allow all deny.
const GATE_TIMEOUT_MS = Number(process.env.NELEUS_RUNTIME_GATE_TIMEOUT_MS || 130000);

if (MODEL && !SESSION) {
  process.stderr.write('[bridge] --model requires --session: the model is pinned by gateway session key\n');
  process.exit(1);
}

const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

// NDJSON stdin. `cancelTurn` is installed once the session exists; a cancel that races ahead of it is
// remembered and fired the moment it can be (cancel-before-session must stop the turn, not be dropped).
let cancelTurn = null;
let cancelRequested = false;
const onStdinLine = (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.t === 'cancel') { cancelRequested = true; cancelTurn?.(); }
  return m;
};
const readPrompt = () => new Promise((resolve) => {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) > -1) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      const m = onStdinLine(line);
      if (m?.t === 'prompt') resolve(String(m.text ?? ''));
    }
  });
  // A closed stdin with a trailing unterminated line still counts — the writer may not newline-end.
  process.stdin.on('end', () => {
    const line = buf.trim();
    if (!line) return;
    const m = onStdinLine(line);
    if (m?.t === 'prompt') resolve(String(m.text ?? ''));
  });
});

// Emit brain events from an ACP session/update. Returns text to accumulate into finalText.
function translate(u) {
  switch (u?.sessionUpdate) {
    case 'agent_message_chunk':
      if (u.content?.type === 'text') { emit({ t: 'delta', text: u.content.text }); return u.content.text; }
      return '';
    case 'agent_thought_chunk':
      if (u.content?.type === 'text') emit({ t: 'thinking', text: u.content.text });
      return '';
    case 'tool_call': {
      const id = u.toolCallId; const name = u.kind || u.title || 'tool';
      emit({ t: 'tool', id, name, label: u.title || name });
      if (u.rawInput !== undefined) emit({ t: 'tool_input', id, name, input: clip(JSON.stringify(u.rawInput), 800) });
      // Derive a sub-agent spawn from a session-spawn tool (ACP has no sub-agent lifecycle) — best effort.
      if (/sessions?_spawn|spawn_session|subagent/i.test(String(u.title || u.kind || ''))) {
        emit({ t: 'agent_spawn', id, name: String(u.title || 'specialist'), desc: clip(JSON.stringify(u.rawInput ?? {}), 140) });
      }
      return '';
    }
    case 'tool_call_update': {
      if (u.status === 'completed' || u.status === 'failed') {
        emit({ t: 'tool_result', id: u.toolCallId, isError: u.status === 'failed', result: clip(renderContent(u.content ?? u.rawOutput)) });
      }
      return '';
    }
    case 'usage_update': {
      const used = u.used ?? 0; const limit = u.size ?? 0;
      emit({ t: 'context', used, limit, pct: limit ? Math.min(100, Math.round((used / limit) * 100)) : 0 });
      return '';
    }
    default:
      return ''; // session_info_update / available_commands_update / current_mode_update etc. — not brain events
  }
}
function clip(s, max = 800) { s = String(s ?? ''); return s.length > max ? s.slice(0, max) + ` …(+${s.length - max})` : s; }
function renderContent(c) {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((b) => (typeof b === 'string' ? b : b?.content?.text ?? b?.text ?? JSON.stringify(b))).join('\n');
  return c?.text ?? JSON.stringify(c);
}

// One short-lived Gateway WS request. `sessions.patch` is a GATEWAY RPC, not an ACP method, so the
// ACP connection below cannot carry it; the session is addressed by its gateway session KEY.
// Wire format mirrors packages/gateway-client/src/client.ts: the gateway opens with a
// `connect.challenge` event (server/ws-connection.ts), the first request frame must be
// `connect` (client.ts), and every frame is `{type:'req',id,method,params}` answered by
// `{type:'res',id,ok,payload|error}` (client.ts).
function gatewayRequest(method, params, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(GATEWAY);
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      try { ws.close(); } catch {}
      err ? reject(err) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error(`gateway ${method} timed out`)), timeoutMs);
    const CONNECT_ID = 'neleus-connect';
    const REQ_ID = 'neleus-req';
    const send = (id, m, p) => ws.send(JSON.stringify({ type: 'req', id, method: m, params: p }));
    ws.addEventListener('error', () => finish(new Error(`gateway websocket error (${GATEWAY})`)));
    ws.addEventListener('close', () => finish(new Error(`gateway closed before answering ${method}`)));
    ws.addEventListener('message', (ev) => {
      let f; try { f = JSON.parse(String(ev.data)); } catch { return; }
      if (f?.type === 'event' && f.event === 'connect.challenge') {
        // Loopback backend client with SHARED-TOKEN auth (the brain runs the gateway with
        // `--auth token`; OPENCLAW_GATEWAY_TOKEN crosses in this process's env from runtimeEnv). The
        // token satisfies gateway/auth.ts token mode, so no device identity — the challenge nonce
        // needs no signature. Sent even when the env is absent: the gateway then rejects the connect,
        // which is the correct fail-closed answer for a bridge launched outside the brain.
        const gwToken = process.env.OPENCLAW_GATEWAY_TOKEN;
        send(CONNECT_ID, 'connect', {
          minProtocol: 4, maxProtocol: 4,
          client: { id: 'gateway-client', version: '1.0.0', platform: process.platform, mode: 'backend' },
          role: 'operator', scopes: ['operator.admin'], caps: [],
          ...(gwToken ? { auth: { token: gwToken } } : {}),
        });
        return;
      }
      if (f?.type !== 'res') return;
      if (f.id === CONNECT_ID) {
        if (!f.ok) return finish(new Error(`gateway connect rejected: ${f.error?.message || 'unknown'}`));
        send(REQ_ID, method, params);
        return;
      }
      if (f.id === REQ_ID) {
        if (!f.ok) return finish(new Error(`${method} failed: ${f.error?.message || 'unknown'}`));
        finish(null, f.payload);
      }
    });
  });
}

// Ask the Neleus broker whether one tool call may run. FAIL CLOSED: anything but an explicit
// allow — bad status, network error, timeout, unparseable body, missing env — denies.
// The listener on the gate URL must first prove it is the brain (the same proof the runtime gate plugin makes,
// proveGateBrain, purpose "gate"): until it has, it is sent neither the gate token nor the tool input, and its
// answer does not count.
async function gateAllows(tool, input, ctx) {
  const url = process.env.NELEUS_RUNTIME_GATE_URL;
  const token = process.env.NELEUS_RUNTIME_GATE_TOKEN;
  if (!url || !token) return false;
  if (await proveGateBrain(url, token)) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GATE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Neleus-Gate-Token': token },
      body: JSON.stringify({ tool, input, ctx }),
      signal: controller.signal,
    });
    if (!res.ok) return false;
    return (await res.json())?.decision === 'allow';
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// LABEL ≡ DESTINATION. The runtime otherwise takes its model from config, so the brain could gate
// one model while another ran. Patch the gated model onto the session and CONFIRM it from the
// server's own `resolved` echo (src/gateway/server-methods/sessions.ts). Throws on any
// doubt: a turn on an unconfirmed model is exactly the defect this exists to close.
async function pinModel() {
  const payload = await gatewayRequest('sessions.patch', {
    key: SESSION, model: MODEL, execAsk: 'always', execSecurity: 'deny',
  });
  const r = payload?.resolved;
  if (!r?.model) throw new Error(`sessions.patch did not confirm a model for ${SESSION}`);
  const confirmed = `${r.modelProvider}/${r.model}`;
  if (confirmed.toLowerCase() !== MODEL.toLowerCase()) {
    throw new Error(`model mismatch: asked ${MODEL}, gateway pinned ${confirmed}`);
  }
  process.stderr.write(`[bridge] model pinned: ${confirmed}\n`);
}

// The gateway URL crosses in the ENV, not as `--url`: the runtime pairs no stored or env credential with a
// CLI-overridden URL (src/gateway/credentials.ts, "a CLI URL override points at an ad-hoc Gateway"), so
// `acp --url` connected with no token and the gateway refused every turn. An env URL keeps the env token
// (OPENCLAW_GATEWAY_TOKEN, from runtimeEnv) paired with it.
const acpArgs = ['acp'];
if (SESSION) acpArgs.push('--session', SESSION);
const agent = spawn(process.execPath, [path.join(ROOT, 'openclaw.mjs'), ...acpArgs], {
  stdio: ['pipe', 'pipe', 'inherit'], cwd: CWD, env: { ...process.env, OPENCLAW_GATEWAY_URL: GATEWAY }, windowsHide: true,
});
agent.on('exit', (c) => { if (c) process.stderr.write(`[bridge] acp exited ${c}\n`); });

const stream = ndJsonStream(Writable.toWeb(agent.stdin), Readable.toWeb(agent.stdout));
let finalText = '';
const client = new ClientSideConnection(() => ({
  sessionUpdate: async (params) => { finalText += translate(params?.update ?? {}) || ''; },
  // The runtime relays its exec approvals here. Answer from the SAME broker that gates every other
  // tool call, and only ever with an optionId the runtime actually offered (src/acp/permission-relay.ts):
  // an unrecognized id resolves to deny in src/acp/translator.ts, which is a silent deny, not a decision.
  requestPermission: async (request) => {
    const options = request?.options ?? [];
    const idOf = (...wanted) => options.find((o) => wanted.includes(o.optionId))?.optionId;
    const deny = idOf('deny') ?? 'deny';
    const allow = idOf('allow-once', 'allow-always') ?? 'allow-once';
    const call = request?.toolCall ?? {};
    const ok = await gateAllows(
      call._meta?.toolName ?? call.kind ?? 'exec',
      call.rawInput ?? {},
      { sessionId: request?.sessionId, sessionKey: SESSION },
    );
    return { outcome: { outcome: 'selected', optionId: ok ? allow : deny } };
  },
}), stream);

const shutdown = (code) => { try { agent.kill(); } catch {} process.exit(code); };
setTimeout(() => { emit({ t: 'error', message: 'neleus runtime turn timeout' }); shutdown(1); }, Number(process.env.NELEUS_RUNTIME_TURN_TIMEOUT_MS || 600000));

try {
  const promptText = (await readPrompt()).trim();
  await client.initialize({
    protocolVersion: PROTOCOL_VERSION,
    // Advertise only what this client implements: it answers sessionUpdate and requestPermission, nothing else.
    // A true here invites the runtime to call fs/* or terminal/* methods that would fail mid-turn.
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: 'neleus-brain', version: '1.0.0' },
  });
  // `_meta.sessionKey` pins the ACP session to a KNOWN gateway session key (src/acp/session-mapper.ts),
  // which is the only handle `sessions.patch` accepts.
  const session = await client.newSession({
    cwd: CWD, mcpServers: [],
    ...(SESSION ? { _meta: { sessionKey: SESSION } } : {}),
  });
  emit({ t: 'session', id: session.sessionId });
  if (MODEL) await pinModel();
  // Cancel = ACP session/cancel → translator.cancelSessionWork → the gateway's own chat.abort, so the
  // GATEWAY-side turn stops too (killing this bridge alone would leave the daemon generating headless).
  // The runtime then resolves prompt() with stopReason 'cancelled' and the normal done path runs. The
  // 5s backstop covers a wedged runtime only; the brain's tree-kill is the last resort above that.
  let cancelBackstop = null;
  cancelTurn = () => {
    if (cancelBackstop) return;
    process.stderr.write('[bridge] cancel requested — sending session/cancel\n');
    try { client.cancel({ sessionId: session.sessionId }); } catch {}
    cancelBackstop = setTimeout(() => { emit({ t: 'done', subtype: 'cancelled', text: finalText }); shutdown(0); }, 5000);
    cancelBackstop.unref?.();
  };
  if (cancelRequested) cancelTurn();
  const resp = await client.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: promptText }] });
  if (cancelBackstop) clearTimeout(cancelBackstop);
  emit({ t: 'done', subtype: resp.stopReason, text: finalText });
  shutdown(0);
} catch (err) {
  const message = String(err?.message || err);
  process.stderr.write(`[bridge] ${message}\n`);
  emit({ t: 'error', message });
  shutdown(1);
}

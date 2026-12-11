/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus runtime gate — the vendored runtime's tool wall, re-pointed at the brain's broker.
//
// The id is `neleus-deny-policy` on purpose: the vendored runtime installs its built-in wall only
// when no plugin with that id is registered, so loading this plugin first makes it the one wall.
// Keep the id in sync with src/neleus-boot-register.ts.
//
// Every decision is delegated to the Neleus broker over HTTP. FAIL CLOSED: anything other than an
// explicit `{"decision":"allow"}` from the gate — bad status, network error, timeout, unparseable
// body, missing env — blocks the call. A gate we cannot reach is never a gate that allows.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

// Sized to cover the broker's operator-approval window (set by the brain via NELEUS_RUNTIME_GATE_TIMEOUT_MS
// = APPROVAL_TIMEOUT_MS + margin), so a gated WRITE that waits on a human click is decided by the broker,
// not aborted by a short fetch timeout. Default 130000 (a standalone/dev load with no brain env). An
// auto-allow/deny still returns in <100ms — this ceiling only matters for a call actually awaiting approval.
const GATE_FETCH_TIMEOUT_MS = Number(process.env.NELEUS_RUNTIME_GATE_TIMEOUT_MS || 130000);
// Kept just above the fetch budget, so the broker call — not the host's hook timeout — is what fails, and
// the model gets our reason instead of an opaque host-level abort. (before_tool_call honors this verbatim;
// the runtime imposes no lower ceiling — verified against the fork's hook runner.)
const GATE_HOOK_TIMEOUT_MS = GATE_FETCH_TIMEOUT_MS + 5000;

const blocked = (reason) => ({ block: true, blockReason: `NELEUS gate: ${reason}` });

// The listener on the gate URL must prove it is the brain that spawned this gateway BEFORE it receives the gate
// token, a tool call or its parameters, and before its verdict counts. An orphaned gateway outlives its brain,
// and whoever binds the brain's port next would otherwise collect the token and answer "allow". The proof: a
// fresh random challenge on GET /api/health, answered with HMAC-SHA256(gate token, purpose + challenge). Only
// the brain holds the token, which never crosses the wire here. Same contract as
// packages/shared/brain-loopback.cjs brainProofHeaders (purpose "gate"); a guard test holds the two
// in step. Returns null when proven, else the reason.
const PROOF_FETCH_TIMEOUT_MS = 3000;
export async function proveGateBrain(url, token) {
  let origin;
  try { origin = new URL(url).origin; } catch { return "the gate URL is not a URL"; }
  const challenge = randomBytes(16).toString("hex");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROOF_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${origin}/api/health`, { headers: { "x-neleus-brain-challenge": challenge }, signal: controller.signal });
    await res.arrayBuffer().catch(() => {});
    const expected = createHmac("sha256", String(token)).update(`neleus-brain-proof-v1:gate:${challenge}`).digest("hex");
    const given = Buffer.from(String(res.headers.get("x-neleus-brain-gate-proof") || ""));
    const want = Buffer.from(expected);
    if (res.status === 200 && given.length === want.length && timingSafeEqual(given, want)) return null;
    return "the listener on the gate URL did not prove it is this gateway's brain (nothing was sent)";
  } catch (err) {
    return `brain unreachable (${String(err?.message || err)})`;
  } finally {
    clearTimeout(timer);
  }
}

/** Ask the brain's broker whether this tool call may run. Exported for tests. */
export async function gateDecision(event, ctx) {
  const url = process.env.NELEUS_RUNTIME_GATE_URL;
  const token = process.env.NELEUS_RUNTIME_GATE_TOKEN;
  if (!url || !token) {
    return blocked("NELEUS_RUNTIME_GATE_URL/TOKEN not set; refusing to run ungated.");
  }
  const unproven = await proveGateBrain(url, token);
  if (unproven) return blocked(`${unproven}; call denied.`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GATE_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Neleus-Gate-Token": token },
      body: JSON.stringify({
        tool: event?.toolName,
        input: event?.params ?? {},
        ctx: {
          runId: ctx?.runId,
          agentId: ctx?.agentId,
          sessionId: ctx?.sessionId,
          sessionKey: ctx?.sessionKey,
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return blocked(`broker returned HTTP ${res.status}; call denied.`);
    }
    const body = await res.json();
    if (body?.decision === "allow") {
      return undefined;
    }
    return blocked(body?.reason || `denied ${event?.toolName ?? "tool"}.`);
  } catch (err) {
    return blocked(`broker unreachable (${String(err?.message || err)}); call denied.`);
  } finally {
    clearTimeout(timer);
  }
}

// System-context injection. before_prompt_build lets a plugin append to the agent
// SYSTEM prompt (appendSystemContext) — the true system position the agent runtime otherwise lacks.
// The brain decides WHAT crosses (per-turn, via the pinned gate entry); this hook only ferries it.
// ADVISORY + FAIL-OPEN by design, the opposite polarity of gateDecision above: enforcement is the
// before_tool_call wall, and a brain that returns nothing (or is unreachable for this call) must
// degrade to "no extra context", never to a blocked turn. Short timeout for the same reason.
const PROMPT_FETCH_TIMEOUT_MS = 3000;
export async function promptContextDecision(_event, ctx) {
  const url = process.env.NELEUS_RUNTIME_GATE_URL;
  const token = process.env.NELEUS_RUNTIME_GATE_TOKEN;
  if (!url || !token) return undefined; // ungated load: nothing to inject, and never a block from here
  if (await proveGateBrain(url, token)) return undefined; // an unproven listener gets nothing and gives nothing
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROMPT_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url.replace(/runtime-gate$/, "runtime-gate-prompt"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Neleus-Gate-Token": token },
      body: JSON.stringify({
        ctx: {
          runId: ctx?.runId,
          agentId: ctx?.agentId,
          sessionId: ctx?.sessionId,
          sessionKey: ctx?.sessionKey,
        },
      }),
      signal: controller.signal,
    });
    if (!res.ok) return undefined;
    const body = await res.json();
    const append = typeof body?.append === "string" ? body.append.trim() : "";
    return append ? { appendSystemContext: append } : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

// belt — the wall's own answer is schema-checked at its boundary. gateDecision's
// contract is exactly `undefined` (allow) or `{ block: true, blockReason: string }` (deny).
// Invariant: anything that is not the exact contract converts to a DENY here, so an edit of this
// file that changes the verdict's shape fails closed. The vendored runtime applies the same rule to
// every gate plugin's verdict; the two layers are independent.
export const assertGateVerdict = (v) => {
  if (v === undefined) return undefined;
  if (v && v.block === true && typeof v.blockReason === "string") return v;
  let shape;
  try { shape = JSON.stringify(v)?.slice(0, 120); } catch { shape = String(v); }
  return blocked(`gate produced a malformed verdict (${shape}); failing closed.`);
};
const gatedBeforeToolCall = async (event, ctx) => assertGateVerdict(await gateDecision(event, ctx));

// Plain ESM object, no SDK import: the loader accepts `{ id, register }` as-is
// (src/plugins/loader.ts, resolvePluginModuleExport).
export default {
  id: "neleus-deny-policy",
  register(api) {
    // The hook registers with an explicit, finite timeoutMs; a timeout denies.
    api.on("before_tool_call", gatedBeforeToolCall, { timeoutMs: GATE_HOOK_TIMEOUT_MS });
    api.on("before_prompt_build", promptContextDecision, { timeoutMs: PROMPT_FETCH_TIMEOUT_MS + 2000 });
  },
};

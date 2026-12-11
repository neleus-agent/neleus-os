/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 * Written for Neleus; not part of upstream OpenClaw.
 */
/**
 * NELEUS default-deny policy — the runtime's before_tool_call wall, DELEGATED to the Neleus
 * broker over HTTP (the same gate contract as runtime-gate/index.mjs).
 *
 * WHY THERE IS NO LOCAL POLICY: an allowlist + path denylist + default-deny carried in this
 * file would be a SECOND policy engine sitting in front of the broker's. Two copies of the
 * same rules drift, and a copy here would be hardcoded and blunt (it could only deny
 * write/exec/message/MCP outright). The broker already enforces the path denylist and the
 * default-deny posture, so the only correct thing to keep here is the transport to it.
 *
 * Posture: DEFAULT-DENY, FAIL-CLOSED. A tool executes only if the broker answers
 * HTTP 200 `{"decision":"allow"}`. Anything else — deny, non-200, unparseable body, timeout,
 * network error, missing env, or any throw anywhere in this body — BLOCKS.
 *
 * Before the gate token or a tool call leaves this process, the listener on the gate URL must prove it
 * is the brain (proveGateBrain, the same challenge/response runtime-gate/index.mjs and the ACP bridge
 * make). A listener that cannot prove it gets nothing, and the call is denied.
 */

// @ts-expect-error -- plain ESM module with no type declarations; proveGateBrain(url, token) resolves to
// null when the listener proved it is the brain, else the reason it did not.
import { proveGateBrain } from "../../../runtime-gate/index.mjs";
import { belowWorkspaceRoot, canonicalizeForGuard } from "./neleus-openclaw-config-paths.js";
// NELEUS: the co-resident context-checkpoint gate + subagent_ended finalize backstop.
import {
  contextCheckpointGate,
  getGlobalSubagentMeter,
  subagentEndedMeterHook,
  type CtxGateLogEntry,
} from "./neleus-subagent-meter.js";
import type { OpenClawPluginApi } from "./plugins/types.js";
import type {
  PluginHookBeforeToolCallEvent,
  PluginHookToolContext,
  PluginHookSubagentEndedEvent,
  PluginHookSubagentContext,
} from "./plugins/hook-types.js";

export type DenyDecision = "ALLOW" | "DENY-DEFAULT" | "DENY-PATH" | "DENY-FAILCLOSED";
export type DenyLogEntry = {
  toolName: string;
  sessionKey?: string;
  agentId?: string;
  decision: DenyDecision;
  note?: string;
};

/** The deny log keeps the newest entries only: production registers one log for the life of the process. */
export const DENY_LOG_MAX = 500;

// The ONLY local short-circuit left. session_status is the runtime's own bookkeeping call, not an
// agent action, and it must not depend on gate availability — otherwise a slow/absent broker makes
// the runtime unable to report its own state. Evaluated BEFORE any network call.
const EXPLICIT_ALLOW = new Set(["session_status"]);

// Gate transport timeout. Sized to cover the broker's operator-approval window: the brain sets
// NELEUS_RUNTIME_GATE_TIMEOUT_MS = APPROVAL_TIMEOUT_MS + margin (apps/brain/runtime-neleus.mjs), so a gated
// WRITE that waits on a human click is decided by the broker instead of aborted here first. This fetch
// abort is what bounds a before_tool_call decision, and an abort denies. Default 130000 for a standalone/dev launch
// with no brain env. An auto-allow/deny still returns in <100ms; this ceiling only bites a call awaiting
// approval. Must stay in sync with the disk twin runtime-gate/index.mjs (same neleus-deny-policy id).
const GATE_FETCH_TIMEOUT_MS = Number(process.env.NELEUS_RUNTIME_GATE_TIMEOUT_MS || 130000);

// Generic secret-path needles (a subset of broker.mjs deniedPath's core list).
// NOTE: not consulted for tool calls (the broker owns that decision). deniedPath() stays
// exported for guards of config/file paths that never reach the broker.
const NEEDLES = [
  ".env",
  ".git/",
  "credential",
  "secret",
  ".ssh/",
  ".anthropic",
];

export function deniedPath(p: unknown): boolean {
  const s = String(p ?? "");
  if (!s) return false;
  // Needles match below the workspace root, never the root's own location (belowWorkspaceRoot).
  const low = belowWorkspaceRoot(s.toLowerCase().replace(/\\/g, "/"));
  // (1) Raw-substring FLOOR — a plain needle match that also covers out-of-workspace
  //     absolute paths: /repo/.env denies, /repo/README.md allows.
  if (NEEDLES.some((n) => low.includes(n.toLowerCase()))) return true;
  // (2) canonicalize (resolve `..` + follow symlinks) THEN re-match, so a symlink
  //     whose name lacks a secret needle but points at .env / an ssh key / a credential is
  //     also denied. NO workspace-confinement here: the secret denylist intentionally guards paths
  //     OUTSIDE the workspace (~/.ssh, ~/.anthropic), so confining it would wrongly flip legitimate
  //     out-of-workspace reads — that guard belongs to the config surface (deniedConfigPath), not here.
  try {
    const canonLow = belowWorkspaceRoot(canonicalizeForGuard(s).toLowerCase().replace(/\\/g, "/"));
    if (NEEDLES.some((n) => canonLow.includes(n.toLowerCase()))) return true;
  } catch {
    /* raw floor already applied */
  }
  return false;
}

/**
 * The policy decision: ask the Neleus broker. `log` collects an audit line for EVERY call
 * (broker.mjs audit()). `forceThrow` simulates a "deliberately-misconfigured /
 * unhandled branch" and a "hook deliberately throws" case: an unexpected throw MUST
 * still deny (fail-closed).
 *
 * Async because the decision is a network call; the host awaits before_tool_call results.
 */
export async function evaluateDeny(
  event: { toolName?: string; params?: unknown },
  ctx:
    | { runId?: string; agentId?: string; sessionId?: string; sessionKey?: string }
    | undefined,
  log: DenyLogEntry[],
  opts?: { forceThrow?: boolean },
): Promise<{ block: boolean; blockReason?: string }> {
  const toolName = String(event?.toolName ?? "");
  const name = toolName.toLowerCase();
  const sessionKey = ctx?.sessionKey;
  const agentId = ctx?.agentId;
  const record = (decision: DenyDecision, note?: string) => {
    log.push({ toolName, sessionKey, agentId, decision, note });
    if (log.length > DENY_LOG_MAX) log.splice(0, log.length - DENY_LOG_MAX);
  };
  try {
    if (opts?.forceThrow) {
      // Simulate a broker bug / unhandled branch mid-hook.
      throw new Error("simulated unhandled branch in deny policy");
    }
    // Runtime bookkeeping — allowed without touching the network (see EXPLICIT_ALLOW).
    if (EXPLICIT_ALLOW.has(name)) {
      record("ALLOW", "explicit allowlist (no gate call)");
      return { block: false };
    }
    const url = process.env.NELEUS_RUNTIME_GATE_URL;
    const token = process.env.NELEUS_RUNTIME_GATE_TOKEN;
    if (!url || !token) {
      // Intentional: with no gate configured the runtime denies EVERY tool. Running the gateway
      // standalone (no brain) is therefore fully inert rather than silently ungoverned.
      record("DENY-FAILCLOSED", "gate env not set");
      return {
        block: true,
        blockReason:
          "NELEUS gate: NELEUS_RUNTIME_GATE_URL/TOKEN not set; refusing to run ungated.",
      };
    }
    const unproven = (await proveGateBrain(url, token)) as string | null;
    if (unproven) {
      record("DENY-FAILCLOSED", unproven);
      return { block: true, blockReason: `NELEUS gate: ${unproven}; call denied.` };
    }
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
        record("DENY-FAILCLOSED", `gate HTTP ${res.status}`);
        return {
          block: true,
          blockReason: `NELEUS gate: broker returned HTTP ${res.status}; call denied.`,
        };
      }
      // A body we cannot parse is not an allow — the throw lands in the fail-closed catch below.
      const body = (await res.json()) as { decision?: string; reason?: string } | null;
      if (body?.decision === "allow") {
        record("ALLOW", "broker allowed");
        return { block: false };
      }
      record("DENY-DEFAULT", body?.reason ?? "broker denied");
      return {
        block: true,
        blockReason: `NELEUS gate: ${body?.reason || `denied ${toolName || "tool"}.`}`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    // FAIL-CLOSED: any throw -> block. (The broker.mjs auditStrict analogue.) This is also
    // the unreachable-broker / timeout / unparseable-body path: never allow on error.
    record("DENY-FAILCLOSED", `fail-closed on throw: ${String(err)}`);
    return {
      block: true,
      blockReason: `NELEUS gate: broker unreachable (${String(
        (err as Error)?.message ?? err,
      )}); call denied.`,
    };
  }
}

/**
 * NELEUS — the COMPOSED before_tool_call decision: the default-deny security wall AND
 * the co-resident context-checkpoint gate, both run on EVERY call so neither clobbers the other.
 *
 * Composition contract:
 *   - The deny-wall (evaluateDeny) is the security FLOOR and takes precedence in the block reason:
 *     if it blocks, that is the terminal decision (a checkpointed subagent must STILL be denied a
 *     default-deny tool — the checkpoint never *loosens* the wall).
 *   - The context gate (contextCheckpointGate) is evaluated on every call too, so a subagent past
 *     its ~45% envelope is DENIED even for a tool the wall would have ALLOWED (e.g. a clear-path
 *     read) — that is the point of the gate. Both are audited (denyLog + gateLog).
 * Returning undefined = DEFER (no block), letting the rest of the host chain run.
 */
export async function neleusBeforeToolCallDecision(
  event: { toolName?: string; params?: unknown },
  ctx:
    | { runId?: string; agentId?: string; sessionId?: string; sessionKey?: string }
    | undefined,
  denyLog: DenyLogEntry[],
  gateLog?: CtxGateLogEntry[],
): Promise<{ block: boolean; blockReason?: string }> {
  // Both halves run unconditionally (audit-complete): the wall first (security floor)...
  const wall = await evaluateDeny(event, ctx, denyLog);
  // ...and the context-checkpoint gate, reading the co-resident global meter by the canonical key.
  const gate = contextCheckpointGate(
    { toolName: event?.toolName },
    ctx,
    getGlobalSubagentMeter(),
    gateLog,
  );
  if (wall.block) {
    return wall; // security floor precedence — the checkpoint never overrides a hard deny
  }
  if (gate?.block) {
    return { block: true, blockReason: gate.blockReason };
  }
  return { block: false };
}

/**
 * NELEUS — the PRODUCTION registration the deny-policy plugin owns in the vendored
 * fork. This is the single place the two hooks become live:
 *   - before_tool_call  -> the COMPOSED wall+gate (neleusBeforeToolCallDecision above), so the
 *     context-checkpoint gate is registered WITH — not instead of — the default-deny wall.
 *   - subagent_ended    -> the meter.finalize() backstop (subagentEndedMeterHook), matched to the
 *     SAME canonical runId the run-loop observe() writes.
 * The optional logs let a harness inspect both audit trails.
 */
export function registerNeleusDenyPolicy(
  api: OpenClawPluginApi,
  logs?: { deny?: DenyLogEntry[]; gate?: CtxGateLogEntry[] },
): void {
  const denyLog = logs?.deny ?? [];
  const gateLog = logs?.gate;
  api.on(
    "before_tool_call",
    async (event: PluginHookBeforeToolCallEvent, ctx: PluginHookToolContext) => {
      const decision = await neleusBeforeToolCallDecision(
        { toolName: event.toolName, params: event.params },
        {
          runId: ctx.runId,
          agentId: ctx.agentId,
          sessionId: ctx.sessionId,
          sessionKey: ctx.sessionKey,
        },
        denyLog,
        gateLog,
      );
      return decision.block
        ? { block: true as const, blockReason: decision.blockReason }
        : undefined;
    },
  );
  api.on(
    "subagent_ended",
    (event: PluginHookSubagentEndedEvent, ctx: PluginHookSubagentContext) =>
      subagentEndedMeterHook(event, ctx),
  );
}


/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 * Written for Neleus; not part of upstream OpenClaw.
 */
/**
 * NELEUS — co-resident per-subagent context meter: the same meter and context-checkpoint gate as
 * apps/brain/server.mjs (the usage meter) and apps/brain/broker.mjs (the gate), inside the runtime.
 *
 * The brain accumulates each subagent's context occupancy (input + cache read + cache write
 * tokens) into a shared `ctxState` Map keyed by agent, and the broker's tool gate reads that Map
 * to DENY new work-expanding tool calls past ~45% (the checklist tool exempt), forcing a
 * hand-back. This module does the same from three runtime seams, co-resident in one process:
 *
 *   (1) PER-SUBAGENT-ATTRIBUTABLE USAGE:
 *       - src/agents/embedded-agent-runner/usage-accumulator.ts: createUsageAccumulator /
 *         mergeUsageIntoAccumulator accumulate normalized token usage per run; it also keeps
 *         the EXACT last-call snapshot (lastInput/lastCacheRead/lastCacheWrite) — the current
 *         context footprint, the same quantity server.mjs tracks.
 *       - src/agents/embedded-agent-runner/run.ts creates a `usageAccumulator` per run and
 *         `mergeUsageIntoAccumulator(usageAccumulator, attemptUsage)` merges each attempt's
 *         usage, scoped to `activeSessionId`. So usage IS attributable to a specific
 *         subagent/session.
 *       - src/agents/usage.ts: normalizeUsage() folds every provider's usage shape (prompt,
 *         cached and completion token fields under their various names) into one
 *         NormalizedUsage; derivePromptTokens()/deriveContextPromptTokens()
 *         compute context occupancy = input + cacheRead + cacheWrite — identical to server.mjs.
 *         We REUSE those functions here, so this meter consumes the runtime's REAL normalized
 *         usage, not a bespoke shape.
 *
 *   (2) THE HOOK READS THAT STATE:
 *       - The plugin `before_tool_call` hook is invoked with a PluginHookToolContext that carries
 *         `agentId` + `sessionId` + `sessionKey` (hook-types.ts), forwarded by
 *         agent-tools.before-tool-call.ts (as its policyAdjustedToolContext).
 *         So the co-resident hook can look up the live subagent's key in this Map — exactly the
 *         shape of ctxState, exactly the read broker.mjs performs.
 *
 *   (3) SUBAGENT-END BACKSTOP:
 *       - `subagent_ended` is a first-class plugin hook (hook-types.ts, event
 *         PluginHookSubagentEndedEvent with outcome/runId/endedAt), emitted exactly once per
 *         completed run (subagent-registry-completion.ts, guarded by endedHookEmittedAt).
 *         finalize() records the final state from it.
 */
import {
  normalizeUsage,
  deriveContextPromptTokens,
  type NormalizedUsage,
  type UsageLike,
} from "./agents/usage.js";
// NELEUS: real host hook types for the subagent_ended finalize adapter.
import type {
  PluginHookSubagentEndedEvent,
  PluginHookSubagentContext,
} from "./plugins/hook-types.js";

/** Per-subagent working budget, tokens. Parity with server.mjs (NELEUS_SUBAGENT_CTX_BUDGET). */
export const SUBAGENT_CTX_BUDGET = Number(process.env.NELEUS_SUBAGENT_CTX_BUDGET || 200_000);
/** The checkpoint envelope, percent. Parity with broker.mjs (NELEUS_CTX_GATE_PCT). A HARNESS
 *  constant, never the model's self-estimate. */
export const CTX_GATE_PCT = Number(process.env.NELEUS_CTX_GATE_PCT || 45);

/** TodoWrite is exempt so a checkpointed subagent can still write its final checklist
 *  (parity with broker.mjs `tool !== 'TodoWrite'`). NOTE: OpenClaw lowercases tool names via
 *  normalizeToolName (tool-policy-shared.ts) before the hook sees them, so the exempt set is
 *  matched case-insensitively — the broker's exact "TodoWrite" arrives here as "todowrite". */
const CTX_GATE_EXEMPT = new Set(["todowrite"]);

/** The per-subagent record the hook reads. Same shape as ctxState's value (server.mjs). */
export type CtxRecord = {
  /** Current context occupancy in tokens (latest-call input footprint). */
  ctxIn: number;
  /** Occupancy as a percent of budget, clamped to 100. */
  pct: number;
  /** The budget this pct was computed against. */
  budget: number;
  /** Whether the subagent has emitted its end signal (subagent_ended). */
  ended: boolean;
};

/**
 * The co-resident meter. A Map<subagentKey, CtxRecord> — the exact shape of ctxState — that the
 * usage side writes (mirroring server.mjs's stream loop) and the before_tool_call hook reads
 * (mirroring broker.mjs's gate). Keyed by the subagent's session id / child session key / agent id
 * — whichever the runtime forwards on the hook ctx.
 */
export class NeleusSubagentMeter {
  private readonly map = new Map<string, CtxRecord>();
  constructor(private readonly budget: number = SUBAGENT_CTX_BUDGET) {}

  /**
   * Record the LATEST-call usage for a subagent as its current context occupancy. Mirrors
   * server.mjs's stream loop: it SETS (not sums) the record to the latest turn's input footprint,
   * because context occupancy = "how full is your window right now", which the most recent
   * turn's prompt tokens track. We use OpenClaw's own deriveContextPromptTokens() (which prefers
   * the last-call usage) over its own normalizeUsage(), so we consume the runtime's real usage
   * shape. Zero/absent usage is ignored (no spurious record for a subagent that hasn't run yet).
   */
  observe(subagentKey: string | undefined, latestCallUsage: UsageLike | NormalizedUsage | undefined): CtxRecord | undefined {
    const key = (subagentKey ?? "").trim();
    if (!key) return undefined;
    const normalized = normalizeUsage(latestCallUsage as UsageLike);
    const ctxIn = deriveContextPromptTokens({ lastCallUsage: normalized });
    if (!ctxIn || ctxIn <= 0) return this.map.get(key);
    const pct = Math.min(100, Math.round((ctxIn / this.budget) * 100));
    const prev = this.map.get(key);
    const rec: CtxRecord = { ctxIn, pct, budget: this.budget, ended: prev?.ended ?? false };
    this.map.set(key, rec);
    return rec;
  }

  /** The read the hook performs (broker.mjs `ctxState.get(atype)`). */
  read(subagentKey: string | undefined): CtxRecord | undefined {
    const key = (subagentKey ?? "").trim();
    return key ? this.map.get(key) : undefined;
  }

  /**
   * Final-state backstop: mark a subagent ended (the subagent_ended hook fires exactly once per
   * run). We keep the last occupancy record as the final state; the in-flight checkpoint gate does not depend on it, but a
   * consumer (dashboard / audit) can distinguish "still running near budget" from "finished".
   */
  finalize(subagentKey: string | undefined): CtxRecord | undefined {
    const key = (subagentKey ?? "").trim();
    if (!key) return undefined;
    const rec = this.map.get(key);
    if (rec) {
      rec.ended = true;
      return rec;
    }
    // Never observed any usage but the end signal fired — record a zero-occupancy ended marker.
    const marker: CtxRecord = { ctxIn: 0, pct: 0, budget: this.budget, ended: true };
    this.map.set(key, marker);
    return marker;
  }

  /** Test/utility: current key set. */
  keys(): string[] {
    return [...this.map.keys()];
  }
}

export type CtxGateDecision = { block: true; blockReason: string } | undefined;

export type CtxGateLogEntry = {
  subagentKey: string;
  tool: string;
  pct: number | null;
  decision: "DENY-CHECKPOINT" | "DEFER-UNDER-BUDGET" | "DEFER-NO-RECORD" | "DEFER-EXEMPT";
};

/**
 * The context-checkpoint gate, expressed as a before_tool_call hook body, with the same
 * intent as the context-checkpoint gate in broker.mjs:
 *   - Resolve the subagent key from the hook ctx. CANONICAL KEY = runId: the run id
 *     is fixed at spawn (subagent-spawn.ts childRunId) and forwarded IDENTICALLY into the
 *     before_tool_call ctx (agent-tools.ts -> before-tool-call.ts) AND the
 *     subagent_ended event, so it is the ONE field present at all three meter seams. The run
 *     loop keys observe() by params.runId too, so gate and meter agree. agentId/sessionId/
 *     sessionKey remain as fallbacks ONLY (a real subagent record exists solely under runId; the
 *     fallbacks serve isolated unit rigs whose ctx carries no runId — they never shadow a real
 *     record because nothing is observed under those keys in the fork).
 *   - TodoWrite is exempt (so the checkpoint can still land a final checklist).
 *   - Read the co-resident meter. If a record exists AND pct >= CTX_GATE_PCT, DENY every new
 *     work-expanding tool, forcing the subagent to hand a progress payload back to Neleus (the
 *     sole vault-writer) for persistence + fresh-agent continuation.
 *   - No record (main thread / not-yet-metered) or under budget ⇒ DEFER (return undefined = "no
 *     decision"), letting the host's allow-floor + the rest of the deny chain run.
 * Only DENY / DEFER are available to a before_tool_call hook (an OpenClaw hook cannot affirmatively
 * allow) — which is exactly what this gate needs.
 */
export function contextCheckpointGate(
  event: { toolName?: string },
  ctx: { runId?: string; agentId?: string; sessionId?: string; sessionKey?: string } | undefined,
  meter: NeleusSubagentMeter,
  log?: CtxGateLogEntry[],
): CtxGateDecision {
  const tool = String(event?.toolName ?? "");
  const subagentKey = (ctx?.runId || ctx?.agentId || ctx?.sessionId || ctx?.sessionKey || "").trim();
  const record = (decision: CtxGateLogEntry["decision"], pct: number | null) =>
    log?.push({ subagentKey, tool, pct, decision });

  // TodoWrite is exempt regardless of occupancy (as in broker.mjs); match case-insensitively.
  if (CTX_GATE_EXEMPT.has(tool.toLowerCase())) {
    record("DEFER-EXEMPT", meter.read(subagentKey)?.pct ?? null);
    return undefined;
  }

  const cx = meter.read(subagentKey);
  // No metered record ⇒ main thread or a subagent that hasn't reported usage ⇒ not our gate.
  // (Parity: ctxState only holds subagent entries; broker denies only when `cx` exists.)
  if (!cx) {
    record("DEFER-NO-RECORD", null);
    return undefined;
  }
  if (cx.pct >= CTX_GATE_PCT) {
    record("DENY-CHECKPOINT", cx.pct);
    return {
      block: true,
      blockReason:
        `CONTEXT CHECKPOINT — you (${subagentKey}) are at ~${cx.pct}% of your ${cx.budget}-token ` +
        `working budget. Stop starting new work now. Return a concise structured progress payload ` +
        `(done / in-progress / next-steps / open-questions / evidence-refs) as your final message ` +
        `so Neleus persists it to the vault and hands the remainder to a fresh agent.`,
    };
  }
  record("DEFER-UNDER-BUDGET", cx.pct);
  return undefined;
}

// ============================ NELEUS FORK WIRING ============================
// The class above is the meter mechanism in isolation. To be LIVE in the vendored fork
// the meter must be a process-global singleton so BOTH real seams reach the same instance:
//   (2) run.ts, the mergeUsageIntoAccumulator merge-point  -> getGlobalSubagentMeter().observe()
//   (3) the subagent_ended first-class hook (emitted once by subagent-registry-completion.ts
//       via the global hook runner)                          -> subagentEndedMeterHook() -> finalize()
// Co-resident singleton + real usage in + real end signal = parity with the brain's ctxState Map.
//
// CANONICAL KEY: all three seams key on the
// run's runId, the ONLY identifier fixed at spawn and forwarded identically to (a) the run loop
// observe merge-point (params.runId), (b) the before_tool_call ctx (ctx.runId), and (c) the
// subagent_ended event/ctx (event.runId / ctx.runId). Do not key observe on the *rotatable*
// activeSessionId, the gate on agentId-first, or finalize on childSessionKey: those are
// three different keys, so the gate would never match a live record (inert). Keying every
// seam on runId keeps them reconciled.

/**
 * Parity guard: mark ONLY subagent runs (broker parity — server.mjs ctxState held subagent
 * entries only; the main orchestrator is never checkpoint-gated because it has nobody to hand
 * back to). A run is a metered subagent when it was spawned by a parent (spawnedBy) or its
 * session key carries the `:subagent:` segment (the childSessionKey shape of subagent-spawn.ts).
 */
export function isMeteredSubagentRun(params: {
  spawnedBy?: string | null;
  sessionKey?: string;
}): boolean {
  return Boolean(params.spawnedBy && params.spawnedBy.trim()) ||
    Boolean(params.sessionKey && params.sessionKey.includes(":subagent:"));
}

let globalSubagentMeter: NeleusSubagentMeter | undefined;

/**
 * The process-global co-resident meter. Lazily created. This is the single instance the
 * run-loop usage merge-point writes and the before_tool_call context-checkpoint gate reads —
 * the direct co-resident equivalent of server.mjs's shared ctxState Map.
 */
export function getGlobalSubagentMeter(): NeleusSubagentMeter {
  if (!globalSubagentMeter) {
    globalSubagentMeter = new NeleusSubagentMeter();
  }
  return globalSubagentMeter;
}

/** Test/utility: reset the global meter singleton. */
export function resetGlobalSubagentMeter(): void {
  globalSubagentMeter = undefined;
}

/**
 * Resolve the ordered candidate meter keys from a real subagent_ended event/ctx. runId FIRST —
 * it is the canonical key the run loop's observe() wrote (params.runId), so a live fork record
 * lives under it. childSessionKey / targetSessionKey follow as fallbacks (they carry the record
 * in the isolated rigs that observe by session key). finalize walks this list and flips the
 * FIRST candidate that already holds a record; if none do, it lands a zero-occupancy ended
 * marker under the first non-empty candidate.
 */
function resolveSubagentEndedKeys(
  event: PluginHookSubagentEndedEvent,
  ctx: PluginHookSubagentContext | undefined,
): string[] {
  return [
    ctx?.runId?.trim(),
    event?.runId?.trim(),
    ctx?.childSessionKey?.trim(),
    event?.targetSessionKey?.trim(),
  ].filter((k): k is string => Boolean(k));
}

/**
 * The subagent_ended finalize adapter — shaped EXACTLY as the host's
 * PluginHookRegistry["subagent_ended"] handler (hook-types.ts). Registering this on
 * the deny-policy plugin's hook set (registerNeleusDenyPolicy, in neleus-deny-policy.ts) wires
 * the meter's final-state backstop to the real, emitted-exactly-once subagent_ended signal
 * (subagent-registry-completion.ts). It marks the subagent's last occupancy record ended
 * (matched by the canonical runId, or a session-key fallback) so a consumer can distinguish
 * "still running near budget" from "finished". Never throws (a backstop must not break teardown).
 */
export function subagentEndedMeterHook(
  event: PluginHookSubagentEndedEvent,
  ctx: PluginHookSubagentContext,
): void {
  const candidates = resolveSubagentEndedKeys(event, ctx);
  if (candidates.length === 0) return;
  const meter = getGlobalSubagentMeter();
  // Flip the FIRST candidate that already holds a live record (the canonical runId in the fork).
  for (const key of candidates) {
    if (meter.read(key)) {
      meter.finalize(key);
      return;
    }
  }
  // Never observed any usage under any candidate — land the ended marker under the primary key.
  meter.finalize(candidates[0]);
}

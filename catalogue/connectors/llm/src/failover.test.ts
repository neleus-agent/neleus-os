/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect } from "vitest";
import { runChain, buildChain, parseFallbackEnv, type AttemptResult } from "./failover.js";

/**
 * Failover orchestration tests. Pure — no network, no gate; the attempt() is a stub.
 * The gate-safety invariant (every hop through clientFor) is proven at the attempt boundary: a stub that
 * returns `skipped:true` (a gate refusal) must NEVER be served and must not stop the chain.
 */

const ok = (provider: string, text = "hi"): AttemptResult => ({
  ok: true, provider, result: { model: `${provider}-model`, text, finishReason: "stop", usage: null },
});
const fail = (provider: string, code: string, skipped = false): AttemptResult => ({
  ok: false, provider, code, message: `${code} on ${provider}`, skipped,
});

// Build a stub attempt() from a map of slug → outcome, recording call order.
function stub(outcomes: Record<string, AttemptResult>) {
  const calls: string[] = [];
  const attempt = async (provider: string) => {
    calls.push(provider);
    return outcomes[provider] ?? fail(provider, "LLM_ERROR");
  };
  return { attempt, calls };
}

describe("buildChain / parseFallbackEnv", () => {
  it("puts primary first and de-duplicates, preserving order", () => {
    expect(buildChain("mistral", ["nvidia", "mistral", "cerebras"])).toEqual(["mistral", "nvidia", "cerebras"]);
  });
  it("parses a comma list, trimming and dropping blanks", () => {
    expect(parseFallbackEnv(" mistral , , cerebras ")).toEqual(["mistral", "cerebras"]);
    expect(parseFallbackEnv(undefined)).toEqual([]);
  });
});

describe("runChain", () => {
  it("serves the primary when it succeeds and does not touch fallbacks", async () => {
    const { attempt, calls } = stub({ mistral: ok("mistral") });
    const out = await runChain(["mistral", "cerebras"], attempt);
    expect(out.ok).toBe(true);
    expect(out.served?.provider).toBe("mistral");
    expect(calls).toEqual(["mistral"]); // fallback never called
    expect(out.attempts).toEqual([]);
  });

  it("fails over to the next provider on a real failure (rate-limit)", async () => {
    const { attempt, calls } = stub({ mistral: fail("mistral", "LLM_RATE_LIMIT"), cerebras: ok("cerebras") });
    const out = await runChain(["mistral", "cerebras"], attempt);
    expect(out.ok).toBe(true);
    expect(out.served?.provider).toBe("cerebras");
    expect(calls).toEqual(["mistral", "cerebras"]);
    expect(out.attempts.map((a) => a.provider)).toEqual(["mistral"]);
  });

  it("SKIPS a gate-refused hop (never serves it) and continues — the load-bearing invariant", async () => {
    // moonshot refused by the sovereignty gate (skipped), mistral then serves.
    const { attempt, calls } = stub({
      moonshot: fail("moonshot", "LLM_SOVEREIGNTY", true),
      mistral: ok("mistral"),
    });
    const out = await runChain(["moonshot", "mistral"], attempt);
    expect(out.ok).toBe(true);
    expect(out.served?.provider).toBe("mistral"); // the refused provider was NOT served
    expect(calls).toEqual(["moonshot", "mistral"]);
    expect(out.attempts[0]).toMatchObject({ provider: "moonshot", code: "LLM_SOVEREIGNTY", skipped: true });
  });

  it("stops on a FATAL code (bad request) — failover cannot help a malformed request", async () => {
    const { attempt, calls } = stub({
      mistral: fail("mistral", "LLM_BAD_REQUEST"),
      cerebras: ok("cerebras"),
    });
    const out = await runChain(["mistral", "cerebras"], attempt);
    expect(out.ok).toBe(false);
    expect(out.error?.code).toBe("LLM_BAD_REQUEST");
    expect(calls).toEqual(["mistral"]); // did NOT try cerebras
  });

  it("exhausts the chain and surfaces the last REAL error over a trailing skip", async () => {
    const { attempt } = stub({
      mistral: fail("mistral", "LLM_RATE_LIMIT"),
      cerebras: fail("cerebras", "LLM_UNCONFIGURED", true), // skipped
    });
    const out = await runChain(["mistral", "cerebras"], attempt);
    expect(out.ok).toBe(false);
    expect(out.error?.code).toBe("LLM_RATE_LIMIT"); // the real failure, not the skip
    expect(out.attempts).toHaveLength(2);
  });

  it("returns a skip reason when every provider was skipped (nothing truly tried)", async () => {
    const { attempt } = stub({
      moonshot: fail("moonshot", "LLM_SOVEREIGNTY", true),
      nvidia: fail("nvidia", "LLM_SOVEREIGNTY", true),
    });
    const out = await runChain(["moonshot", "nvidia"], attempt);
    expect(out.ok).toBe(false);
    expect(out.error?.code).toBe("LLM_SOVEREIGNTY");
  });
});

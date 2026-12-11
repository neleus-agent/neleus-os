/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * In-connector failover — pure orchestration over an ordered provider chain.
 *
 * The connector tries each provider in `chain` in order until one SUCCEEDS. This is DELIBERATELY
 * provider-agnostic: the caller supplies an `attempt(provider, isPrimary)` that already runs each hop
 * through the sovereignty gate (clientFor → providerAllowed + hostAllowed). Keeping the gate INSIDE the
 * attempt — never re-implemented here — is the load-bearing invariant: a failover router is a NEW egress
 * path, and the failure to avoid is exactly a new path that skips the guard. So this file makes NO network
 * call and knows NOTHING about provider scopes or hosts; it only sequences attempts and classifies outcomes.
 *
 * Semantics:
 *  - `skipped` outcomes (gate refusal / unconfigured / paid-blocked-before-call) are NOT failures — the
 *    provider was never really tried; we move on and they never count as the served result.
 *  - a real call failure (rate-limit, timeout, upstream, auth, not-found) records as `lastError` and we
 *    move to the next provider.
 *  - a FATAL code (the request itself is malformed) stops the chain — trying another vendor can't help.
 */
import type { ChatResult } from "./client/openai.js";

export type AttemptResult =
  | { ok: true; provider: string; result: ChatResult }
  | { ok: false; provider: string; code: string; message: string; skipped: boolean };

export interface AttemptRecord {
  provider: string;
  ok: false;
  code: string;
  message: string;
  skipped: boolean;
}

export interface ChainOutcome {
  ok: boolean;
  served?: Extract<AttemptResult, { ok: true }>;
  attempts: AttemptRecord[];
  error?: { code: string; message: string };
}

/** Codes where switching providers cannot help — the request itself is the problem, not the vendor. */
export const FATAL_CODES = new Set(["LLM_BAD_REQUEST"]);

/** De-duplicate a provider chain, preserving order (primary first). */
export function buildChain(primary: string, fallbacks: string[]): string[] {
  return [primary, ...fallbacks].filter((s, i, a) => s && a.indexOf(s) === i);
}

/** Parse a comma-separated LLM_FALLBACK env value into a slug list. */
export function parseFallbackEnv(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

export async function runChain(
  chain: string[],
  attempt: (provider: string, isPrimary: boolean) => Promise<AttemptResult>,
): Promise<ChainOutcome> {
  const attempts: AttemptRecord[] = [];
  let lastError: { code: string; message: string } | null = null;

  for (let i = 0; i < chain.length; i++) {
    const r = await attempt(chain[i], i === 0);
    if (r.ok) return { ok: true, served: r, attempts };

    attempts.push({ provider: r.provider, ok: false, code: r.code, message: r.message, skipped: r.skipped });
    if (!r.skipped) {
      lastError = { code: r.code, message: r.message };
      if (FATAL_CODES.has(r.code)) break; // request-level failure — failover won't help
    }
  }

  // Surface the most informative error: the last REAL failure, else the last skip reason.
  const last = attempts[attempts.length - 1];
  const chosen =
    lastError ??
    (last ? { code: last.code, message: last.message } : { code: "LLM_NO_PROVIDER", message: "empty provider chain" });
  return { ok: false, attempts, error: chosen };
}

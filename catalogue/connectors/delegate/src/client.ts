/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { readFileSync } from "node:fs";
import brainLoopback from "../../../../packages/shared/brain-loopback.cjs";

// delegate → brain /internal/delegate client (brain-owned sovereign orchestration).
//
// Thin relay: the sovereign runtime model (Neleus) calls the `delegate` tool; this connector POSTs the
// brain, which runs the named specialist as an ADVISORY sovereign sub-turn (read-only, gated) and returns
// its structured payload. The brain URL + gate token arrive via forwarded env (the stdio MCP child inherits
// no process.env), and this connector holds NO authority of its own: it only asks the brain to run a
// sub-turn, which the broker governs end to end.
const DELEGATE_URL = process.env.NELEUS_DELEGATE_URL || `http://127.0.0.1:${process.env.NELEUS_PORT || 4180}/internal/delegate`;

// the gate token arrives as a PATH, not a value, so it is never written into a plaintext runtime config
// at whatever mode the umask gives. Since /internal/* is exempt from the loopback token, that string is
// the entire credential for POST /internal/delegate.
// Same preference order the GRC connector uses (grc-write/src/client.ts): an explicit env value wins
// for an env-only deployment, otherwise read the owner-only file the brain wrote this boot.
//
// Read LAZILY and cached, not at module load: the file is rewritten per brain boot, and a value
// captured at import time would be this process's idea of a token that has since been replaced.
let cachedToken: string | null = null;
function token(): string {
  if (cachedToken !== null) return cachedToken;
  const fromEnv = process.env.NELEUS_DELEGATE_TOKEN?.trim();
  if (fromEnv) return (cachedToken = fromEnv);
  const file = process.env.NELEUS_DELEGATE_TOKEN_FILE;
  if (file) {
    try {
      const t = readFileSync(file, "utf8").trim();
      if (t) return (cachedToken = t);
    } catch { /* falls through to the empty token, which the brain rejects */ }
  }
  // Deliberately NOT throwing: an empty token produces a 403 from the brain's own gate, which is the
  // correct fail-closed answer and keeps the refusal on the side that owns the decision.
  return (cachedToken = "");
}

export interface DelegateResult { ok: boolean; agent?: string; result?: string; error?: string }

// The listener on the delegate URL proves it is the brain that holds this gate token (a fresh challenge answered
// with HMAC(gate token), packages/shared/brain-loopback.cjs proveBrain, purpose "gate") before it receives the
// token or the task. Whoever binds the brain's port while the brain is down cannot answer and gets nothing.
async function proveDelegateBrain(): Promise<void> {
  const u = new URL(DELEGATE_URL);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  const r = await brainLoopback.proveBrain({ host, port, secret: token(), purpose: "gate" });
  if (!r.ok) throw new Error(`the listener on :${port} did not prove it is this gateway's brain (${r.reason}); nothing was sent`);
}

export async function delegate(agent: string, task: string): Promise<DelegateResult> {
  if (!agent?.trim() || !task?.trim()) throw new Error("delegate needs both `agent` and `task`");
  await proveDelegateBrain();
  let res: Response;
  try {
    // A subagent sub-turn can take a while (a full model turn); allow a generous ceiling. The parent turn
    // is awaiting this tool result, so it must resolve — never hang unbounded.
    res = await fetch(DELEGATE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Neleus-Gate-Token": token() },
      body: JSON.stringify({ agent: agent.trim(), task: task.trim() }),
      signal: AbortSignal.timeout(300000),
    });
  } catch (e) {
    const err = e as Error;
    if (err?.name === "TimeoutError" || err?.name === "AbortError") throw new Error(`delegation timed out after 300s (the specialist sub-turn did not finish)`);
    throw new Error(`brain unreachable at ${DELEGATE_URL} — is the Neleus brain running? [${err.message}]`);
  }
  const text = await res.text();
  let json: DelegateResult; try { json = text ? JSON.parse(text) : ({} as DelegateResult); } catch { json = { ok: false, error: text?.slice(0, 200) }; }
  if (!res.ok) throw new Error(`delegate → ${res.status}: ${json?.error || text?.slice(0, 200) || res.statusText}`);
  if (json?.ok === false) throw new Error(json.error || "delegation failed");
  return json;
}

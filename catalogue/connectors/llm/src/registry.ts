/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Provider } from "./providers.js";
import { sidecarGate } from "../../../../packages/shared/sidecar-gate.mjs";

/**
 * Resolve a provider's API key. ENV-FIRST (a key in the root .env wins), then the Neleus provider
 * registry as a fallback, where the key for a provider is data (slug = provider slug).
 * Returns null (not throw) if neither yields a key, so the server can report the provider as "unconfigured"
 * rather than crash — the whole point is that each provider is independently optional.
 */

// This file is bundled into dist/index.js, so import.meta.url is that file: ../../../.. from dist/ is the repository root.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
// NELEUS_SIDECAR_URL is set by the process that starts the connector; the port form remains as fallback.
const SIDECAR = (process.env.NELEUS_SIDECAR_URL || `http://127.0.0.1:${process.env.NELEUS_SIDECAR_PORT || 3001}`).replace(/\/+$/, "");
// The resolve key leaves for a local API (and a provider key is taken from it) only after the listener proves it
// holds this installation's per-boot API secret (<root>/var/sidecar-proof-<port>, packages/shared/sidecar-gate.mjs).
// An unproven listener gets nothing and the lookup yields no key. A passed proof is reused for 10 s, a failed one never.
const ensureSidecarProven = sidecarGate({ root: ROOT, url: SIDECAR });

async function machineKey(): Promise<string | null> {
  const fromEnv = process.env.NELEUS_PROVIDER_RESOLVE_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    const k = (await readFile(path.join(ROOT, "secrets", "provider-resolve-key"), "utf8")).trim();
    return k || null;
  } catch {
    return null;
  }
}

export interface ResolvedKey {
  apiKey: string;
  source: "env" | "registry";
  account?: string;
}

/** The registry lookup is bounded: a sidecar that accepts and never answers must not hang a model call. */
export const REGISTRY_TIMEOUT_MS = 5000;

export async function fromRegistry(slug: string, timeoutMs = REGISTRY_TIMEOUT_MS): Promise<ResolvedKey | null> {
  const key = await machineKey();
  if (!key) return null;
  try {
    await ensureSidecarProven();
    const url = new URL(`${SIDECAR}/api/registry/suppliers/resolve`);
    url.searchParams.set("slug", slug);
    const res = await fetch(url, { headers: { "X-API-Key": key }, signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) {
      const body: any = await res.json();
      const apiKey = body?.data?.account?.key;
      if (apiKey) return { apiKey, source: "registry", account: body.data.account.label };
    }
  } catch {
    /* registry unreachable or too slow: fall through to null */
  }
  return null;
}

/** Resolve a provider key: env (provider.envKey) first, then the registry. null if neither has it. */
export async function resolveKey(provider: Provider): Promise<ResolvedKey | null> {
  const env = (process.env[provider.envKey] ?? "").trim();
  if (env) return { apiKey: env, source: "env" };
  return fromRegistry(provider.slug);
}

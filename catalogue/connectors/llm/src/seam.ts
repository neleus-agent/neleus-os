/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The runtime seam — the two extension points that let Neleus add credential methods and
 * vendor drivers as DATA + a module, without touching the sovereignty gate or the call sites.
 *
 *   AUTH   — "how we get a credential"   → resolveCredential(provider), dispatched on provider.auth
 *   DRIVER — "how we speak to the vendor" → driverFor(provider.driver), a factory from a registry
 *
 * Only `api-key` auth and the `openai` driver are supported. `oauth` / `cli` are declared but not supported:
 * they refuse cleanly, carrying the
 * reason in the payload so it reaches the actor. We build ZERO native drivers
 * and ZERO OAuth here — this module only makes the seam real and leaves the api-key providers unchanged.
 */
import type { Provider } from "./providers.js";
import { resolveKey } from "./registry.js";
import { createClient, type FetchLike, type OpenAiClient } from "./client/openai.js";
import { modelListenerGuard } from "../../../../packages/shared/model-listener-owner.mjs";

// ── AUTH seam ────────────────────────────────────────────────────────────────────────────────────
/** A resolved credential. Today only api-key; the union is where oauth/cli credentials would land. */
export type Credential = { kind: "api-key"; apiKey: string; account?: string; source?: "env" | "registry" };

export type CredentialResult =
  | { ok: true; credential: Credential }
  | { ok: false; code: string; message: string };

/** Resolve a provider's credential per its declared auth method. Refuses unbuilt methods cleanly. */
export async function resolveCredential(p: Provider): Promise<CredentialResult> {
  switch (p.auth) {
    case "api-key": {
      const key = await resolveKey(p);
      if (!key) {
        return { ok: false, code: "LLM_UNCONFIGURED", message: `provider "${p.slug}" has no key — set ${p.envKey} in the root .env (or key it in the provider registry).` };
      }
      return { ok: true, credential: { kind: "api-key", apiKey: key.apiKey, account: key.account, source: key.source } };
    }
    case "oauth":
    case "cli":
      // Not supported: refused, never operated.
      return {
        ok: false,
        code: "LLM_AUTH_UNSUPPORTED",
        message: `provider "${p.slug}" declares auth="${p.auth}", which is not supported. Only api-key auth is supported.`,
      };
    default: {
      // Exhaustiveness guard — a new AuthMethod must add a case, not fall through to fail-open.
      const never: never = p.auth;
      return { ok: false, code: "LLM_AUTH_UNSUPPORTED", message: `unknown auth method "${String(never)}" for provider "${p.slug}".` };
    }
  }
}

// ── DRIVER seam ──────────────────────────────────────────────────────────────────────────────────
/** A driver is a live client that speaks to a provider. Today the OpenAI-compatible client is the only one. */
export type Driver = OpenAiClient;

export interface DriverConfig {
  baseUrl: string;
  credential: Credential;
  timeoutMs: number;
  extraHeaders?: Record<string, string>;
}

export type DriverFactory = (cfg: DriverConfig) => Driver;

// A model server on this machine receives the prompt and the data, so a loopback URL (the local row, or a custom
// row pointed at a local proxy) is called only when every process listening on its port runs as this OS user
// (packages/shared/model-listener-owner.mjs). Anything else is refused before the request, key included, is sent.
const listenerCheck = modelListenerGuard();
export function ownedLoopbackFetch(check: (url: string) => Promise<string | null> = listenerCheck, inner: FetchLike = fetch as unknown as FetchLike): FetchLike {
  return async (url, init) => {
    const refusal = await check(url);
    if (refusal) throw new Error(refusal);
    return inner(url, init);
  };
}

/** The driver registry — the extension point for a future native driver. Keyed by Provider.driver. */
const DRIVERS: Record<string, DriverFactory> = {
  openai: (cfg) => createClient({ baseUrl: cfg.baseUrl, apiKey: cfg.credential.apiKey, timeoutMs: cfg.timeoutMs, extraHeaders: cfg.extraHeaders }, ownedLoopbackFetch()),
};

/** The factory for a driver kind, or undefined if none is registered (caller refuses cleanly). */
export function driverFor(kind: string): DriverFactory | undefined {
  return DRIVERS[kind];
}

export const DRIVER_KINDS = Object.keys(DRIVERS);

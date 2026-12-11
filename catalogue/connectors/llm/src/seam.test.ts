/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { resolveCredential, driverFor, DRIVER_KINDS } from "./seam.js";
import type { Provider, AuthMethod, DriverKind } from "./providers.js";

/**
 * Seam tests. The point of the seam is that unbuilt methods refuse CLEANLY and reachably,
 * not silently — so the load-bearing assertions are the refusals: oauth/cli auth is rejected with the
 * reason in the message, and an unregistered driver returns no factory.
 */

function mkProvider(over: Partial<Provider> = {}): Provider {
  return {
    slug: "test", label: "Test", baseUrl: "https://api.example.com/v1", envKey: "TEST_SEAM_KEY",
    flag: "eu", defaultModel: "m", auth: "api-key" as AuthMethod, driver: "openai" as DriverKind,
    allowedHosts: ["api.example.com"], ...over,
  };
}

const GUARD_ENVS = ["TEST_SEAM_KEY", "NELEUS_PROVIDER_RESOLVE_KEY", "NELEUS_SIDECAR_PORT"];
let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = {};
  for (const k of GUARD_ENVS) { saved[k] = process.env[k]; delete process.env[k]; }
  // Keep this a HERMETIC unit test: point the registry fallback at a closed port so it fast-refuses
  // instead of reaching a running sidecar (an installation may hold a real provider-resolve-key file at its root).
  process.env.NELEUS_SIDECAR_PORT = "9";
});
afterEach(() => { for (const k of GUARD_ENVS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe("auth seam — resolveCredential", () => {
  it("resolves an api-key credential from the env (source=env)", async () => {
    process.env.TEST_SEAM_KEY = "sk-test-123";
    const r = await resolveCredential(mkProvider());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.credential.kind).toBe("api-key");
      expect(r.credential.apiKey).toBe("sk-test-123");
      expect(r.credential.source).toBe("env");
    }
  });

  it("reports LLM_UNCONFIGURED when no key is available (no env, no registry key)", async () => {
    const r = await resolveCredential(mkProvider());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("LLM_UNCONFIGURED");
  });

  it("REFUSES oauth cleanly, naming the reason", async () => {
    const r = await resolveCredential(mkProvider({ auth: "oauth" }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe("LLM_AUTH_UNSUPPORTED");
      expect(r.message).toContain("is not supported");
    }
  });

  it("REFUSES cli auth cleanly (not supported)", async () => {
    const r = await resolveCredential(mkProvider({ auth: "cli" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("LLM_AUTH_UNSUPPORTED");
  });
});

describe("driver seam — driverFor / registry", () => {
  it("registers the openai driver and nothing else (zero native drivers shipped)", () => {
    expect(DRIVER_KINDS).toEqual(["openai"]);
    expect(driverFor("openai")).toBeTypeOf("function");
  });

  it("returns undefined for an unregistered driver (caller refuses cleanly)", () => {
    expect(driverFor("anthropic-native")).toBeUndefined();
    expect(driverFor("")).toBeUndefined();
  });

  it("the openai driver builds a live client with chat + listModels", () => {
    const make = driverFor("openai")!;
    const client = make({ baseUrl: "https://api.example.com/v1", credential: { kind: "api-key", apiKey: "sk" }, timeoutMs: 1000 });
    expect(client.chat).toBeTypeOf("function");
    expect(client.listModels).toBeTypeOf("function");
  });
});

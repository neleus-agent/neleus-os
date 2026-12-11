/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { ENDPOINT_RULE } from "./providers.js";
import { DEFAULT_DRIVING_MODEL, DRIVING_DRIVERS, drivingDriver, gateDrivingModel, gateDrivingProvider, defaultDrivingModel, registerDrivingDriver } from "./sovereignty.js";

// A harness lane as an installed extension would register it: its own model pattern, no provider row.
registerDrivingDriver("harness", { label: "Test harness", providerSlug: null, modelPattern: /^vendor-[a-z0-9][a-z0-9._-]*$/i });

/**
 * Driving-model gate — REFUSAL tests first, because a gate proven
 * only on its allow path is not proven at all. Every branch below that returns `ok: false` has a test.
 * Brain-side reachability (the gate is actually CALLED at model-selection time) is a separate
 * check — unit tests prove the logic is correct, not that it is reachable.
 */

const GATE_ENVS = ["NELEUS_BRAIN_DRIVER", "LLM_PROVIDER_SCOPE", "MISTRAL_BASE_URL", "MISTRAL_ALLOWED_HOSTS", "CUSTOM_BASE_URL", "CUSTOM_ALLOWED_HOSTS", "CUSTOM_API_KEY", "LOCAL_BASE_URL"];
let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = {};
  for (const k of GATE_ENVS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of GATE_ENVS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("driver resolution — fails closed", () => {
  // the unset default is the MOST sovereign lane; a harness lane an extension adds is opt-in via .env.
  it("unset NELEUS_BRAIN_DRIVER → neleus (most sovereign — never a harness lane by accident)", () => {
    expect(drivingDriver()).toBe("neleus");
  });

  it("blank / whitespace → neleus, not empty", () => {
    expect(drivingDriver({ NELEUS_BRAIN_DRIVER: "   " } as NodeJS.ProcessEnv)).toBe("neleus");
  });

  it("an explicit harness lane is honoured — it is a declaration, not a default", () => {
    expect(drivingDriver({ NELEUS_BRAIN_DRIVER: "harness" } as NodeJS.ProcessEnv)).toBe("harness");
  });

  it("returns an unknown value VERBATIM so the gate can refuse it by name (never coerced)", () => {
    expect(drivingDriver({ NELEUS_BRAIN_DRIVER: "openclaw" } as NodeJS.ProcessEnv)).toBe("openclaw");
  });

  it("the core registers the sovereign lane only; an extension adds its lane, nothing else may drive a loop", () => {
    expect(Object.keys(DRIVING_DRIVERS).sort()).toEqual(["harness", "neleus"]);
    expect(DEFAULT_DRIVING_MODEL.harness).toBe("");
  });

  it("registerDrivingDriver refuses to replace a lane, a second registration and a lane with no model pattern", () => {
    const pat = /^x$/;
    expect(() => registerDrivingDriver("neleus", { label: "x", providerSlug: null, modelPattern: pat })).toThrow(/already registered/);
    expect(() => registerDrivingDriver("harness", { label: "x", providerSlug: null, modelPattern: pat })).toThrow(/already registered/);
    expect(() => registerDrivingDriver("Bad Name", { label: "x", providerSlug: null, modelPattern: pat })).toThrow(/lowercase token/);
    expect(() => registerDrivingDriver("nopattern", { label: "x", providerSlug: null } as never)).toThrow(/modelPattern/);
    expect(Object.keys(DRIVING_DRIVERS).sort()).toEqual(["harness", "neleus"]);
  });
});

describe("REFUSALS — the load-bearing half", () => {
  it("REFUSES the runtime by its UPSTREAM name — the supported driver is `neleus`, and a near-miss must not pass", () => {
    const d = gateDrivingModel({ driver: "openclaw", model: "mistral/mistral-large-latest" });
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.code).toBe("DRIVER_UNKNOWN");
  });

  it("REFUSES an unknown driver taken from the ENVIRONMENT, not just an explicit argument", () => {
    process.env.NELEUS_BRAIN_DRIVER = "litellm";
    const d = gateDrivingModel({ model: "vendor-large-1" });
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.code).toBe("DRIVER_UNKNOWN");
  });

  it("REFUSES a model outside a harness lane's pattern — the second ungated egress door", () => {
    for (const m of ["mistral-large-latest", "gpt-4o", "gemini-2.5-pro", "kimi-k2", "llama-3.3-70b"]) {
      const d = gateDrivingModel({ driver: "harness", model: m });
      expect(d.ok, m).toBe(false);
      if (!d.ok) expect(d.code).toBe("MODEL_NOT_ALLOWED_FOR_DRIVER");
    }
  });

  it("REFUSES a model that merely CONTAINS the lane's prefix — the pattern is anchored, not a substring match", () => {
    for (const m of ["not-vendor-large", "mistral/vendor-large-1", " vendor-large-1 x"]) {
      expect(gateDrivingModel({ driver: "harness", model: m }).ok, m).toBe(false);
    }
  });

  it("REFUSES an empty / whitespace / null model instead of falling back to a default", () => {
    for (const m of ["", "   ", null, undefined]) {
      const d = gateDrivingModel({ driver: "harness", model: m });
      expect(d.ok).toBe(false);
      if (!d.ok) expect(d.code).toBe("MODEL_MISSING");
    }
  });
});

describe("allow path", () => {
  it("allows the models a harness lane declares it drives", () => {
    for (const m of ["vendor-large-1", "vendor-small-2", "vendor-mini-4-5-20251001"]) {
      const d = gateDrivingModel({ driver: "harness", model: m });
      expect(d.ok, m).toBe(true);
      if (d.ok) {
        expect(d.model).toBe(m);
        expect(d.providerSlug).toBeNull();
      }
    }
  });

  it("trims the model rather than refusing an otherwise-valid padded value", () => {
    const d = gateDrivingModel({ driver: "harness", model: "  vendor-large-1  " });
    expect(d.ok).toBe(true);
    if (d.ok) expect(d.model).toBe("vendor-large-1");
  });
});

/**
 * The Neleus Runtime lane. This is the one that matters most: the runtime can technically address any
 * vendor it has a key for, so the ONLY thing standing between a Client deployment and reasoning on the
 * wrong continent is the prefix check below. Refusals first, allow path last.
 */
describe("neleus driver — provider resolved from the model prefix", () => {
  it("REFUSES a bare model with no provider prefix — an unqualified name has no destination to gate", () => {
    for (const m of ["mistral-large-latest", "claude-opus-4-8", "gpt-4o"]) {
      const d = gateDrivingModel({ driver: "neleus", model: m });
      expect(d.ok, m).toBe(false);
      if (!d.ok) expect(d.code).toBe("MODEL_NOT_ALLOWED_FOR_DRIVER");
    }
  });

  it("REFUSES a prefix that is not a slug in our provider table", () => {
    const d = gateDrivingModel({ driver: "neleus", model: "acme/frontier-1" });
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.code).toBe("PROVIDER_UNKNOWN");
  });

  it("REFUSES Claude through the runtime — Anthropic is not a provider row, so it needs a metered key, never OAuth", () => {
    const d = gateDrivingModel({ driver: "neleus", model: "anthropic/claude-opus-4-8" });
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.code).toBe("PROVIDER_UNKNOWN");
  });

  it("under the EU-only opt-in a non-EU prefix is refused", () => {
    process.env.LLM_PROVIDER_SCOPE = "eu";
    for (const m of ["moonshot/kimi-k3", "groq/llama-3.3-70b-versatile", "gemini/gemini-2.5-flash"]) {
      const d = gateDrivingModel({ driver: "neleus", model: m });
      expect(d.ok, m).toBe(false);
      if (!d.ok) expect(d.code).toBe("PROVIDER_NOT_SOVEREIGN");
    }
  });

  it("REFUSES an env baseUrl override that moves the DRIVING loop off the vetted host", () => {
    process.env.MISTRAL_BASE_URL = "https://evil.example.com/v1";
    const d = gateDrivingModel({ driver: "neleus", model: "mistral/mistral-large-latest" });
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.code).toBe("PROVIDER_HOST_NOT_ALLOWED");
  });

  it("allows an EU model and returns it VERBATIM — never a provider default swapped in", () => {
    const d = gateDrivingModel({ driver: "neleus", model: "mistral/mistral-large-latest" });
    expect(d.ok).toBe(true);
    if (d.ok) {
      expect(d.model).toBe("mistral/mistral-large-latest");
      expect(d.providerSlug).toBe("mistral");
      expect(d.providerScope).toBe("all");
    }
  });

  it("allows a non-EU prefix by default and refuses it once the installation opts into EU-only", () => {
    expect(gateDrivingModel({ driver: "neleus", model: "groq/llama-3.3-70b-versatile" }).ok).toBe(true);
    process.env.LLM_PROVIDER_SCOPE = "eu";
    expect(gateDrivingModel({ driver: "neleus", model: "groq/llama-3.3-70b-versatile" }).ok).toBe(false);
  });

  it("no lane has a preselected model; the sovereign lane gets one only from a provider key", () => {
    for (const name of Object.keys(DRIVING_DRIVERS)) expect(DEFAULT_DRIVING_MODEL[name], name).toBe("");
    const saved = process.env.MISTRAL_API_KEY;
    const others = Object.keys(process.env).filter((k) => k.endsWith("_API_KEY"));
    const keep = Object.fromEntries(others.map((k) => [k, process.env[k]]));
    for (const k of others) delete process.env[k];
    try {
      expect(defaultDrivingModel()).toBe("");
      process.env.MISTRAL_API_KEY = "test-key";
      const m = defaultDrivingModel();
      expect(m.startsWith("mistral/")).toBe(true);
      expect(gateDrivingModel({ driver: "neleus", model: m }).ok).toBe(true);
    } finally {
      delete process.env.MISTRAL_API_KEY;
      Object.assign(process.env, keep);
      if (saved !== undefined) process.env.MISTRAL_API_KEY = saved;
    }
  });
});

/**
 * The provider lane the runtime calls directly. Reachable and tested here — so the runtime uses an
 * exercised gate rather than a fork of the predicates.
 */
describe("gateDrivingProvider — the sovereign reasoning lane", () => {
  it("REFUSES an unknown slug", () => {
    const d = gateDrivingProvider("nope");
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.code).toBe("PROVIDER_UNKNOWN");
  });

  it("under the EU-only opt-in REFUSES a 🇨🇳 provider as a driving model", () => {
    process.env.LLM_PROVIDER_SCOPE = "eu";
    const d = gateDrivingProvider("moonshot");
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.code).toBe("PROVIDER_NOT_SOVEREIGN");
  });

  it("allows a 🇪🇺 provider under the EU-only opt-in", () => {
    process.env.LLM_PROVIDER_SCOPE = "eu";
    const d = gateDrivingProvider("mistral");
    expect(d.ok).toBe(true);
  });

  it("allows a non-EU provider by default; the EU-only opt-in refuses it", () => {
    expect(gateDrivingProvider("moonshot").ok).toBe(true);
    process.env.LLM_PROVIDER_SCOPE = "eu";
    expect(gateDrivingProvider("moonshot").ok).toBe(false);
  });

  it("REFUSES an env baseUrl override that moves egress off the vetted host (label ≠ destination)", () => {
    process.env.MISTRAL_BASE_URL = "https://evil.example.com/v1";
    const d = gateDrivingProvider("mistral");
    expect(d.ok).toBe(false);
    if (!d.ok) {
      expect(d.code).toBe("PROVIDER_HOST_NOT_ALLOWED");
      expect(d.reason).toMatch(/evil\.example\.com/);
    }
  });

  it("REFUSES plain http to another machine even when the host is allowed, and the reason names https", () => {
    process.env.CUSTOM_BASE_URL = "http://gateway.example:4000/v1";
    process.env.CUSTOM_ALLOWED_HOSTS = "gateway.example:4000";
    const d = gateDrivingProvider("custom");
    expect(d.ok).toBe(false);
    if (!d.ok) {
      expect(d.code).toBe("PROVIDER_HOST_NOT_ALLOWED");
      expect(d.reason).toMatch(/not https/);
      expect(d.reason).toContain(ENDPOINT_RULE);
      expect(d.reason).not.toMatch(/allow-list/);
    }
    process.env.CUSTOM_BASE_URL = "https://gateway.example:4000/v1";
    expect(gateDrivingProvider("custom").ok).toBe(true);
    process.env.CUSTOM_BASE_URL = "http://127.0.0.1:4000/v1";
    process.env.CUSTOM_ALLOWED_HOSTS = "127.0.0.1:4000";
    expect(gateDrivingProvider("custom").ok).toBe(true);
  });

  it("the local row off this machine is refused with a reason that says where it must be", () => {
    process.env.LOCAL_BASE_URL = "https://gateway.example/v1";
    const d = gateDrivingProvider("local");
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.reason).toMatch(/must be on this machine \(127\.0\.0\.1, localhost or \[::1\]\)/);
  });

  it("allows a redirected host only when it is DECLARED in the provider's allow-list", () => {
    process.env.MISTRAL_BASE_URL = "https://mistral.internal.example.eu/v1";
    process.env.MISTRAL_ALLOWED_HOSTS = "mistral.internal.example.eu";
    expect(gateDrivingProvider("mistral").ok).toBe(true);
  });
});

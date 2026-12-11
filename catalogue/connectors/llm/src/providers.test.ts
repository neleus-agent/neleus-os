/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { readFileSync } from "node:fs";
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { providers, providerAllowed, hostAllowed, edition, envPrefix, PROVIDER_SLUGS } from "./providers.js";

/**
 * Sovereignty gate — REFUSAL tests, not just allow-path tests.
 *
 * The worst bug class is a guard that "reads as enforced but cannot fire". A test
 * that only proves the all-providers scope allows a provider proves nothing about the EU-only block. So the load-bearing
 * assertions here are the REFUSALS: the EU-only scope (also chosen by any unrecognised value: it fails closed) must refuse the
 * non-EU providers — Moonshot/Kimi (🇨🇳) above all — and an env baseUrl override must not be able to
 * redirect egress to an unvetted host.
 *
 * Covers: edition() fails CLOSED (only the explicit all-providers scope unlocks non-EU) and
 * the destination allow-list (the gate pins the host, not just the flag label).
 */

// Snapshot/restore every env var the gate reads, so tests don't leak into each other.
const GATE_ENVS = ["LLM_PROVIDER_SCOPE", "MISTRAL_BASE_URL", "MISTRAL_ALLOWED_HOSTS", "LITELLM_EU_BASE_URL", "LITELLM_EU_ALLOWED_HOSTS", "OPENROUTER_FREE_ONLY"];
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

const moonshot = () => providers().moonshot;
const mistral = () => providers().mistral;

describe("sovereignty gate — flag (scope)", () => {
  it("registers moonshot as a 🇨🇳 (non-EU) provider", () => {
    expect(PROVIDER_SLUGS).toContain("moonshot");
    expect(moonshot().flag).toBe("cn");
    expect(moonshot().baseUrl).toBe("https://api.moonshot.ai/v1");
    expect(moonshot().envKey).toBe("MOONSHOT_API_KEY");
  });

  it("unset or blank scope → all providers: the default allows moonshot", () => {
    delete process.env.LLM_PROVIDER_SCOPE;
    expect(edition()).toBe("all");
    expect(providerAllowed(moonshot())).toBe(true);
    for (const e of ["", "  "]) {
      process.env.LLM_PROVIDER_SCOPE = e;
      expect(edition()).toBe("all");
    }
  });

  it("the EU-only opt-in FAILS CLOSED: an unknown/typo value → eu → REFUSES non-EU", () => {
    for (const e of ["al", "production", "all-ish", "us", "garbage"]) {
      process.env.LLM_PROVIDER_SCOPE = e;
      expect(edition()).toBe("eu");
      expect(providerAllowed(moonshot())).toBe(false);
    }
  });

  it("REFUSES moonshot under the explicit EU-only opt-in (the load-bearing block)", () => {
    for (const e of ["client", "eu", "Client", "EU"]) {
      process.env.LLM_PROVIDER_SCOPE = e;
      expect(edition()).toBe("eu");
      expect(providerAllowed(moonshot())).toBe(false);
    }
  });

  it("REFUSES every non-EU provider under the EU-only opt-in, allows only 🇪🇺 and this machine (local)", () => {
    process.env.LLM_PROVIDER_SCOPE = "client";
    const table = providers();
    for (const slug of PROVIDER_SLUGS) {
      const p = table[slug];
      expect(providerAllowed(p)).toBe(p.flag === "eu" || p.flag === "local");
    }
  });

  it("allows moonshot on explicit LLM_PROVIDER_SCOPE=all (case/space-insensitive)", () => {
    for (const e of ["all", "ALL", "  all  "]) {
      process.env.LLM_PROVIDER_SCOPE = e;
      expect(edition()).toBe("all");
      expect(providerAllowed(moonshot())).toBe(true);
    }
  });
});

describe("sovereignty gate — destination (host allow-list)", () => {
  it("allows the vetted vendor host by default", () => {
    expect(hostAllowed(mistral())).toBe(true);
    expect(mistral().allowedHosts).toContain("api.mistral.ai");
  });

  it("REFUSES an env baseUrl override that drifts to an un-allowed host", () => {
    process.env.MISTRAL_BASE_URL = "https://api.openai.com/v1";
    const p = mistral();
    expect(p.baseUrl).toBe("https://api.openai.com/v1");
    // The allow-list stays pinned to the built-in vendor host — the override cannot move it.
    expect(p.allowedHosts).toContain("api.mistral.ai");
    expect(p.allowedHosts).not.toContain("api.openai.com");
    expect(hostAllowed(p)).toBe(false);
  });

  it("allows an override only when the new host is explicitly declared via ${SLUG}_ALLOWED_HOSTS", () => {
    process.env.MISTRAL_BASE_URL = "https://litellm.example.eu/v1";
    process.env.MISTRAL_ALLOWED_HOSTS = "litellm.example.eu";
    const p = mistral();
    expect(hostAllowed(p)).toBe(true);
  });

  it("REFUSES a plain http endpoint off this machine, even on an allowed host; loopback http stays allowed", () => {
    process.env.MISTRAL_BASE_URL = "http://api.mistral.ai/v1";
    expect(hostAllowed(mistral())).toBe(false);
    process.env.MISTRAL_BASE_URL = "http://litellm.example.eu/v1";
    process.env.MISTRAL_ALLOWED_HOSTS = "litellm.example.eu";
    expect(hostAllowed(mistral())).toBe(false);
    process.env.MISTRAL_BASE_URL = "http://127.0.0.1:4000/v1";
    process.env.MISTRAL_ALLOWED_HOSTS = "127.0.0.1:4000";
    expect(hostAllowed(mistral())).toBe(true);
  });

  it("matches subdomains by dotted-suffix, not by substring", () => {
    process.env.MISTRAL_ALLOWED_HOSTS = "example.eu";
    process.env.MISTRAL_BASE_URL = "https://eu.gw.example.eu/v1";
    expect(hostAllowed(mistral())).toBe(true);
    // substring look-alike must NOT match (evil-example.eu is a different registrable domain)
    process.env.MISTRAL_BASE_URL = "https://evil-example.eu/v1";
    expect(hostAllowed(mistral())).toBe(false);
  });
});

describe("envPrefix — hyphenated slugs yield valid env names", () => {
  it("uppercases and converts hyphens to underscores", () => {
    expect(envPrefix("openrouter")).toBe("OPENROUTER");
    expect(envPrefix("litellm-eu")).toBe("LITELLM_EU");
    expect(envPrefix("litellm-all")).toBe("LITELLM_ALL");
  });
});

describe("Gemini — metered US", () => {
  const gemini = () => providers().gemini;
  it("registers as a 🇺🇸 provider over the OpenAI-compat endpoint", () => {
    expect(PROVIDER_SLUGS).toContain("gemini");
    expect(gemini().flag).toBe("us");
    expect(gemini().baseUrl).toBe("https://generativelanguage.googleapis.com/v1beta/openai");
    expect(gemini().allowedHosts).toContain("generativelanguage.googleapis.com");
    expect(gemini().freeOnly).toBeUndefined(); // metered — no free-only guard
  });
  it("is REFUSED under the EU-only opt-in (non-EU)", () => {
    process.env.LLM_PROVIDER_SCOPE = "client";
    expect(providerAllowed(gemini())).toBe(false);
  });
});

describe("LiteLLM tiers — sovereignty partition", () => {
  const eu = () => providers()["litellm-eu"];
  const all = () => providers()["litellm-all"];

  it("registers both tiers over the OpenAI-compatible driver, one host", () => {
    expect(PROVIDER_SLUGS).toEqual(expect.arrayContaining(["litellm-eu", "litellm-all"]));
    expect(eu().flag).toBe("eu");
    expect(all().flag).toBe("us"); // "may reach US backends" → non-EU by data destination
    expect(eu().driver).toBe("openai");
    // No built-in gateway: neither tier names a host, so a key alone reaches nothing.
    expect(eu().baseUrl).toBe("");
    expect(eu().allowedHosts).toEqual([]);
    expect(all().allowedHosts).toEqual([]);
    expect(hostAllowed(eu())).toBe(false);
  });

  it("under the EU-only opt-in the EU tier is allowed but the all tier is REFUSED", () => {
    process.env.LLM_PROVIDER_SCOPE = "client";
    expect(providerAllowed(eu())).toBe(true);
    expect(providerAllowed(all())).toBe(false);
  });

  it("honors LITELLM_EU_BASE_URL, and a URL alone allows no host", () => {
    process.env.LITELLM_EU_BASE_URL = "https://api.openai.com/v1";
    const p = eu();
    expect(p.baseUrl).toBe("https://api.openai.com/v1");
    expect(p.allowedHosts).toEqual([]); // the URL cannot allow its own host
    expect(hostAllowed(p)).toBe(false); // refused before egress until the host is declared
  });

  it("accepts the real gateway host when declared via LITELLM_EU_ALLOWED_HOSTS", () => {
    process.env.LITELLM_EU_BASE_URL = "https://llm.eu.internal/v1";
    process.env.LITELLM_EU_ALLOWED_HOSTS = "llm.eu.internal";
    expect(hostAllowed(eu())).toBe(true);
  });
});

describe("OpenRouter: the free-only guard is an opt-in", () => {
  const openrouter = () => providers().openrouter;
  it("is off by default: a user's own key may drive any model", () => {
    expect(openrouter().freeOnly).toBeUndefined();
  });
  it("is on only with OPENROUTER_FREE_ONLY=1", () => {
    process.env.OPENROUTER_FREE_ONLY = "1";
    expect(openrouter().freeOnly).toBe(true);
    process.env.OPENROUTER_FREE_ONLY = "true";
    expect(openrouter().freeOnly).toBeUndefined();
  });
  it("never applies to another provider", () => {
    process.env.OPENROUTER_FREE_ONLY = "1";
    expect(providers().mistral.freeOnly).toBeUndefined();
  });
  it(".env.example states the default (paid models run) and names the opt-in", () => {
    const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
    // The run of comment lines directly above OPENROUTER_API_KEY= describes it.
    const above = example.slice(0, example.indexOf("OPENROUTER_API_KEY=")).split(/\r?\n/).slice(0, -1);
    const block: string[] = [];
    for (let k = above.length - 1; k >= 0 && above[k].startsWith("#"); k--) block.unshift(above[k]);
    const text = block.join("\n");
    expect(example).toMatch(/^#\s*OPENROUTER_FREE_ONLY=1\s*$/m);
    expect(text).toMatch(/OPENROUTER_FREE_ONLY=1/);
    expect(text).not.toMatch(/paid models are refused/);
  });
});

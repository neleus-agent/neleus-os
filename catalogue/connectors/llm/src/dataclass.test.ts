/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect } from "vitest";
import { toDataClass, defaultDataClass, effectiveDataClass, dataClassAllowsFlag, hostIsEu, euHostAllowlist, DATA_CLASSES } from "./dataclass.js";
const T5 = 'T'.repeat(5); // a dummy five-letter tenant code for the id-shaped test inputs below

/**
 * Data-classification tripwire tests. Load-bearing assertions are the REFUSALS: EU-only
 * classes must be blocked from 🇺🇸/🇨🇳 flags, an under-declared prompt carrying a vault node ID must
 * auto-escalate so it can no longer egress to a non-EU provider, and an eu-LABELLED provider
 * whose resolved host has drifted off the EU-sovereign set must be refused EU-only content anyway.
 */
const EU_HOST = "api.mistral.ai";       // a built-in 🇪🇺 row host
const NON_EU_HOST = "api.cerebras.ai";  // a 🇺🇸 host

describe("class parsing", () => {
  it("normalizes known classes case-insensitively, rejects unknown", () => {
    expect(toDataClass("Restricted")).toBe("restricted");
    expect(toDataClass("  internal ")).toBe("internal");
    expect(toDataClass("secret")).toBeNull();
    expect(toDataClass(undefined)).toBeNull();
    expect(DATA_CLASSES).toEqual(["public", "internal", "confidential", "restricted"]);
  });

  it("defaults to internal, but honors a raised floor via env", () => {
    expect(defaultDataClass(undefined)).toBe("internal");
    expect(defaultDataClass("garbage")).toBe("internal");
    expect(defaultDataClass("restricted")).toBe("restricted");
  });
});

describe("dataClassAllowsFlag — the egress decision", () => {
  it("public/internal may use any flag/host", () => {
    for (const cls of ["public", "internal"] as const) {
      expect(dataClassAllowsFlag(cls, "eu", EU_HOST)).toBe(true);
      expect(dataClassAllowsFlag(cls, "us", NON_EU_HOST)).toBe(true);
      expect(dataClassAllowsFlag(cls, "cn", NON_EU_HOST)).toBe(true);
    }
  });

  it("confidential/restricted are EU-ONLY — REFUSED to 🇺🇸/🇨🇳 (even under the all-providers scope)", () => {
    for (const cls of ["confidential", "restricted"] as const) {
      expect(dataClassAllowsFlag(cls, "eu", EU_HOST)).toBe(true);
      expect(dataClassAllowsFlag(cls, "us", NON_EU_HOST)).toBe(false);
      expect(dataClassAllowsFlag(cls, "cn", NON_EU_HOST)).toBe(false);
    }
  });

  it("an eu-FLAGGED row whose RESOLVED host isn't EU-sovereign is REFUSED EU-only content", () => {
    // the label reads 🇪🇺 but the destination drifted (baseUrl overridden + host whitelisted) → still refused
    for (const cls of ["confidential", "restricted"] as const) {
      expect(dataClassAllowsFlag(cls, "eu", NON_EU_HOST)).toBe(false);
      expect(dataClassAllowsFlag(cls, "eu", EU_HOST)).toBe(true);
    }
    // public/internal unaffected — the host gate only bites EU-only classes
    expect(dataClassAllowsFlag("internal", "eu", NON_EU_HOST)).toBe(true);
  });

  it("a genuinely-EU custom gateway is EU-sovereign only via NELEUS_EU_HOSTS", () => {
    const custom = "llm.acme-eu.example";
    expect(hostIsEu(custom, euHostAllowlist(undefined))).toBe(false);           // undeclared → not EU-sovereign
    expect(hostIsEu(custom, euHostAllowlist("llm.acme-eu.example"))).toBe(true); // explicit env → EU
    expect(hostIsEu("eu-west.llm.acme-eu.example", euHostAllowlist("acme-eu.example"))).toBe(true); // subdomain
    expect(hostIsEu(EU_HOST)).toBe(true);        // a built-in 🇪🇺 host is always EU-sovereign
    expect(hostIsEu(NON_EU_HOST)).toBe(false);   // a 🇺🇸 host is not
  });
});

describe("effectiveDataClass — the content tripwire", () => {
  it("leaves ordinary offload prompts at their declared class (no false positive)", () => {
    expect(effectiveDataClass("public", "Summarize this changelog for me.", undefined)).toBe("public");
    expect(effectiveDataClass("internal", "Refactor this function", "You are a helpful coder")).toBe("internal");
  });

  it("AUTO-ESCALATES to restricted when a vault node ID is present (the leak backstop)", () => {
    expect(effectiveDataClass("public", `Draft a note about ${T5}-FIND-${'0'.repeat(4)}111`, undefined)).toBe("restricted");
    expect(effectiveDataClass("internal", "context", `cross-check ${T5}-PROJ-${'0'.repeat(4)}101 status`)).toBe("restricted");
  });

  it("a vault reference then blocks non-EU egress despite a 'public' declaration", () => {
    const eff = effectiveDataClass("public", `explain finding ${T5}-FIND-${'0'.repeat(4)}115`, undefined);
    expect(dataClassAllowsFlag(eff, "cn", NON_EU_HOST)).toBe(false); // Kimi refused
    expect(dataClassAllowsFlag(eff, "us", NON_EU_HOST)).toBe(false);
    expect(dataClassAllowsFlag(eff, "eu", EU_HOST)).toBe(true);
  });

  it("ESCALATES on any domain-code length the shared vault id pattern accepts (one letter, five, eight)", () => {
    for (const domain of ["X", "CTRLS", "REGISTRY"]) {
      expect(effectiveDataClass("public", `see ${T5}-${domain}-${'0'.repeat(4)}123`, undefined), domain).toBe("restricted");
    }
  });

  it("does not escalate on look-alikes that aren't node IDs", () => {
    expect(effectiveDataClass("public", "order ABC-12 or model gpt-4o-2024", undefined)).toBe("public");
    expect(effectiveDataClass("public", "ISO-27001 and SOC-2 controls", undefined)).toBe("public");
  });

  it("ESCALATES on a lowercased/mixed-case vault ID — case is not an evasion", () => {
    expect(effectiveDataClass("internal", `explain ${T5.toLowerCase()}-find-${'0'.repeat(4)}111`, undefined)).toBe("restricted");
    expect(effectiveDataClass("public", `see ${T5.slice(0, 2)}${T5.slice(2).toLowerCase()}-Proj-${'0'.repeat(4)}101`, undefined)).toBe("restricted");
    // and the egress decision follows through: the lowercased reference blocks non-EU
    const eff = effectiveDataClass("public", `cross-check ${T5.toLowerCase()}-audt-${'0'.repeat(5)}11`, undefined);
    expect(dataClassAllowsFlag(eff, "us", NON_EU_HOST)).toBe(false);
    expect(dataClassAllowsFlag(eff, "eu", EU_HOST)).toBe(true);
  });
});

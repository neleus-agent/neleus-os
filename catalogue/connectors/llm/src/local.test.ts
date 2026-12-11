/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { providers, providerAllowed, hostAllowed, isLoopbackUrl } from "./providers.js";
import { dataClassAllowsFlag } from "./dataclass.js";
import { gateDrivingModel, gateLocalModel, localModelAllowed } from "./sovereignty.js";

/**
 * The `local` provider row. REFUSALS first: the row must be unable to leave this machine whatever the env says, and unable to run a
 * model that is not on the governed list, before its allow path counts for anything.
 */
const ENVS = ["LLM_PROVIDER_SCOPE", "LOCAL_BASE_URL", "LOCAL_ALLOWED_HOSTS", "NELEUS_LOCAL_MANIFEST"];
let saved: Record<string, string | undefined>;
let dir: string;
let manifest: string;
beforeEach(() => {
  saved = {};
  for (const k of ENVS) { saved[k] = process.env[k]; delete process.env[k]; }
  dir = mkdtempSync(path.join(tmpdir(), "llm-local-"));
  manifest = path.join(dir, "manifest.json");
  writeFileSync(manifest, JSON.stringify({
    schemaVersion: 1,
    models: [
      { id: "qwen-coder", roles: ["code", "text"], engine: "mlx-lm", status: "ACTIVE" },
      { id: "devstral", roles: ["code", "text"], engine: "mlx-lm", status: "PLANNED" },
      { id: "old-coder", roles: ["code", "text"], engine: "mlx-lm", status: "RETIRED" },
      { id: "flux", roles: ["image"], engine: "mflux", status: "ACTIVE" },
    ],
  }));
});
afterEach(() => {
  for (const k of ENVS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(dir, { recursive: true, force: true });
});

describe("local row — destination is pinned to loopback", () => {
  it("defaults to a loopback URL and passes under the default scope", () => {
    const p = providers().local;
    expect(p.flag).toBe("local");
    expect(isLoopbackUrl(p.baseUrl)).toBe(true);
    expect(providerAllowed(p)).toBe(true);
    expect(hostAllowed(p)).toBe(true);
  });

  it("accepts any loopback port and localhost / [::1]", () => {
    for (const u of ["http://127.0.0.1:8080/v1", "http://localhost:11434/v1", "http://[::1]:8000/v1"]) {
      process.env.LOCAL_BASE_URL = u;
      expect(hostAllowed(providers().local)).toBe(true);
    }
  });

  it("REFUSES a LAN or remote baseUrl, even when LOCAL_ALLOWED_HOSTS lists it", () => {
    process.env.LOCAL_ALLOWED_HOSTS = "192.168.1.50,evil.example";
    for (const u of ["http://192.168.1.50:8000/v1", "https://evil.example/v1", "http://127.0.0.1.evil.example/v1", "http://localhost.evil.example/v1"]) {
      process.env.LOCAL_BASE_URL = u;
      const p = providers().local;
      expect(p.allowedHosts).not.toContain("192.168.1.50");
      expect(hostAllowed(p)).toBe(false);
    }
  });

  it("REFUSES a non-http scheme and an unparseable URL", () => {
    for (const u of ["file:///etc/passwd", "not a url"]) {
      process.env.LOCAL_BASE_URL = u;
      expect(hostAllowed(providers().local)).toBe(false);
    }
  });
});

describe("local row — data classes", () => {
  it("takes confidential/restricted content, but only on a loopback host", () => {
    expect(dataClassAllowsFlag("confidential", "local", "127.0.0.1:8000")).toBe(true);
    expect(dataClassAllowsFlag("restricted", "local", "localhost:11434")).toBe(true);
    expect(dataClassAllowsFlag("confidential", "local", "192.168.1.50:8000")).toBe(false);
    expect(dataClassAllowsFlag("restricted", "local", "")).toBe(false);
  });
});

describe("local models — the governed list", () => {
  it("REFUSES every model when there is no list", () => {
    expect(localModelAllowed("qwen-coder", undefined).ok).toBe(false);
    expect(gateLocalModel("qwen-coder").ok).toBe(false);
  });

  it("REFUSES an unreadable or malformed list", () => {
    expect(localModelAllowed("qwen-coder", path.join(dir, "missing.json")).ok).toBe(false);
    const bad = path.join(dir, "bad.json");
    writeFileSync(bad, JSON.stringify({ schemaVersion: 2, models: [] }));
    expect(localModelAllowed("qwen-coder", bad).ok).toBe(false);
  });

  it("REFUSES a model not listed, RETIRED, without a text role, or unnamed", () => {
    for (const m of ["random-gguf", "old-coder", "flux", ""]) {
      const r = localModelAllowed(m, manifest);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("LOCAL_MODEL_NOT_LISTED");
    }
  });

  it("allows PLANNED and ACTIVE text models (both stay selectable)", () => {
    expect(localModelAllowed("qwen-coder", manifest).ok).toBe(true);
    expect(localModelAllowed("devstral", manifest).ok).toBe(true);
  });

  it("gateLocalModel returns the loopback baseUrl it approved", () => {
    process.env.LOCAL_BASE_URL = "http://127.0.0.1:8080/v1";
    expect(gateLocalModel("qwen-coder", manifest)).toEqual({ ok: true, model: "qwen-coder", baseUrl: "http://127.0.0.1:8080/v1" });
  });

  it("gateLocalModel REFUSES an off-loopback base URL before it looks at the model", () => {
    process.env.LOCAL_BASE_URL = "http://192.168.1.50:8000/v1";
    const r = gateLocalModel("qwen-coder", manifest);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("PROVIDER_HOST_NOT_ALLOWED");
  });
});

describe("driving lane — local/<model>", () => {
  it("passes for a listed model under the default scope", () => {
    process.env.NELEUS_LOCAL_MANIFEST = manifest;
    const r = gateDrivingModel({ driver: "neleus", model: "local/qwen-coder" });
    expect(r.ok).toBe(true);
  });

  it("REFUSES an unlisted local model on the driving lane", () => {
    process.env.NELEUS_LOCAL_MANIFEST = manifest;
    const r = gateDrivingModel({ driver: "neleus", model: "local/random-gguf" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("LOCAL_MODEL_NOT_LISTED");
  });

  it("REFUSES local/<model> when the base URL has drifted off loopback", () => {
    process.env.NELEUS_LOCAL_MANIFEST = manifest;
    process.env.LOCAL_BASE_URL = "http://10.0.0.5:8000/v1";
    const r = gateDrivingModel({ driver: "neleus", model: "local/qwen-coder" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("PROVIDER_HOST_NOT_ALLOWED");
  });
});

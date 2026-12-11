/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultDrivingModel, drivingCatalogue, gateDrivingModel, localManifestModels } from "./sovereignty.js";

/**
 * The sovereign lane's driving catalogue is derived from what the installation configured, never from a
 * vendor model written into the code. Refusals first: nothing configured offers nothing, and a row the
 * scope or the host allow-list refuses offers nothing either.
 */
let saved: Record<string, string | undefined>;
let dir: string;
let manifest: string;
const touched = (k: string) => /_API_KEY$|_BASE_URL$|_DEFAULT_MODEL$|_MODELS$|_ALLOWED_HOSTS$/.test(k)
  || k === "LLM_PROVIDER_SCOPE" || k === "NELEUS_LOCAL_MANIFEST";
beforeEach(() => {
  saved = {};
  for (const k of Object.keys(process.env)) if (touched(k)) { saved[k] = process.env[k]; delete process.env[k]; }
  dir = mkdtempSync(path.join(tmpdir(), "llm-catalogue-"));
  manifest = path.join(dir, "manifest.json");
  writeFileSync(manifest, JSON.stringify({
    schemaVersion: 1,
    models: [
      { id: "qwen3:8b", roles: ["text"], status: "ACTIVE" },
      { id: "org/coder-7b", roles: ["code", "text"], status: "PLANNED" },
      { id: "retired-one", roles: ["text"], status: "RETIRED" },
      { id: "pictures", roles: ["image"], status: "ACTIVE" },
    ],
  }));
});
afterEach(() => {
  for (const k of Object.keys(process.env)) if (touched(k)) delete process.env[k];
  for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  rmSync(dir, { recursive: true, force: true });
});

describe("driving catalogue — refusals", () => {
  it("nothing configured: an empty catalogue and no default model", () => {
    expect(drivingCatalogue()).toEqual([]);
    expect(defaultDrivingModel()).toBe("");
  });

  it("a non-EU hosted key offers nothing once the installation opts into EU-only", () => {
    process.env.GROQ_API_KEY = "k";
    process.env.MOONSHOT_API_KEY = "k";
    process.env.LLM_PROVIDER_SCOPE = "eu";
    expect(drivingCatalogue()).toEqual([]);
  });

  it("a non-EU row is offered under the default all-providers scope", () => {
    process.env.GROQ_API_KEY = "k";
    expect(drivingCatalogue()).toEqual(["groq/llama-3.3-70b-versatile"]);
  });

  it("a hosted row whose base URL moved off its allow-list offers nothing", () => {
    process.env.MISTRAL_API_KEY = "k";
    process.env.MISTRAL_BASE_URL = "https://elsewhere.example.com/v1";
    expect(drivingCatalogue()).toEqual([]);
  });

  it("the local row offers nothing without a governed list, and never a model off it", () => {
    process.env.LOCAL_API_KEY = "local";
    expect(drivingCatalogue()).toEqual([]);
    process.env.NELEUS_LOCAL_MANIFEST = manifest;
    const c = drivingCatalogue();
    expect(c).not.toContain("local/retired-one");
    expect(c).not.toContain("local/pictures");
  });

  it("the local row stays pinned to loopback: a LAN URL offers nothing", () => {
    process.env.LOCAL_API_KEY = "local";
    process.env.NELEUS_LOCAL_MANIFEST = manifest;
    process.env.LOCAL_BASE_URL = "http://192.168.1.20:11434/v1";
    expect(drivingCatalogue()).toEqual([]);
  });

  it("the custom endpoint row, named and allowed, drives by default and is refused under the EU-only opt-in", () => {
    process.env.CUSTOM_API_KEY = "k";
    process.env.CUSTOM_BASE_URL = "https://llm.example.org/v1";
    process.env.CUSTOM_ALLOWED_HOSTS = "llm.example.org";
    process.env.CUSTOM_DEFAULT_MODEL = "big-model";
    expect(drivingCatalogue()).toEqual(["custom/big-model"]);
    process.env.LLM_PROVIDER_SCOPE = "eu";
    expect(drivingCatalogue()).toEqual([]);
    expect(gateDrivingModel({ driver: "neleus", model: "custom/big-model" }).ok).toBe(false);
  });
});

describe("driving catalogue — derived from configuration", () => {
  it("the local row with a governed list drives under the unset scope; ids with ':' and '/' pass", () => {
    process.env.LOCAL_API_KEY = "local";
    process.env.LOCAL_BASE_URL = "http://127.0.0.1:11434/v1";
    process.env.NELEUS_LOCAL_MANIFEST = manifest;
    expect(localManifestModels()).toEqual(["qwen3:8b", "org/coder-7b"]);
    expect(drivingCatalogue()).toEqual(["local/qwen3:8b", "local/org/coder-7b"]);
    expect(defaultDrivingModel()).toBe("local/qwen3:8b");
    expect(gateDrivingModel({ driver: "neleus", model: "local/qwen3:8b" }).ok).toBe(true);
  });

  it("a hosted EU key offers its default model and the extra models the installation lists", () => {
    process.env.MISTRAL_API_KEY = "k";
    process.env.MISTRAL_DEFAULT_MODEL = "chosen-model";
    process.env.MISTRAL_MODELS = "second-model, chosen-model ,";
    expect(drivingCatalogue()).toEqual(["mistral/chosen-model", "mistral/second-model"]);
  });

  it("the local row comes first when both are configured", () => {
    process.env.MISTRAL_API_KEY = "k";
    process.env.LOCAL_API_KEY = "local";
    process.env.NELEUS_LOCAL_MANIFEST = manifest;
    expect(drivingCatalogue()[0]).toBe("local/qwen3:8b");
    expect(drivingCatalogue()).toContain("mistral/mistral-large-latest");
  });

  it("a gateway row needs its model alias named before it offers anything", () => {
    process.env.LITELLM_EU_API_KEY = "k";
    process.env.LITELLM_EU_BASE_URL = "https://gw.example.eu/v1";
    process.env.LITELLM_EU_ALLOWED_HOSTS = "gw.example.eu";
    expect(drivingCatalogue()).toEqual([]);
    process.env.LITELLM_EU_DEFAULT_MODEL = "eu-group";
    expect(drivingCatalogue()).toEqual(["litellm-eu/eu-group"]);
  });
});

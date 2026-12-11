/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { providers, PROVIDER_SLUGS } from "./providers.js";
import { resolveCredential } from "./seam.js";
import type { Provider } from "./providers.js";

/**
 * CREDENTIAL FITNESS TESTS. What they hold, and fail the build on:
 *   - no connector source file imports the Anthropic SDK;
 *   - no provider in the table, as resolved in this environment, has an Anthropic/Claude host in its base URL or
 *     allowed hosts;
 *   - every built-in provider authenticates with api-key;
 *   - the auth seam refuses oauth and cli, so no subscription or consumer credential is operated here.
 */

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));

function srcFiles(): string[] {
  return readdirSync(SRC_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !f.endsWith(".d.ts"))
    .map((f) => path.join(SRC_DIR, f));
}

describe("credential policy — no Anthropic model through the seam", () => {
  it("no connector source imports the Anthropic SDK", () => {
    const files = srcFiles();
    // Guard against a VACUOUS pass (an inert fitness test): prove we actually scanned the source, and
    // that the detector works on a known-bad sample. Otherwise a wrong dir would pass while blind.
    expect(files.length, "fitness test scanned no source files — it would pass blind").toBeGreaterThan(3);
    expect(/@anthropic-ai\/|from\s+["']anthropic["']|require\(\s*["']@?anthropic/i.test('import x from "@anthropic-ai/sdk"')).toBe(true);
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      if (/@anthropic-ai\/|from\s+["']anthropic["']|require\(\s*["']@?anthropic/i.test(text)) {
        offenders.push(path.basename(file));
      }
    }
    expect(offenders, `Anthropic SDK must never be imported into the llm connector (provider terms of service): ${offenders.join(", ")}`).toEqual([]);
  });

  it("no provider resolves to an Anthropic/Claude host (base URL and allowed hosts)", () => {
    const table = providers();
    for (const slug of PROVIDER_SLUGS) {
      const p: Provider = table[slug];
      const hay = `${p.baseUrl} ${p.allowedHosts.join(" ")}`.toLowerCase();
      expect(hay, `provider "${slug}" must not resolve to an Anthropic/Claude host`).not.toMatch(/anthropic|claude\.ai/);
    }
  });
});

describe("api-key only — never OPERATE a subscription/OAuth credential in-product", () => {
  it("every built-in provider authenticates with api-key (none ships oauth/cli operation)", () => {
    const table = providers();
    for (const slug of PROVIDER_SLUGS) {
      expect(table[slug].auth, `provider "${slug}" must ship with auth="api-key"`).toBe("api-key");
    }
  });

  it("the auth seam REFUSES oauth/cli (not supported)", async () => {
    const table = providers();
    const p: Provider = { ...table[PROVIDER_SLUGS[0]] };
    for (const method of ["oauth", "cli"] as const) {
      const r = await resolveCredential({ ...p, auth: method });
      expect(r.ok, `auth "${method}" must never resolve to a live credential in-product`).toBe(false);
      if (!r.ok) expect(r.code).toBe("LLM_AUTH_UNSUPPORTED");
    }
  });
});

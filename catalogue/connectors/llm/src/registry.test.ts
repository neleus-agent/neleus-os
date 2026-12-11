/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";

/**
 * The provider-registry key lookup is bounded: a sidecar that accepts the request and never answers yields no key
 * (null) once the timeout passes, instead of hanging the model call that asked. The sidecar here proves its identity
 * (it holds the secret on file for its port), so the request does go out and the bound is what is measured.
 */
const req = createRequire(import.meta.url);
const ROOT: string = req("../../../../packages/repo-root/index.mjs").repoRoot();
const proof = req("../../../../packages/shared/sidecar-proof.cjs");
const SECRET = proof.mintSidecarSecret({});
let secretFile = "";
let server: http.Server;
const saved: Record<string, string | undefined> = {};
const ENVS = ["NELEUS_SIDECAR_URL", "NELEUS_PROVIDER_RESOLVE_KEY"];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (!req.url?.startsWith("/api/health")) return; // accepts, never answers
    const p = proof.proofHeaderFor(SECRET, req.headers[proof.CHALLENGE_HEADER]);
    if (p) res.setHeader(proof.PROOF_HEADER, p);
    res.writeHead(200); res.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  proof.writeSidecarSecret(ROOT, port, SECRET);
  secretFile = proof.sidecarSecretPath(ROOT, port);
  for (const k of ENVS) saved[k] = process.env[k];
  process.env.NELEUS_SIDECAR_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.NELEUS_PROVIDER_RESOLVE_KEY = "test-resolve-key";
  vi.resetModules(); // the sidecar URL is read when registry.ts loads
});

afterAll(async () => {
  if (secretFile) fs.rmSync(secretFile, { force: true });
  for (const k of ENVS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  server.closeAllConnections?.();
  await new Promise<void>((r) => server.close(() => r()));
});

describe("provider registry lookup", () => {
  it("gives up on a sidecar that never answers, within its timeout", async () => {
    const { fromRegistry, REGISTRY_TIMEOUT_MS } = await import("./registry.js");
    expect(REGISTRY_TIMEOUT_MS).toBeGreaterThan(0);
    const t0 = Date.now();
    expect(await fromRegistry("mistral", 300)).toBeNull();
    const ms = Date.now() - t0;
    expect(ms).toBeGreaterThanOrEqual(250);
    expect(ms).toBeLessThan(5000);
  });
});

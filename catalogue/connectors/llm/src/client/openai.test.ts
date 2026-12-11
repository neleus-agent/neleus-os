/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createClient } from "./openai.js";

/**
 * A provider that answers with a redirect is refused, and the prompt never reaches the redirect target: the host
 * checks judged the configured base URL only. Real fetch, two loopback servers.
 */
let allowed: http.Server;
let elsewhere: http.Server;
const reachedElsewhere: string[] = [];
const port = (s: http.Server) => (s.address() as AddressInfo).port;

beforeAll(async () => {
  elsewhere = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => { reachedElsewhere.push(`${req.method} ${req.url} ${body}`); res.end("{}"); });
  });
  await new Promise<void>((r) => elsewhere.listen(0, "127.0.0.1", () => r()));
  allowed = http.createServer((req, res) => {
    res.writeHead(307, { Location: `http://127.0.0.1:${port(elsewhere)}${req.url}` });
    res.end();
  });
  await new Promise<void>((r) => allowed.listen(0, "127.0.0.1", () => r()));
});

afterAll(async () => {
  for (const s of [allowed, elsewhere]) { s.closeAllConnections?.(); await new Promise<void>((r) => s.close(() => r())); }
});

describe("openai client: redirects are refused, never followed", () => {
  const client = () => createClient({ baseUrl: `http://127.0.0.1:${port(allowed)}/v1`, apiKey: "sk-test", timeoutMs: 5000 });

  it("a chat answered with 307 fails as LLM_REDIRECT_REFUSED, and the prompt does not reach the target", async () => {
    await expect(client().chat({ model: "m", prompt: "confidential prompt" })).rejects.toMatchObject({ code: "LLM_REDIRECT_REFUSED" });
    expect(reachedElsewhere).toEqual([]);
  });

  it("a model listing answered with 307 fails the same way", async () => {
    await expect(client().listModels()).rejects.toMatchObject({ code: "LLM_REDIRECT_REFUSED" });
    expect(reachedElsewhere).toEqual([]);
  });
});

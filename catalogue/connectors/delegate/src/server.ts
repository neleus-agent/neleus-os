/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { delegate } from "./client.js";

function toContent(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

/** A failed call: the text says what went wrong, and isError tells the model the tool did not do it. */
function toError(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

/**
 * Build the delegate MCP server — the sovereign lane's hub-and-spoke delegation tool.
 * Neleus (the orchestrator) calls `delegate(agent, task)` to hand a bounded task to a specialist; the brain
 * runs that specialist as an ADVISORY, read-only sovereign sub-turn and returns its structured payload here,
 * which becomes the tool result Neleus synthesises. Subagents cannot call this (the broker denies `delegate`
 * for a subagent turn — no peer-to-peer).
 */
export function createServer(): McpServer {
  const server = new McpServer({ name: "mcp-delegate", version: "0.1.0" });

  server.tool(
    "delegate",
    "Delegate one bounded task to a Neleus specialist and get their structured analysis back. Use it to hand domain work to the right expert (e.g. Hector for defensive security, Themis for compliance controls, Cato for independent review) instead of doing it yourself. The specialist is ADVISORY — it reads and analyses and returns findings + a recommendation + evidence references; it holds no write/exec tools. Brief it with a fresh, self-contained objective (it does not see this chat). You remain the sole writer: act on what it returns.",
    { agent: z.string().describe("the specialist's name (e.g. \"Hector\", \"Themis\", \"Cato\") — must be an enabled roster agent"), task: z.string().describe("a self-contained objective for the specialist: what to analyse and what to return") },
    async (a) => {
      try {
        const r = await delegate(a.agent, a.task);
        return toContent(`[${r.agent} — advisory result]\n\n${r.result || "(empty payload)"}`);
      } catch (e) {
        return toError(`✗ delegation to "${a.agent}" failed: ${(e as Error).message}`);
      }
    },
  );

  return server;
}

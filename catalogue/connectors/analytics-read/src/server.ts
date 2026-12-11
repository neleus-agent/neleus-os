/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readNodes, readNode, readGraph, readDeclared } from "./client.js";
// @ts-ignore — plain ESM shared with the brain (no types shipped); the shape is checked where it is loaded.
import { extensionAnalyticsReads } from "../../../../packages/shared/analytics-read-catalogue.mjs";

type DeclaredRead = { name: string; description: string; route: string; raw: boolean; params: Record<string, { type: "string" | "integer" | "number"; describe?: string }> };

function toContent(obj: unknown) {
  const text = typeof obj === "string" ? obj : JSON.stringify(obj, null, 2);
  return { content: [{ type: "text" as const, text }] };
}

/**
 * an empty or refused vault read must never read as a confident zero. The sidecar already
 * says when grant filtering applied (grantFiltered, readableDomains) and when a page is partial
 * (hasNextPage); a model skims past those fields, so the meaning goes FIRST, in words.
 */
export function honestNodes(obj: unknown) {
  const out = toContent(obj);
  const o = obj as { nodes?: unknown[]; hasNextPage?: boolean; grantFiltered?: boolean; readableDomains?: number } | null;
  const nodes = Array.isArray(o?.nodes) ? o!.nodes : null;
  const notes: string[] = [];
  if (nodes && nodes.length === 0) {
    notes.push("NO NODES RETURNED. This is NOT a count of zero: the read may have matched nothing, or grant filtering may hide records from this agent" +
      (o?.grantFiltered ? ` (grantFiltered=true, readableDomains=${o?.readableDomains ?? "?"})` : "") +
      ". Report it as \"the read returned nothing; the true count is unknown\", never as \"0\".");
  } else if (nodes && o?.hasNextPage) {
    notes.push(`PARTIAL: one page of ${nodes.length} node(s); more exist. ${nodes.length} is NOT a total; do not report it as one.`);
  }
  if (notes.length) out.content.unshift({ type: "text" as const, text: notes.join("\n") });
  return out;
}

/** A failed or refused read is a tool ERROR that says outright it is not an empty result. */
export function readFailed(e: unknown) {
  return { isError: true, content: [{ type: "text" as const, text: `READ FAILED, this is NOT a result of zero or "none found": ${(e as Error)?.message ?? String(e)}` }] };
}

/**
 * Build the analytics-read MCP server. Every tool is a READ over the governed vault via the sidecar as the
 * acting agent (X-Acting-Agent-Id; the brain names Neleus): that agent's own read grants + field masking
 * apply server-side.
 * There is NO write/mutation tool here by design; the broker also fail-closes any op not in the catalogue.
 */
export function createServer(): McpServer {
  const server = new McpServer({ name: "mcp-analytics-read", version: "0.1.0" });

  server.tool("read_nodes", "Search/list governed GRC nodes. Optional `search` (free text — also matches a human-facing omnitrexId like <TENANT>-ASST-<7 digits> and sourceId), `domainCode`, `limit` (default 20). An EMPTY result can mean no match OR nodes filtered by the acting agent's grants — do not report absence as certainty. Read-only.",
    { search: z.string().optional().describe("free text; matches names, descriptions, omnitrexIds, sourceIds"), domainCode: z.string().optional().describe("domain code filter, e.g. ORG / PROC / RISK"), limit: z.number().int().optional() },
    async (a) => { try { return honestNodes(await readNodes(a)); } catch (e) { return readFailed(e); } });

  server.tool("read_node", "Read one governed GRC node by id — accepts BOTH the internal cuid and the human-facing omnitrexId (XXXXX-DOMAIN-NNNNNNN, e.g. <TENANT>-ASST-<7 digits>); each is routed to the door that resolves it. Read-only.",
    { id: z.string().describe("internal cuid OR human-facing omnitrexId (XXXXX-DOMAIN-NNNNNNN)") },
    async (a) => { try { return toContent(await readNode(a.id)); } catch (e) { return readFailed(e); } });

  server.tool("read_graph", "Read the node/edge graph the acting agent may see (nodes + hierarchy + links). Optional comma-separated `domains` and `status` filters. Read-only.",
    { domains: z.string().optional().describe("comma-separated domain codes, e.g. ORG,PROC,RISK"), status: z.string().optional().describe("comma-separated statuses, e.g. LIVE,PLANNED") },
    async (a) => { try { return honestNodes(await readGraph(a)); } catch (e) { return readFailed(e); } });

  // Reads an installed extension declares as data: one GET each, with optional query parameters.
  for (const r of extensionAnalyticsReads() as DeclaredRead[]) {
    const shape = Object.fromEntries(Object.entries(r.params).map(([k, v]) => {
      const base = v.type === "integer" ? z.number().int() : v.type === "number" ? z.number() : z.string();
      return [k, v.describe ? base.optional().describe(v.describe) : base.optional()];
    }));
    server.tool(r.name, r.description, shape, async (a: Record<string, unknown>) => { try { return toContent(await readDeclared(r.route, Object.fromEntries(Object.keys(r.params).map((k) => [k, a[k]])), r.raw)); } catch (e) { return readFailed(e); } });
  }

  return server;
}

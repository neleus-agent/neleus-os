/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  createNode, updateNode, createLink, attachEvidence, setStatus, resolveParent,
} from "./client.js";

function toContent(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

/** A failed call: the text says what went wrong, and isError tells the model the tool did not do it. */
function toError(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

/**
 * Build the grc-write MCP server — the agent runtime's WRITE window on the governed vault.
 * Mirrors the brain's in-proc `neleus` grc_* tools (apps/brain/server.mjs), writing through the sidecar as
 * X-Acting-Agent-Id: Neleus + X-AI provenance. Every tool here is gated by the broker's grc branch
 * (operator approval) via the runtime gate BEFORE it runs; grc_set_status additionally carries the
 * two-lock guard. There is NO run_command / ask_question / assess tool here by design — this server exists
 * solely to give the runtime the five governed vault writes.
 */
export function createServer(): McpServer {
  const server = new McpServer({ name: "mcp-grc-write", version: "0.1.0" });

  server.tool(
    "grc_create_node",
    "Create a node in the shared GRC vault (neleus_grc) — the system of record the desktop app's Domains and Audit trail pages show. Writes through the sidecar as an agent action (aiGenerated=true; the Audit trail marks it agent-authored). The operator approves the write. Provide domainCode + layerCode ENABLED for the tenant; non-root layers need a parent (its omnitrexId or id), and every node outside the ORG domain needs orgUnit, the ORG node it belongs to.",
    {
      domainCode: z.string().describe('domain code, e.g. "ORG" (must be enabled for the tenant)'),
      layerCode: z.string().describe('layer code within the domain, e.g. "HOLD", "ENTY", "DEPT"'),
      name: z.string().describe("human name for the node"),
      sourceId: z.string().optional().describe("external/client id (required for EXTERNAL golden-source domains like ORG; auto-derived from the name if omitted)"),
      parent: z.string().optional().describe('parent node as an omnitrexId (e.g. "<TENANT>-HOLD-<7 digits>") or raw id — required for non-root layers'),
      orgUnit: z.string().optional().describe("the organisation unit (an ORG-domain node) this node belongs to, as an omnitrexId or raw id — required for every domain except ORG"),
      description: z.string().optional().describe("optional description"),
      statusValue: z.string().optional().describe("optional status value valid for the layer; never CLOSED, RISK_ACCEPTED, DELETED or a human decision (RISK ACCEPTED, CONTROL EFFECTIVE): create the node in a working status, then propose the move with grc_set_status"),
      recordClass: z.enum(["RECORD", "CONTROLLED_DOCUMENT"]).optional().describe("governance class. CONTROLLED_DOCUMENT = carries a living working document under change-control (findings, policies, projects). RECORD = a point-in-time record. Defaults to RECORD and CANNOT be changed by an agent afterwards — choose deliberately at create time."),
      headId: z.string().optional().describe("user id of the ACCOUNTABLE HUMAN for this node. Omitting it records the domain seat's human owner on the node, which is only present for domains that have one. A create that resolves no accountable human either way is refused (403 NO_ACCOUNTABLE_HUMAN): set headId, or have the domain seated."),
      workingDocBody: z.string().optional().describe("markdown BODY of the node's governed working document, landed on this same call (checked in with a hash-chained CHECKIN row). Use this for anything longer than a summary — `description` is the CSV export / list / search column, is not under change control, and a controlled document whose description exceeds 1000 chars is REFUSED."),
    },
    async (a) => {
      try {
        const parentId = a.parent ? await resolveParent(String(a.parent).trim()) : undefined;
        const orgUnitNodeId = a.orgUnit ? await resolveParent(String(a.orgUnit).trim()) : undefined;
        const n = await createNode({
          domainCode: a.domainCode, layerCode: a.layerCode, name: a.name,
          sourceId: a.sourceId, parentId, orgUnitNodeId, description: a.description, statusValue: a.statusValue,
          recordClass: a.recordClass, headId: a.headId, workingDocBody: a.workingDocBody,
        });
        return toContent(`✓ Created GRC node ${n.omnitrexId} — "${n.name}" [${n.domainCode}/${n.layerCode}] (id ${n.id}). It's now on the desktop app's Domains page and in its Audit trail (agent-authored).`);
      } catch (e) {
        return toError(`✗ GRC node create failed: ${(e as Error).message}`);
      }
    },
  );

  server.tool(
    "grc_update_node",
    "Update mutable fields on an existing node in the shared GRC vault (neleus_grc) — name, description, and/or notes. Writes through the sidecar as an agent action (the Audit trail marks it agent-authored). The operator approves the write. Pass the node's raw id; only the fields you provide are changed.",
    {
      nodeId: z.string().describe("the node's raw id (the id returned by grc_create_node)"),
      name: z.string().optional().describe("new human name"),
      description: z.string().optional().describe("new description"),
      notes: z.string().optional().describe("new notes"),
      workingDocBody: z.string().optional().describe("replace the node's governed working-document body (checked in as a new version with a hash-chained CHECKIN row). This is where a body belongs; `description` is a summary column."),
    },
    async (a) => {
      try {
        const fields: Record<string, unknown> = {};
        if (a.name !== undefined) fields.name = a.name;
        if (a.description !== undefined) fields.description = a.description;
        if (a.notes !== undefined) fields.notes = a.notes;
        if (a.workingDocBody !== undefined) fields.workingDocBody = a.workingDocBody;
        const n = await updateNode(String(a.nodeId).trim(), fields);
        return toContent(`✓ Updated GRC node ${n.omnitrexId || n.id} — "${n.name}". The change shows on the desktop app's Domains page and in its Audit trail (agent-authored).`);
      } catch (e) {
        return toError(`✗ GRC node update failed: ${(e as Error).message}`);
      }
    },
  );

  server.tool(
    "grc_create_link",
    "Create a TYPED, directed link between two nodes in the shared GRC vault (neleus_grc) — e.g. a control MONITORS a risk, a finding RAISED_BY an audit. The link runs source→target. Writes through the sidecar as an agent action (the Audit trail marks it agent-authored). The operator approves the write.",
    {
      sourceNodeId: z.string().describe("id of the source node (the link runs source→target)"),
      targetNodeId: z.string().describe("id of the target node"),
      linkType: z.enum(["RELATES_TO", "CONSUMES", "PRODUCES", "DERIVES_FROM", "AGGREGATES", "PRESENTED_IN", "MONITORS", "RUNS_ON", "COMPENSATES", "RAISED_BY", "AFFECTS", "ESCALATES_TO", "FED_BY", "STORED_IN", "GOVERNS", "COMPUTED_BY"]).describe("the directed relationship type (source→target)"),
      notes: z.string().optional().describe("optional note describing the link"),
    },
    async (a) => {
      try {
        const link = await createLink(String(a.sourceNodeId).trim(), String(a.targetNodeId).trim(), a.linkType, a.notes);
        return toContent(`✓ Linked ${a.sourceNodeId} —[${a.linkType}]→ ${a.targetNodeId} (link id ${link.id}). It shows on the desktop app's Domains page and in its Audit trail (agent-authored).`);
      } catch (e) {
        return toError(`✗ GRC link create failed: ${(e as Error).message}`);
      }
    },
  );

  server.tool(
    "grc_attach_evidence",
    "Attach an inline markdown/text file as EVIDENCE to a node in the shared GRC vault (neleus_grc) — e.g. an assurance record, a run log, a compliance proof. Uploaded as a .md/.txt attachment (category defaults to EVIDENCE). Writes through the sidecar as an agent action; it appears on the node in the desktop app. The operator approves the write.",
    {
      nodeId: z.string().describe("id of the node to attach evidence to"),
      fileName: z.string().describe('attachment file name, e.g. "assurance-2026-07.md"'),
      content: z.string().describe("the full markdown/text content of the evidence file"),
      category: z.enum(["EVIDENCE", "DOCUMENT", "POLICY", "CONTRACT", "REPORT", "IMAGE", "OTHER"]).optional().describe("attachment category (default EVIDENCE)"),
    },
    async (a) => {
      try {
        const att = await attachEvidence(String(a.nodeId).trim(), { fileName: a.fileName, content: a.content, category: a.category || "EVIDENCE" });
        return toContent(`✓ Attached "${att.fileName || a.fileName}" as ${a.category || "EVIDENCE"} to node ${a.nodeId} (attachment id ${att.id}). It's on the node in the desktop app (agent-authored).`);
      } catch (e) {
        return toError(`✗ GRC evidence attach failed: ${(e as Error).message}`);
      }
    },
  );

  server.tool(
    "grc_set_status",
    "Transition a node's status in the shared GRC vault (neleus_grc). An agent may propose a move INTO CLOSED, for example closing a fixed finding; like every write it goes to the operator for approval. Accepting a risk (RISK ACCEPTED, FINDING RISK_ACCEPTED) and declaring a control EFFECTIVE are human decisions: the sidecar refuses an agent move into them, so recommend them to the operator instead. TWO-LOCK GUARD: it refuses to move a node OUT of a human-owned terminal state (CLOSED, RISK_ACCEPTED, DELETED); only the operator moves those. The status must be valid for the node's layer (the sidecar validates it). Writes through the sidecar as an agent action (the Audit trail marks it agent-authored). The operator approves the write.",
    {
      nodeId: z.string().describe("id of the node whose status to set"),
      statusValue: z.string().describe("the new status value (must be valid for the node's layer)"),
    },
    async (a) => {
      try {
        const n = await setStatus(String(a.nodeId).trim(), String(a.statusValue).trim());
        return toContent(`✓ Set status of ${n.omnitrexId || n.id} → ${n.statusValue}. The change shows on the desktop app's Domains page and in its Audit trail (agent-authored).`);
      } catch (e) {
        return toError(`✗ GRC status change failed: ${(e as Error).message}`);
      }
    },
  );

  return server;
}

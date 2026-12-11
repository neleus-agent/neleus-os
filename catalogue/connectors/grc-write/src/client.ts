/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// grc-write → GRC sidecar WRITE client (agent runtime).
//
// A STANDALONE stdio port of apps/brain/grc.mjs's write path, so the agent runtime can
// land real, governed changes into the shared `neleus_grc` vault. It calls the sidecar (:3001) with the
// brain's vault writer key (secrets/grc-api-key: node, link and audit scopes) + the X-AI-* provenance headers as
// apps/brain/grc.mjs, so every write records aiGenerated=true + model + session and is distinguishable from a human
// write in the desktop app's Audit trail. Two-lock is enforced BOTH here (client guard on set_status) AND
// server-side by the sidecar — this connector is a thin wrapper over the SAME guarded routes, never a
// second policy engine.
//
// Governance note: nothing here decides whether a write is ALLOWED. That is the broker's job — every tool
// this connector exposes routes through the runtime gate → broker's grc branch (operator approval) before
// it ever reaches this client. The client only performs an already-approved write, faithfully carrying the
// acting-agent + AI provenance so the audit chain is honest.
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isOmnitrexId } from "../../../../packages/shared/vault-id.mjs";
import { sidecarGate } from "../../../../packages/shared/sidecar-gate.mjs";

// This file is bundled into dist/index.js, so import.meta.url is that file: ../../../.. from dist/ is the repository root.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const SIDECAR_PORT = Number(process.env.NELEUS_SIDECAR_PORT || 3001);
// NELEUS_SIDECAR_URL first, as every sibling connector reads it (the process that starts the connector sets it).
const SIDECAR = (process.env.NELEUS_SIDECAR_URL || `http://127.0.0.1:${SIDECAR_PORT}`).replace(/\/+$/, "");
// The writer key leaves for a local API only after the listener proves it holds this installation's per-boot API
// secret (<root>/var/sidecar-proof-<port>, packages/shared/sidecar-gate.mjs): a listener that cannot prove it
// receives nothing. A passed proof is reused for 10 s, a failed one never.
const ensureSidecarProven = sidecarGate({ root: ROOT, url: SIDECAR });

// The agent this connector writes AS (the vault's two-lock). The sidecar applies MIN(human, agent),
// so this header can only NARROW authority, never escalate. The agent runtime is the Neleus brain, so it
// acts AS Neleus — the same principal apps/brain/grc.mjs writes use. Overridable.
const ACTING_AGENT = process.env.NELEUS_GRC_ACTING_AGENT || "Neleus";
// AI provenance model recorded on every write. The agent runtime forwards the gated model id
// via NELEUS_GRC_AI_MODEL so the vault records WHICH model authored the mutation.
// Falls back to a truthful runtime label rather than a misleading model id.
const AI_MODEL = process.env.NELEUS_GRC_AI_MODEL || "neleus-sovereign";
// Optional AI session marker for provenance traceability (the standalone MCP child cannot see the per-turn
// chat session; env-provided when the deployment threads one, else a stable lane marker).
const AI_SESSION = process.env.NELEUS_GRC_AI_SESSION || "sovereign-runtime";

// Machine key: env override wins, else the gitignored secrets/grc-api-key file (minted by setup, in
// apps/api/prisma/setup-machine-keys.ts). Read by absolute path — the stdio MCP child does NOT inherit the
// gateway's process.env, so env is only present if explicitly forwarded (runtime-neleus.mjs). Fail loud.
let cachedKey: string | null = null;
async function apiKey(): Promise<string> {
  if (cachedKey) return cachedKey;
  const fromEnv = process.env.NELEUS_GRC_API_KEY?.trim();
  if (fromEnv) return (cachedKey = fromEnv);
  try {
    const k = (await readFile(path.join(ROOT, "secrets", "grc-api-key"), "utf8")).trim();
    if (k) return (cachedKey = k);
  } catch { /* falls through */ }
  throw new Error("no GRC API key — set NELEUS_GRC_API_KEY or re-run `npm run setup`, which mints secrets/grc-api-key");
}

type Json = Record<string, unknown>;
interface CallOpts { body?: Json; form?: FormData; ai?: boolean }

// Thin fetch wrapper mirroring apps/brain/grc.mjs call(): attaches the machine key + acting-agent header, and
// (for writes) the X-AI provenance headers. A JSON body sets its own content-type; a multipart `form` must
// NOT (fetch adds the boundary). Surfaces sidecar errors clearly; 15s timeout so a hung sidecar can't stall.
async function call(method: string, pathname: string, opts: CallOpts = {}): Promise<Json> {
  const key = await apiKey();
  await ensureSidecarProven();
  const headers: Record<string, string> = { "X-API-Key": key, "X-Acting-Agent-Id": ACTING_AGENT };
  const humanToken = process.env.NELEUS_HUMAN_TOKEN?.trim();
  if (humanToken) headers["Authorization"] = `Bearer ${humanToken}`;
  // a machine-key call must NAME its tenant (the sidecar refuses silence). This connector
  // is estate-bound by construction (its env is frozen at gateway boot, so a per-turn tenant cannot reach
  // it); the PER-TURN tenant honesty for the sovereign lane is enforced at the brain's runtime gate, which
  // denies vault tools to turns whose app session is in another tenant.
  const actingGroup = process.env.NELEUS_GRC_TENANT?.trim() || "key-tenant";
  headers["X-Acting-Group-Id"] = actingGroup;
  if (opts.body && !opts.form) headers["Content-Type"] = "application/json";
  if (opts.ai) {
    headers["X-AI-Generated"] = "true";
    headers["X-AI-Model"] = AI_MODEL;
    headers["X-AI-Session-Id"] = AI_SESSION;
  }
  let res: Response;
  try {
    res = await fetch(`${SIDECAR}${pathname}`, {
      method,
      headers,
      body: opts.form ?? (opts.body ? JSON.stringify(opts.body) : undefined),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    const err = e as Error;
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      throw new Error(`sidecar timed out after 15s — GRC ${method} ${pathname} (is it hung? npm run dev)`);
    }
    throw new Error(`sidecar unreachable at ${SIDECAR} — is it running? (npm run dev) [${err.message}]`);
  }
  const text = await res.text();
  let json: Json; try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) {
    const msg = (json?.message as string) || (json?.error as string) || text?.slice(0, 300) || res.statusText;
    if (res.status === 429) {
      const ra = res.headers.get("retry-after");
      throw new Error(`GRC ${method} ${pathname} → 429: rate-limited — wait ${ra ? `${ra}s` : "a moment"} (${msg})`);
    }
    throw new Error(`GRC ${method} ${pathname} → ${res.status}: ${msg}`);
  }
  return json;
}

const slug = (s: string) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32);

// Human-owned terminal states: an agent may not move a node out of one, nor create a node in one (the same set as
// apps/brain/grc.mjs and the sidecar's HUMAN_TERMINAL_STATUSES; DELETED is a tombstone).
export const TERMINAL_STATUSES = ["CLOSED", "RISK_ACCEPTED", "DELETED"];

const node = (out: Json) => (out.node as Json) || out;

export async function getNode(nodeId: string): Promise<Json> {
  if (!nodeId) throw new Error("getNode needs a nodeId");
  return node(await call("GET", `/api/nodes/${encodeURIComponent(nodeId)}`));
}

export async function getByOmnitrexId(omnitrexId: string): Promise<Json> {
  return node(await call("GET", `/api/nodes/by-omnitrex-id/${encodeURIComponent(omnitrexId)}`));
}

// Resolve a parent given as a human omnitrexId or a raw node id.
export async function resolveParent(ref?: string): Promise<string | undefined> {
  if (!ref) return undefined;
  if (isOmnitrexId(ref)) {
    const n = await getByOmnitrexId(ref);
    if (!n?.id) throw new Error(`parent not found: ${ref}`);
    return n.id as string;
  }
  return ref; // assume it's already a raw node id
}

export interface CreateNodeFields {
  domainCode: string; layerCode: string; name: string;
  sourceId?: string; parentId?: string; orgUnitNodeId?: string;
  description?: string; notes?: string; statusValue?: string; sourceSystem?: string;
  recordClass?: "RECORD" | "CONTROLLED_DOCUMENT";
  // The accountable human. Omitted, the sidecar records the domain seat's human owner on the node at create;
  // an AGENT create that resolves no live accountable human either way is refused (403 NO_ACCOUNTABLE_HUMAN).
  headId?: string;
  // the governed BODY of a controlled document. Sent on the create itself, so
  // the sovereign lane can produce a compliant controlled document in ONE call
  // (`description` is not the governed body).
  workingDocBody?: string;
}

export async function createNode(f: CreateNodeFields): Promise<Json> {
  if (!f?.domainCode || !f?.layerCode || !f?.name) throw new Error("createNode needs domainCode, layerCode, name");
  // A node is never BORN in a human-owned terminal state: that would be the closure an agent may not perform, reached
  // by the create instead of a status change. Refused here, before any request leaves.
  if (f.statusValue && TERMINAL_STATUSES.includes(String(f.statusValue).trim().toUpperCase())) {
    throw new Error(`an agent may not create a node in the human-owned terminal state ${String(f.statusValue).trim().toUpperCase()}; create it in a working status, then propose the move with grc_set_status (the operator approves it)`);
  }
  const sourceId = f.sourceId || `${slug(f.name) || "node"}-${randomBytes(2).toString("hex")}`;
  const body: Json = {
    domainCode: f.domainCode, layerCode: f.layerCode, name: f.name, sourceId,
    ...(f.parentId ? { parentId: f.parentId } : {}),
    ...(f.orgUnitNodeId ? { orgUnitNodeId: f.orgUnitNodeId } : {}),
    ...(f.description ? { description: f.description } : {}),
    ...(f.notes ? { notes: f.notes } : {}),
    ...(f.statusValue ? { statusValue: f.statusValue } : {}),
    ...(f.sourceSystem ? { sourceSystem: f.sourceSystem } : {}),
    ...(f.recordClass ? { recordClass: f.recordClass } : {}),
    ...(f.headId ? { headId: f.headId } : {}),
    ...(f.workingDocBody ? { workingDocBody: f.workingDocBody } : {}),
  };
  return node(await call("POST", "/api/nodes", { body, ai: true }));
}

// Deliberately NARROW to the three fields grc_update_node exposes (server.ts). apps/brain/grc.mjs
// updateNode also forwards statusValue + ownership seats (for owner/rating backfills), but this connector
// must NOT: statusValue would route a status change AROUND the two-lock guard in setStatus, and there is no
// legitimate sovereign-lane reason to reassign ownership. Keeping the allowlist to name/description/notes
// means the two-lock cannot be bypassed even if the tool schema is later widened.
export async function updateNode(nodeId: string, fields: Json = {}): Promise<Json> {
  if (!nodeId) throw new Error("updateNode needs a nodeId");
  const body: Json = {};
  // workingDocBody joins the allowlist for the same reason description is on it — it IS the body, just in
  // the governed place. It carries none of statusValue's two-lock-bypass risk: the sidecar routes it
  // through checkinWorkingDoc, which anchors a hash-chained CHECKIN row under the caller's own principals.
  for (const k of ["name", "description", "notes", "workingDocBody"]) {
    if (fields[k] !== undefined) body[k] = fields[k];
  }
  if (Object.keys(body).length === 0) throw new Error("updateNode: no updatable fields given");
  return node(await call("PATCH", `/api/nodes/${encodeURIComponent(nodeId)}`, { body, ai: true }));
}

export async function createLink(sourceNodeId: string, targetNodeId: string, linkType?: string, notes?: string): Promise<Json> {
  if (!sourceNodeId || !targetNodeId) throw new Error("createLink needs sourceNodeId and targetNodeId");
  const body: Json = { targetNodeId, ...(linkType ? { linkType } : {}), ...(notes ? { notes } : {}) };
  const out = await call("POST", `/api/nodes/${encodeURIComponent(sourceNodeId)}/links`, { body, ai: true });
  return (out.link as Json) || out;
}

/** An agent picks this name freely (a quoted title, a colon). The API writes the upload under it first, and Windows
 *  refuses these characters in a file name (also in the form an upload decodes, %22), so each becomes "_". The same line is in apps/brain/grc.mjs. */
export const evidenceFileName = (name: string): string => String(name).replace(/[<>:"|?*\x00-\x1f]|%(?:22|0[ad])/gi, '_');

export async function attachEvidence(nodeId: string, f: { fileName: string; content: string; category?: string }): Promise<Json> {
  if (!nodeId || !f?.fileName || f?.content == null) throw new Error("attachEvidence needs nodeId, fileName and content");
  const type = /\.md$/i.test(f.fileName) ? "text/markdown" : "text/plain";
  const form = new FormData();
  form.append("file", new Blob([String(f.content)], { type }), evidenceFileName(f.fileName));
  form.append("category", f.category || "EVIDENCE");
  const out = await call("POST", `/api/nodes/${encodeURIComponent(nodeId)}/attachments`, { form, ai: true });
  return (out.attachment as Json) || out;
}

// Transition status with the two-lock guard: refuse to move a node in a human-owned terminal state
// (CLOSED / RISK_ACCEPTED). Defense in depth — the sidecar also refuses these server-side.
export async function setStatus(nodeId: string, statusValue: string): Promise<Json> {
  if (!nodeId || !statusValue) throw new Error("setStatus needs nodeId and statusValue");
  const current = await getNode(nodeId);
  const cur = current?.statusValue as string | undefined;
  if (cur && TERMINAL_STATUSES.includes(cur)) {
    throw new Error(`node is in human-owned terminal state ${cur} — an agent may not change it (only the operator can)`);
  }
  return node(await call("PATCH", `/api/nodes/${encodeURIComponent(nodeId)}`, { body: { statusValue }, ai: true }));
}

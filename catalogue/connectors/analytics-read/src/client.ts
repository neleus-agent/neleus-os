/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// analytics-read → GRC sidecar READ client.
//
// Wraps the EXISTING sidecar read surface (:3001) with a read-only machine API key and the acting agent's
// name in X-Acting-Agent-Id (ACTING_AGENT below; the brain names Neleus), so every call is a
// governed-vault READ under that agent's own read grants
// (AgentDomainPermission) + the sidecar's field masking (fieldVisibility.ts). This connector NEVER
// writes — there is no mutation method here, and the broker hard-denies any non-read op by catalogue.
//
// Key resolution: NELEUS_ANALYTICS_API_KEY env wins, else the gitignored secrets/analytics-read-key file, which
// setup mints with the nodes:read scope only (owned by the install's owner, so module-gated reads an extension
// declares pass). It is not the brain's vault writer key: read-only holds in the credential, not only in code. Fail loud.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isOmnitrexId } from "../../../../packages/shared/vault-id.mjs";
import { sidecarGate } from "../../../../packages/shared/sidecar-gate.mjs";

// This file is bundled into dist/index.js, so import.meta.url is that file: ../../../.. from dist/ is the repository root.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
// NELEUS_SIDECAR_URL is set by the process that starts the connector; the port form remains as fallback.
const SIDECAR_PORT = Number(process.env.NELEUS_SIDECAR_PORT || 3001);
const SIDECAR = (process.env.NELEUS_SIDECAR_URL || `http://127.0.0.1:${SIDECAR_PORT}`).replace(/\/+$/, "");
// The read key leaves for a local API only after the listener proves it holds this installation's per-boot API
// secret (<root>/var/sidecar-proof-<port>, packages/shared/sidecar-gate.mjs): a listener that cannot prove it
// receives nothing. A passed proof is reused for 10 s, a failed one never.
const ensureSidecarProven = sidecarGate({ root: ROOT, url: SIDECAR });
// The agent this connector reads AS (the vault's two-lock). The sidecar applies MIN(human, agent),
// so this header can only NARROW authority, never escalate. Overridable per-deployment.
const ACTING_AGENT = process.env.NELEUS_ANALYTICS_ACTING_AGENT || "Ava";

let cachedKey: string | null = null;
async function apiKey(): Promise<string> {
  if (cachedKey) return cachedKey;
  const fromEnv = process.env.NELEUS_ANALYTICS_API_KEY?.trim();
  if (fromEnv) return (cachedKey = fromEnv);
  try {
    const k = (await readFile(path.join(ROOT, "secrets", "analytics-read-key"), "utf8")).trim();
    if (k) return (cachedKey = k);
  } catch { /* falls through */ }
  throw new Error("no analytics read key — set NELEUS_ANALYTICS_API_KEY or re-run `npm run setup`, which mints secrets/analytics-read-key");
}

type Query = Record<string, string | number | undefined>;
function qs(q: Query): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

// GET-only fetch wrapper. Attaches the machine key + the acting-agent header; surfaces sidecar errors
// clearly. `raw` returns the response text as-is (for the CSV export); otherwise JSON is parsed.
async function get(pathname: string, opts: { raw?: boolean } = {}): Promise<unknown> {
  const key = await apiKey();
  await ensureSidecarProven();
  const headers: Record<string, string> = { "X-API-Key": key, "X-Acting-Agent-Id": ACTING_AGENT };
  // a machine-key call must NAME its tenant (the sidecar refuses silence). Estate-bound by
  // construction (boot-frozen env); per-turn tenant honesty is enforced at the brain's runtime gate.
  headers["X-Acting-Group-Id"] = process.env.NELEUS_GRC_TENANT?.trim() || "key-tenant";
  let res: Response;
  try {
    res = await fetch(`${SIDECAR}${pathname}`, { method: "GET", headers });
  } catch (e) {
    throw new Error(`sidecar unreachable at ${SIDECAR} — is it running? (npm run dev) [${(e as Error).message}]`);
  }
  const text = await res.text();
  if (!res.ok) {
    let msg = text?.slice(0, 300) || res.statusText;
    try { const j = JSON.parse(text); msg = j?.message || j?.error || msg; } catch { /* keep text */ }
    throw new Error(`analytics-read GET ${pathname} → ${res.status}: ${msg}`);
  }
  if (opts.raw) return text;
  try { return text ? JSON.parse(text) : {}; } catch { return { raw: text }; }
}

export const readNodes = (a: { search?: string; domainCode?: string; limit?: number }) =>
  get(`/api/nodes${qs({ search: a.search, domainCode: a.domainCode, limit: a.limit ?? 20 })}`);

// A human-facing omnitrexId is not a cuid — the /:id route 404s on it and
// that 404 reads as "the node does not exist". Route each id
// shape to the door that can answer it; the one shared pattern (packages/shared/vault-id.mjs).
export const readNode = (id: string) =>
  isOmnitrexId(id)
    ? get(`/api/nodes/by-omnitrex-id/${encodeURIComponent(id)}`)
    : get(`/api/nodes/${encodeURIComponent(id)}`).catch((e: Error) => {
        if (/→ 404/.test(e.message)) throw new Error(`${e.message} — no node with INTERNAL id "${id}"; this does not mean the record is absent from the vault. If you have a human-facing omnitrexId (XXXXX-DOMAIN-NNNNNNN), pass it to read_node directly or use read_nodes with search.`);
        throw e;
      });

export const readGraph = (a: { domains?: string; status?: string }) =>
  get(`/api/graph${qs({ domains: a.domains, status: a.status })}`);

/** A read an installed extension declared as data: GET `route` with the given query parameters. */
export const readDeclared = (route: string, query: Record<string, unknown>, raw = false) =>
  get(`${route}${qs(query as Record<string, string | number | undefined>)}`, raw ? { raw: true } : {});

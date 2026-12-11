/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus brain → GRC sidecar client.
//
// The seam that lets a DESKTOP-side agent action land a real node in the shared GRC vault
// (`neleus_grc`), badged as agent-authored. It calls the sidecar (:3001) with a least-privilege
// machine API key (scopes nodes:write/nodes:read/audit:read, minted by `npm run setup`
// into secrets/grc-api-key) plus the X-AI-* provenance headers, so the write records
// aiGenerated=true + model + session — distinguishable from a human write in a node's Audit trail (the vault view).
//
// Reused by the brain's `grc_create_node` tool (server.mjs) AND runnable directly as a desktop action:
//   node apps/brain/grc.mjs create --domain ORG --layer HOLD --name "Example Holding" --source example
//   node apps/brain/grc.mjs create --domain ORG --layer ENTY --name "R&D" --parent NELEUS-... --source rnd
//   node apps/brain/grc.mjs search --q Neleus
//   node apps/brain/grc.mjs get N
//   node apps/brain/grc.mjs audit --limit 5
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import { isOmnitrexId } from '../../packages/shared/vault-id.mjs';
import { sidecarGate } from '../../packages/shared/sidecar-gate.mjs';

const ROOT = repoRoot();
const SIDECAR_PORT = Number(process.env.NELEUS_SIDECAR_PORT || 3001);
const SIDECAR = `http://127.0.0.1:${SIDECAR_PORT}`;
// Nothing (no machine key, no Bearer) leaves for the API until the listener proves it holds this installation's
// per-boot API secret; a passed proof is reused for 10 s, a failed one never (packages/shared/sidecar-gate.mjs).
const ensureSidecarProven = sidecarGate({ root: ROOT, url: SIDECAR });
// The model recorded as AI provenance on a write whose caller named none. It is whatever this brain is
// configured to run (NELEUS_MODEL); with nothing configured it says so, and never claims a model that may not
// be the one that wrote.
export const DEFAULT_MODEL = process.env.NELEUS_MODEL || 'unspecified';
// The agent this brain acts AS (OmniVault two-lock). The sidecar validates it against the
// registry and applies Lock B (AgentDomainPermission); the machine key proves "genuine brain" and the
// acting human stays the key's owner (or a forwarded Bearer JWT). Overridable per-deployment.
export const ACTING_AGENT = process.env.NELEUS_ACTING_AGENT || 'Neleus';

// Machine key: env override wins (CI), else the gitignored secrets/ file (minted by `npm run setup`).
// Fail loud rather than silently no-op.
async function grcApiKey() {
  const fromEnv = process.env.NELEUS_GRC_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    const k = (await readFile(path.join(ROOT, 'secrets', 'grc-api-key'), 'utf8')).trim();
    if (k) return k;
  } catch { /* falls through */ }
  throw new Error('no GRC API key — set NELEUS_GRC_API_KEY or run `npm run setup`');
}

// Thin fetch wrapper: attaches the machine key + (for writes) the X-AI provenance headers, and
// surfaces sidecar errors clearly (unreachable → is it running? / non-2xx → status + body).
//
// The `ai` bag is the PER-CALL acting context, not just provenance:
//   { model, sessionId,            // AI provenance (as before)
//     actingAgent,                 // the persona this call acts AS (X-Acting-Agent-Id) — @-direct turns
//                                  //   pass their persona so Lock B fires on ITS grants, not Neleus's
//     humanToken,                  // the app session's Bearer token — when present the sidecar resolves
//                                  //   the ACTING TENANT from the token (server-verified), so a turn in
//                                  //   a client tenant acts THERE, never silently on the estate
//     actingGroup }                // explicit machine-lane tenant (usually 'key-tenant') for headless
//                                  //   estate callers; NO DEFAULT — a tenant-less machine call REFUSES
//                                  //   at the sidecar (TENANT_CONTEXT_REQUIRED), by design.
async function call(method, pathname, { body, form, ai } = {}) {
  const key = await grcApiKey();
  await ensureSidecarProven();
  // X-API-Key = the machine key (agent-auth + "genuine brain" proof). X-Acting-Agent-Id names the
  // agent for the two-lock gate — the sidecar mints identity server-side and applies MIN(human, agent),
  // so this header can only NARROW authority, never escalate (safe even if the flag is off, where the
  // sidecar simply ignores it). A human Bearer token (per-call ai.humanToken, else NELEUS_HUMAN_TOKEN)
  // carries Lock A + the acting tenant when running multi-user; absent it, the sidecar requires an
  // explicit X-Acting-Group-Id and refuses tenant-less machine calls.
  const headers = { 'X-API-Key': key, 'X-Acting-Agent-Id': ai?.actingAgent || ACTING_AGENT };
  const humanToken = ai?.humanToken?.trim() || process.env.NELEUS_HUMAN_TOKEN?.trim();
  if (humanToken) headers['Authorization'] = `Bearer ${humanToken}`;
  const actingGroup = ai?.actingGroup?.trim() || process.env.NELEUS_GRC_TENANT?.trim();
  if (actingGroup) headers['X-Acting-Group-Id'] = actingGroup;
  // JSON body sets its own content-type; a multipart `form` (FormData) must NOT — fetch adds the boundary.
  if (body && !form) headers['Content-Type'] = 'application/json';
  // AI provenance only when the bag carries actual provenance — the bag now also rides acting context
  // (actingAgent/humanToken/actingGroup) on reads, which must not stamp X-AI-Generated on a GET.
  if (ai?.model || ai?.sessionId) {
    headers['X-AI-Generated'] = 'true';
    if (ai.model) headers['X-AI-Model'] = ai.model;
    if (ai.sessionId) headers['X-AI-Session-Id'] = ai.sessionId;
  }
  let res;
  try {
    // A hung sidecar must not stall the whole turn for ~300s: cap every sidecar call at 15s.
    res = await fetch(`${SIDECAR}${pathname}`, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined), signal: AbortSignal.timeout(15000) });
  } catch (e) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw new Error(`sidecar timed out after 15s — GRC ${method} ${pathname} (is it hung? npm run dev)`);
    throw new Error(`sidecar unreachable at ${SIDECAR} — is it running? (npm run dev) [${e.message}]`);
  }
  const text = await res.text();
  let json; try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) {
    const msg = json?.message || json?.error || text?.slice(0, 300) || res.statusText;
    if (res.status === 429) {
      const ra = res.headers.get('retry-after');
      throw new Error(`GRC ${method} ${pathname} → 429: rate-limited — wait ${ra ? `${ra}s` : 'a moment'} before retrying (${msg})`);
    }
    throw new Error(`GRC ${method} ${pathname} → ${res.status}: ${msg}`);
  }
  return json;
}

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32);

/**
 * Create a GRC node as an agent-authored write.
 * @param {object} f - { domainCode, layerCode, name, sourceId?, parentId?, description?, notes?, statusValue?, sourceSystem?, recordClass?, headId? }
 * headId = the ACCOUNTABLE HUMAN's user id. Set it: the sidecar REFUSES an agent-context create that
 * resolves no live accountable human (403 NO_ACCOUNTABLE_HUMAN), and a
 * domain-seat fallback only exists for domains that have a seat.
 * recordClass ('RECORD' | 'CONTROLLED_DOCUMENT') may be set at create and is ALSO PATCH-mutable
 * (crud.ts): a node minted RECORD can be promoted to CONTROLLED_DOCUMENT (gaining a working document),
 * while a downgrade CONTROLLED_DOCUMENT→RECORD is refused (409). Pass it deliberately.
 * workingDocBody (markdown) lands the governed working document on the SAME call — the route creates it
 * at v1 and anchors the CHECKIN audit row. Only meaningful with recordClass 'CONTROLLED_DOCUMENT'.
 * @param {object} [ai] - { model?, sessionId? } AI provenance (aiGenerated is always true for this path)
 */
export async function createNode(f, ai = {}) {
  if (!f?.domainCode || !f?.layerCode || !f?.name) throw new Error('createNode needs domainCode, layerCode, name');
  // EXTERNAL golden-source domains (e.g. NELEUS ORG) require a client sourceId; auto-derive if absent.
  const sourceId = f.sourceId || `${slug(f.name) || 'node'}-${randomBytes(2).toString('hex')}`;
  const body = {
    domainCode: f.domainCode, layerCode: f.layerCode, name: f.name, sourceId,
    ...(f.parentId ? { parentId: f.parentId } : {}),
    // Non-ORG domain nodes require an org-unit anchor; forward it when supplied
    // (the sidecar rejects non-ORG creates without it).
    ...(f.orgUnitNodeId ? { orgUnitNodeId: f.orgUnitNodeId } : {}),
    ...(f.description ? { description: f.description } : {}),
    ...(f.notes ? { notes: f.notes } : {}),
    ...(f.statusValue ? { statusValue: f.statusValue } : {}),
    ...(f.sourceSystem ? { sourceSystem: f.sourceSystem } : {}),
    ...(f.recordClass ? { recordClass: f.recordClass } : {}),
    ...(f.headId ? { headId: f.headId } : {}),
    // This body is an allow-list: a field left out of it is dropped silently (a dropped field
    // cannot 400), so workingDocBody must be listed here for POST /api/nodes to receive it.
    ...(f.workingDocBody ? { workingDocBody: f.workingDocBody } : {}),
  };
  const out = await call('POST', '/api/nodes', { body, ai: { ...ai, model: ai.model || DEFAULT_MODEL } });
  return out.node || out;
}

// Human-owned terminal states an agent may not move (CLOSED and RISK_ACCEPTED are the operator's to move).
// Same set as the sidecar's statusConstants.HUMAN_TERMINAL_STATUSES (DELETED = a tombstone).
export const TERMINAL_STATUSES = ['CLOSED', 'RISK_ACCEPTED', 'DELETED'];

// Fetch a node by its raw id (GET /api/nodes/:id) — used by setStatus's two-lock guard.
export async function getNode(nodeId) {
  if (!nodeId) throw new Error('getNode needs a nodeId');
  const out = await call('GET', `/api/nodes/${encodeURIComponent(nodeId)}`);
  return out.node || out;
}

/**
 * Update mutable fields on an existing node (agent-authored write). PATCH /api/nodes/:id.
 * Only the keys present in `fields` are sent (the route updates just what it receives).
 * @param {string} nodeId - raw node id (the id returned by createNode)
 * @param {object} fields - { name?, description?, notes?, statusValue?, sourceSystem?, headId?, assigneeId?, delegateId?, agentAssigneeId?, agentSecondaryId? }
 * @param {object} [ai] - { model?, sessionId? } AI provenance
 */
export async function updateNode(nodeId, fields = {}, ai = {}) {
  if (!nodeId) throw new Error('updateNode needs a nodeId');
  const body = {};
  // Ownership fields (headId/assigneeId/delegateId + A2 agent seats) are settable so
  // owner/rating backfills can run through the governed write path, not raw SQL.
  for (const k of ['name', 'description', 'notes', 'statusValue', 'sourceSystem',
                   'headId', 'assigneeId', 'delegateId', 'agentAssigneeId', 'agentSecondaryId',
                   'criticality', 'parentId', 'orgUnitNodeId']) {
    if (fields[k] !== undefined) body[k] = fields[k];
  }
  if (Object.keys(body).length === 0) throw new Error('updateNode: no updatable fields given');
  const out = await call('PATCH', `/api/nodes/${encodeURIComponent(nodeId)}`, { body, ai: { ...ai, model: ai.model || DEFAULT_MODEL } });
  return out.node || out;
}

/**
 * Create a TYPED, directed cross-domain link source→target (agent-authored). POST /api/nodes/:sourceNodeId/links.
 * @param {string} sourceNodeId - raw id of the source node
 * @param {string} targetNodeId - raw id of the target node
 * @param {string} [linkType] - a NodeLinkType value (default RELATES_TO if absent)
 * @param {string} [notes]
 * @param {object} [ai]
 */
export async function createLink(sourceNodeId, targetNodeId, linkType, notes, ai = {}) {
  if (!sourceNodeId || !targetNodeId) throw new Error('createLink needs sourceNodeId and targetNodeId');
  const body = { targetNodeId, ...(linkType ? { linkType } : {}), ...(notes ? { notes } : {}) };
  const out = await call('POST', `/api/nodes/${encodeURIComponent(sourceNodeId)}/links`, { body, ai: { ...ai, model: ai.model || DEFAULT_MODEL } });
  return out.link || out;
}

/** An agent picks this name freely (a quoted title, a colon). The API writes the upload under it first, and Windows
 *  refuses these characters in a file name (also in the form an upload decodes, %22), so each becomes "_". The same line is in the grc-write connector. */
export const evidenceFileName = (name) => String(name).replace(/[<>:"|?*\x00-\x1f]|%(?:22|0[ad])/gi, '_');

/**
 * Attach inline text/markdown as an evidence file to a node (agent-authored). POST /api/nodes/:id/attachments.
 * The sidecar route is multipart (multer upload.single('file')); we build multipart/form-data from the
 * inline content — no temp file needed — using the global FormData/Blob (Node 18+). Category defaults to EVIDENCE.
 * @param {string} nodeId - raw node id
 * @param {object} f - { fileName, content, category? }
 * @param {object} [ai]
 */
export async function attachEvidence(nodeId, { fileName, content, category = 'EVIDENCE' } = {}, ai = {}) {
  if (!nodeId || !fileName || content == null) throw new Error('attachEvidence needs nodeId, fileName and content');
  const type = /\.md$/i.test(fileName) ? 'text/markdown' : 'text/plain'; // both are on the route's allowlist
  const form = new FormData();
  form.append('file', new Blob([String(content)], { type }), evidenceFileName(fileName));
  form.append('category', category);
  const out = await call('POST', `/api/nodes/${encodeURIComponent(nodeId)}/attachments`, { form, ai: { ...ai, model: ai.model || DEFAULT_MODEL } });
  return out.attachment || out;
}

/**
 * List a node's live attachments (newest first). GET /api/nodes/:id/attachments.
 * `get` does not show attachments, so this is how evidence on a node is verified.
 * @param {string} nodeId - raw node id
 * @returns {Promise<object[]>} attachment rows ({ id, fileName, category, fileSize, createdAt, ... })
 */
export async function listAttachments(nodeId) {
  if (!nodeId) throw new Error('listAttachments needs a nodeId');
  const out = await call('GET', `/api/nodes/${encodeURIComponent(nodeId)}/attachments`);
  return out.attachments || [];
}

// ---- Working document (the LIVING body of a CONTROLLED_DOCUMENT node) ----
//
// Lifecycle split: a node's BODY lives in its working doc while it
// is living and being edited (mutable, versioned, SHA-256-chained); `notes` is a short POINTER only; at a
// trigger (decision made, status → terminal, sign-off) the body is FROZEN into a tamper-evident evidence
// attachment via freezeWorkingDoc. Never hand-build the evidence blob — freeze promotes it with hash +
// provenance intact. All three only work on recordClass=CONTROLLED_DOCUMENT nodes (the sidecar throws
// NOT_CONTROLLED_DOCUMENT → 409 otherwise).

/**
 * Read a node's living working document. GET /api/nodes/:id/working-doc.
 * @param {string} nodeId - raw node id
 * @returns {Promise<object|null>} the working doc ({ body, version, contentSha256, ... }) or null if
 *   none exists yet (a node can be a CONTROLLED_DOCUMENT with no working doc until its first check-in).
 */
export async function getWorkingDoc(nodeId) {
  if (!nodeId) throw new Error('getWorkingDoc needs a nodeId');
  const out = await call('GET', `/api/nodes/${encodeURIComponent(nodeId)}/working-doc`);
  return out.workingDoc ?? null;
}

/**
 * Commit a new body to a node's working document (agent-authored). POST /api/nodes/:id/working-doc/checkin.
 * The FIRST check-in auto-creates the working doc at v1 — no prior checkout needed. Later check-ins bump the version.
 * The sidecar recomputes contentSha256 and anchors a hash-chained CHECKIN audit row in the same
 * transaction. Rejects (409 CHECKOUT_CONFLICT) if another principal currently holds the checkout lock.
 * @param {string} nodeId - raw node id
 * @param {string} body - the full markdown body (replaces the previous version wholesale)
 * @param {object} [ai] - { model?, sessionId? } AI provenance
 */
export async function checkinWorkingDoc(nodeId, body, ai = {}) {
  if (!nodeId) throw new Error('checkinWorkingDoc needs a nodeId');
  if (typeof body !== 'string') throw new Error('checkinWorkingDoc needs a string body (the markdown)');
  // Outer `body` = the JSON payload for `call`; inner `body` = the route's { body } markdown field.
  const out = await call('POST', `/api/nodes/${encodeURIComponent(nodeId)}/working-doc/checkin`,
    { body: { body }, ai: { ...ai, model: ai.model || DEFAULT_MODEL } });
  return out.workingDoc || out;
}

/**
 * Freeze the current working-doc body into a fresh tamper-evident evidence attachment (agent-authored).
 * POST /api/nodes/:id/working-doc/freeze. This is the ONLY sanctioned way to turn a living body into
 * evidence: the sidecar promotes it through the ATTACHED path (hash + provenance intact) and stamps
 * frozenAttachmentId. A checkpoint, not a lock — the living doc keeps evolving after a freeze.
 * @param {string} nodeId - raw node id
 * @param {object} [ai] - { model?, sessionId? } AI provenance
 * @returns {Promise<{attachment: object, workingDoc: object}>} the new evidence attachment + the doc it came from
 */
export async function freezeWorkingDoc(nodeId, ai = {}) {
  if (!nodeId) throw new Error('freezeWorkingDoc needs a nodeId');
  // No request body — the route freezes whatever the working doc currently holds.
  return call('POST', `/api/nodes/${encodeURIComponent(nodeId)}/working-doc/freeze`,
    { ai: { ...ai, model: ai.model || DEFAULT_MODEL } });
}

/**
 * Transition a node's statusValue (agent-authored). PATCH /api/nodes/:id { statusValue }.
 * Two-lock guard: refuses to move a node that is in a human-owned terminal state (CLOSED / RISK_ACCEPTED).
 * Invalid statusValue is left to the sidecar's StatusConfig validation to surface.
 * ⚠ PLCY and PROC/RUN nodes: agent-context status flips are REFUSED by the sidecar (403).
 * Route those through mint-to-close: a human mints POST /nodes/:id/close-authorization
 * (optionally naming the act it authorises, e.g. APPROVED or SIGNED), then the agent executes POST /nodes/:id/close.
 * @param {string} nodeId - raw node id
 * @param {string} statusValue
 * @param {object} [ai]
 */
export async function setStatus(nodeId, statusValue, ai = {}) {
  if (!nodeId || !statusValue) throw new Error('setStatus needs nodeId and statusValue');
  const current = await getNode(nodeId);
  const cur = current?.statusValue;
  if (TERMINAL_STATUSES.includes(cur)) {
    throw new Error(`node is in human-owned terminal state ${cur} — an agent may not change it (only the operator can)`);
  }
  const out = await call('PATCH', `/api/nodes/${encodeURIComponent(nodeId)}`, { body: { statusValue }, ai: { ...ai, model: ai.model || DEFAULT_MODEL } });
  return out.node || out;
}

/** The user a session token belongs to ({ firstName, ... }), from GET /api/auth/me AS that token (a Bearer
 * token takes precedence over the machine key there). Throws on failure. */
export async function whoamiFor(humanToken) {
  if (!humanToken) throw new Error('whoamiFor needs a session token');
  const out = await call('GET', '/api/auth/me', { ai: { humanToken } });
  return out?.data?.user || out?.user || null;
}

/**
 * The machine key's own principal — { id, email, groupId, ... } from GET /api/auth/me. The brain uses
 * `groupId` as THE estate tenant to compare an app session's tenant against (sovereign-lane gate guard,
 *). Explicit 'key-tenant' declaration; throws on failure (callers must fail CLOSED).
 */
export async function whoami() {
  const out = await call('GET', '/api/auth/me', { ai: { actingGroup: 'key-tenant' } });
  const user = out?.data?.user || out?.user || null;
  if (!user?.groupId) throw new Error('whoami: sidecar /api/auth/me returned no groupId');
  return user;
}

export async function getByOmnitrexId(omnitrexId) {
  const out = await call('GET', `/api/nodes/by-omnitrex-id/${encodeURIComponent(omnitrexId)}`);
  return out.node || out;
}

// Direct children of a node (GET /api/nodes/:id/children), every page. Read-only.
export async function getChildren(nodeId, { limit = 100 } = {}) {
  if (!nodeId) throw new Error('getChildren needs a nodeId');
  const all = [];
  let cursor = null;
  do {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (cursor) qs.set('cursor', cursor);
    const out = await call('GET', `/api/nodes/${encodeURIComponent(nodeId)}/children?${qs.toString()}`);
    all.push(...(out.nodes || []));
    cursor = out.nextCursor || null;
  } while (cursor && all.length < 5000);
  return all;
}

export async function searchNodes({ search, domainCode, parentId, limit = 20 } = {}) {
  const qs = new URLSearchParams();
  if (search) qs.set('search', search);
  if (domainCode) qs.set('domainCode', domainCode);
  if (parentId) qs.set('parentId', parentId);
  if (limit) qs.set('limit', String(limit));
  const out = await call('GET', `/api/nodes?${qs.toString()}`);
  return out.nodes || out.data || [];
}

/** One page of a domain's nodes WITH their typed extension rows (GET /api/nodes?includeExtension=true). */
export async function listDomainPage(domainCode, { page = 1, pageSize = 100 } = {}) {
  const qs = new URLSearchParams({ domainCode, includeExtension: 'true', page: String(page), pageSize: String(pageSize) });
  const out = await call('GET', `/api/nodes?${qs.toString()}`);
  return { nodes: out.nodes || [], hasNextPage: !!out.pagination?.hasNextPage };
}

/**
 * Write a node's typed extension row (PATCH /api/nodes/:id/extension, upsert, audit-logged). The row's
 * columns are replaced only where `data` names them; a JSON column is replaced whole, so merge first.
 */
export async function updateExtension(nodeId, extensionType, data, ai = {}) {
  if (!nodeId || !extensionType || !data) throw new Error('updateExtension needs nodeId, extensionType, data');
  return call('PATCH', `/api/nodes/${encodeURIComponent(nodeId)}/extension`, { body: { extensionType, data }, ai: { ...ai, model: ai.model || DEFAULT_MODEL } });
}

export async function recentAudit(limit = 10) {
  const out = await call('GET', `/api/nodes/audit/recent?limit=${encodeURIComponent(limit)}`);
  return out.data ?? out.activities ?? out;
}

// Resolve a --parent given as either a raw node id (cuid) or a human omnitrexId.
export async function resolveParent(ref) {
  if (!ref) return undefined;
  if (isOmnitrexId(ref)) {
    const node = await getByOmnitrexId(ref);
    if (!node?.id) throw new Error(`parent not found: ${ref}`);
    return node.id;
  }
  return ref; // assume it's already a node id
}

// ---- CLI ----
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1]?.startsWith('--') ? true : argv[++i]; out[k] = v ?? true; }
    else out._.push(a);
  }
  return out;
}

/** The commands installed extensions add to this command line, and their usage lines. */
export async function extensionCommands(root = ROOT) {
  const { default: verify } = await import('../../packages/shared/module-verify.cjs');
  const out = { commands: {}, usage: [] };
  for (const x of verify.loadableExtensions(root)) {
    const file = path.join(x.dir, 'brain', 'commands.mjs');
    if (!existsSync(file)) continue;
    const m = await import(pathToFileURL(file).href);
    Object.assign(out.commands, m.commands);
    out.usage.push(...(m.usage ?? []));
  }
  return out;
}

async function cli() {
  const [cmd, ...rest] = process.argv.slice(2);
  const a = parseArgs(rest);
  // CLI = a headless ESTATE tool by definition: declare the machine key's home tenant explicitly
  // (the sidecar refuses tenant-less machine calls; this is the declared, not silent, form).
  if (!process.env.NELEUS_GRC_TENANT) process.env.NELEUS_GRC_TENANT = 'key-tenant';
  if (cmd === 'create') {
    const parentId = await resolveParent(a.parent);
    const node = await createNode(
      { domainCode: a.domain, layerCode: a.layer, name: a.name, sourceId: a.source, parentId,
        description: a.desc, notes: a.notes, statusValue: a.status,
        // --org-unit is required for every non-ORG domain; --head takes a user id; --working-doc a markdown file.
        orgUnitNodeId: await resolveParent(a['org-unit']), headId: a.head, recordClass: a['record-class'],
        workingDocBody: a['working-doc'] ? await readFile(path.resolve(String(a['working-doc'])), 'utf8') : undefined },
      { model: a.model, sessionId: a.session || `cli-${randomBytes(3).toString('hex')}` }
    );
    console.log(`✓ created ${node.omnitrexId} — "${node.name}" [${node.domainCode}/${node.layerCode}]  id=${node.id}`);
    console.log(`  sourceId=${node.sourceId}  aiGenerated=${node.aiGenerated ?? '(see audit)'}`);
    return;
  }
  if (cmd === 'get') {
    const node = await getByOmnitrexId(a._[0] || a.id);
    console.log(JSON.stringify(node, null, 2));
    return;
  }
  if (cmd === 'search') {
    const nodes = await searchNodes({ search: a.q, domainCode: a.domain, limit: Number(a.limit) || 20 });
    console.log(`${nodes.length} node(s):`);
    for (const n of nodes) console.log(`  ${n.omnitrexId}  "${n.name}"  [${n.domainCode}/${n.layerCode}]  status=${n.statusValue ?? '—'}`);
    return;
  }
  // The direct children of a node.
  if (cmd === 'children') {
    const nodes = await searchNodes({ parentId: await resolveParent(a._[0]), limit: Number(a.limit) || 100 });
    console.log(`${nodes.length} child node(s):`);
    for (const n of nodes) console.log(`  ${n.omnitrexId}  "${n.name}"  [${n.domainCode}/${n.layerCode}]  status=${n.statusValue ?? '—'}`);
    return;
  }
  if (cmd === 'audit') {
    const rows = await recentAudit(Number(a.limit) || 10);
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  // working-doc <get|checkin|freeze> <omnitrexId|id> — the living body of a CONTROLLED_DOCUMENT node.
  if (cmd === 'working-doc') {
    const sub = a._[0];
    const nodeId = await resolveParent(a._[1] || a.node); // resolves an omnitrexId or passes an id through
    if (!nodeId) throw new Error('working-doc needs a node (omnitrexId or id)');
    const ai = { model: a.model, sessionId: a.session || `cli-${randomBytes(3).toString('hex')}` };
    if (sub === 'get') {
      const wd = await getWorkingDoc(nodeId);
      if (!wd) { console.log('no working doc on this node (never checked in)'); return; }
      console.log(`v${wd.version}  sha=${(wd.contentSha256 || '').slice(0, 12)}  ${String(wd.body || '').length} bytes  frozenAttachmentId=${wd.frozenAttachmentId ?? '—'}`);
      if (a.body) console.log(`\n${wd.body}`);
      return;
    }
    if (sub === 'checkin') {
      if (!a.file) throw new Error('working-doc checkin needs --file <path> (the markdown body)');
      const wd = await checkinWorkingDoc(nodeId, await readFile(path.resolve(String(a.file)), 'utf8'), ai);
      console.log(`✓ checked in v${wd.version}  sha=${(wd.contentSha256 || '').slice(0, 12)}`);
      return;
    }
    if (sub === 'freeze') {
      const { attachment, workingDoc } = await freezeWorkingDoc(nodeId, ai);
      console.log(`✓ froze v${workingDoc?.version} → attachment ${attachment?.id} "${attachment?.fileName}" (${attachment?.category})`);
      return;
    }
    throw new Error(`unknown working-doc subcommand: ${sub ?? '(none)'} — use get|checkin|freeze`);
  }
  // The direct vault lane for everyday records. Each subcommand
  // is one governed API write with AI provenance, so a CTRL, a RISK, their link and a dated note need no new file.
  const ai = () => ({ model: a.model, sessionId: a.session || `cli-${randomBytes(3).toString('hex')}` });
  if (cmd === 'links') {
    const id = await resolveParent(a._[0]);
    const out = await call('GET', `/api/nodes/${encodeURIComponent(id)}/links`);
    console.log(JSON.stringify(out.links || out, null, 2));
    return;
  }
  if (cmd === 'link') {
    const [src, tgt] = [await resolveParent(a._[0]), await resolveParent(a._[1])];
    if (!src || !tgt) throw new Error('link needs <source> <target> (omnitrexId or id)');
    const l = await createLink(src, tgt, a.type, a.notes, ai());
    console.log(`✓ linked ${a._[0]} -[${l.linkType || a.type || 'RELATES_TO'}]-> ${a._[1]}  id=${l.id}`);
    return;
  }
  if (cmd === 'note') {
    // Appends a dated note (read-modify-write of `notes`); never replaces what is there.
    const id = await resolveParent(a._[0]);
    if (!id || !a.text) throw new Error('note needs <node> --text "..."');
    const n = await getNode(id);
    const add = `[${new Date().toISOString().slice(0, 10)}] ${a.text}`;
    await updateNode(id, { notes: n.notes ? `${n.notes}\n\n${add}` : add }, ai());
    console.log(`✓ note appended to ${n.omnitrexId}`);
    return;
  }
  if (cmd === 'update') {
    // Rename or re-describe a node (PATCH name/description only; notes stay append-only via `note`).
    const id = await resolveParent(a._[0]);
    if (!id || (a.name === undefined && a.desc === undefined)) throw new Error('update needs <node> --name ".." and/or --desc ".."');
    const n = await updateNode(id, { name: a.name, description: a.desc }, ai());
    console.log(`✓ updated ${n.omnitrexId || a._[0]} — "${n.name}"`);
    return;
  }
  if (cmd === 'status') {
    const id = await resolveParent(a._[0]);
    await setStatus(id, a._[1], ai());
    console.log(`✓ ${a._[0]} -> ${a._[1]}`);
    return;
  }
  if (cmd === 'attach') {
    const id = await resolveParent(a._[0]);
    if (!a.file) throw new Error('attach needs <node> --file <path>');
    const att = await attachEvidence(id, { fileName: path.basename(String(a.file)), content: await readFile(path.resolve(String(a.file)), 'utf8'), category: a.category }, ai());
    console.log(`✓ attached ${att.fileName || path.basename(String(a.file))} to ${a._[0]}`);
    return;
  }
  if (cmd === 'attachments') {
    const id = await resolveParent(a._[0]);
    if (!id) throw new Error('attachments needs <node> (omnitrexId or id)');
    const rows = await listAttachments(id);
    console.log(`${rows.length} attachment(s):`);
    for (const t of rows) console.log(`  ${String(t.createdAt || '').slice(0, 10)}  ${t.category}  ${t.fileSize} B  "${t.fileName}"  id=${t.id}`);
    return;
  }
  // A command this file does not have may come from an installed extension: <extension>/brain/commands.mjs exports
  // { commands: { name: (args, client) => ... }, usage: [line, ...] }. Only a verified extension is loaded.
  const extra = await extensionCommands();
  if (cmd && Object.hasOwn(extra.commands, cmd)) return extra.commands[cmd](a, { call, createNode, createLink, getByOmnitrexId, listDomainPage, resolveParent });
  console.log('usage: node apps/brain/grc.mjs <create|get|search|audit|working-doc|links|link|note|status|update|attach|attachments> [--flags]');
  console.log('  create --domain ORG --layer HOLD --name "..." [--source ..] [--parent <omnitrexId|id>] [--org-unit <omnitrexId|id>] [--head <userId>] [--record-class RECORD|CONTROLLED_DOCUMENT] [--working-doc <file>] [--desc ..] [--status ..] [--session ..]');
  console.log('  get <omnitrexId>   |   search [--q ..] [--domain ..] [--limit ..]   |   children <node> [--limit ..]   |   audit [--limit ..]');
  console.log('  working-doc get <omnitrexId|id> [--body]   |   working-doc checkin <omnitrexId|id> --file <path>   |   working-doc freeze <omnitrexId|id>');
  console.log('  links <node>   |   link <source> <target> [--type MONITORS|GOVERNS|AFFECTS|..] [--notes ..]');
  console.log('  note <node> --text "..."   |   status <node> <STATUS>   |   attach <node> --file <path> [--category ..]   |   attachments <node>');
  console.log('  update <node> [--name ".."] [--desc ".."]');
  for (const line of extra.usage) console.log(`  ${line}`);
  process.exitCode = 1;
}

// Run as CLI only when invoked directly (not when imported by server.mjs).
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('grc.mjs')) {
  cli().catch((e) => { console.error('✗', e.message); process.exitCode = 1; });
}

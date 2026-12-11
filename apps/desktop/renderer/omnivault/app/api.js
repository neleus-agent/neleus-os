/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * OmniVault data client — thin helpers over the injected `api.request(method, path, body)`
 * (which proxies the authed sidecar channel in app.js). Each helper unwraps the specific
 * response envelope of its endpoint (the sidecar is not uniform: `/domains` → { domains },
 * `/nodes` → { nodes, nextCursor }, `/registry` & `/omnivault/*` → { success, data }).
 */

import { extensionClientMethods } from './extensions.js';

export function makeClient(api) {
  const req = (m, p, b) => api.request(m, p, b);
  const qs = (params) => {
    const clean = Object.fromEntries(Object.entries(params || {}).filter(([, v]) => v != null && v !== ''));
    const s = new URLSearchParams(clean).toString();
    return s ? '?' + s : '';
  };
  return {
    ...extensionClientMethods({ req, qs, api }), // what installed extensions add; a core method below wins
    req,
    async domains() {
      const j = await req('GET', '/api/domains');
      return (j.domains || []).slice().sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
    },
    // Server-driven node list. Thin pass-through to GET /api/nodes; the only work
    // done here is translating the island's convenient param shapes onto the endpoint's wire format:
    //   statuses[]    → status   (comma-separated → clientStatus[])
    //   layerCodes[]  → layerCodes (comma-separated)
    //   domainCodes[] → domainCodes (comma-separated; multi-domain)
    //   columnFilters[] → filters (JSON array; server validates the operators)
    // Everything else (domainCode, sortBy, sortOrder, page, pageSize, limit, idSearch, sourceSystem,
    // search, includeDeleted, agentId…) passes straight through — `agentId` filters to nodes
    // where the agent holds a seat (agentAssigneeId OR agentSecondaryId; list endpoint only).
    // Surfaces the server `pagination` block ({ page, pageSize, totalCount, totalPages, hasNextPage,
    // hasPrevPage }) when offset paging is used.
    async nodes(params = {}) {
      const { statuses, layerCodes, domainCodes, columnFilters, ...rest } = params;
      const wire = { ...rest };
      if (Array.isArray(statuses) && statuses.length) wire.status = statuses.join(',');
      if (Array.isArray(layerCodes) && layerCodes.length) wire.layerCodes = layerCodes.join(',');
      if (Array.isArray(domainCodes) && domainCodes.length) wire.domainCodes = domainCodes.join(',');
      if (Array.isArray(columnFilters) && columnFilters.length) wire.filters = JSON.stringify(columnFilters);
      const j = await req('GET', '/api/nodes' + qs(wire));
      return {
        nodes: j.nodes || [],
        nextCursor: j.nextCursor || null,
        hasNextPage: !!j.hasNextPage,
        pagination: j.pagination || null,
      };
    },
    // ── the two ANCHORED search modes ──────────────────────────────────
    // Deliberately two helpers, not one `search(mode, …)`. The modes are served by DIFFERENT routes
    // by contract (services/search/contract.ts MODE_SURFACE), and a single helper that picked the
    // route from a string would be the one place a typo could turn "lineage" into a flat search —
    // which is exactly the silent fallback the whole contract exists to refuse.
    //
    // Both return the search envelope UNWRAPPED but WHOLE: { mode, query, anchor, hits, truncated,
    // nodes, pagination, nextCursor, hasNextPage }. `nodes` carries a per-hit `match` explainer that
    // is ALWAYS present on these routes (unlike the flat one, where it is behind includeMatch) —
    // the explainer is the audit justification for a graph hit, not a UX nicety.
    async lineageSearch(anchorId, params = {}) {
      const j = await req('GET', `/api/nodes/${encodeURIComponent(anchorId)}/lineage-search` + qs(params));
      return { ...j, nodes: j.nodes || [], pagination: j.pagination || null };
    },
    async linkSearch(anchorId, params = {}) {
      const { linkTypes, ...rest } = params;
      const wire = { ...rest };
      if (Array.isArray(linkTypes) && linkTypes.length) wire.linkTypes = linkTypes.join(',');
      const j = await req('GET', `/api/nodes/${encodeURIComponent(anchorId)}/link-search` + qs(wire));
      return { ...j, nodes: j.nodes || [], pagination: j.pagination || null };
    },
    // Layer definitions for a domain. GET /api/domains/:code/layers →
    // the predefined layer vocabulary (layerCode + labels), used to populate the layer facet.
    async layers(domainCode) {
      const j = await req('GET', `/api/domains/${encodeURIComponent(domainCode)}/layers`);
      return j.layers || j.data || [];
    },
    // Active layer ladder for a domain (the nav row). GET /api/group-domains/:code/layers →
    // the group's GroupLayerConfig rows { code, level, singularLabel, pluralLabel, isEnabled }. The
    // ENABLED subset (sorted by level asc) is the domain's active layers; the lowest level among them
    // is the HIGHEST active / root layer (mirrors layerService.isRootLayer). Empty when the domain has
    // no group config. NB: this differs from `layers()` above, which returns the global predefined ladder.
    async groupLayers(domainCode) {
      const j = await req('GET', `/api/group-domains/${encodeURIComponent(domainCode)}/layers`);
      return j.layers || j.data || [];
    },
    // Estate graph. `includeUsers` is ALWAYS sent: without it the server counts zero users
    // into summary.totalUsers, so the Analytics "Users" card would read 0 —
    // an honest-looking number that is actually the absence of a request flag.
    // Optional filters: { domains: 'RISK,CTRL', status: 'LIVE,PLANNED' } — CSV strings, the
    // wire format graph.ts already parses. Omitted → the whole estate, unchanged.
    async graph(params = {}) {
      const j = await req('GET', '/api/graph' + qs({ includeLinks: true, includeHierarchy: true, includeUsers: true, ...params }));
      const d = j.data || j;
      return {
        nodes: d.nodes || [],
        hierarchyEdges: d.hierarchyEdges || [],
        linkEdges: d.linkEdges || [],
        summary: d.summary || {},
      };
    },
    async registry() {
      const j = await req('GET', '/api/registry');
      return j.data || j;
    },
    async suppliers() {
      const j = await req('GET', '/api/registry/suppliers');
      const d = j.data || j;
      return d.suppliers || [];
    },
    async toggleSupplier(id, enabled) {
      const j = await req('PATCH', `/api/registry/suppliers/${encodeURIComponent(id)}`, { enabled });
      return j.data || j;
    },
    // ── OmniVault operating actions on governed nodes ──────────
    // enable/disable = archive/restore (isActive), routed through the two-lock write gate
    // (checkDomainPermission). Disabling a governed VNDR node disables its connector.
    async setNodeActive(id, active) {
      const p = `/api/nodes/${encodeURIComponent(id)}${active ? '/restore' : ''}`;
      const j = await req(active ? 'POST' : 'DELETE', p, active ? {} : undefined);
      return j.node || j.data || j;
    },
    // Kanban: status columns for a layer + move a node between them (gated PATCH).
    async statusConfigs(scopeKey) {
      const j = await req('GET', '/api/status-configs' + qs({ scopeKey }));
      return j.statusConfigs || j.data || [];
    },
    async setNodeStatus(id, statusValue) {
      const j = await req('PATCH', `/api/nodes/${encodeURIComponent(id)}`, { statusValue });
      return j.node || j.data || j;
    },
    // ── the detail/edit slide-in write lane ────────────────────
    // Full single-node read (GET /api/nodes/:id → { node }) — parent, children, head/assignee, the
    // extension satellites and every scalar (seat FKs, recordClass, criticality, informationClassification,
    // lawfulBasis…). Richer than a list row, so the panel fetches fresh detail on open.
    async node(id) {
      const j = await req('GET', `/api/nodes/${encodeURIComponent(id)}`);
      return j.node || j.data || j;
    },
    // The node's NodeLink rows: GET /api/nodes/:id/links → { links },
    // BOTH directions merged, each row carrying `connectedNode` (id, name, omnitrexId, domainCode,
    // layer) — cross-domain neighbours included (the route read-gates the ANCHOR's domain only).
    async links(id) {
      const j = await req('GET', `/api/nodes/${encodeURIComponent(id)}/links`);
      return j.links || j.data || [];
    },
    // Batched edit (direct): PATCH /api/nodes/:id with ONLY the changed fields. The route
    // whitelists name/sourceId/description/notes/headId/assigneeId/delegateId/agentAssigneeId/
    // agentSecondaryId/statusValue/criticality/parentId (UpdateNodeInput) and runs the two-lock write
    // gate → an UPDATED audit row per call. Never persists per-field on change.
    async updateNode(id, patch) {
      const j = await req('PATCH', `/api/nodes/${encodeURIComponent(id)}`, patch || {});
      return j.node || j.data || j;
    },
    // Archive (soft-delete) through the SAME governed gate as the tile switch (DELETE /api/nodes/:id →
    // isActive=false + an ARCHIVED audit row). `reason` is the deliberate-intent capture from the confirm
    // dialog; it rides the request body (the archive handler ignores it today — forward-compatible).
    async archiveNode(id, reason) {
      const j = await req('DELETE', `/api/nodes/${encodeURIComponent(id)}`, reason ? { reason } : undefined);
      return j.node || j.data || j;
    },
    // ── reverse family-filter + layer-settings gear drawer ──────────
    // Ancestor chain for a node (GET /api/nodes/:id/ancestors → { ancestors }), root-first:
    // [{ id, name, omnitrexId, layerLevel }]. Powers the descendant→ancestor family direction.
    // NB the walk does not filter isActive — an archived ancestor is in the chain but won't
    // show in the (active-only) list view.
    async ancestors(id) {
      const j = await req('GET', `/api/nodes/${encodeURIComponent(id)}/ancestors`);
      return j.ancestors || j.data || [];
    },
    // Enable/disable one of a domain's layers (PATCH /api/group-domains/:code/layers/:id/toggle,
    // body { isEnabled } → { layer }).
    // ⚠ The server route is tenant-scoped but enforces NO base-layer or node-count guard itself —
    // the gear drawer's client-side guards are the only ones.
    async toggleLayer(domainCode, layerId, isEnabled) {
      const j = await req('PATCH', `/api/group-domains/${encodeURIComponent(domainCode)}/layers/${encodeURIComponent(layerId)}/toggle`, { isEnabled });
      return j.layer || j.data || j;
    },
    // Layer statistics (GET /api/group-domains/:code/layers/:id/stats → { stats: { nodeCount,
    // incomingLinkCount, outgoingLinkCount, totalLinkCount }, canRemove, message }). The gear
    // drawer's node-count guard reads stats.nodeCount (active nodes in the layer).
    async layerStats(domainCode, layerId) {
      return req('GET', `/api/group-domains/${encodeURIComponent(domainCode)}/layers/${encodeURIComponent(layerId)}/stats`);
    },
    // ── manage (create + bulk) ─────────────────────────────────
    // Group-domain config (GET /api/group-domains/:code → { config }). The create dialog needs
    // `goldenSource`: EXTERNAL (default) makes sourceId a required input, OMNITREX auto-generates it.
    async domainConfig(code) {
      const j = await req('GET', `/api/group-domains/${encodeURIComponent(code)}`);
      return j.config || j.data || j;
    },
    // Create a governed node (POST /api/nodes, route middleware requireDomainWrite → two-lock gate).
    // Wire contract (nodes/crud.ts): domainCode+layerCode+name required; parentId required for
    // non-root layers; sourceId required when goldenSource=EXTERNAL; orgUnitNodeId required for
    // every non-ORG node. Returns the created node (201 { node }).
    async createNode(input) {
      const j = await req('POST', '/api/nodes', input);
      return j.node || j.data || j;
    },
    // Bulk update (PATCH /api/nodes/bulk): { nodeIds, updates } where updates may carry
    // statusValue / headId / assigneeId / delegateId / orgUnitNodeId (seat '' → null clears).
    // Authz is ALL-OR-NOTHING through the two-lock choke point (a 403 means nothing was written);
    // the response { success, updated } can still count fewer rows than selected (not found in
    // group) — callers must report that shortfall, not assume success.
    async bulkUpdateNodes(nodeIds, updates) {
      return req('PATCH', '/api/nodes/bulk', { nodeIds, updates });
    },
    // Bulk archive (DELETE /api/nodes/bulk → { success, deleted }) — soft-delete, same
    // all-or-nothing gate + an ARCHIVED audit row per node.
    async bulkArchiveNodes(nodeIds) {
      return req('DELETE', '/api/nodes/bulk', { nodeIds });
    },
    // Bulk restore (POST /api/nodes/bulk/restore → { success, restored }). Only rows that are
    // isActive=false or statusValue=ARCHIVED are touched, so `restored` < selected is normal.
    // NB server default resets statusValue to 'LIVE' unless a status is passed.
    async bulkRestoreNodes(nodeIds, status) {
      return req('POST', '/api/nodes/bulk/restore', status ? { nodeIds, status } : { nodeIds });
    },
    // ── power-table (preferences + import) ─────────────────────
    // User preferences (GET/PUT/DELETE /api/preferences[/:key], preferenceController). Generic
    // user-scoped JSON store — the island uses it for saved table views (`ov-view:<domain>:<name>`)
    // and the implicit per-domain column set (`ov-cols:<domain>`). Envelope: { success, data }.
    async listPreferences(type) {
      const j = await req('GET', '/api/preferences' + qs({ type }));
      return (j.data || j).preferences || [];
    },
    async getPreference(key) {
      const j = await req('GET', `/api/preferences/${encodeURIComponent(key)}`);
      // `{ preference: null }` is the meaningful "not saved yet" state — keep it null.
      const d = j.data || j;
      return 'preference' in (d || {}) ? d.preference : (d ?? null);
    },
    async setPreference(key, data, preferenceType) {
      const j = await req('PUT', `/api/preferences/${encodeURIComponent(key)}`, { data, ...(preferenceType ? { preferenceType } : {}) });
      return (j.data || j).preference || j;
    },
    async deletePreference(key) {
      return req('DELETE', `/api/preferences/${encodeURIComponent(key)}`);
    },
    // CSV import (POST /api/nodes/import, requireDomainWrite → two-lock gate). Body:
    // { domainCode, layerCode, mode: CREATE|UPDATE|UPSERT, data: ImportRow[], rawRows?, orgUnitNodeId? }
    // (≤1000 rows). orgUnitNodeId is the batch-level owner applied to CREATED rows — REQUIRED for a
    // non-ORG domain in CREATE/UPSERT (fail-fast batch error {row:0,field:'orgUnitNodeId'} if missing),
    // ignored for UPDATE and for the ORG domain. Returns the honest per-row ImportResult { success,
    // failed, errors[{row,field,message}], created[], updated[] }; status is validated against the
    // layer's StatusConfig vocabulary.
    async importNodes(input) {
      return req('POST', '/api/nodes/import', input);
    },
    // ── OmniVault principals + grants ──────────────────────────────────
    async agentDomainPermissions(agentId) {
      const j = await req('GET', `/api/omnivault/agents/${encodeURIComponent(agentId)}/domain-permissions`);
      return j.data || j;
    },
    async setAgentDomainPermission(agentId, domainCode, role) {
      const j = await req('PUT', `/api/omnivault/agents/${encodeURIComponent(agentId)}/domain-permissions/${encodeURIComponent(domainCode)}`, { role });
      return j.data || j;
    },
    async agentGrants(agentId) {
      const j = await req('GET', `/api/omnivault/agents/${encodeURIComponent(agentId)}/grants`);
      return j.data || j;
    },
    async grantAgent(agentId, userId, extra = {}) {
      const j = await req('POST', `/api/omnivault/agents/${encodeURIComponent(agentId)}/grants`, { userId, ...extra });
      return j.data || j;
    },
    async approveGrant(agentId, userId) {
      const j = await req('POST', `/api/omnivault/agents/${encodeURIComponent(agentId)}/grants/${encodeURIComponent(userId)}/approve`, {});
      return j.data || j;
    },
    async revokeGrant(agentId, userId) {
      const j = await req('DELETE', `/api/omnivault/agents/${encodeURIComponent(agentId)}/grants/${encodeURIComponent(userId)}`);
      return j.data || j;
    },
    async userAgents(userId) {
      const j = await req('GET', `/api/omnivault/users/${encodeURIComponent(userId)}/agents`);
      return j.data || j;
    },
    async effective(userId, agentId) {
      const j = await req('GET', '/api/omnivault/effective' + qs({ userId, agentId }));
      return j.data || j;
    },
    // There is deliberately NO cursor-based users() helper (GET /api/users?limit=200): People reads
    // through the paged usersPage() below, and a helper whose
    // default call silently undercounts (the excludeTerminated NULL trap) must not be callable.
    // One user's full account panel (GET /api/users/:id → { user }): account + employment +
    // department (resolved) + the inline per-domain rights rows (UserDomainPermission).
    async user(id) {
      const j = await req('GET', `/api/users/${encodeURIComponent(id)}`);
      return j.user || j.data || j;
    },
    async principals() {
      const j = await req('GET', '/api/omnivault/principals');
      const d = j.data || j;
      return { agents: d.agents || [], users: d.users || [] };
    },
    // Domain governance seats: the four-seat 2×2 for one domain, with the
    // derived governed / pendingPrimary flags. Returns null when the domain has no seat row yet.
    async domainPrincipals(code) {
      const j = await req('GET', `/api/omnivault/domains/${encodeURIComponent(code)}/principals`);
      const d = j.data || j;
      return 'principals' in (d || {}) ? d.principals : (d ?? null);
    },
    // The agent book of work: the full read model for one agent's detail panel.
    async bookOfWork(agentId) {
      const j = await req('GET', `/api/omnivault/agents/${encodeURIComponent(agentId)}/book-of-work`);
      return j.data || j;
    },
    // ── node working-doc ──────────────
    // The single living working document for a node: checkout
    // (take the lock), edit, checkin (bump version + recompute hash + clear lock).
    async getWorkingDoc(nodeId) {
      const j = await req('GET', `/api/nodes/${encodeURIComponent(nodeId)}/working-doc`);
      // `{ workingDoc: null }` is the meaningful "no doc yet" empty state — keep it null
      // (a `?? j` fallback here would return the truthy envelope and mask the empty state).
      return 'workingDoc' in (j || {}) ? j.workingDoc : (j ?? null);
    },
    async checkoutWorkingDoc(nodeId) {
      const j = await req('POST', `/api/nodes/${encodeURIComponent(nodeId)}/working-doc/checkout`, {});
      return j.workingDoc ?? j;
    },
    async checkinWorkingDoc(nodeId, body) {
      const j = await req('POST', `/api/nodes/${encodeURIComponent(nodeId)}/working-doc/checkin`, { body });
      return j.workingDoc ?? j;
    },
    // Freeze — snapshot the current working-doc body into a fresh tamper-evident evidence
    // NodeAttachment (the attach pipeline) and repoint frozenAttachmentId at it. Returns the full
    // { attachment, workingDoc } envelope — the caller needs both (the snapshot + the repointed doc).
    async freezeWorkingDoc(nodeId) {
      return req('POST', `/api/nodes/${encodeURIComponent(nodeId)}/working-doc/freeze`, {});
    },
    async listNodeAttachments(nodeId) {
      const j = await req('GET', `/api/nodes/${encodeURIComponent(nodeId)}/attachments`);
      return j.attachments || j.data || j;
    },
    // ── Audit trail ──────────────────────────────────
    // Per-node history (GET /api/nodes/:id/audit-log → { logs, nextCursor, hasNextPage }) —
    // cursor-paged, newest first; rows carry dual principals + aiGenerated + entryHash.
    async nodeAuditLog(nodeId, params = {}) {
      const j = await req('GET', `/api/nodes/${encodeURIComponent(nodeId)}/audit-log` + qs(params));
      return { logs: j.logs || [], nextCursor: j.nextCursor || null, hasNextPage: !!j.hasNextPage };
    },
    // Estate-wide trail (GET /api/nodes/audit/estate → { entries, total, hasNextPage }) — offset
    // paging + filters { domain, action, aiGenerated: 'true'|'false' }. Read-gated per domain
    // server-side (ADMIN all; others only granted domains — deny-by-default).
    async estateAuditLog(params = {}) {
      const j = await req('GET', '/api/nodes/audit/estate' + qs(params));
      return { entries: j.entries || [], total: j.total || 0, hasNextPage: !!j.hasNextPage };
    },
    // Export a frozen snapshot to a stamped PDF stored as a DERIVED-RENDER evidence attachment.
    // Bridged straight to main (binary + printToPDF are main-only) via `api.exportSnapshotPdf` — NOT `req`
    // (the JSON channel). Resolves to the created attachment.
    async exportSnapshotPdf(nodeId, attachmentId) {
      return api.exportSnapshotPdf(nodeId, attachmentId);
    },

    // ── identity + the people-per-department sources ────────────
    // The signed-in user (role, isPlatformStaff…). The Grants page floors on this BEFORE fetching any
    // matrix data (mirrors canReadDomainPrincipals, omnivault.ts).
    //
    // On the DESKTOP this must NOT go through the generic sidecar passthrough. main.cjs
    // refuses every /api/auth/* path there by design (AUTH_PATH): the renderer supplies the path and
    // main attaches the operator's bearer, so a passthrough that accepted the auth surface would make
    // the typed auth:login / auth:logout / auth:refresh channels decorative. The refusal THROWS, which
    // would leave Grants rendering "Couldn't load the authority matrix" and mounting nothing at all — and
    // Principals/AgentDetail, which swallow it with .catch(() => null), running WITHOUT
    // identity rather than visibly failing. Read the same session through the typed channel instead.
    //
    // A build with no preload bridge (hosted in a browser) keeps the HTTP route — where no such guard
    // exists, because there is no bearer for a renderer to borrow.
    async me() {
      const typed = typeof window !== 'undefined' && window.neleus?.auth?.status;
      if (typed) {
        const s = await window.neleus.auth.status();
        return s?.user || null;
      }
      const j = await req('GET', '/api/auth/me');
      const d = j.data || j;
      return d.user || d;
    },
    // GET /api/users/stats/overview → { total, active, inactive, byRole } (plain JSON, no envelope).
    async userStats() {
      return req('GET', '/api/users/stats/overview');
    },
    // One PAGE of users (page-based mode of GET /api/users → { users, totalCount, totalPages… }).
    // ⚠ excludeTerminated must be passed EXPLICITLY as 'false' for a whole-estate read: the server
    // default 'true' composes a `statusValue <> 'TERMINATED'` predicate that NULL rows fail, and
    // a user with no status set carries statusValue=NULL (see the listings.ts warning) — the
    // default would undercount silently. Callers iterate pages; pageSize caps at 200 server-side.
    async usersPage(params = {}) {
      const j = await req('GET', '/api/users' + qs({ page: 1, pageSize: 200, excludeTerminated: 'false', ...params }));
      return { users: j.users || [], totalCount: j.totalCount || 0, totalPages: j.totalPages || 1, page: j.page || 1 };
    },

  };
}

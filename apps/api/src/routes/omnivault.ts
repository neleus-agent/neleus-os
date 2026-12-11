/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * OmniVault admin routes — the two-lock grant workflow surface.
 *
 * Mounted at /api/omnivault. Powers the HUMANS → AGENTS → DOMAINS grant admin and the
 * effective-intersection view that demonstrates cross-department isolation. Authorization lives in
 * grantService (owner/ADMIN, subset-only, tenant); these handlers are thin adapters + error mapping.
 * Auth: JWT or API key (the desktop human session or a machine key).
 */
import { Router, Request, Response } from 'express';
import { Role } from '@prisma/client';
import { authenticateJwtOrApiKey } from '../middleware/apiKeyMiddleware';
import { successResponse, errorResponse } from '../utils/apiResponse';
import {
  GrantService, GrantError, type Requester,
} from '../services/grantService';
import { getAgentBookOfWork } from '../services/agentBookOfWorkService';
import type { DomainRoleName } from '../services/permissionService';
import { mintDelegation, mintVerifierAttestation, revokeDelegation, listDelegations, type DelegationDeny } from '../services/delegationService';
import { getDomainPrincipals, listDomainPrincipals, upsertSeat, DomainPrincipalError } from '../services/domainPrincipalService';
import { resolveActingAgent, type HumanPrincipal } from '../services/permissionService';
import { authorityAuditCtx } from '../services/auditService';
import { humanOnly, agentSignal, HumanOnlyActError } from '../services/humanOnlyAct';
import { listStewards, assignSteward, revokeSteward } from '../services/floorStewardService';
import { grantFloor, revokeFloor } from '../services/floorGrantService';
import { floorRequesterFrom } from '../services/node/privateFloor';
import { staffAccess } from '../config/capabilities';

/** Header naming the agent the caller is acting as (mirrors shared.ts / attachments.ts ACTING_AGENT_HEADER). */
const ACTING_AGENT_HEADER = 'x-acting-agent-id';

const router = Router();
router.use(authenticateJwtOrApiKey);

function requester(req: Request): Requester {
  const u = (req as any).user;
  const { actingAgentRef, delegationToken } = floorRequesterFrom(req);
  return { userId: u?.userId, role: u?.role, groupId: u?.groupId ?? null, isPlatformStaff: !!u?.isPlatformStaff, audit: authorityAuditCtx(req), agentSignal: agentSignal(req), actingAgentRef, delegationToken };
}

const STATUS: Record<GrantError['code'], number> = {
  NOT_FOUND: 404, FORBIDDEN: 403, TENANT: 403, AMPLIFY: 403, BAD_INPUT: 400,
};

/** Run a handler, mapping GrantError → the right HTTP status and anything else → 500. */
async function guard(res: Response, fn: () => Promise<unknown>, ok: (data: unknown) => Response) {
  try {
    return ok(await fn());
  } catch (e) {
    if (e instanceof GrantError) return errorResponse(res, e.message, STATUS[e.code]);
    if (e instanceof HumanOnlyActError) return res.status(403).json({ error: e.message, reason: 'HUMAN_ONLY_ACT', act: e.act, signal: e.signal });
    console.error('[omnivault] error:', e);
    return errorResponse(res, 'Internal error', 500);
  }
}

// ── Lock B — an agent's per-domain scope ───────────────────────────────────────
// Both per-axis reads carry the requester so the service can enforce the ADMIN/EDITOR/
// owner read floor + tenant wall (assertCanReadAgentAxes — the same floor as the seats endpoint
// below). A bare VIEWER gets GrantError('FORBIDDEN') → 403 via the STATUS map.
router.get('/agents/:agentId/domain-permissions', (req, res) =>
  guard(res, () => GrantService.listAgentDomainPermissions(requester(req), req.params.agentId), (d) => successResponse(res, d)));

router.put('/agents/:agentId/domain-permissions/:domainCode', humanOnly('GRANT_OR_SEAT'), (req, res) =>
  guard(res,
    () => GrantService.setAgentDomainPermission(requester(req), req.params.agentId, req.params.domainCode, req.body?.role as DomainRoleName),
    (d) => successResponse(res, d, 'Domain scope updated')));

// ── Lock 1 — sharing (grants) ──────────────────────────────────────────────────
router.get('/agents/:agentId/grants', (req, res) =>
  guard(res, () => GrantService.listAgentGrants(requester(req), req.params.agentId), (d) => successResponse(res, d)));

router.post('/agents/:agentId/grants', humanOnly('GRANT_OR_SEAT'), (req, res) => {
  if (!req.body?.userId) return errorResponse(res, 'userId is required', 400);
  return guard(res,
    () => GrantService.grantAgentToUser(requester(req), req.params.agentId, req.body.userId, !!req.body.canReshare),
    (d) => successResponse(res, d, 'Agent granted'));
});

// Maker/checker: the CHECKER approves a pending high-tier grant (must differ from the maker).
router.post('/agents/:agentId/grants/:userId/approve', humanOnly('GRANT_OR_SEAT'), (req, res) =>
  guard(res, () => GrantService.approveGrant(requester(req), req.params.agentId, req.params.userId),
    (d) => successResponse(res, d, 'Grant approved')));

router.delete('/agents/:agentId/grants/:userId', humanOnly('GRANT_OR_SEAT'), (req, res) =>
  guard(res, () => GrantService.revokeAgentGrant(requester(req), req.params.agentId, req.params.userId),
    (d) => successResponse(res, d, 'Grant revoked')));

// ── Discovery + the effective intersection (the live two-lock admin/demo) ───────
// The picker roster for the admin screen: every agent + user in the requester's tenant (with ids).
router.get('/principals', (req, res) =>
  guard(res, () => GrantService.listPrincipals(requester(req)), (d) => successResponse(res, d)));

// The agent "book of work": identity, mandate, holdings, structure gate, EVERY eval run, lifecycle
// timeline, provenance. GrantError('NOT_FOUND') → 404 (also the private-floor wall: a Personal-cell agent is
// indistinguishable from a missing one to a non-authorized requester).
router.get('/agents/:agentId/book-of-work', (req, res) =>
  guard(res, () => getAgentBookOfWork(requester(req), req.params.agentId), (d) => successResponse(res, d)));

router.get('/users/:userId/agents', (req, res) =>
  guard(res, () => GrantService.listUserAgents(requester(req), req.params.userId), (d) => successResponse(res, d)));

// ── Domain governance seats — the domain-scoped 2×2 read surface ──────
// GET /api/omnivault/domains/:code/principals → the four seats as a discriminated union
// ({kind:'human'|'agent', …}) + the DERIVED governed / pendingPrimary flags. Tenant-scoped to the
// requester's group; 200 with `principals: null` when the domain has no seat row yet.

/**
 * Per-role read floor: this surface returns human owner/secondary EMAILS, so it must sit
 * ABOVE a bare read. Enforce a tenant-Role floor — ADMIN or EDITOR (or vendor staff) may see the seats;
 * a bare VIEWER (or any lower/absent role) is refused. Kept as a simple, DB-free tenant-Role gate rather
 * than a per-domain-role resolver: the seats are governance metadata, not domain content, so the coarse
 * ADMIN/EDITOR floor is the right altitude and stays cheap.
 */
export function canReadDomainPrincipals(r: Requester): boolean {
  return r.isPlatformStaff || r.role === Role.ADMIN || r.role === Role.EDITOR;
}

export async function getDomainPrincipalsHandler(req: Request, res: Response) {
  const r = requester(req);
  const groupId = r.groupId;
  if (!groupId) return errorResponse(res, 'a tenant (groupId) is required', 400);
  // Authorization: tenant-scoped (deny-by-default across tenants) AND floored to ADMIN/EDITOR/staff so a
  // bare VIEWER cannot read the owner/secondary emails this surface exposes.
  if (!canReadDomainPrincipals(r)) {
    return errorResponse(res, 'insufficient role to view domain principals', 403);
  }
  try {
    const principals = await getDomainPrincipals(groupId, req.params.code);
    return successResponse(res, { principals });
  } catch (e) {
    if (e instanceof DomainPrincipalError) {
      return errorResponse(res, e.message, e.reason === 'DOMAIN_NOT_FOUND' ? 404 : 400);
    }
    console.error('[omnivault] domain-principals error:', e);
    return errorResponse(res, 'Internal error', 500);
  }
}

router.get('/domains/:code/principals', getDomainPrincipalsHandler);

// GET /api/omnivault/domain-principals → { principals: { [domainCode]: view | null } } for the whole
// catalogue in one read. Same tenant scope and role floor as the per-domain read.
export async function listDomainPrincipalsHandler(req: Request, res: Response) {
  const r = requester(req);
  if (!r.groupId) return errorResponse(res, 'a tenant (groupId) is required', 400);
  if (!canReadDomainPrincipals(r)) return errorResponse(res, 'insufficient role to view domain principals', 403);
  try {
    return successResponse(res, { principals: await listDomainPrincipals(r.groupId) });
  } catch (e) {
    console.error('[omnivault] domain-principals list error:', e);
    return errorResponse(res, 'Internal error', 500);
  }
}

router.get('/domain-principals', listDomainPrincipalsHandler);

// The seat editor's write. upsertSeat holds every rule (ADMIN of this tenant,
// chief-only primary, reports-only secondary, distinct, same tenant) and audits the write; this route adds
// the human-only guard and requires a rationale, so every change says why.
const SEAT_STATUS: Partial<Record<string, number>> = { NOT_AUTHORIZED: 403, OWNER_PROTECTED: 403, TENANT: 403, DOMAIN_NOT_FOUND: 404, GROUP_NOT_FOUND: 404 };
const RATIONALE_MAX = 2000;
router.put('/domains/:code/principals', humanOnly('GRANT_OR_SEAT'), async (req, res) => {
  const r = requester(req);
  if (!r.userId || !r.groupId) return errorResponse(res, 'Authentication required', 401);
  const b = req.body ?? {};
  const rationale = typeof b.rationale === 'string' ? b.rationale.trim() : '';
  if (!rationale) return errorResponse(res, 'a rationale is required: say why these principals hold this domain', 400);
  if (rationale.length > RATIONALE_MAX) return errorResponse(res, `the rationale is limited to ${RATIONALE_MAX} characters`, 400);
  if (typeof b.humanOwnerId !== 'string' || !b.humanOwnerId) return errorResponse(res, 'humanOwnerId is required', 400);
  for (const k of ['agenticPrimaryId', 'humanSecondaryId', 'agenticSecondaryId']) {
    if (b[k] != null && typeof b[k] !== 'string') return errorResponse(res, `${k} must be a string or null`, 400);
  }
  try {
    await upsertSeat({
      requester: { userId: r.userId, role: r.role, groupId: r.groupId, isPlatformStaff: staffAccess(r.isPlatformStaff), audit: r.audit, agentSignal: r.agentSignal },
      groupId: r.groupId,
      domainCode: req.params.code,
      humanOwnerId: b.humanOwnerId,
      agenticPrimaryId: b.agenticPrimaryId || null,
      humanSecondaryId: b.humanSecondaryId || null,
      agenticSecondaryId: b.agenticSecondaryId || null,
      assignedById: r.userId, // always the caller, never the body
      rationale,
    });
    return successResponse(res, { principals: await getDomainPrincipals(r.groupId, req.params.code) }, 'Seat saved');
  } catch (e) {
    if (e instanceof HumanOnlyActError) return res.status(403).json({ error: e.message, reason: 'HUMAN_ONLY_ACT', act: e.act, signal: e.signal });
    if (e instanceof DomainPrincipalError) return errorResponse(res, e.message, SEAT_STATUS[e.reason] ?? 400);
    console.error('[omnivault] seat write error:', e);
    return errorResponse(res, 'Internal error', 500);
  }
});

router.get('/effective', (req, res) => {
  const userId = req.query.userId as string | undefined;
  const agentId = req.query.agentId as string | undefined;
  if (!userId || !agentId) return errorResponse(res, 'userId and agentId query params are required', 400);
  return guard(res, () => GrantService.effectivePermissions(requester(req), userId, agentId), (d) => successResponse(res, d));
});

// ── Autonomous authority — short-lived delegation tokens ────────────────────────
// Mint binds an agent to a responsible human for a bounded window; the token is shown ONCE. An
// autonomous run presents it (header X-Delegation-Token) and the gate evaluates MIN(human, agent).
const DELEGATION_STATUS: Record<DelegationDeny, number> = {
  AGENT_NOT_FOUND: 404, AGENT_DISABLED: 409, TENANT: 403, NO_RESPONSIBLE_HUMAN: 400,
  NOT_AUTHORIZED: 403, RESPONSIBLE_NO_GRANT: 403, INVALID: 404, EXPIRED: 410, REVOKED: 410,
  RESERVED_REASON: 400, SCOPE_BOUND: 403, HUMAN_MISMATCH: 403,
};

// Minting a delegation lends a human's authority to an agent, so an agent cannot mint one. Revoking
// one only narrows authority and stays open (below), as does the verifier attestation, which records a
// verification and changes no grant (and must be minted by the verifier AGENT itself).
router.post('/agents/:agentId/delegate', humanOnly('GRANT_OR_SEAT'), async (req, res) => {
  const r = requester(req);
  if (!r.userId) return errorResponse(res, 'Authentication required', 401);
  const result = await mintDelegation({
    caller: { userId: r.userId, role: r.role as Role, groupId: r.groupId, isPlatformStaff: staffAccess(r.isPlatformStaff), audit: r.audit },
    agentId: req.params.agentId,
    responsibleUserId: req.body?.userId,
    ttlSeconds: req.body?.ttlSeconds,
    reason: req.body?.reason,
  });
  if (!result.ok) return errorResponse(res, `delegation refused (${result.deny})`, DELEGATION_STATUS[result.deny]);
  return successResponse(res, { id: result.id, token: result.token, agentId: result.agentId, userId: result.userId, expiresAt: result.expiresAt }, 'Delegation minted — the token is shown only once');
});

// ── Verifier-side attestation mint ──────────────────────────────────────────────
// The ONLY path that produces an evidence-verify:* attestation token (the generic /delegate route above
// refuses those reasons). The caller MUST be acting AS the verifier agent: it presents the verifier agent in
// the x-acting-agent-id header (resolved server-side) AND holds an active grant to operate it — so a proposer
// or a solo owner acting directly cannot forge the "independent" verifier's attestation. Single-use: the
// token is consumed at supersede/prune/shred.
router.post('/agents/:agentId/attest-verification', async (req, res) => {
  const r = requester(req);
  if (!r.userId) return errorResponse(res, 'Authentication required', 401);
  const { action, attachmentId, ttlSeconds } = req.body ?? {};
  if (action !== 'SUPERSEDE' && action !== 'PRUNE' && action !== 'SHRED') {
    return errorResponse(res, 'action must be one of SUPERSEDE | PRUNE | SHRED', 400);
  }
  if (typeof attachmentId !== 'string' || !attachmentId.trim()) {
    return errorResponse(res, 'attachmentId is required', 400);
  }
  // Resolve the acting agent server-side (never trust the client for the principal). Absent header →
  // human-direct → no acting agent → the mint refuses (a proposer/owner cannot mint the verifier's token).
  const human: HumanPrincipal = {
    userId: r.userId, groupId: r.groupId, role: r.role as Role,
    isPlatformStaff: !!r.isPlatformStaff, orgUnitScopeNodeId: null,
  };
  const resolved = await resolveActingAgent(req.headers[ACTING_AGENT_HEADER] as string | undefined, human);
  if (resolved.denyReason) return errorResponse(res, `not acting as the verifier agent (${resolved.denyReason})`, 403);

  const result = await mintVerifierAttestation({
    caller: { userId: r.userId, role: r.role as Role, groupId: r.groupId, isPlatformStaff: staffAccess(r.isPlatformStaff), audit: r.audit },
    verifierAgentId: req.params.agentId,
    actingAgentId: resolved.agent?.id ?? null,
    action,
    attachmentId: attachmentId.trim(),
    ttlSeconds,
  });
  if (!result.ok) return errorResponse(res, `attestation mint refused (${result.deny})`, DELEGATION_STATUS[result.deny]);
  return successResponse(res, { id: result.id, token: result.token, agentId: result.agentId, userId: result.userId, expiresAt: result.expiresAt }, 'Verifier attestation minted — the token is shown only once and is single-use');
});

router.get('/agents/:agentId/delegations', async (req, res) => {
  const r = requester(req);
  if (!r.groupId) return errorResponse(res, 'Authentication required', 401);
  return successResponse(res, await listDelegations(r.groupId, req.params.agentId));
});

router.delete('/delegations/:id', async (req, res) => {
  const r = requester(req);
  if (!r.userId) return errorResponse(res, 'Authentication required', 401);
  const result = await revokeDelegation(req.params.id, { userId: r.userId, role: r.role as Role, groupId: r.groupId, isPlatformStaff: staffAccess(r.isPlatformStaff), audit: r.audit });
  if (!result.ok) return errorResponse(res, `revoke refused (${result.deny})`, DELEGATION_STATUS[result.deny!]);
  return successResponse(res, { revoked: true }, 'Delegation revoked');
});

// ── Floor stewards ───────────────────────────────────────────────
// The owner or an ADMIN delegates a human to edit subagent grants on one floor. Human-only to change.
router.get('/stewards', (req, res) =>
  guard(res, () => listStewards(requester(req)), (d) => successResponse(res, d)));
router.post('/floors/:floor/stewards', humanOnly('GRANT_OR_SEAT'), (req, res) =>
  guard(res, () => assignSteward(requester(req), req.params.floor, req.body?.userId), (d) => successResponse(res, d, 'Steward assigned')));
router.delete('/floors/:floor/stewards/:userId', humanOnly('GRANT_OR_SEAT'), (req, res) =>
  guard(res, () => revokeSteward(requester(req), req.params.floor, req.params.userId), (d) => successResponse(res, d, 'Steward revoked')));

// ── Grant a floor ────────────────────────────────────────────────
// One action expands a floor into per-domain rows for a person or a subagent; revoke removes only the
// rows it wrote that are unchanged. Authorization lives in floorGrantService. Human-only.
router.post('/floors/:floor/users/:userId', humanOnly('GRANT_OR_SEAT'), (req, res) =>
  guard(res, () => grantFloor(requester(req), { kind: 'user', id: req.params.userId }, req.params.floor, req.body?.role), (d) => successResponse(res, d, 'Floor granted')));
router.delete('/floors/:floor/users/:userId', humanOnly('GRANT_OR_SEAT'), (req, res) =>
  guard(res, () => revokeFloor(requester(req), { kind: 'user', id: req.params.userId }, req.params.floor), (d) => successResponse(res, d, 'Floor revoked')));
router.post('/floors/:floor/agents/:agentId', humanOnly('GRANT_OR_SEAT'), (req, res) =>
  guard(res, () => grantFloor(requester(req), { kind: 'agent', id: req.params.agentId }, req.params.floor, req.body?.role), (d) => successResponse(res, d, 'Floor granted')));
router.delete('/floors/:floor/agents/:agentId', humanOnly('GRANT_OR_SEAT'), (req, res) =>
  guard(res, () => revokeFloor(requester(req), { kind: 'agent', id: req.params.agentId }, req.params.floor), (d) => successResponse(res, d, 'Floor revoked')));

export default router;

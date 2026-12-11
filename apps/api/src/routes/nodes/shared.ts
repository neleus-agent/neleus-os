/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — shared helpers
 * Single PrismaClient instance plus permission helpers, auth helpers, and
 * multer upload config shared across the node route handler modules.
 */

import { Request, Response, NextFunction } from 'express';
import { Role } from '@prisma/client';
import { nodeInOrgScope } from './orgScope';
import { createPrismaClient } from '../../lib/prismaFactory';
import nodeService from '../../services/nodeService';
import { FEATURES } from '../../config/constants';
import { can, resolveActingAgent, type HumanPrincipal, type ActingAgent, type DenyReason } from '../../services/permissionService';
import { resolveDelegation, DELEGATION_HEADER } from '../../services/delegationService';
import { auditAccessDenied, extractAuditContext } from '../../services/auditService';
import multer from 'multer';
import os from 'os';
import { tenantRlsContext, withRlsContext } from '../../lib/rlsContext';

export const prisma = createPrismaClient();

// OmniVault: the acting-agent + accountable-human, minted server-side by the two-lock gate and read
// by the audit path (dual-principal provenance). Only populated when OMNIVAULT_TWO_LOCK is on and the
// request names an agent — so the flag-off path is byte-identical.
declare global {
  namespace Express {
    interface Request {
      actingAgentId?: string;
      onBehalfOfUserId?: string;
    }
  }
}

/** Header the brain sends to name the agent it is acting as (validated server-side against the registry). */
export const ACTING_AGENT_HEADER = 'x-acting-agent-id';

// ============================================
// SCOPED PERMISSION HELPERS
// ============================================

export interface AuthUser {
  userId: string;
  groupId: string;
  role: Role;
  email: string;
}

export function getAuthUser(req: Request): AuthUser | null {
  const user = (req as any).user;
  if (!user?.userId || !user?.groupId) return null;
  return {
    userId: user.userId,
    groupId: user.groupId,
    role: user.role || 'VIEWER',
    email: user.email || '',
  };
}

/**
 * Check if user has permission for a domain action
 * - ADMIN role users have full access to all domains
 * - Others need explicit UserDomainPermission
 * @param action 'read' | 'write' - write includes create, update, archive
 */
export async function checkDomainPermission(
  userId: string,
  groupId: string,
  userRole: Role,
  domainCode: string,
  action: 'read' | 'write'
): Promise<boolean> {
  // Group admins have full access
  if (userRole === 'ADMIN') {
    return true;
  }

  // Check user's specific domain permission
  const permission = await prisma.userDomainPermission.findUnique({
    where: {
      userId_domainCode: { userId, domainCode },
    },
  });

  if (!permission) {
    // No permission record means no access (explicit deny by default)
    return false;
  }

  if (permission.role === 'NONE') {
    return false;
  }

  if (action === 'read') {
    // Both VIEWER and EDITOR can read
    return permission.role === 'VIEWER' || permission.role === 'EDITOR';
  }

  // For write actions, only EDITOR has access
  return permission.role === 'EDITOR';
}

/** The flag-aware two-lock decision for an already-resolved domainCode (see authorizeDomain). */
export interface DomainAuthz {
  allow: boolean;
  /** 'AUTH' = no authenticated user; otherwise the gate's DenyReason. Absent on the legacy-deny path
   *  (kept undefined so the flag-off 403 body stays byte-identical to the pre-refactor behaviour). */
  reason?: DenyReason | 'AUTH';
  /** Dual-principal provenance for the audit path — only when an agent acted (flag-on). */
  actingAgentId?: string;
  onBehalfOfUserId?: string;
}

/**
 * THE reusable domain-authorization decision, gated on OMNIVAULT_TWO_LOCK — the core of enforceDomain
 * lifted out so it can be called OUTSIDE middleware, where the domainCode must be resolved from a node
 * or linkedNode rather than the URL (the proposal-execute engine and an extension's routes). Same
 * semantics as the node-route middleware:
 *
 * Flag ON (default)  → the two-lock choke point `PermissionService.can()`: role = MIN(human, agent),
 *                      deny-by-default, acting agent minted server-side from the request (delegation
 *                      token or x-acting-agent-id). No agent named → human-direct (agent = null), the
 *                      machine-key/JWT owner's own rights — so a solo owner is unaffected.
 * Only an explicit OMNIVAULT_TWO_LOCK=false → the legacy single-lock `checkDomainPermission`.
 */
export async function authorizeDomain(
  req: Request,
  action: 'read' | 'write',
  domainCode: string,
  /** The EXISTING target node this write acts on, when known — threaded so the two-lock choke point can
   *  enforce the accountable-human gate: an agent-initiated write must resolve to a live accountable human (node.headId) or
   *  be refused fail-closed. Inert for human-direct writes (can() runs that gate only when agent != null) and for
   *  creates/reads (no existing node / no accountability exposure). Omit when there is no existing target. */
  targetNodeId?: string | null,
  /** Pass when the write CREATES a node, so can() runs the create-side accountable-human gate: an
   *  agent-context create that resolves NO live accountable human — neither the proposedHeadId the body
   *  carries nor the domain seat — refuses NO_ACCOUNTABLE_HUMAN instead of minting a node the update-side
   *  gate must forever refuse. Mutually exclusive with targetNodeId (a create has no existing target). */
  createContext?: { proposedHeadId?: string | null }
): Promise<DomainAuthz> {
  const principals = await resolveDomainPrincipals(req);
  const code = domainCode.toUpperCase();
  const authz = await decideDomain(principals, action, code, targetNodeId, createContext);
  if (!authz.allow) await auditDomainDenial(req, principals, action, code, authz.reason, targetNodeId);
  return authz;
}

/**
 * The refusals that depend on the REQUEST alone, decided before any target lookup:
 * an unresolvable or disabled agent, a refused
 * delegation, an unattributed machine write. Under RLS an unattributed machine reads nothing, so a
 * route that looked the target up first answered 404 and the deny reason never reached the caller or
 * the chain. Same verdicts as decideDomain's principal branch, audited like authorizeDomain. Null =
 * no principal-level refusal; the route continues to its domain decision as before.
 */
export async function principalRefusal(req: Request, action: 'read' | 'write'): Promise<DomainAuthz | null> {
  const p = await resolveDomainPrincipals(req);
  let reason: DenyReason | undefined;
  if (!p.ok) { if (p.reason === 'AUTH') return null; reason = p.reason; }
  else if (!p.legacy && !p.agent && p.machineKey) reason = 'MACHINE_UNATTRIBUTED';
  if (!reason) return null;
  await auditDomainDenial(req, p, action, 'PRE_LOOKUP', reason);
  return { allow: false, reason };
}

/**
 * The same decision as authorizeDomain, NOT audited. Only for a caller that FILTERS a listing by domain
 * (drops the rows it may not read) rather than refusing the request: a filter is scoping, not a refusal,
 * and auditing it would write a row per domain per list read.
 */
export async function domainReadableForFilter(req: Request, domainCode: string): Promise<boolean> {
  return (await decideDomainQuietly(req, 'read', domainCode)).allow;
}

/** authorizeDomain's decision without its audit row, for a caller that audits a whole request ONCE
 *  (auditDomainRefusals) instead of once per domain (one request, one row). */
export async function decideDomainQuietly(req: Request, action: 'read' | 'write', domainCode: string): Promise<DomainAuthz> {
  return decideDomain(await resolveDomainPrincipals(req), action, domainCode.toUpperCase());
}

/** ONE ACCESS_DENIED row for a request refused on several domains, the refused codes and reasons in its
 *  details. A caller-sized list must never become a caller-sized number of chained rows. */
export async function auditDomainRefusals(
  req: Request,
  action: 'read' | 'write',
  refusals: Array<{ code: string; reason?: string }>,
): Promise<void> {
  if (!refusals.length) return;
  const p = await resolveDomainPrincipals(req);
  if (refusals.length === 1) return auditDomainDenial(req, p, action, refusals[0].code, refusals[0].reason);
  await auditDomainDenial(req, p, action, 'MULTIPLE', 'MULTIPLE', undefined, { refused: refusals.slice(0, 64) });
}

/** Every refusal authorizeDomain returns lands on the tenant's chained AuditLog. */
async function auditDomainDenial(
  req: Request,
  p: DomainPrincipals,
  action: 'read' | 'write',
  domainCode: string,
  reason: string | undefined,
  targetNodeId?: string | null,
  extra?: Record<string, unknown>,
): Promise<void> {
  const user = getAuthUser(req);
  if (!user || reason === 'AUTH') return; // no principal to attribute; authenticate already answered 401
  // The refusal is already decided: nothing here may turn it into a 500 (auditAccessDenied never throws,
  // and this guards the context assembly around it).
  try {
    const twoLock = p.ok && !p.legacy ? p : null;
    const ctx = extractAuditContext(req);
    const claimed = (req.headers?.[ACTING_AGENT_HEADER] as string | undefined)?.trim().slice(0, 64);
    await auditAccessDenied(
      {
        userId: twoLock ? twoLock.human.userId : user.userId,
        groupId: twoLock ? twoLock.human.groupId : user.groupId,
        agentId: twoLock?.agent?.id,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId,
      },
      {
        action, domainCode, reason, targetNodeId, method: req.method, extra,
        path: (req.originalUrl ?? req.path ?? '').split('?')[0], // never the query string
        // A named agent that did not resolve (unknown, disabled, foreign) is recorded as claimed, never as actor.
        ...(claimed && !twoLock?.agent ? { claimedAgentRef: claimed } : {}),
      },
    );
  } catch (err) {
    console.error(`[audit] ACCESS_DENIED row NOT written (${action} ${domainCode}):`, err instanceof Error ? err.message : err);
  }
}

/**
 * The request's principals, resolved once: who the human is and which agent (if any) acts. Everything
 * here depends on the REQUEST only, never on the domain, so a caller that asks about many domains
 * (resolveReadableDomainCodes) resolves it once and runs decideDomain per domain.
 * A failed resolve carries the deny reason authorizeDomain has always returned for it.
 */
type DomainPrincipals =
  | { ok: false; reason: DenyReason | 'AUTH' }
  | { ok: true; legacy: true; user: AuthUser }
  | { ok: true; legacy: false; human: HumanPrincipal; agent: ActingAgent | null; machineKey: boolean };

async function resolveDomainPrincipals(req: Request): Promise<DomainPrincipals> {
  const user = getAuthUser(req);
  if (!user) return { ok: false, reason: 'AUTH' };

  // ── Legacy single-lock path (flag off) — no reason, to stay byte-identical ─────
  if (!FEATURES.OMNIVAULT_TWO_LOCK) return { ok: true, legacy: true, user };

  // ── Two-lock choke point (flag on) ────────────────────────────────────────────
  const reqUser = (req as any).user;

  // Autonomous authority: a delegation token binds (responsibleHuman, agent) server-side for this
  // request (an autonomous run has no forwarded human JWT). It only NAMES the pair the gate evaluates —
  // the agent can still only narrow the responsible human's role. Invalid/expired/revoked → deny.
  // the authenticated principal is passed so the resolver can refuse a token that names
  // a DIFFERENT responsible human — the delegation names the pair, it never overrides the request's
  // own identity. Scope-bound (status-close:*/evidence-verify:*) tokens are refused by the resolver.
  const delegation = await resolveDelegation(req.headers[DELEGATION_HEADER] as string | undefined, user.userId);
  let human: HumanPrincipal;
  let agent: ActingAgent | null;
  if (delegation) {
    if (!delegation.ok) return { ok: false, reason: 'NO_GRANT' };
    human = delegation.human;
    agent = delegation.agent;
  } else {
    human = {
      userId: user.userId,
      groupId: user.groupId,
      role: user.role,
      isPlatformStaff: !!reqUser?.isPlatformStaff,
      orgUnitScopeNodeId: reqUser?.orgUnitScopeNodeId ?? null,
    };
    const resolved = await resolveActingAgent(req.headers[ACTING_AGENT_HEADER] as string | undefined, human);
    if (resolved.denyReason) return { ok: false, reason: resolved.denyReason };
    agent = resolved.agent;
  }
  // Only the human-direct branch can be machine-unattributed: a delegation token always names its agent.
  return { ok: true, legacy: false, human, agent, machineKey: !delegation && !!(req as any).apiKey };
}

/** One domain's decision for already-resolved principals. authorizeDomain = resolve + this. */
async function decideDomain(
  p: DomainPrincipals,
  action: 'read' | 'write',
  code: string,
  targetNodeId?: string | null,
  createContext?: { proposedHeadId?: string | null }
): Promise<DomainAuthz> {
  if (!p.ok) return { allow: false, reason: p.reason };
  if (p.legacy) {
    const ok = await checkDomainPermission(p.user.userId, p.user.groupId, p.user.role, code, action);
    return ok ? { allow: true } : { allow: false };
  }
  const { human, agent } = p;

  // the second lock must not be opt-in. An API-key request is a machine
  // lane by construction; if it names NO acting agent, running it human-direct on the key owner's
  // (ADMIN) Lock A alone would let one omitted header remove a lock. So a machine WRITE
  // requires attribution: name the agent (X-Acting-Agent-Id) or carry a delegation token, so an
  // ad-hoc script with a machine key must attribute honestly like every service lane does.
  //
  // READS too. Under RLS this decision IS
  // the request's `app.domains` (resolveReadableDomainCodes), so an unattributed machine read would
  // otherwise resolve to the key owner's whole tenant ('*'). It reads nothing instead. An extension
  // seam that stamps apiKey but reads no protected table is unaffected.
  if (!agent && p.machineKey) {
    return { allow: false, reason: 'MACHINE_UNATTRIBUTED' };
  }

  // Thread the target node's groupId so can() SELF-ENFORCES the tenancy clause
  // (its deny('TENANT') branch) instead of trusting every caller to pre-scope by groupId. Today no
  // cross-tenant hole exists — handlers fetch the target group-scoped (foreign → 404 upstream) — so
  // this is defense-in-depth that keeps an otherwise-unreachable guard exercised; it
  // changes no behavior for same-tenant writes (nodeGroupId === human.groupId). Only when a target
  // node exists (writes on an existing node); creates/reads have no node to tenant-check.
  let nodeGroupId: string | null | undefined;
  if (targetNodeId) {
    const tn = await prisma.node.findUnique({ where: { id: targetNodeId }, select: { groupId: true } });
    nodeGroupId = tn?.groupId ?? null;
  }

  const decision = await can({
    human, agent, domainCode: code, action, targetNodeId: targetNodeId ?? undefined, nodeGroupId,
    ...(createContext ? { createsNode: true, proposedHeadId: createContext.proposedHeadId ?? null } : {}),
  });
  if (!decision.allow) return { allow: false, reason: decision.reason };
  return { allow: true, ...(agent ? { actingAgentId: agent.id, onBehalfOfUserId: human.userId } : {}) };
}

/**
 * The canonical domain codes, read from DomainDefinition (the tree) rather than a hardcoded list.
 * A declaration drifts the moment a domain is added, and an installed extension can add domains of its
 * own; validating against a hardcoded list would refuse every real domain it does not name.
 *
 * Cached process-wide with a TTL so a newly seeded domain needs no restart. A failed or empty load
 * yields null, which SKIPS validation and falls straight through to the permission check — this is a
 * clarity control, never the security one, so it must never be able to refuse a request on its own.
 */
let domainCodeCache: { codes: Set<string>; at: number } | null = null;
const DOMAIN_CACHE_TTL_MS = 5 * 60_000;

export async function knownDomainCodes(): Promise<Set<string> | null> {
  if (domainCodeCache && Date.now() - domainCodeCache.at < DOMAIN_CACHE_TTL_MS) return domainCodeCache.codes;
  try {
    const rows = await prisma.domainDefinition.findMany({ select: { code: true } });
    if (!rows.length) return null; // never treat an empty read as "no domain exists"
    domainCodeCache = { codes: new Set(rows.map((r) => r.code.toUpperCase())), at: Date.now() };
    return domainCodeCache.codes;
  } catch {
    return null;
  }
}

/**
 * Shared domain-permission enforcement middleware — thin wrapper over authorizeDomain that resolves the
 * domainCode from the request and translates the decision into the HTTP response + audit-principal carry.
 */
async function enforceDomain(
  req: Request,
  res: Response,
  next: NextFunction,
  action: 'read' | 'write',
  requireDomainCode: boolean,
  getDomain: (req: Request) => string | undefined,
  getCreateContext?: (req: Request) => { proposedHeadId?: string | null } | undefined
) {
  const user = getAuthUser(req);
  if (!user) return res.status(401).json({ error: 'Authentication required' });

  const domainCode = getDomain(req)?.toUpperCase();
  if (!domainCode) {
    if (requireDomainCode) return res.status(400).json({ error: 'Domain code required' });
    return next(); // no domain to gate — the route handles it
  }

  // An UNKNOWN domain code is a malformed request, not a permission failure. Answering `domainCode=FIND`
  // (the real code is FINDING) with 403 "you do not have permission to view FIND domain data" asserts
  // that FIND exists and is merely withheld — a false premise the caller then has to explain (a model
  // caller will rationalise it, for example as a human-only audit domain).
  // Refuse the shape before judging the access.
  const known = await knownDomainCodes();
  if (known && !known.has(domainCode)) {
    return res.status(400).json({
      error: 'Unknown domain',
      message: `'${domainCode}' is not a domain code`,
      reason: 'UNKNOWN_DOMAIN',
    });
  }

  const authz = await authorizeDomain(req, action, domainCode, undefined, getCreateContext?.(req));
  if (!authz.allow) {
    return domainDenied(res, action, domainCode, authz.reason === 'AUTH' ? undefined : authz.reason);
  }

  // Allowed: carry the dual principals to the audit path (agent authorship + accountable human).
  if (authz.actingAgentId) {
    req.actingAgentId = authz.actingAgentId;
    req.onBehalfOfUserId = authz.onBehalfOfUserId;
  }
  return next();
}

/**
 * Node-scoped READ gate — for handlers that resolve a node BY ID rather than by domain filter.
 *
 * `requireDomainRead` is route middleware
 * and appears exactly once on the node router (the list route), so every handler that fetches a node by
 * id sits outside it. Without this gate a principal refused 403 on `GET /api/nodes?domainCode=X`
 * gets 200 from get-by-id, working-doc, attachments, audit-log and links/traverse on a node in X.
 *
 * The invariant is about the DATA ("a caller may not read a node in a domain they lack"), so the check
 * belongs beside the fetched node, not on the route. Call it AFTER the tenant-scoped fetch and AFTER the
 * 404 — a caller who cannot read the domain must not learn which ids exist in it by status-code shape.
 *
 * Returns true when it has already sent a 403 and the caller must return immediately.
 */
export async function denyUnreadableDomain(
  req: Request,
  res: Response,
  domainCode: string
): Promise<boolean> {
  const authz = await authorizeDomain(req, 'read', domainCode);
  if (authz.allow) return false;
  domainDenied(res, 'read', domainCode, authz.reason === 'AUTH' ? undefined : authz.reason);
  return true;
}

function domainDenied(res: Response, action: 'read' | 'write', domainCode: string, reason?: DenyReason) {
  const verb = action === 'read' ? 'view' : 'modify';
  return res.status(403).json({
    error: 'Access denied',
    message: `You do not have permission to ${verb} ${domainCode} domain data`,
    ...(reason ? { reason } : {}),
  });
}

/**
 * Middleware to check READ permission for a domain (two-lock aware).
 */
export function requireDomainRead(getDomain: (req: Request) => string | undefined) {
  return (req: Request, res: Response, next: NextFunction) => enforceDomain(req, res, next, 'read', false, getDomain);
}

/**
 * Middleware to check WRITE permission for a domain (two-lock aware).
 */
export function requireDomainWrite(getDomain: (req: Request) => string | undefined) {
  return (req: Request, res: Response, next: NextFunction) => enforceDomain(req, res, next, 'write', true, getDomain);
}

/**
 * WRITE gate for node CREATES — requireDomainWrite plus the create-side accountable-human context:
 * threads the body's proposed headId so can() can refuse an agent-context create that would mint a
 * node with no resolvable accountable human. Use on any route whose handler CREATES nodes.
 */
export function requireDomainCreate(
  getDomain: (req: Request) => string | undefined,
  getProposedHeadId: (req: Request) => string | null | undefined
) {
  return (req: Request, res: Response, next: NextFunction) =>
    enforceDomain(req, res, next, 'write', true, getDomain, (r) => ({ proposedHeadId: getProposedHeadId(r) ?? null }));
}

/**
 * Method-aware two-lock: enforce domain WRITE authorization on MUTATING requests
 * (POST/PUT/PATCH/DELETE) and pass reads (GET/HEAD) straight through. For routers that mix reads and writes
 * on the same paths and resolve their domain STATICALLY rather than from a node (an extension's authoring
 * routes, for example), which authorizeDomain's own contract names as an intended caller. These routes go
 * through the shared two-lock choke point: authorizeDomain resolves and VALIDATES the X-Acting-Agent-Id
 * header (a bogus, foreign or disabled agent is denied) and enforces MIN(human, agent) when
 * OMNIVAULT_TWO_LOCK is on, then stamps the dual principals for the audit. With the flag OFF the ADMIN
 * machine-key user passes checkDomainPermission and the agent validation does not engage. Reads keep their existing module-level gate (requireModulePermission) untouched.
 */
export function requireDomainWriteOnMutations(getDomain: (req: Request) => string | undefined) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    return enforceDomain(req, res, next, 'write', true, getDomain);
  };
}


// ============================================
// EVIDENCE-CASCADE CONFIRM GATE
// ============================================

/**
 * A (now soft) archive of a node subtree ALSO archives its evidence — attachments are
 * tombstoned + a DETACHED audit row is written. Reversible, but it HIDES governed records,
 * so a caller must consciously acknowledge the blast radius before we cascade over evidence.
 * Enforced server-side so it covers humans, agents AND scripts uniformly — not just the UI.
 *
 * The acknowledgement is `acknowledgeEvidenceCascade: true` in the request body, or
 * `?acknowledgeEvidenceCascade=true` in the query (for clients that can't send a DELETE body).
 */
export function evidenceCascadeAcknowledged(req: Request): boolean {
  const b = (req.body ?? {}).acknowledgeEvidenceCascade;
  const q = req.query?.acknowledgeEvidenceCascade;
  return b === true || b === 'true' || q === 'true';
}

export interface CascadeConfirmation {
  error: string;
  requiresConfirmation: true;
  nodeCount: number;
  attachmentCount: number;
}

/**
 * Returns the 409 payload to send when the cascade would hide ≥1 evidence file and the caller
 * has NOT acknowledged it; returns null when it's safe to proceed (no evidence, or acknowledged).
 */
export function evidenceCascadeGuard(
  req: Request,
  preview: { nodeCount: number; attachmentCount: number }
): CascadeConfirmation | null {
  if (preview.attachmentCount > 0 && !evidenceCascadeAcknowledged(req)) {
    return {
      error: `Archiving this will also archive ${preview.attachmentCount} evidence file(s) across ${preview.nodeCount} record(s). They stay preserved and auditable, but will be hidden. Re-send with acknowledgeEvidenceCascade:true to proceed.`,
      requiresConfirmation: true,
      nodeCount: preview.nodeCount,
      attachmentCount: preview.attachmentCount,
    };
  }
  return null;
}

// ============================================
// FILE UPLOAD CONFIGURATION
// Uses temp directory for multer, then moves to storage provider
// ============================================

// Multer storage configuration - stores in OS temp directory
const multerStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, os.tmpdir());
  },
  filename: (_req, file, cb) => {
    // Temporary filename with timestamp
    const uniqueName = `upload-${Date.now()}-${file.originalname}`;
    cb(null, uniqueName);
  },
});

/**
 * Recordings accepted as ordinary evidence: an interview or meeting recording, a voice memo, a screen
 * recording of a control being performed. They are evidence like any other file: encrypted at rest,
 * verified on read, never served by URL, and held to the same size ceiling.
 */
export const RECORDING_MIME = [
  'audio/wav',
  'audio/x-wav',
  'audio/mpeg',
  'audio/mp4',
  'video/mp4',
  'video/quicktime',
];

/** Further types an installed extension admits to the attachment lane (none in the core). */
const extensionMime = new Set<string>();
export function allowAttachmentMime(...types: string[]): void {
  for (const t of types) extensionMime.add(t);
}

// File filter - allow common document types
const fileFilter = (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedTypes = [
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv',
    'text/markdown',
    'text/html',
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    ...RECORDING_MIME,
  ];

  if (allowedTypes.includes(file.mimetype) || extensionMime.has(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error(`File type ${file.mimetype} not allowed`));
  }
};

/**
 * 25 MB per file. It clears real evidence (a scanned contract, a spreadsheet export, a short recording)
 * with headroom. The upload is buffered whole, a cost bounded by this limit, so the ceiling is
 * deliberately not raised to stream very large files.
 */
export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;

export const upload = multer({
  storage: multerStorage,
  fileFilter,
  limits: {
    fileSize: ATTACHMENT_MAX_BYTES,
  },
});

// Helper to get groupId and userId from authenticated user
export function getAuthInfo(req: Request): { groupId: string | null; userId: string | null; orgUnitScopeNodeId: string | null } {
  const user = (req as any).user;
  return {
    groupId: user?.groupId || (req.query.groupId as string) || null,
    userId: user?.userId || null,
    orgUnitScopeNodeId: user?.orgUnitScopeNodeId || null,
  };
}

/**
 * Resolve org-unit scope into a list of allowed ORG node IDs.
 * Returns undefined if the user has no scope restriction (sees everything).
 *
 * `opts.holding` = the all-holding rolled-up view: resolve from the
 * user's HOLDING ROOT (walk up their assigned org to the top ORG ancestor) instead of
 * their own unit, so a low-level user sees everything beneath the parent company. This
 * WIDENS reads only — writes stay bound to the user's own unit (isNodeInOrgScope calls
 * this with no opts), so holding-view users can see across the estate but edit only their
 * own unit.
 */
export async function resolveOrgUnitScope(
  orgUnitScopeNodeId: string | null,
  opts?: { holding?: boolean }
): Promise<string[] | undefined> {
  if (!orgUnitScopeNodeId) return undefined;
  const rootId = opts?.holding
    ? await nodeService.getOrgRootId(orgUnitScopeNodeId)
    : orgUnitScopeNodeId;
  return nodeService.getOrgNodeAndDescendants(rootId);
}

/**
 * resolve the domain codes this caller may READ, for the enumeration surfaces.
 *
 * THE BUG THIS EXISTS FOR. `requireDomainRead` resolves the domain from `req.query.domainCode` and,
 * when the request names none, calls next() with the comment "no domain to gate — the route handles
 * it". The route did not: `buildNodeWhereClause` filters by tenant, org-unit scope and the
 * private floor, and had no notion of which domains the caller may read. So `?domainCode=RISK` was a
 * correct 403 while a bare `GET /api/nodes` returned the same RISK node to the same caller — a gate
 * bypassed by OMITTING a parameter. This makes domain read a property of the QUERY, which is the only
 * place it can hold for a request that names no domain at all.
 *
 * IT DECIDES NOTHING. Same discipline as services/search/authorisedSet.ts: the decision stays in
 * `authorizeDomain` — flag-aware, two-lock, delegation-aware, deny-by-default — and this function
 * asks it once per candidate domain and collects the answers. Re-expressing grant lookup as a query
 * here would be a second copy of the rule, and the copy that is not exercised is the one that stops
 * matching.
 *
 * THE CANDIDATE UNIVERSE IS WHAT THE TENANT ACTUALLY HOLDS, not the configured domain list. A node
 * carrying a domainCode with no DomainDefinition behind it is still a node that could be returned, and
 * deny-by-default should cover it. `groupBy` so the DISTINCT happens in Postgres.
 *
 * RETURNS `undefined` WHEN EVERY PRESENT DOMAIN IS READABLE — an ADMIN, or a user whose grants already
 * span the tenant. That is not a bypass: for this request "unrestricted" and "restricted to all of
 * them" select the same rows, and collapsing it keeps the ADMIN query byte-identical to today's.
 * Otherwise it returns the readable subset, which may legitimately be EMPTY — the caller must pass []
 * through unchanged, because "may read nothing" is an answer and not a missing one.
 *
 * ⚠ COST. One groupBy, one principal resolve (delegation + acting agent, once per request), then one can()
 * per present domain (indexed role/grant lookups, none at all on the legacy ADMIN path).
 * The same materialise-the-answer shape the authorised graph traversal uses.
 *
 * IT STAYS UNDER RLS. The RLS
 * context's `app.domains` is THIS function's answer (middleware/rlsContextMiddleware.ts), and the
 * domain clause it feeds stays in `buildNodeWhereClause` as the app-layer copy. Do not remove either.
 *
 * ⚠ THE PRESENT-DOMAIN PROBE RUNS UN-NARROWED. Under the policies, a groupBy made in the
 * request's own context sees only the domains the caller can already read — so every "present" domain
 * is readable, the comparison below returns `undefined`, and the caller is declared UNRESTRICTED. That
 * fail-open would reach every table RLS does not cover (an extension's tables, for example).
 * So the probe runs as the caller's TENANT with every
 * domain, exactly as the middleware resolves `app.domains`; it returns domain codes only, never content.
 */
export async function resolveReadableDomainCodes(req: Request): Promise<string[] | undefined> {
  const user = getAuthUser(req);
  if (!user) return []; // fail-closed: no principal reads nothing (routes 401 first; this is the floor)

  const present = await withRlsContext(tenantRlsContext(user.groupId, 'rls:present-domains'), () =>
    prisma.node.groupBy({ by: ['domainCode'], where: { groupId: user.groupId } }));
  const codes = present.map((r) => r.domainCode);

  // The principals (delegation, acting agent) are the request's, not the domain's, so they
  // resolve ONCE here; only the per-domain decision runs in the loop. A failed resolve denies every domain.
  const principals = await resolveDomainPrincipals(req);
  const readable: string[] = [];
  for (const code of codes) {
    const authz = await decideDomain(principals, 'read', code.toUpperCase());
    if (authz.allow) readable.push(code);
  }

  // Every present domain readable ⇒ no restriction to express. (An empty tenant lands here too, which
  // is correct for the same reason: there is nothing to restrict.)
  return readable.length === codes.length ? undefined : readable;
}

/**
 * Org-unit WRITE guard (gate writes by scope, not only reads).
 * Reads already filter by the user's org-unit subtree (resolveOrgUnitScope); without
 * this guard an org-scoped user could modify a node outside
 * their unit (still inside their tenant). Returns true when the user is unscoped
 * (full-tenant) or the target node is within their org-unit subtree; false means
 * the caller must reject the write (403). A null nodeId (no target) passes.
 */
export async function isNodeInOrgScope(req: Request, nodeId: string | null | undefined): Promise<boolean> {
  const { orgUnitScopeNodeId } = getAuthInfo(req);
  if (!orgUnitScopeNodeId) return true; // unscoped → full tenant (solo-owner path — no DB hit)
  if (!nodeId) return true; // no specific target to scope-check
  const allowed = await resolveOrgUnitScope(orgUnitScopeNodeId);
  if (!allowed) return true;
  // Scope by the target's OWNING org unit, not the target's own id. `allowed` holds ORG-unit
  // ids, so a non-ORG node's own id is never in it — a plain `allowed.includes(nodeId)` would deny EVERY
  // non-ORG write for an org-scoped user. Fetch the node's owning unit + whether it is itself an ORG node.
  const node = await prisma.node.findUnique({ where: { id: nodeId }, select: { orgUnitNodeId: true, domainCode: true } });
  if (!node) return true; // unknown node → let the handler 404 rather than mask it as a scope denial
  return nodeInOrgScope({ allowed, nodeId, nodeOrgUnitId: node.orgUnitNodeId, isOrgNode: node.domainCode === 'ORG' });
}

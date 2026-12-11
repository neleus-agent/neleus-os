/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

/**
 * Agent-registry routes — the office org chart as data.
 *
 * These carry the shapes the desktop's IPC channels (`registry:list`, `floors:*`)
 * hand to the renderer. The desktop holds no database of its own: it reads and
 * writes here, on the unified `neleus_grc`, and its main process forwards those
 * IPC calls through `sidecar.apiRequest(...)`.
 *
 * Tenancy + authz (hosting precondition): only `Agent` carries a `groupId`
 * column (nullable) — Department/Supplier/SupplierAccount do not
 * (and are not covered by RLS). So:
 *   - Agent READS are tenant-filtered: own-group rows + unassigned (groupId null) rows.
 *   - Every MUTATION and the supplier-inventory read are ADMIN-only (`requireAdmin`) —
 *     the shippable guard where the schema has no tenant column. Mutations are also refused while
 *     self-service signup is on (`installGlobalWrite`), since a second organisation's ADMIN would reach them.
 *   - `/suppliers/resolve` stays machine-key-only (see its comment; untouched).
 */

import { Router, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { createPrismaClient } from '../lib/prismaFactory';
import { authenticate, requireAdmin } from '../middleware/authMiddleware';
import { authenticateApiKey, authenticateJwtOrApiKey, requireScope } from '../middleware/apiKeyMiddleware';
import { successResponse, errorResponse } from '../utils/apiResponse';
import { canSeePrivateFloor, floorRequesterFrom } from '../services/node/privateFloor';
import { encrypt, decrypt, isEncrypted, type EncryptedData } from '../services/encryptionService';
import { FEATURES } from '../config/constants';
import { humanOnly } from '../services/humanOnlyAct';
import { installGlobalWrite } from '../middleware/signupGate';
import { supplierOfferings } from '../extensions/supplierOfferings';
import { createSystemAuditLog, extractAuditContext } from '../services/auditService';

const router = Router();
const prisma = createPrismaClient();

/**
 * Node-governed resolve. When OMNIVAULT_RESOLVE_VIA_NODES is ON, connector resolution
 * is gated by the governed VNDR node that mirrors this supplier (sourceSystem='omnivault-registry'):
 * an archived / soft-deleted node DENIES — so disabling the node disables the connector — while a
 * supplier with no governed node FALLS BACK to the registry so a connector never breaks. The key
 * material + decryption path (SupplierAccount / SUPPLIER_KEY_TENANT) are untouched. When the flag is
 * OFF (default), this is a no-op and `/suppliers/resolve` answers from the registry alone.
 * Returns null to allow, or a deny reason.
 */
async function nodeResolveGate(supplierId: string, slug: string): Promise<string | null> {
  if (!FEATURES.OMNIVAULT_RESOLVE_VIA_NODES) return null;
  const node = await prisma.node.findFirst({
    where: { domainCode: 'VNDR', sourceSystem: 'omnivault-registry', sourceId: `supplier:${supplierId}` },
    select: { isActive: true },
  });
  if (!node) return null; // no governed node → registry fallback (never break a live connector)
  if (!node.isActive) return `supplier '${slug}' is disabled by its governed node (OmniVault)`;
  return null; // governed node active → allow
}

/**
 * Read the DECRYPTED key from the governed VNDR node's NodeSupplierAccount instead of
 * the ops registry, when OMNIVAULT_RESOLVE_VIA_NODES is ON, so the governed node rather than the
 * registry is the keystore. Decryption is IDENTICAL (same SUPPLIER_KEY_TENANT KEK salt; the keys are
 * verbatim copies). Returns null → fall back to the SupplierAccount path (flag off, no governed node
 * for the supplier, or the node carries no keyed account) so a live connector never breaks.
 */
export async function nodeAccountKey(
  supplierId: string,
  accountLabel: string | undefined
): Promise<{ id: string; label: string; key: string } | null> {
  if (!FEATURES.OMNIVAULT_RESOLVE_VIA_NODES) return null;
  const node = await prisma.node.findFirst({
    where: { domainCode: 'VNDR', sourceSystem: 'omnivault-registry', sourceId: `supplier:${supplierId}` },
    select: { supplierAccounts: { where: { enabled: true } } },
  });
  if (!node) return null;
  const accounts = node.supplierAccounts;
  const account = accountLabel
    ? accounts.find((a) => a.label === accountLabel)
    : accounts.find((a) => a.isDefault) ?? accounts[0];
  if (!account || !account.keyEncrypted || !isEncrypted(account.keyEncrypted)) return null; // → registry fallback
  const key = await decrypt(account.keyEncrypted as unknown as EncryptedData, SUPPLIER_KEY_TENANT);
  return { id: account.id, label: account.label, key };
}

const slugify = (s: string): string =>
  String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Supplier API keys are not GRC-tenant-scoped (the ops registry carries no groupId), so they use a
// single stable pseudo-tenant for KEK derivation. Encrypt and decrypt MUST pass the same string.
// The VALUE is 'ops:providers' although the model is named Supplier — it's an opaque KEK salt, and
// keeping it stable means any already-encrypted key still decrypts. Any seed that writes supplier keys must use the same value.
const SUPPLIER_KEY_TENANT = 'ops:providers';

const EDITIONS = ['extended', 'all'] as const;
const SUPPLIER_KINDS = ['ai', 'non_ai'] as const;

// Mirror of the desktop's shapeAgent (apps/desktop/main/main.cjs) — keep field-identical so the
// renderer gets exactly the shape its IPC channel promises.
function shapeAgent(a: any) {
  return {
    name: a.name, title: a.title, nicknames: a.nicknames, scope: a.scope, boundary: a.boundary,
    floors: a.floors, connectors: a.connectors, model: a.model, enabled: a.enabled, reviewed: a.reviewed,
    department: undefined, personaPath: a.personaPath,
    skills: a.skills || [],
    documents: (a.documents || []).map((d: any) => ({ title: d.title, kind: d.kind, ref: d.ref })),
    grcLinks: (a.grcNodes || []).map((n: any) => n.name),
    rbac: { read: a.rbacRead, write: a.rbacWrite, private: a.rbacPrivate },
  };
}

// ============================================
// READ — the org chart (Office + Vault)
// ============================================

/**
 * The private-floor wall for agent listings: a PERSONAL-floor agent shows only to a caller who may see
 * the private floor. Only a human-direct ADMIN is admitted; a call made through an agent or a delegation
 * is not (the conservative side of canSeePrivateFloor).
 */
function privateFloorAgentFilter(req: Request): (a: { floors?: string[] | null }) => boolean {
  const r = floorRequesterFrom(req);
  const seesFloor = canSeePrivateFloor(r) && !r.actingAgentRef && !r.delegationToken;
  return (a) => seesFloor || !(a.floors ?? []).includes('PERSONAL');
}

/**
 * GET /api/registry
 * The full org chart: { departments, agents, stats }. Serves the desktop's `registry:list`.
 */
router.get('/', authenticate, async (req: Request, res: Response) => {
  try {
    // Own-group + unassigned rows only (Agent is the one ops model with a groupId column).
    const agentScope = { OR: [{ groupId: req.user!.groupId }, { groupId: null }] };
    const departments = await prisma.department.findMany({
      orderBy: { name: 'asc' },
      include: {
        agents: { where: agentScope, orderBy: { name: 'asc' }, include: { documents: true, grcNodes: true } },
      },
    });
    // The private-floor wall: a PERSONAL-floor agent (and its linked node names) shows only to a caller
    // who may see the private floor. Only a human-direct ADMIN is admitted here; a call made through an
    // agent or a delegation does not see them (the conservative side of canSeePrivateFloor).
    const visibleTo = privateFloorAgentFilter(req);
    for (const d of departments) d.agents = d.agents.filter(visibleTo);
    const agents = departments.flatMap((d) => d.agents);
    return successResponse(res, {
      departments: departments.map((d) => ({ name: d.name, scope: d.scope, agents: d.agents.map(shapeAgent) })),
      agents: agents.map(shapeAgent),
      stats: {
        total: agents.length,
        enabled: agents.filter((a) => a.enabled).length,
        reviewed: agents.filter((a) => a.reviewed).length,
        departments: departments.length,
      },
    });
  } catch (error: any) {
    console.error('[registry] list failed:', error);
    return errorResponse(res, error.message || 'Failed to load registry', 500);
  }
});

/**
 * GET /api/registry/agents?enabled=true
 * Raw agent rows for the brain's subagent sync. Accepts a machine API key
 * (scope `registry:read`) as well as a user JWT, so the sync needs no database
 * access of its own.
 */
router.get('/agents', authenticateJwtOrApiKey, requireScope('registry:read'), async (req: Request, res: Response) => {
  try {
    const where: Prisma.AgentWhereInput = {
      OR: [{ groupId: req.user!.groupId }, { groupId: null }],
      ...(req.query.enabled === 'true' ? { enabled: true } : {}),
    };
    const agents = await prisma.agent.findMany({ where, orderBy: { name: 'asc' } });
    // The machine key holding `registry:read` (a scope no API route can grant) is the brain's own sync and
    // reads every agent. A user session gets the same private-floor wall as GET /api/registry.
    if ((req as any).apiKey) return successResponse(res, { agents });
    return successResponse(res, { agents: agents.filter(privateFloorAgentFilter(req)) });
  } catch (error: any) {
    console.error('[registry] agents failed:', error);
    return errorResponse(res, error.message || 'Failed to load agents', 500);
  }
});

// ============================================================================
// SUPPLIER REGISTRY — the suppliers the connectors resolve
// ----------------------------------------------------------------------------
// Which supplier / account / model is DATA. Keys at rest are AES-256-GCM enveloped
// (encryptionService); they are MASKED in every UI-facing response and decrypted only by
// the machine-key `resolve` endpoint the connectors call over loopback. Writes are JWT + ADMIN.
// NOTE: the resolve permission scope stays `providers:resolve` and the connectors' secret file
// stays `provider-resolve-key` — these are opaque INFRA strings kept stable so
// an already-minted machine key remains valid (same rationale as SUPPLIER_KEY_TENANT's value).
// ============================================================================

// Never leak key material to the UI — surface only whether an account is keyed.
function maskAccount(a: any) {
  return { id: a.id, label: a.label, enabled: a.enabled, isDefault: a.isDefault, hasKey: !!a.keyEncrypted };
}
function shapeSupplier(s: any, offerings: unknown[] = []) {
  return {
    id: s.id, name: s.name, slug: s.slug, kind: s.kind, connectorSlug: s.connectorSlug, sovereignty: s.sovereignty,
    edition: s.edition, enabled: s.enabled, homepage: s.homepage, notes: s.notes,
    accounts: (s.accounts || []).map(maskAccount),
    offerings,
  };
}

/**
 * GET /api/registry/suppliers  (JWT, ADMIN) — every supplier, for the registry UI.
 * Keys are masked to `hasKey: boolean`; plaintext never crosses this route.
 */
router.get('/suppliers', authenticate, requireAdmin, async (_req: Request, res: Response) => {
  try {
    const suppliers = await prisma.supplier.findMany({
      orderBy: { name: 'asc' },
      include: { accounts: { orderBy: { label: 'asc' } } },
    });
    const offerings = (await supplierOfferings()?.list(suppliers.map((s) => s.id))) ?? {};
    return successResponse(res, { suppliers: suppliers.map((s) => shapeSupplier(s, offerings[s.id])) });
  } catch (error: any) {
    console.error('[registry] suppliers list failed:', error);
    return errorResponse(res, error.message || 'Failed to load suppliers', 500);
  }
});

/**
 * GET /api/registry/suppliers/resolve?slug=<supplier>&account=<label>&capability=<name>
 * Machine-key only (scope `providers:resolve` — an opaque string, kept stable). Returns the DECRYPTED
 * account key, so a connector can call its supplier without an env key. `account` overrides the default.
 * `capability` is optional: it selects a model only when an installed extension catalogues the supplier's
 * models (extensions/supplierOfferings); otherwise `model` is null.
 */
// MACHINE KEY ONLY — `authenticateApiKey`, never `authenticateJwtOrApiKey`. `requireScope` short-circuits
// to next() for any JWT session (a full user session is treated as holding every scope), so pairing it with
// a JWT-accepting authenticator makes the scope check UNREACHABLE and hands the decrypted supplier key to
// any logged-in user. The registry carries no groupId (see SUPPLIER_KEY_TENANT
// above), so that exposure is cross-tenant. Callers are the connectors over loopback with
// X-API-Key; none use a Bearer token. Do not "simplify" this back.
router.get('/suppliers/resolve', authenticateApiKey, requireScope('providers:resolve'), async (req: Request, res: Response) => {
  const slug = String(req.query.slug || '').trim();
  if (!slug) return errorResponse(res, 'slug is required', 400);
  const capability = req.query.capability ? String(req.query.capability) : undefined;
  const accountLabel = req.query.account ? String(req.query.account) : undefined;
  try {
    const supplier = await prisma.supplier.findUnique({
      where: { slug },
      include: { accounts: true },
    });
    if (!supplier) return errorResponse(res, `no supplier '${slug}'`, 404);
    if (!supplier.enabled) return errorResponse(res, `supplier '${slug}' is disabled`, 409);

    // The governed VNDR node gates the connector (flagged; no-op when off).
    const nodeDeny = await nodeResolveGate(supplier.id, slug);
    if (nodeDeny) return errorResponse(res, nodeDeny, 409);

    // Prefer the governed node's key (flagged); else fall back to the registry account.
    const nodeKey = await nodeAccountKey(supplier.id, accountLabel);
    let key: string;
    let accountOut: { id: string; label: string };
    if (nodeKey) {
      key = nodeKey.key;
      accountOut = { id: nodeKey.id, label: nodeKey.label };
    } else {
      const enabledAccounts = supplier.accounts.filter((a) => a.enabled);
      const account = accountLabel
        ? enabledAccounts.find((a) => a.label === accountLabel)
        : enabledAccounts.find((a) => a.isDefault) ?? enabledAccounts[0];
      if (!account) return errorResponse(res, accountLabel ? `no enabled account '${accountLabel}'` : `supplier '${slug}' has no enabled account`, 409);
      if (!account.keyEncrypted || !isEncrypted(account.keyEncrypted)) return errorResponse(res, `account '${account.label}' has no key`, 409);
      key = await decrypt(account.keyEncrypted as unknown as EncryptedData, SUPPLIER_KEY_TENANT);
      accountOut = { id: account.id, label: account.label };
    }

    const offerings = supplierOfferings();
    const model = capability && offerings ? await offerings.pick(supplier.id, capability) : null;

    return successResponse(res, {
      supplier: { slug: supplier.slug, name: supplier.name, kind: supplier.kind, edition: supplier.edition, sovereignty: supplier.sovereignty, connectorSlug: supplier.connectorSlug },
      account: { id: accountOut.id, label: accountOut.label, key },
      model,
    });
  } catch (error: any) {
    console.error('[registry] resolve failed:', error);
    return errorResponse(res, error.message || 'resolve failed', 500);
  }
});

// ---- Supplier write CRUD (JWT only) ----------------------------------------
// Human-only: a supplier account carries a credential the whole install resolves, so an agent may prepare a
// change here, never perform it. The registry is install-global (no tenant column): every write is refused
// while self-service signup is on (installGlobalWrite), so only the ADMIN of an install that cannot gain a
// second organisation reaches them.

/** One system audit row for a supplier-registry write: who changed what. It never carries a key, only whether one was set. */
async function auditRegistryWrite(
  req: Request, action: string, entityType: 'Supplier' | 'SupplierAccount', entityId: string,
  details: Record<string, unknown>, tx?: Prisma.TransactionClient,
) {
  const ctx = extractAuditContext(req);
  await createSystemAuditLog(action, { userId: ctx.userId, groupId: ctx.groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, jti: ctx.jti, apiKeyId: ctx.apiKeyId, agentId: ctx.agentId }, entityType, entityId, details, tx);
}

/** POST /api/registry/suppliers  { name, edition, slug?, kind?, connectorSlug?, sovereignty?, enabled?, homepage?, notes? } */
router.post('/suppliers', authenticate, installGlobalWrite, humanOnly('GRANT_OR_SEAT'), requireAdmin, async (req: Request, res: Response) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) return errorResponse(res, 'name is required', 400);
  // Most-restrictive: a supplier's exposure label (`edition`: non-EU or sovereign) is a
  // DECLARATION, never a default. A silent default stamp would turn an unexamined omission into
  // registry data — an unstated label refuses instead.
  if (!b.edition) return errorResponse(res, `edition is required (${EDITIONS.join('|')}) — a supplier's edition exposure must be declared, not defaulted`, 400);
  const edition = String(b.edition);
  if (!EDITIONS.includes(edition as any)) return errorResponse(res, `edition must be one of ${EDITIONS.join('|')}`, 400);
  const kind = b.kind ? String(b.kind) : 'ai';
  if (!SUPPLIER_KINDS.includes(kind as any)) return errorResponse(res, `kind must be one of ${SUPPLIER_KINDS.join('|')}`, 400);
  try {
    const s = await prisma.supplier.create({
      data: {
        name,
        slug: b.slug ? slugify(String(b.slug)) : slugify(name),
        kind: kind as any,
        connectorSlug: b.connectorSlug ? slugify(String(b.connectorSlug)) : null,
        sovereignty: b.sovereignty ? String(b.sovereignty) : null,
        edition: edition as any,
        enabled: b.enabled === true,
        homepage: b.homepage ? String(b.homepage) : null,
        notes: b.notes ? String(b.notes) : null,
      },
    });
    await auditRegistryWrite(req, 'CREATE_SUPPLIER', 'Supplier', s.id, { slug: s.slug, edition: s.edition, enabled: s.enabled });
    return successResponse(res, { id: s.id, slug: s.slug });
  } catch (e: any) {
    return errorResponse(res, /Unique/i.test(e.message) ? 'a supplier with that slug already exists' : e.message, 409);
  }
});

/** PATCH /api/registry/suppliers/:id — mutable supplier fields */
router.patch('/suppliers/:id', authenticate, installGlobalWrite, humanOnly('GRANT_OR_SEAT'), requireAdmin, async (req: Request, res: Response) => {
  const b = req.body || {};
  const data: any = {};
  if (b.name !== undefined) data.name = String(b.name).trim();
  if (b.kind !== undefined) {
    if (!SUPPLIER_KINDS.includes(String(b.kind) as any)) return errorResponse(res, `kind must be one of ${SUPPLIER_KINDS.join('|')}`, 400);
    data.kind = String(b.kind);
  }
  if (b.connectorSlug !== undefined) data.connectorSlug = b.connectorSlug ? slugify(String(b.connectorSlug)) : null;
  if (b.sovereignty !== undefined) data.sovereignty = b.sovereignty ? String(b.sovereignty) : null;
  if (b.edition !== undefined) {
    if (!EDITIONS.includes(String(b.edition) as any)) return errorResponse(res, `edition must be one of ${EDITIONS.join('|')}`, 400);
    data.edition = String(b.edition);
  }
  if (b.enabled !== undefined) data.enabled = !!b.enabled;
  if (b.homepage !== undefined) data.homepage = b.homepage ? String(b.homepage) : null;
  if (b.notes !== undefined) data.notes = b.notes ? String(b.notes) : null;
  try {
    const s = await prisma.supplier.update({ where: { id: String(req.params.id) }, data });
    await auditRegistryWrite(req, 'UPDATE_SUPPLIER', 'Supplier', s.id, { slug: s.slug, fields: Object.keys(data), edition: s.edition, enabled: s.enabled });
    return successResponse(res, { id: s.id, slug: s.slug });
  } catch (e: any) {
    return errorResponse(res, e.message, 400);
  }
});

/** DELETE /api/registry/suppliers/:id — cascades what the supplier owns (its accounts) */
router.delete('/suppliers/:id', authenticate, installGlobalWrite, humanOnly('GRANT_OR_SEAT'), requireAdmin, async (req: Request, res: Response) => {
  try {
    const s = await prisma.supplier.delete({ where: { id: String(req.params.id) } });
    await auditRegistryWrite(req, 'DELETE_SUPPLIER', 'Supplier', s.id, { slug: s.slug });
    return successResponse(res, { ok: true });
  } catch (e: any) {
    return errorResponse(res, e.message, 400);
  }
});

// ---- Account write CRUD (JWT only) — keys encrypted server-side ------------

/** POST /api/registry/suppliers/:id/accounts  { label, key?, enabled?, isDefault? } */
router.post('/suppliers/:id/accounts', authenticate, installGlobalWrite, humanOnly('GRANT_OR_SEAT'), requireAdmin, async (req: Request, res: Response) => {
  const b = req.body || {};
  const supplierId = String(req.params.id);
  const label = String(b.label || '').trim();
  if (!label) return errorResponse(res, 'label is required', 400);
  try {
    const keyEncrypted = b.key ? ((await encrypt(String(b.key), SUPPLIER_KEY_TENANT)) as any) : undefined;
    const isDefault = b.isDefault === true;
    const account = await prisma.$transaction(async (tx) => {
      if (isDefault) await tx.supplierAccount.updateMany({ where: { supplierId }, data: { isDefault: false } });
      const created = await tx.supplierAccount.create({
        data: { supplierId, label, keyEncrypted, enabled: b.enabled !== false, isDefault },
      });
      await auditRegistryWrite(req, 'CREATE_SUPPLIER_ACCOUNT', 'SupplierAccount', created.id, { supplierId, label, enabled: created.enabled, isDefault, keySet: !!b.key }, tx);
      return created;
    });
    return successResponse(res, maskAccount(account));
  } catch (e: any) {
    return errorResponse(res, /Unique/i.test(e.message) ? 'an account with that label already exists for this supplier' : e.message, 409);
  }
});

/** PATCH /api/registry/accounts/:id  { label?, key?, enabled?, isDefault? } — key rotates in place */
router.patch('/accounts/:id', authenticate, installGlobalWrite, humanOnly('GRANT_OR_SEAT'), requireAdmin, async (req: Request, res: Response) => {
  const b = req.body || {};
  const id = String(req.params.id);
  try {
    const existing = await prisma.supplierAccount.findUnique({ where: { id } });
    if (!existing) return errorResponse(res, 'no such account', 404);
    const data: any = {};
    if (b.label !== undefined) data.label = String(b.label).trim();
    if (b.enabled !== undefined) data.enabled = !!b.enabled;
    if (b.key !== undefined) data.keyEncrypted = b.key ? ((await encrypt(String(b.key), SUPPLIER_KEY_TENANT)) as any) : Prisma.DbNull;
    const makeDefault = b.isDefault === true;
    if (b.isDefault !== undefined) data.isDefault = makeDefault;
    const account = await prisma.$transaction(async (tx) => {
      if (makeDefault) await tx.supplierAccount.updateMany({ where: { supplierId: existing.supplierId, id: { not: id } }, data: { isDefault: false } });
      const updated = await tx.supplierAccount.update({ where: { id }, data });
      await auditRegistryWrite(req, 'UPDATE_SUPPLIER_ACCOUNT', 'SupplierAccount', id, {
        supplierId: existing.supplierId, label: updated.label, fields: Object.keys(data).map((k) => (k === 'keyEncrypted' ? 'key' : k)),
        ...(b.key !== undefined ? { key: b.key ? 'replaced' : 'removed' } : {}),
      }, tx);
      return updated;
    });
    return successResponse(res, maskAccount(account));
  } catch (e: any) {
    return errorResponse(res, /Unique/i.test(e.message) ? 'an account with that label already exists for this supplier' : e.message, 400);
  }
});

/** DELETE /api/registry/accounts/:id */
router.delete('/accounts/:id', authenticate, installGlobalWrite, humanOnly('GRANT_OR_SEAT'), requireAdmin, async (req: Request, res: Response) => {
  try {
    const a = await prisma.supplierAccount.delete({ where: { id: String(req.params.id) } });
    await auditRegistryWrite(req, 'DELETE_SUPPLIER_ACCOUNT', 'SupplierAccount', a.id, { supplierId: a.supplierId, label: a.label });
    return successResponse(res, { ok: true });
  } catch (e: any) {
    return errorResponse(res, e.message, 400);
  }
});

export default router;

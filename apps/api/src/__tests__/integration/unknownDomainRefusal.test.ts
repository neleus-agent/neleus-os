/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Integration — an UNKNOWN domain code must refuse as MALFORMED (400), never as WITHHELD (403).
 *
 * WHY THIS EXISTS. A caller (a model, say) that queries the finding register with
 * `domainCode=FIND` (the real code is FINDING) and gets back
 * `403 "You do not have permission to view FIND domain data"` is told the domain EXISTS
 * and is merely withheld. Handed that false premise, a model rationalises it — it will report FIND as a
 * "human-only audit domain" and cite an unrelated policy that
 * says nothing of the kind. A refusal that misdescribes itself manufactures a plausible explanation in
 * whatever reads it. The shape of a request is judged before the caller's access to it.
 *
 * THE CONTRAST IS THE POINT. Both cases must hold together — a guard that 400s everything would pass
 * the first case alone:
 *   1. unknown code            → 400 UNKNOWN_DOMAIN   (the new refusal)
 *   2. real code, no grant     → NOT 400              (the security control still bites; unchanged)
 *
 * The validator reads the DomainDefinition table, never a hardcoded list, so a domain an installed
 * extension seeds is accepted as real too.
 *
 * Requires: DATABASE_URL + a seeded DomainDefinition table.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../../lib/pgAdapter';
import { requireDomainRead } from '../../routes/nodes/shared';
import type { Request, Response, NextFunction } from 'express';

let prisma: PrismaClient;

/**
 * A synthetic principal is enough and is deliberate: the unknown-domain refusal must fire on the SHAPE
 * of the request, before any permission lookup. If this test only passed with a real granted user, the
 * ordering it exists to pin would not be pinned.
 */
function reqFor(): Request {
  return {
    query: {},
    headers: {},
    user: { userId: 'unknown-domain-test', groupId: 'unknown-domain-test', role: 'ADMIN', email: 'test@test.local' },
  } as unknown as Request;
}
function resCapture() {
  const out: { status: number; body: any } = { status: 200, body: undefined };
  const res = {
    status(code: number) { out.status = code; return this; },
    json(body: any) { out.body = body; return this; },
  } as unknown as Response;
  return { res, out };
}

/** Drive requireDomainRead for one domain code; report the status and whether it passed the gate. */
async function gate(domainCode: string) {
  const { res, out } = resCapture();
  let nexted = false;
  const next = (() => { nexted = true; }) as NextFunction;
  await requireDomainRead(() => domainCode)(reqFor(), res, next);
  return { status: nexted ? 200 : out.status, reason: out.body?.reason, nexted };
}

beforeAll(async () => {
  prisma = new PrismaClient({ adapter: pgAdapter() });
  const count = await prisma.domainDefinition.count();
  // A zero-row read must not be mistaken for "no domain exists" — that is the condition under which
  // the validator disables itself by design, and a test running against it would be scoring nothing.
  expect(count, 'DomainDefinition is empty — seed domains before running this test').toBeGreaterThan(0);
});

describe('domain-code validation — malformed vs withheld', () => {
  it('refuses an unknown domain code as 400 UNKNOWN_DOMAIN, not 403', async () => {
    const r = await gate('FIND');
    expect(r.status).toBe(400);
    expect(r.reason).toBe('UNKNOWN_DOMAIN');
    expect(r.nexted).toBe(false);
  });

  it('does not answer a REAL domain with UNKNOWN_DOMAIN — the access check still owns that decision', async () => {
    const r = await gate('FINDING');
    expect(r.status).not.toBe(400);
    expect(r.reason).not.toBe('UNKNOWN_DOMAIN');
  });

  it('is case-insensitive on a real code, so casing never masquerades as a missing domain', async () => {
    const r = await gate('finding');
    expect(r.reason).not.toBe('UNKNOWN_DOMAIN');
  });
});

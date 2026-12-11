/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * governedCloseHumanOnly.test.ts — authorizing a governed close is a human-only act.
 *
 * Every close-authorization mint is human-only: the token names a human as the authorizer, so an agent
 * minting one (routine close included) is attribution forgery. Reviewing a proposal is human-only too.
 * Both refuse an agent BEFORE any read, so no DB is needed; a human request gets past the guard.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/prisma', () => ({ prisma: new Proxy({}, { get: () => { throw new Error('reached the DB'); } }) }));

import { mintCloseAuthorizationHandler } from '../../routes/nodes/statusClose';
import proposalsRouter from '../../routes/proposals';

const res = () => {
  const r: any = { code: 0, body: null };
  r.status = (c: number) => { r.code = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  return r;
};
const user = { userId: 'u', groupId: 'g', role: 'ADMIN', isPlatformStaff: false };
const reviewHandler = (proposalsRouter as any).stack
  .find((l: any) => l.route?.path === '/:id/review' && l.route.methods.patch).route.stack.at(-1).handle;

describe('close-authorization mint', () => {
  it.each([
    ['a ROUTINE close by API key', { 'x-api-key': 'k' }, {}],
    ['a routine close by acting-agent header', { 'x-acting-agent-id': 'Neleus' }, {}],
    ['a ceremonial close by API key', { 'x-api-key': 'k' }, { act: 'RATIFIED' }],
  ])('refuses %s with HUMAN_ONLY_ACT', async (_l, headers, extra) => {
    const r = res();
    await mintCloseAuthorizationHandler({ headers, user, params: { id: 'n1' }, body: { statusValue: 'CLOSED', ...extra } } as any, r);
    expect(r.code).toBe(403);
    expect(r.body).toMatchObject({ reason: 'HUMAN_ONLY_ACT', act: 'GOVERNED_CLOSE' });
  });

  it('a human request passes the guard (and goes on to read the node)', async () => {
    const r = res();
    await mintCloseAuthorizationHandler({ headers: { authorization: 'Bearer jwt' }, user, params: { id: 'n1' }, body: { statusValue: 'CLOSED' } } as any, r);
    expect(r.body?.reason).not.toBe('HUMAN_ONLY_ACT');
  });
});

describe('proposal review', () => {
  it.each([['APPROVED'], ['REJECTED']])('refuses an agent %s with HUMAN_ONLY_ACT', async (status) => {
    const r = res();
    await reviewHandler({ headers: { 'x-api-key': 'k' }, user, params: { id: 'p1' }, body: { status } } as any, r);
    expect(r.code).toBe(403);
    expect(r.body).toMatchObject({ reason: 'HUMAN_ONLY_ACT', act: 'GOVERNED_CLOSE' });
  });
});

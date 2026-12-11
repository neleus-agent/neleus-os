/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The status a write body asks for is read once (services/node/statusInput), and the bulk route judges
 * and stores that one value:
 *  - a cleared status, a status that is not a string, and two different statuses in one body are 400,
 *    before any record is looked up;
 *  - the bulk handler reads the body's status keys nowhere else;
 *  - a status that is not in a target's layer vocabulary is found per layer, each layer asked once.
 */
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const h = vi.hoisted(() => {
  const touched: string[] = [];
  return {
    touched,
    client: () => new Proxy({} as Record<string, unknown>, {
      get: (_t, p) => {
        if (p === 'then') return undefined;
        if (p === '$extends') return function (this: unknown) { return this; };
        touched.push(String(p));
        throw new Error(`no DB in this test (${String(p)})`);
      },
    }),
  };
});

vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: h.client }));
vi.mock('../../lib/prisma', () => ({ prisma: h.client() }));
vi.mock('../../routes/nodes/shared', () => ({
  prisma: h.client(),
  ACTING_AGENT_HEADER: 'x-acting-agent-id',
  getAuthUser: (req: any) => ({ userId: req.user.userId, groupId: req.user.groupId, role: req.user.role, email: '' }),
  authorizeDomain: vi.fn(async () => false),
  evidenceCascadeGuard: vi.fn(),
}));

import { readStatusInput, scopesRejectingStatus } from '../../services/node/statusInput';
import { bulkUpdateHandler } from '../../routes/nodes/bulk';

function mockRes() {
  const res: any = {};
  res.status = vi.fn().mockReturnValue(res);
  res.json = vi.fn().mockReturnValue(res);
  return res;
}
const bulkReq = (updates: unknown) => ({
  user: { userId: 'u1', groupId: 'g1', role: 'EDITOR' },
  headers: { 'x-acting-agent-id': 'a1' },
  params: {},
  body: { nodeIds: ['n1'], updates },
}) as any;

/** The bodies that must never reach a guard, with the answer each gets. */
const REFUSED: Array<[string, Record<string, unknown>, string]> = [
  ['an empty statusValue beside a clientStatus', { statusValue: '', clientStatus: 'ACCEPTED' }, 'statusValue cannot be cleared'],
  ['an empty clientStatus', { clientStatus: '' }, 'clientStatus cannot be cleared'],
  ['a null statusValue', { statusValue: null }, 'statusValue cannot be cleared'],
  ['a null statusValue beside a clientStatus', { statusValue: null, clientStatus: 'RISK_ACCEPTED' }, 'statusValue cannot be cleared'],
  ['two different statuses', { statusValue: 'OPEN', clientStatus: 'ACCEPTED' }, 'statusValue and clientStatus differ'],
  ['a statusValue that is a list', { statusValue: ['ACCEPTED'] }, 'statusValue must be a string'],
  ['a clientStatus that is an object', { clientStatus: { set: 'EFFECTIVE' } }, 'clientStatus must be a string'],
  ['a statusValue that is a number', { statusValue: 0 }, 'statusValue must be a string'],
];

describe('readStatusInput: one reading of the status a body asks for', () => {
  it.each(REFUSED)('refuses %s', (_name, body, error) => {
    expect(readStatusInput(body)).toMatchObject({ error });
  });

  it('returns the status under either name, and nothing when the body names none', () => {
    expect(readStatusInput({ statusValue: 'OPEN' })).toEqual({ status: 'OPEN' });
    expect(readStatusInput({ clientStatus: 'OPEN' })).toEqual({ status: 'OPEN' });
    expect(readStatusInput({ statusValue: 'OPEN', clientStatus: 'OPEN' })).toEqual({ status: 'OPEN' });
    expect(readStatusInput({ headId: 'u2' })).toEqual({ status: undefined });
    expect(readStatusInput({ statusValue: undefined })).toEqual({ status: undefined });
    expect(readStatusInput(null)).toEqual({ status: undefined });
  });
});

describe('PATCH /api/nodes/bulk: the status is refused before any record is looked up', () => {
  it.each(REFUSED)('answers 400 to %s and reads no record', async (_name, updates, error) => {
    h.touched.length = 0;
    const res = mockRes();
    await bulkUpdateHandler(bulkReq(updates), res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ error }));
    expect(h.touched).toEqual([]);
  });

  it('answers 400 to updates that are a list', async () => {
    const res = mockRes();
    await bulkUpdateHandler(bulkReq([{ statusValue: 'ACCEPTED' }]), res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('the handler reads the status keys of the body nowhere but through readStatusInput', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'routes', 'nodes', 'bulk.ts'), 'utf8');
    const handler = src.slice(src.indexOf('export async function bulkUpdateHandler'), src.indexOf('export async function', src.indexOf('export async function bulkUpdateHandler') + 10));
    expect(handler).toContain('readStatusInput(updates)');
    expect(handler).not.toMatch(/updates\s*(\.|\[\s*['"])\s*(statusValue|clientStatus)/);
    expect(handler).toMatch(/updateData\.statusValue = bulkNewStatus/);
    expect(handler.match(/updateData\.statusValue\s*=/g)).toHaveLength(1);
  });
});

describe('PATCH /api/nodes/bulk: the other rules of the single-record route', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'routes', 'nodes', 'bulk.ts'), 'utf8');

  it('every machine signal, not only the acting-agent header, is authorised per record', () => {
    const fn = src.slice(src.indexOf('async function authorizeBulkWrite'), src.indexOf('export async function bulkUpdateHandler'));
    expect(fn).toMatch(/const agentActing = [^;]*agentSignalOf\(req\)/);
  });

  it('bulk links pair the records found in the tenant, never the ids as sent', () => {
    const fn = src.slice(src.indexOf('// Build all source-target pairs'));
    expect(fn).toMatch(/for \(const \{ id: sourceId \} of sourceNodes\)/);
    expect(fn).toMatch(/for \(const \{ id: tgtId \} of targetNodes\)/);
  });

  it('bulk archive reads the layer as the single-record archive does', () => {
    expect(src).toMatch(/layerCode: n\.layerCode \?\? n\.groupLayerConfig\?\.code/);
  });
});

describe('scopesRejectingStatus: a status must be in the vocabulary of every target layer', () => {
  it('names the layers that do not know the status and asks each layer once', async () => {
    const isValid = vi.fn(async (scope: string, status: string) => scope === 'leaf' && status === 'ACCEPTED');
    expect(await scopesRejectingStatus(['leaf', 'leaf', 'category', 'leaf'], 'ACCEPTED', isValid)).toEqual(['category']);
    expect(isValid).toHaveBeenCalledTimes(2);
    expect(await scopesRejectingStatus(['leaf', 'leaf'], 'ACCEPTED', isValid)).toEqual([]);
  });

  it('a record without a layer has no vocabulary, so no status is valid for it', async () => {
    const isValid = vi.fn(async () => true);
    expect(await scopesRejectingStatus([null, undefined], 'OPEN', isValid)).toEqual([null]);
    expect(isValid).not.toHaveBeenCalled();
  });
});

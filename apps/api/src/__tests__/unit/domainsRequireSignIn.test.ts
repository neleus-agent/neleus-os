/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The domain catalogue (domains, their layers and templates) describes how an installation is organised, so
 * every route of it requires a signed-in caller. A real express app on an ephemeral port; the domain service is
 * a fake, so no database.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const { service } = vi.hoisted(() => {
  process.env.JWT_SECRET = 'unit-test-'.repeat(8); // a fixture long enough for the signer, not a credential
  const domain = { code: 'RISK', floor: null, layerDefinitions: [{ code: 'RSK', level: 1 }] };
  return {
    service: {
      getAllDomains: vi.fn(async () => [domain]),
      getDomainByCode: vi.fn(async () => domain),
      getTemplatesForDomain: vi.fn(async () => []),
      getRecommendedTemplates: vi.fn(async () => []),
      getTemplateById: vi.fn(async () => ({ id: 't1' })),
    },
  };
});
vi.mock('../../services/domainService', () => ({ default: service }));
vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: () => ({}) }));
vi.mock('../../lib/prisma', () => ({ prisma: {} }));

import domainsRouter from '../../routes/domains';
import { generateAccessToken } from '../../utils/jwt';

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use('/api/domains', domainsRouter);
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
beforeEach(() => { Object.values(service).forEach((f) => f.mockClear()); });

const PATHS = ['', '/RISK', '/RISK/layers', '/RISK/templates', '/RISK/templates/recommended', '/templates/t1'];

describe('the domain catalogue requires a signed-in caller', () => {
  it.each(PATHS)('REFUSAL: GET /api/domains%s without a token is a 401 and reads nothing', async (p) => {
    const res = await fetch(`${base}/api/domains${p}`);
    expect(res.status).toBe(401);
    for (const f of Object.values(service)) expect(f).not.toHaveBeenCalled();
  });

  it('REFUSAL: a token this installation did not sign is a 401', async () => {
    const res = await fetch(`${base}/api/domains`, { headers: { authorization: 'Bearer not.a.token' } });
    expect(res.status).toBe(401);
    expect(service.getAllDomains).not.toHaveBeenCalled();
  });

  it('CONTROL: a signed-in caller reads the catalogue and a domain\'s layers', async () => {
    const token = generateAccessToken({ userId: 'u1', email: 'a@example.test', role: 'VIEWER', groupId: 'g1' } as Parameters<typeof generateAccessToken>[0]);
    const headers = { authorization: `Bearer ${token}` };
    const list = await fetch(`${base}/api/domains`, { headers });
    expect(list.status).toBe(200);
    expect(((await list.json()) as { domains: unknown[] }).domains).toHaveLength(1);
    const layers = await fetch(`${base}/api/domains/RISK/layers`, { headers });
    expect(layers.status).toBe(200);
    expect(await layers.json()).toEqual({ layers: [{ code: 'RSK', level: 1 }] });
  });
});

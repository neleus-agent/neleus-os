/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * GET /api/registry: a PERSONAL-floor agent, and its linked node names, show only to a human-direct
 * ADMIN. A member, or an ADMIN acting through an agent, sees the roster without it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
  db: { department: { findMany: vi.fn() }, agent: { findMany: vi.fn() } },
}));

vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: () => h.db }));

import registryRouter from '../../routes/registry';

const listHandler = (registryRouter as any).stack
  .find((l: any) => l.route?.path === '/' && l.route.methods.get).route.stack.at(-1).handle;

const agentsHandler = (registryRouter as any).stack
  .find((l: any) => l.route?.path === '/agents' && l.route.methods.get).route.stack.at(-1).handle;

const agent = (name: string, floors: string[]) => ({ name, floors, documents: [], grcNodes: [{ name: `${name}-node` }], skills: [] });

function mockRes() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; return res; };
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.NELEUS_INSTALL_MODE;
  h.db.agent.findMany.mockResolvedValue([agent('Work', ['GRC']), agent('Private', ['GRC', 'PERSONAL'])]);
  h.db.department.findMany.mockResolvedValue([{ name: 'Dept', scope: null, agents: [agent('Work', ['GRC']), agent('Private', ['GRC', 'PERSONAL'])] }]);
});

const names = (res: any) => res.body.data.agents.map((a: any) => a.name);

describe('GET /api/registry private floor', () => {
  it('a member does not see the PERSONAL-floor agent or its node names', async () => {
    const res = mockRes();
    await listHandler({ user: { userId: 'v', groupId: 'g1', role: 'VIEWER' }, headers: {} } as any, res);
    expect(names(res)).toEqual(['Work']);
    expect(JSON.stringify(res.body)).not.toContain('Private');
    expect(res.body.data.stats.total).toBe(1);
  });

  it('an ADMIN acting through an agent does not see it either', async () => {
    const res = mockRes();
    await listHandler({ user: { userId: 'a', groupId: 'g1', role: 'ADMIN' }, headers: { 'x-acting-agent-id': 'some-agent' } } as any, res);
    expect(names(res)).toEqual(['Work']);
  });

  it('a human-direct ADMIN sees it', async () => {
    const res = mockRes();
    await listHandler({ user: { userId: 'a', groupId: 'g1', role: 'ADMIN' }, headers: {} } as any, res);
    expect(names(res)).toEqual(['Work', 'Private']);
  });
});

describe('GET /api/registry/agents private floor', () => {
  const agentNames = (res: any) => res.body.data.agents.map((a: any) => a.name);
  it('a member session does not see the PERSONAL-floor agent', async () => {
    const res = mockRes();
    await agentsHandler({ user: { userId: 'v', groupId: 'g1', role: 'VIEWER' }, headers: {}, query: {} } as any, res);
    expect(agentNames(res)).toEqual(['Work']);
  });

  it('a human-direct ADMIN session sees it', async () => {
    const res = mockRes();
    await agentsHandler({ user: { userId: 'a', groupId: 'g1', role: 'ADMIN' }, headers: {}, query: {} } as any, res);
    expect(agentNames(res)).toEqual(['Work', 'Private']);
  });

  it('the machine key (registry:read, the brain sync) reads every agent', async () => {
    const res = mockRes();
    await agentsHandler({ user: { userId: 'a', groupId: 'g1', role: 'ADMIN' }, apiKey: { id: 'k' }, headers: { 'x-api-key': 'k' }, query: {} } as any, res);
    expect(agentNames(res)).toEqual(['Work', 'Private']);
  });
});

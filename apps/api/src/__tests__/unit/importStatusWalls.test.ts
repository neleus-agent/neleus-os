/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The status walls on POST /api/nodes/import.
 *
 * A machine caller may not use the CSV import to do what PATCH, bulk and create refuse it: create a node
 * in a human-owned terminal status or a StatusConfig human decision, move a node into a human decision,
 * move a node out of CLOSED / RISK_ACCEPTED, or change status on a RUN layer or in PLCY. Every row is
 * checked before any write, so one refused row fails the whole import. A human importer is unchanged.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { prismaMock, nodeServiceMock, layerServiceMock, statusConfigsMock, importServiceMock } = vi.hoisted(() => ({
  prismaMock: {
    node: { findFirst: vi.fn(), findMany: vi.fn() },
    user: { findMany: vi.fn() },
  },
  nodeServiceMock: { createNode: vi.fn(), updateNode: vi.fn() },
  layerServiceMock: { getLayerConfigByCode: vi.fn() },
  statusConfigsMock: vi.fn(),
  importServiceMock: { importNodes: vi.fn() },
}));

vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: () => prismaMock }));
vi.mock('../../services/nodeService', () => ({ default: nodeServiceMock }));
vi.mock('../../services/layerService', () => ({ default: layerServiceMock }));
vi.mock('../../services/statusConfigService', () => ({
  getStatusConfigs: statusConfigsMock,
  getFirstStatus: vi.fn(),
  DEFAULT_NODE_STATUSES: [{ value: 'OPEN' }],
}));

import { importNodes, statusRowRefusal } from '../../services/nodeImportService';

const STATUSES = ['OPEN', 'IN_PROGRESS', 'APPROVED', 'CLOSED', 'RISK_ACCEPTED'];
const EXISTING = [
  { id: 'n-open', sourceId: 'S-OPEN', omnitrexId: 'X1', statusValue: 'OPEN' },
  { id: 'n-closed', sourceId: 'S-CLOSED', omnitrexId: 'X2', statusValue: 'CLOSED' },
];

beforeEach(() => {
  vi.clearAllMocks();
  layerServiceMock.getLayerConfigByCode.mockResolvedValue({ id: 'layer-1', level: 1, groupDomainConfigId: 'gdc' });
  statusConfigsMock.mockResolvedValue(STATUSES.map((value) => ({ value, requiresClosureAct: value === 'APPROVED' })));
  prismaMock.node.findFirst.mockResolvedValue({ id: 'org-1' });
  prismaMock.node.findMany.mockResolvedValue(EXISTING);
  prismaMock.user.findMany.mockResolvedValue([]);
  nodeServiceMock.createNode.mockImplementation(async (d: any) => ({ id: 'new', sourceId: d.sourceId ?? null, omnitrexId: 'XN', name: d.name, statusValue: d.statusValue }));
  nodeServiceMock.updateNode.mockImplementation(async (id: string) => ({ id, sourceId: 'S', omnitrexId: 'X', name: 'n' }));
});

const run = (mode: 'CREATE' | 'UPDATE' | 'UPSERT', data: any[], machineCaller: boolean, domainCode = 'RISK', layerCode = 'L1') =>
  importNodes({ groupId: 'g1', userId: 'u1', domainCode, layerCode, mode, data, orgUnitNodeId: 'org-1', machineCaller });

describe('a machine import is refused, all or nothing, before any write', () => {
  it.each([['CLOSED'], ['RISK_ACCEPTED'], ['APPROVED']])('CREATE of a row in %s', async (status) => {
    const r = await run('CREATE', [{ name: 'ok', status: 'OPEN' }, { name: 'bad', status }], true);
    expect(r.errors).toEqual([expect.objectContaining({ row: 2, field: 'status' })]);
    expect(r.failed).toBe(2);
    expect(nodeServiceMock.createNode).not.toHaveBeenCalled();
  });

  it('UPDATE moving a node into a StatusConfig human decision', async () => {
    const r = await run('UPDATE', [{ sourceId: 'S-OPEN', name: 'n', status: 'APPROVED' }], true);
    expect(r.errors[0]).toMatchObject({ row: 1, field: 'status' });
    expect(nodeServiceMock.updateNode).not.toHaveBeenCalled();
  });

  it('UPSERT moving a node out of CLOSED', async () => {
    const r = await run('UPSERT', [{ sourceId: 'S-CLOSED', name: 'n', status: 'OPEN' }], true);
    expect(r.errors[0].message).toMatch(/TERMINAL_STATE_LOCKED/);
    expect(nodeServiceMock.updateNode).not.toHaveBeenCalled();
  });

  it('UPSERT creating a new row in CLOSED (no existing node: a create)', async () => {
    const r = await run('UPSERT', [{ sourceId: 'S-NEW', name: 'n', status: 'closed' }], true);
    expect(r.errors[0]).toMatchObject({ row: 1, field: 'status' });
    expect(nodeServiceMock.createNode).not.toHaveBeenCalled();
  });

  it('UPDATE moving a CONTROL into EFFECTIVE: the code floor, with no StatusConfig flag', async () => {
    layerServiceMock.getLayerConfigByCode.mockResolvedValue({ id: 'layer-1', level: 1, groupDomainConfigId: 'gdc', extensionType: 'CONTROL' });
    statusConfigsMock.mockResolvedValue(['OPEN', 'IMPLEMENTED', 'EFFECTIVE'].map((value) => ({ value, requiresClosureAct: false })));
    const r = await run('UPDATE', [{ sourceId: 'S-OPEN', name: 'n', status: 'EFFECTIVE' }], true, 'CTRL', 'CTRL');
    expect(r.errors[0]).toMatchObject({ row: 1, field: 'status' });
    expect(nodeServiceMock.updateNode).not.toHaveBeenCalled();
  });

  it('any status change on a RUN layer', async () => {
    const r = await run('UPDATE', [{ sourceId: 'S-OPEN', name: 'n', status: 'IN_PROGRESS' }], true, 'RISK', 'RUN');
    expect(r.errors[0].message).toMatch(/governance act/);
    expect(nodeServiceMock.updateNode).not.toHaveBeenCalled();
  });
});

describe('what stays allowed', () => {
  it('a human importer may create in CLOSED and move a node out of CLOSED', async () => {
    const created = await run('CREATE', [{ name: 'n', status: 'CLOSED' }], false);
    expect(created.errors).toEqual([]);
    expect(nodeServiceMock.createNode).toHaveBeenCalledWith(expect.objectContaining({ statusValue: 'CLOSED' }));
    const updated = await run('UPDATE', [{ sourceId: 'S-CLOSED', name: 'n', status: 'OPEN' }], false);
    expect(updated.errors).toEqual([]);
    expect(nodeServiceMock.updateNode).toHaveBeenCalled();
  });

  it('a machine import at ordinary statuses, a same-status row and a move INTO CLOSED pass', async () => {
    const r = await run('UPSERT', [
      { sourceId: 'S-NEW', name: 'a', status: 'OPEN' },
      { sourceId: 'S-CLOSED', name: 'b', status: 'CLOSED' },
      { sourceId: 'S-OPEN', name: 'c', status: 'CLOSED' },
      { name: 'd' },
    ], true);
    expect(r.errors).toEqual([]);
    expect(r.success).toBe(4);
  });
});

describe('statusRowRefusal', () => {
  const base = { humanDecision: new Set(['APPROVED']), governanceLayer: false };
  it('mirrors PATCH: moving INTO a terminal status is not refused, leaving one is', () => {
    expect(statusRowRefusal({ ...base, isUpdate: true, currentStatus: 'OPEN', status: 'CLOSED' })).toBeNull();
    expect(statusRowRefusal({ ...base, isUpdate: true, currentStatus: 'RISK_ACCEPTED', status: 'OPEN' })).toMatch(/TERMINAL_STATE_LOCKED/);
  });
  it('a governance layer refuses a change but not a same-status row', () => {
    expect(statusRowRefusal({ ...base, governanceLayer: true, isUpdate: true, currentStatus: 'OPEN', status: 'OPEN' })).toBeNull();
    expect(statusRowRefusal({ ...base, governanceLayer: true, isUpdate: true, currentStatus: 'OPEN', status: 'DONE' })).not.toBeNull();
  });
});

describe('the import route passes the machine signal', () => {
  it('true for an API key, false for a human session', async () => {
    vi.resetModules();
    vi.doMock('../../services/nodeImportService', () => ({ default: importServiceMock }));
    vi.doMock('../../routes/nodes/shared', () => ({
      getAuthUser: () => ({ userId: 'u1', groupId: 'g1', role: 'EDITOR', email: '' }),
    }));
    importServiceMock.importNodes.mockResolvedValue({ success: 1 });
    const { importNodesHandler } = await import('../../routes/nodes/import');
    const res: any = { status() { return res; }, json() { return res; } };
    const body = { domainCode: 'risk', layerCode: 'l1', mode: 'CREATE', data: [{ name: 'n' }] };
    await importNodesHandler({ headers: { 'x-api-key': 'k' }, body } as any, res);
    await importNodesHandler({ headers: { authorization: 'Bearer jwt' }, body } as any, res);
    expect(importServiceMock.importNodes.mock.calls.map((c: any[]) => c[0].machineCaller)).toEqual([true, false]);
  });
});

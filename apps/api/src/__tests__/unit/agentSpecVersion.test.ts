/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Agent spec versioning: digests are order-independent and move on any
// real change; an unchanged candidate records nothing; the per-agent chain catches an edited version,
// a dropped version and a rewritten provenance entry.
import { describe, it, expect, beforeAll } from 'vitest';
import {
  knowledgeDigest, canonicalGrants, digestsOf, changedFacts, recordAgentSpecVersion, type SpecCandidate,
} from '../../services/agentSpecVersionService';
import { verifyAgentSpecChain, agentSpecPayload, computeEntryHash, GENESIS } from '../../services/auditChain';

beforeAll(() => { process.env.AUDIT_CHAIN_KEY = process.env.AUDIT_CHAIN_KEY || 'unit-test-key'; });

const base = (): SpecCandidate => ({
  personaPath: 'catalogue/agents/themis.md',
  personaSha256: 'p1',
  knowledge: [
    { path: 'addons/example-pack/knowledge/themis/gdpr/SKILL.md', sha256: 'a' },
    { path: 'addons/example-pack/knowledge/themis/SOURCES.md', sha256: 'b' },
  ],
  spec: { name: 'Themis', title: 'Compliance', floors: ['GRC'], enabled: true },
  grants: [
    { domainCode: 'PLCY', role: 'VIEWER', groupId: 'g1' },
    { domainCode: 'CTRL', role: 'VIEWER', groupId: 'g1' },
  ],
});

describe('digests', () => {
  it('knowledge digest ignores order and counts files', () => {
    const a = knowledgeDigest(base().knowledge);
    const b = knowledgeDigest([...base().knowledge].reverse());
    expect(a).toEqual(b);
    expect(a.files).toBe(2);
  });

  it('knowledge digest moves on a byte change and on a path change (a KB move is visible)', () => {
    const d0 = knowledgeDigest(base().knowledge).sha256;
    const bytes = base().knowledge.map((k, i) => (i ? k : { ...k, sha256: 'a2' }));
    const moved = base().knowledge.map((k, i) => (i ? k : { ...k, path: k.path.replace('themis/', 'themis/privacy/') }));
    expect(knowledgeDigest(bytes).sha256).not.toBe(d0);
    expect(knowledgeDigest(moved).sha256).not.toBe(d0);
  });

  it('grants are canonicalised, so row order does not create a version', () => {
    const c = base();
    const r = { ...c, grants: [...c.grants].reverse() };
    expect(digestsOf(c).grantsSha256).toBe(digestsOf(r).grantsSha256);
    expect(canonicalGrants(r.grants).map((g) => g.domainCode)).toEqual(['CTRL', 'PLCY']);
  });
});

describe('changedFacts', () => {
  const latestOf = (c: SpecCandidate) => ({ personaPath: c.personaPath, personaSha256: c.personaSha256, ...digestsOf(c) });

  it('first version is the baseline', () => {
    expect(changedFacts(null, base(), digestsOf(base()))).toEqual(['baseline']);
  });

  it('identical candidate records nothing', () => {
    const c = base();
    expect(changedFacts(latestOf(c), c, digestsOf(c))).toEqual([]);
  });

  it('names exactly the facts that moved', () => {
    const c = base();
    const next = { ...c, personaSha256: 'p2', grants: [...c.grants, { domainCode: 'RISK', role: 'VIEWER', groupId: 'g1' }] };
    expect(changedFacts(latestOf(c), next, digestsOf(next))).toEqual(['persona', 'grants']);
  });
});

// In-memory stand-in for the prisma surface recordAgentSpecVersion + the chain use.
function fakeDb() {
  const rows: any[] = [];
  let seq = 0;
  const tx = {
    $executeRaw: async () => 0,
    agentSpecVersion: {
      findFirst: async ({ where, orderBy }: any) => {
        const mine = rows.filter((r) => r.agentId === where.agentId && (!where.entryHash || r.entryHash));
        const key = orderBy.seq ? 'seq' : 'version';
        return mine.sort((a, b) => b[key] - a[key])[0] ?? null;
      },
      findMany: async ({ where }: any) => rows.filter((r) => r.agentId === where.agentId).sort((a, b) => a.seq - b.seq),
      create: async ({ data }: any) => {
        const row = { id: `v${++seq}`, seq, ...data, provenance: data.provenance ?? null };
        rows.push(row);
        return row;
      },
    },
  };
  const db = { ...tx, $transaction: async (fn: any) => fn(tx) } as any;
  return { db, rows };
}

describe('recordAgentSpecVersion + chain', () => {
  const opts = { reason: 'test', actor: 'unit' };

  it('records a baseline, skips an unchanged re-seed, supersedes on change, and the chain verifies', async () => {
    const { db, rows } = fakeDb();
    expect(await recordAgentSpecVersion(db, 'ag1', base(), opts)).toEqual({ version: 1, changed: ['baseline'] });
    expect(await recordAgentSpecVersion(db, 'ag1', base(), opts)).toBeNull();
    const merged = { ...base(), personaSha256: 'p2' };
    const prov = [{ fromAgent: 'Socrates', fromPath: 'catalogue/agents/socrates.md', fromSha256: 'x', toPath: 'catalogue/agents/themis.md' }];
    expect(await recordAgentSpecVersion(db, 'ag1', merged, { ...opts, provenance: prov })).toEqual({ version: 2, changed: ['persona'] });
    expect(rows).toHaveLength(2);
    expect(rows[1].prevHash).toBe(rows[0].entryHash);
    expect((await verifyAgentSpecChain(db, 'ag1')).ok).toBe(true);
  });

  it('an edited version breaks the chain', async () => {
    const { db, rows } = fakeDb();
    await recordAgentSpecVersion(db, 'ag1', base(), opts);
    await recordAgentSpecVersion(db, 'ag1', { ...base(), personaSha256: 'p2' }, opts);
    rows[0].reason = 'rewritten after the fact';
    const res = await verifyAgentSpecChain(db, 'ag1');
    expect(res.ok).toBe(false);
    expect(res.brokenAt?.reason).toBe('bad-hash');
  });

  it('a rewritten provenance entry breaks the chain', async () => {
    const { db, rows } = fakeDb();
    const prov = [{ fromAgent: 'Socrates', fromPath: 'catalogue/agents/socrates.md', fromSha256: 'x', toPath: 'catalogue/agents/themis.md' }];
    await recordAgentSpecVersion(db, 'ag1', base(), { ...opts, provenance: prov });
    rows[0].provenance = [{ ...prov[0], fromAgent: 'Someone Else' }];
    expect((await verifyAgentSpecChain(db, 'ag1')).ok).toBe(false);
  });

  it('a deleted middle version breaks the chain', async () => {
    const { db, rows } = fakeDb();
    await recordAgentSpecVersion(db, 'ag1', base(), opts);
    await recordAgentSpecVersion(db, 'ag1', { ...base(), personaSha256: 'p2' }, opts);
    await recordAgentSpecVersion(db, 'ag1', { ...base(), personaSha256: 'p3' }, opts);
    rows.splice(1, 1);
    const res = await verifyAgentSpecChain(db, 'ag1');
    expect(res.ok).toBe(false);
    expect(res.brokenAt?.reason).toBe('broken-link');
  });

  it('the payload binds the hash to the stored row (sanity: recompute matches)', async () => {
    const { db, rows } = fakeDb();
    await recordAgentSpecVersion(db, 'ag1', base(), opts);
    expect(computeEntryHash(GENESIS, agentSpecPayload(rows[0]))).toBe(rows[0].entryHash);
  });
});

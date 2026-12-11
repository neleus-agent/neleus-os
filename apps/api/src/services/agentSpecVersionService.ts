/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Agent spec versioning.
 *
 * Agent specs are versioned immutably — superseded, never overwritten. The Agent row is
 * the current-state cache; AgentSpecVersion is the history. `recordAgentSpecVersion` appends a new
 * version only when one of the four facts changed (persona bytes, knowledge manifest, registry fields,
 * Lock B grants), so an unchanged re-seed writes nothing and the history stays meaningful.
 *
 * The digest helpers are pure (unit-tested without a database); the writer runs in one transaction under
 * the per-agent chain lock so two seeders cannot fork an agent's chain or claim the same version number.
 */
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { acquireChainLock, linkAgentSpec, stableStringify } from './auditChain';

export interface KnowledgeEntry { path: string; sha256: string }
export interface GrantEntry { domainCode: string; role: string; groupId: string }
export interface ProvenanceEntry { fromAgent: string; fromPath: string; fromSha256: string; toPath: string }

export interface SpecCandidate {
  personaPath: string | null;
  personaSha256: string | null;
  knowledge: KnowledgeEntry[]; // every knowledge file the agent reads, persona excluded
  spec: Record<string, unknown>; // registry fields as seeded
  grants: GrantEntry[];
}

export interface Digests {
  knowledgeSha256: string; knowledgeFiles: number;
  specSha256: string; grantsSha256: string;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** sha256 over the sorted "path<TAB>sha256" lines. Order-independent; any byte or path change moves it. */
export function knowledgeDigest(entries: KnowledgeEntry[]): { sha256: string; files: number } {
  const lines = entries.map((e) => `${e.path}\t${e.sha256}`).sort();
  return { sha256: sha(lines.join('\n')), files: lines.length };
}

/** Grants sorted into one canonical order, so the snapshot and its digest do not depend on row order. */
export function canonicalGrants(grants: GrantEntry[]): GrantEntry[] {
  return [...grants]
    .map((g) => ({ domainCode: g.domainCode, role: g.role, groupId: g.groupId }))
    .sort((a, b) => (a.groupId + a.domainCode + a.role).localeCompare(b.groupId + b.domainCode + b.role));
}

export function digestsOf(c: SpecCandidate): Digests {
  const k = knowledgeDigest(c.knowledge);
  return {
    knowledgeSha256: k.sha256,
    knowledgeFiles: k.files,
    specSha256: sha(stableStringify(c.spec)),
    grantsSha256: sha(stableStringify(canonicalGrants(c.grants))),
  };
}

type Latest = { personaSha256: string | null; personaPath: string | null } & Digests;

/** Which of the four facts differ from the latest version. Empty = nothing to record. */
export function changedFacts(latest: Latest | null, c: SpecCandidate, d: Digests): string[] {
  if (!latest) return ['baseline'];
  const out: string[] = [];
  if (latest.personaSha256 !== c.personaSha256 || latest.personaPath !== c.personaPath) out.push('persona');
  if (latest.knowledgeSha256 !== d.knowledgeSha256) out.push('knowledge');
  if (latest.specSha256 !== d.specSha256) out.push('spec');
  if (latest.grantsSha256 !== d.grantsSha256) out.push('grants');
  return out;
}

export interface RecordOpts { reason: string; actor: string; provenance?: ProvenanceEntry[] | null }

/**
 * Append a version if anything changed. Returns the new version number and what changed, or null when
 * the candidate matches the latest version exactly.
 */
export async function recordAgentSpecVersion(
  prisma: PrismaClient,
  agentId: string,
  c: SpecCandidate,
  opts: RecordOpts,
): Promise<{ version: number; changed: string[] } | null> {
  const d = digestsOf(c);
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await acquireChainLock(tx, 'agentSpec', agentId);
    const latest = await tx.agentSpecVersion.findFirst({
      where: { agentId },
      orderBy: { version: 'desc' },
      select: {
        version: true, personaPath: true, personaSha256: true,
        knowledgeSha256: true, knowledgeFiles: true, specSha256: true, grantsSha256: true,
      },
    });
    const changed = changedFacts(latest, c, d);
    if (!changed.length) return null;

    const row = {
      agentId,
      version: (latest?.version ?? 0) + 1,
      personaPath: c.personaPath,
      personaSha256: c.personaSha256,
      knowledgeSha256: d.knowledgeSha256,
      knowledgeFiles: d.knowledgeFiles,
      specSha256: d.specSha256,
      spec: c.spec,
      grantsSha256: d.grantsSha256,
      grants: canonicalGrants(c.grants),
      reason: opts.reason,
      provenance: opts.provenance?.length ? opts.provenance : null,
      actor: opts.actor,
      createdAt: new Date(),
    };
    const { prevHash, entryHash } = await linkAgentSpec(tx, row);
    await tx.agentSpecVersion.create({
      data: {
        ...row,
        spec: row.spec as Prisma.InputJsonValue,
        grants: row.grants as unknown as Prisma.InputJsonValue,
        provenance: (row.provenance ?? undefined) as Prisma.InputJsonValue | undefined,
        prevHash,
        entryHash,
      },
    });
    return { version: row.version, changed };
  });
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The ONE place a runtime PrismaClient is constructed.
 *
 * WHY A FACTORY. RLS context rides AsyncLocalStorage into the driver adapter (lib/pgAdapter.ts). Prisma
 * 7.8 batches concurrent non-transactional `findUnique`/`findUniqueOrThrow` calls of the same shape —
 * from DIFFERENT requests — into one SQL statement dispatched from one shared `process.nextTick`. That
 * statement runs under the FIRST enqueuer's context, so request B's lookup would be answered under
 * request A's tenant and domains. Measured in the 7.8.0 runtime (`DataLoader.request` → `batchBy` →
 * `yi`): only those two operations, and array-form `$transaction`, take the batched path.
 *
 * THE FIX. On every RLS-protected model (RLS_PROTECTED_TABLES, so the list cannot drift from the
 * policies, including the Node-owned ring), a non-transactional `findUnique[OrThrow]` is rewritten to
 * `findFirst[OrThrow]`, which Prisma never batches, so it runs in its caller's context. Inside an
 * interactive transaction the lookup is left alone: that transaction's connection already carries the
 * context set at BEGIN. Array-form `$transaction` must not be used under this client (it would run
 * outside that connection). The rewrite is semantically identical: same row, same selection,
 * same P2025 from the OrThrow variant.
 *
 * Compound unique keys are flattened, because `findFirst` takes a plain where.
 *
 * The extension reads `__internalParams.transaction`, a runtime parameter outside Prisma's typings.
 * The RLS contract test pins it, so a Prisma upgrade that drops it fails loudly instead of silently.
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { pgAdapter } from './pgAdapter';
import { RLS_PROTECTED_TABLES, rlsMode } from './rlsContext';
import { extensionNodeRingTables } from '../extensions';
import { denialCode, noteRlsDenial } from './rlsDenialMonitor';

const COMPOUND_KEYS: Record<string, string[]> = {
  nodeLink: ['sourceNodeId_targetNodeId_linkType'],
  customFieldNodeValue: ['nodeId_customFieldId'],
  // The compound keys of the tables installed extensions add to the ring (see extensionNodeRingTables).
  ...Object.fromEntries(extensionNodeRingTables().map((t) => [t.name[0].toLowerCase() + t.name.slice(1), t.compoundKeys])),
};

export const RLS_UNBATCHED_MODELS = RLS_PROTECTED_TABLES.map((t) => t[0].toLowerCase() + t.slice(1));

function flattenWhere(model: string, where: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!where) return where;
  const compound = COMPOUND_KEYS[model] ?? [];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(where)) {
    if (compound.includes(k) && v && typeof v === 'object') Object.assign(out, v);
    else out[k] = v;
  }
  return out;
}

type Lookup = (params: { args: any; query: (args: any) => Promise<unknown> }) => Promise<unknown>;

/** `findUnique[OrThrow]` → `findFirst[OrThrow]` on the protected models, outside a transaction. */
export const rlsUnbatchedLookups = Prisma.defineExtension((client) => {
  const handler = (model: string, target: 'findFirst' | 'findFirstOrThrow'): Lookup =>
    (params) => {
      const internal = (params as { __internalParams?: { transaction?: unknown } }).__internalParams;
      if (rlsMode() === 'off' || internal?.transaction) return params.query(params.args);
      const delegate = (client as any)[model];
      return delegate[target]({ ...params.args, where: flattenWhere(model, params.args?.where) });
    };
  const query: Record<string, Record<string, Lookup>> = {};
  for (const model of RLS_UNBATCHED_MODELS) {
    query[model] = {
      findUnique: handler(model, 'findFirst'),
      findUniqueOrThrow: handler(model, 'findFirstOrThrow'),
    };
  }
  return client.$extends({ name: 'rls-unbatched-lookups', query: query as any });
});

/** Counts RLS refusals (42501, P2025) per route for the denial-spike alert; rethrows unchanged. */
export const rlsDenialWatch = Prisma.defineExtension({
  name: 'rls-denial-watch',
  query: {
    async $allOperations({ args, query }) {
      try {
        return await query(args);
      } catch (err) {
        const code = denialCode(err);
        if (code) noteRlsDenial(code);
        throw err;
      }
    },
  },
});

type Extension = Parameters<PrismaClient['$extends']>[0];

/**
 * Build a runtime client on the shared adapter. `extensions` are applied first, in order, and the
 * RLS lookup rewrite last, so its `findFirst` passes through them (e.g. the encryption extension).
 */
export function createPrismaClient(
  options: { log?: Prisma.PrismaClientOptions['log']; extensions?: Extension[] } = {},
): PrismaClient {
  let client: any = new PrismaClient({ adapter: pgAdapter(), ...(options.log ? { log: options.log } : {}) });
  for (const ext of options.extensions ?? []) client = client.$extends(ext);
  return client.$extends(rlsUnbatchedLookups).$extends(rlsDenialWatch) as PrismaClient;
}

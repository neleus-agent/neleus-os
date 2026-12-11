/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Prisma 7 supplies the database connection via a driver adapter instead of a
// `url` in schema.prisma. This module exposes a single shared pg-backed adapter
// (one connection pool) reused by every PrismaClient in the codebase.
//
// Env is loaded here because the adapter reads the connection string at
// construction — which can run during module import, before server.ts calls
// dotenv.config(). Idempotent; a no-op in production (real env vars are set).
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import type {
  IsolationLevel,
  SqlDriverAdapter,
  SqlMigrationAwareDriverAdapterFactory,
  SqlQuery,
  Transaction,
} from '@prisma/driver-adapter-utils';
import { currentRlsContext, namesProtectedTable, noteContextless, reportRlsStatement, rlsMode, rlsSettings } from './rlsContext';
import { scramOnly } from './pgScram';

let adapter: RlsAdapterFactory | undefined;

/**
 * Returns the process-wide pg driver adapter (lazily created, single pool).
 * Every client gets it through `createPrismaClient()` (lib/prismaFactory.ts).
 */
/**
 * Pool size, overridable — and the override exists because of a real failure, not for tidiness.
 *
 * ONE process needs one pool of ten. The TEST RUNNER is the exception: vitest gives each file its own
 * worker, so each gets its own pool, and 16 files × 10 connections runs at the edge of Postgres's
 * `max_connections = 100`. One more DB-backed file pushes it over, and the way that presents
 * is the important part — NOT as "the new suite cannot connect", but as a DIFFERENT, long-standing
 * suite failing with "unable to start a transaction in the given time". A resource limit blamed on
 * whichever test happened to ask last.
 *
 * Capped from
 * src/__tests__/setup.ts rather than by raising `max_connections`, which would move the cliff instead
 * of removing it.
 */
export function pgAdapter(): SqlMigrationAwareDriverAdapterFactory {
  if (!adapter) {
    const max = Number(process.env.PG_POOL_MAX ?? 10);
    adapter = new RlsAdapterFactory(
      new PrismaPg(scramOnly({ connectionString: process.env.DATABASE_URL, max: Number.isFinite(max) && max > 0 ? max : 10 })),
    );
  }
  return adapter;
}

// ── RLS: the context-setting wrapper ───────────────────────────────────────────────────────────────
//
// WHY HERE. Every PrismaClient shares this one adapter, so this is the one seam every statement
// crosses. A client extension would have to be wired into each client and breaks inside
// interactive transactions; a session-level SET leaks across the pool. So the wrapper sets the two RLS
// settings TRANSACTION-LOCALLY:
//
//   startTransaction  → BEGIN (+ isolation, which must stay first) → set_config(..., true) for the
//                       context present at BEGIN. Later statements run on that same connection, and the
//                       transaction NEVER reads the store again (Prisma dispatches
//                       transaction statements from a shared nextTick, under whichever request
//                       enqueued first).
//   queryRaw/executeRaw outside a transaction, context present
//                     → BEGIN → set_config → statement → COMMIT on one pooled connection.
//   no context        → passed through unchanged; observe log, or a throw under RLS_STRICT=1, when the
//                       statement names a protected table.
//
// RLS_CONTEXT=off makes all of it a pass-through. On a database without the policies the settings
// are inert: the wrapper then only measures the cost and inventories the context-less paths.

const SET_CONTEXT_SQL = "SELECT set_config('app.group_id', $1, true), set_config('app.domains', $2, true)";

const plain = (text: string): SqlQuery => ({ sql: text, args: [], argTypes: [] });

type Settings = Awaited<ReturnType<typeof rlsSettings>>;

// The settings are resolved BEFORE a pool connection is taken: a lazy domain list runs its own
// queries, and resolving it while holding a connection can starve a small pool.
async function applyContext(tx: Transaction, { groupId, domains }: Settings): Promise<void> {
  await tx.queryRaw({
    sql: SET_CONTEXT_SQL,
    args: [groupId, domains],
    argTypes: [{ scalarType: 'string', arity: 'scalar' }, { scalarType: 'string', arity: 'scalar' }],
  });
}

async function abort(tx: Transaction): Promise<void> {
  await tx.executeRaw(plain('ROLLBACK')).catch(() => undefined);
  await tx.rollback().catch(() => undefined);
}

/**
 * A transaction's statements carry the settings fixed at its BEGIN — or, with none, are observed. The
 * store is NOT consulted here (Prisma may dispatch them under another request's context).
 */
function trackedTransaction(tx: Transaction, settings: Settings | undefined): Transaction {
  return new Proxy(tx, {
    get(target, prop, receiver) {
      if (prop === 'queryRaw' || prop === 'executeRaw') {
        const run = target[prop].bind(target) as (q: SqlQuery) => Promise<unknown>;
        return (q: SqlQuery) => {
          if (!settings) noteContextless(q.sql);
          reportRlsStatement({ sql: q.sql, args: q.args, ...settings });
          return run(q);
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

function rlsAdapter(inner: SqlDriverAdapter): SqlDriverAdapter {
  async function startTransaction(isolationLevel?: IsolationLevel): Promise<Transaction> {
    const mode = rlsMode();
    const ctx = mode === 'off' ? undefined : currentRlsContext();
    const settings = ctx ? await rlsSettings(ctx) : undefined;
    const tx = await inner.startTransaction(isolationLevel);
    if (mode === 'off') return tx;
    if (settings) {
      try {
        await applyContext(tx, settings);
      } catch (err) {
        await abort(tx);
        throw err;
      }
    }
    return trackedTransaction(tx, settings);
  }

  async function standalone<T>(q: SqlQuery, run: (on: SqlDriverAdapter | Transaction) => Promise<T>): Promise<T> {
    // A statement that names no protected table needs no context: no policy reads it. Skipping the
    // wrap keeps grant and auth lookups (most of a request's statements) at one round trip.
    if (rlsMode() === 'off' || !namesProtectedTable(q.sql)) return run(inner);
    const ctx = currentRlsContext();
    if (!ctx) {
      noteContextless(q.sql);
      reportRlsStatement({ sql: q.sql, args: q.args });
      return run(inner);
    }
    const settings = await rlsSettings(ctx);
    const tx = await inner.startTransaction();
    try {
      await applyContext(tx, settings);
      reportRlsStatement({ sql: q.sql, args: q.args, ...settings });
      const result = await run(tx);
      await tx.executeRaw(plain('COMMIT'));
      await tx.commit();
      return result;
    } catch (err) {
      await abort(tx);
      throw err;
    }
  }

  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'startTransaction') return startTransaction;
      if (prop === 'queryRaw') return (q: SqlQuery) => standalone(q, (on) => on.queryRaw(q));
      if (prop === 'executeRaw') return (q: SqlQuery) => standalone(q, (on) => on.executeRaw(q));
      const v = Reflect.get(target, prop, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

/** The factory every client receives. Shadow-database connections (migrate) are left unwrapped. */
class RlsAdapterFactory implements SqlMigrationAwareDriverAdapterFactory {
  readonly provider: PrismaPg['provider'];
  readonly adapterName: string;

  constructor(private readonly inner: PrismaPg) {
    this.provider = inner.provider;
    this.adapterName = inner.adapterName;
  }

  async connect(): Promise<SqlDriverAdapter> {
    return rlsAdapter(await this.inner.connect());
  }

  connectToShadowDb(): Promise<SqlDriverAdapter> {
    return this.inner.connectToShadowDb();
  }
}

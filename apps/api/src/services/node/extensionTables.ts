/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Extension tables an installed extension brings: which record type keeps its typed data in which table.
 *
 * The core's own tables are named where they are used (helpers, lifecycle, query, the extension route). An
 * extension that adds a record type with a table of its own registers it here; the core then creates, updates,
 * includes and announces deprecations for it exactly as for its own. The core never names those tables, so it
 * reaches their Prisma delegate by name.
 */
import { assertExtensionsLoaded } from '../../extensions';
import { prisma } from './client';

export interface ExtensionTable {
  /** The ExtensionType value the table belongs to. */
  type: string;
  /** The relation field on Node that includes the table's row. */
  relation: string;
  /** The Prisma delegate name of the table (also the model name the deprecation header uses). */
  model: string;
}

/** The two delegate calls the core makes on an extension table. */
export interface ExtensionTableDelegate {
  create(args: { data: Record<string, unknown> }): Promise<unknown>;
  upsert(args: { where: { nodeId: string }; update: Record<string, unknown>; create: Record<string, unknown> }): Promise<unknown>;
}

const tables: ExtensionTable[] = [];

/** Register an extension table. Registration order is the order its relation appears in a node's include. */
export function registerExtensionTable(table: ExtensionTable): void {
  if (tables.some((t) => t.type === table.type)) throw new Error(`extension table for type ${table.type} is already registered`);
  tables.push({ ...table });
}

/** Every registered extension table, in registration order. */
export function extensionTables(): readonly ExtensionTable[] {
  assertExtensionsLoaded('extension tables');
  return tables;
}

/** The registered extension table for a type, if any. */
export function extensionTableFor(type: string): ExtensionTable | undefined {
  return extensionTables().find((t) => t.type === type);
}

/** The Prisma delegate of a registered extension table, reached by name. */
export function extensionTableDelegate(table: ExtensionTable): ExtensionTableDelegate {
  const delegate = (prisma as unknown as Record<string, ExtensionTableDelegate | undefined>)[table.model];
  if (!delegate) throw new Error(`extension table ${table.model} is not in the database client`);
  return delegate;
}

/** Include entries (`{ <relation>: true }`) for every registered extension table, in registration order. */
export function extensionTableIncludes(): Record<string, true> {
  return Object.fromEntries(extensionTables().map((t) => [t.relation, true as const]));
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { readFile } from 'fs/promises';
import path from 'path';

/**
 * SEED_AGENTS_ROSTER (optional): the path of a persona manifest (JSON). Only the personas it
 * lists are seeded, which is what a Client install carries.
 * Unset: every persona in catalogue/agents. A listed persona whose file is absent fails the seed.
 * Split out of seed-agents.ts so it can be unit-tested without a database.
 */
export async function rosterFilter(files: string[], manifest: string | undefined, root: string): Promise<string[]> {
  if (!manifest) return files;
  const parsed = JSON.parse(await readFile(path.resolve(root, manifest), 'utf8')) as { personas?: Record<string, { path: string }> };
  const keep = Object.values(parsed.personas ?? {}).map((p) => path.basename(p.path));
  const missing = keep.filter((f) => !files.includes(f));
  if (!keep.length || missing.length) {
    throw new Error(`SEED_AGENTS_ROSTER ${manifest}: ${keep.length ? `listed but absent: ${missing.join(', ')}` : 'lists no personas'}`);
  }
  console.log(`[seed-agents] roster ${manifest}: ${keep.length} of ${files.length} persona file(s)`);
  return files.filter((f) => keep.includes(f));
}

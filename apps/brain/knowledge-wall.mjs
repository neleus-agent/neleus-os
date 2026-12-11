/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Knowledge wall: every seat reads its OWN knowledge folder and the
// cross-seat packs under knowledge/shared/, never another seat's folder. The load-bearing case is
// two seats with different work and different material: neither may
// read what the other stores. The main agent (Neleus, the hub) is not a subagent and is not walled;
// findings pass between seats only through it.
//
// Pure: the broker calls it from its Read/Grep/Glob lane with the acting subagent's slug and the
// workspace-relative POSIX path, and denies on a non-null answer.

import { KNOWLEDGE_ROOTS } from '../../packages/shared/agent-catalogue.mjs';

// Every installed folder knowledge lives in (found by presence at start-up): the wall holds for each.
const ROOTS = KNOWLEDGE_ROOTS.map((r) => r.toLowerCase());

/**
 * @param {string} relPosix  workspace-relative path, forward slashes, any case
 * @param {string|null} agentSlug  the acting subagent ('' / null = the main agent)
 * @param {string} tool  'Read' | 'Grep' | 'Glob'
 * @returns {string|null} a refusal reason, or null when the read is allowed
 */
export function knowledgeWall(relPosix, agentSlug, tool) {
  const agent = String(agentSlug || '').toLowerCase();
  if (!agent) return null; // the hub is not walled
  const p = String(relPosix || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '').toLowerCase();
  if (!p) return null;

  for (const KB of ROOTS) {
    // A search rooted ABOVE a knowledge tree would sweep every seat's folder.
    if (tool !== 'Read' && (KB === p || KB.startsWith(p + '/'))) {
      return `search scope covers every seat's knowledge; scope it to ${KB}/${agent}/ or ${KB}/shared/`;
    }
    if (!p.startsWith(KB + '/')) continue;
    const seat = p.slice(KB.length + 1).split('/')[0];
    if (seat === agent || seat === 'shared') return null;
    return `knowledge/${seat}/ belongs to another seat; a seat reads only its own knowledge and knowledge/shared/`;
  }
  return null;
}

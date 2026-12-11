/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The search contract.
 *
 * WHY THIS FILE EXISTS. There are four search modes (direct, lineage, cross-domain, semantic).
 * Building any mode before the contract means retrofitting the others
 * later. So this module comes FIRST and holds three things nothing else may duplicate:
 *
 *  1. THE MODE REGISTRY (`MODE_SURFACE`). Each mode declares the ONE route that serves it and whether
 *     it is implemented. The registry is load-bearing, not documentation: the route reads it to refuse.
 *     A mode asked for on the wrong route is a 400 naming the right one; a mode not yet built is a 501.
 *     Neither is a silent fallback to flat search — a caller that asks for `lineage` and quietly gets
 *     flat hits would read them as ancestry results, which is the inert-control failure in its purest
 *     form (the guard reads as enforced and cannot fire). A mode's `implemented` flag is flipped here, in the same
 *     change that lands its surface, and the refusal battery moves with it.
 *
 *  2. THE SEARCHED-FIELD TABLE (`DIRECT_SEARCH_FIELDS`). One declaration generates BOTH the Prisma OR
 *     conditions (`buildDirectSearchOr`, consumed by services/node/where.ts) AND the "which field
 *     matched" explainer (`explainDirectMatch`). Two hand-maintained copies of that list would drift
 *     the first time a field is added — and the drift is invisible, because a wrong explainer still
 *     returns plausible hits. One table, two readers, no drift surface.
 *
 *  3. THE RESULT ENVELOPE. Every mode returns the same hit shape plus a `match` explainer. This is not
 *     a UX nicety: "why did this match?" is a compliance question in this product, and for the graph
 *     modes the answer IS the audit justification.
 *
 * BACKWARDS COMPATIBILITY IS THE CONTRACT. `mode` absent ⇒ today's exact behaviour, byte-identical;
 * `match` is only ever computed when the caller opts in with `includeMatch=true`. Guarded by
 * __tests__/unit/searchContract.test.ts, which compares the generated where-clause against the literal
 * it replaced.
 */
import type { Prisma } from '@prisma/client';
import { semanticSearchProvider } from './semanticProvider';

// ─────────────────────────────────────────────────────────────────────────────
// 1. MODES
// ─────────────────────────────────────────────────────────────────────────────

export const SEARCH_MODES = ['direct', 'lineage', 'cross-domain', 'semantic'] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

export const DEFAULT_SEARCH_MODE: SearchMode = 'direct';

/** The route that serves a mode, and whether that surface exists yet. */
export interface ModeSurface {
  /** Canonical route for this mode. Asking for it anywhere else is a refusal, not a fallback. */
  route: string;
  /** Anchored modes resolve a starting node first; anchorless modes search the whole authorised set. */
  anchored: boolean;
  /** True only while a surface serves the mode — never ahead of it. */
  implemented: boolean;
  /** Why the mode is not served here: the 501 says it while `implemented` is false. */
  unavailable: string;
}

export const MODE_SURFACE: Record<SearchMode, ModeSurface> = {
  direct: {
    route: 'GET /api/nodes',
    anchored: false,
    implemented: true,
    unavailable: 'served by the core',
  },
  lineage: {
    route: 'GET /api/nodes/:id/lineage-search',
    anchored: true,
    // The surface is routes/nodes/lineageSearch.ts. `mode=lineage` on the FLAT route is still
    // a 400 MODE_WRONG_SURFACE — it is served here, not there.
    implemented: true,
    unavailable: 'served by the core',
  },
  'cross-domain': {
    route: 'GET /api/nodes/:id/link-search',
    anchored: true,
    // The surface is routes/nodes/linkSearch.ts. Its refusal row
    // on the FLAT route stays: `mode=cross-domain` on GET /api/nodes is still a 400 naming this one.
    implemented: true,
    unavailable: 'served by the core',
  },
  semantic: {
    route: 'GET /api/nodes',
    anchored: false,
    // Built by an extension, not by the core: implemented exactly while an installed extension has
    // registered a provider (services/search/semanticProvider.ts). Without one it refuses with a 501.
    get implemented() { return semanticSearchProvider() !== null; },
    unavailable: 'it is an add-on that is not installed here',
  },
};

export type SearchModeRefusalCode =
  | 'UNKNOWN_SEARCH_MODE'
  | 'MODE_WRONG_SURFACE'
  | 'MODE_NOT_IMPLEMENTED'
  /**
   * Semantic mode is provided but its index cannot answer right now on this install.
   *
   * A SEPARATE code from MODE_NOT_IMPLEMENTED, deliberately: "no provider is installed" and "the
   * installed provider cannot answer" send an operator to completely different places, and collapsing
   * them would have the second read as the first forever. And a refusal rather than a fallback to keyword
   * search, for the reason the whole contract exists — flat hits returned to someone who asked for
   * semantic are read as semantic hits.
   */
  | 'SEMANTIC_INDEX_UNAVAILABLE';

export interface SearchModeRefusal {
  status: 400 | 501 | 503;
  code: SearchModeRefusalCode;
  error: string;
  message: string;
  /** Present on MODE_WRONG_SURFACE / MODE_NOT_IMPLEMENTED so the caller is told where to go. */
  route?: string;
  /** Present on SEMANTIC_INDEX_UNAVAILABLE: the measured reason, so it is actionable rather than a mood. */
  detail?: string;
}

export type SearchModeResolution =
  | { ok: true; mode: SearchMode }
  | { ok: false; refusal: SearchModeRefusal };

/**
 * Resolve the `mode` query param for a given route.
 *
 * Absent/empty ⇒ `direct` (the compatibility guarantee). Everything else is checked against the
 * registry and REFUSED rather than coerced: an unknown mode is a typo the caller must see, and a
 * known mode on the wrong surface must name the right surface instead of quietly answering with
 * flat hits.
 */
export function resolveSearchMode(raw: unknown, route: string): SearchModeResolution {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, mode: DEFAULT_SEARCH_MODE };
  }

  const candidate = String(raw).trim().toLowerCase();
  if (!(SEARCH_MODES as readonly string[]).includes(candidate)) {
    return {
      ok: false,
      refusal: {
        status: 400,
        code: 'UNKNOWN_SEARCH_MODE',
        error: 'Invalid search mode',
        message: `Unknown search mode "${String(raw)}". Valid modes: ${SEARCH_MODES.join(', ')}.`,
      },
    };
  }

  const mode = candidate as SearchMode;
  const surface = MODE_SURFACE[mode];

  if (surface.route !== route) {
    return {
      ok: false,
      refusal: {
        status: 400,
        code: 'MODE_WRONG_SURFACE',
        error: 'Search mode not served by this route',
        message: `Mode "${mode}" is served by ${surface.route}, not ${route}.`,
        route: surface.route,
      },
    };
  }

  if (!surface.implemented) {
    return {
      ok: false,
      refusal: {
        status: 501,
        code: 'MODE_NOT_IMPLEMENTED',
        error: 'Search mode not implemented',
        message: `Mode "${mode}" is not available — ${surface.unavailable}. It refuses rather than falling back to flat search, because flat hits read as ${mode} hits.`,
        route: surface.route,
      },
    };
  }

  return { ok: true, mode };
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. THE SEARCHED-FIELD TABLE
// ─────────────────────────────────────────────────────────────────────────────

export type DirectSearchField =
  | 'name'
  | 'description'
  | 'omnitrexId'
  | 'sourceId'
  | 'head'
  | 'assignee'
  | 'delegate'
  | 'orgUnit';

type DirectSearchFieldKind =
  /** A string column on Node. */
  | 'scalar'
  /** A User relation matched on firstName OR lastName. */
  | 'personName'
  /** A Node relation matched on its name. */
  | 'relationName';

export interface DirectSearchFieldSpec {
  field: DirectSearchField;
  kind: DirectSearchFieldKind;
  /** Also searched by the narrower `nameSearch` param (name + description only). */
  inNameSearch: boolean;
}

/**
 * ORDER IS PART OF THE CONTRACT. The generated OR array must match the literal it replaced element
 * for element, or the unchanged-behaviour test fails — which is exactly what it is there to catch.
 */
export const DIRECT_SEARCH_FIELDS: readonly DirectSearchFieldSpec[] = [
  { field: 'name', kind: 'scalar', inNameSearch: true },
  { field: 'description', kind: 'scalar', inNameSearch: true },
  { field: 'omnitrexId', kind: 'scalar', inNameSearch: false },
  { field: 'sourceId', kind: 'scalar', inNameSearch: false },
  { field: 'head', kind: 'personName', inNameSearch: false },
  { field: 'assignee', kind: 'personName', inNameSearch: false },
  { field: 'delegate', kind: 'personName', inNameSearch: false },
  { field: 'orgUnit', kind: 'relationName', inNameSearch: false },
];

/**
 * Build the OR conditions for a free-text search over the declared fields.
 *
 * `only` narrows to a subset (the `nameSearch` param passes `inNameSearch`). The returned array is
 * consumed by services/node/where.ts — this module never touches org-scope, tenant or private-floor
 * conditions, which stay where they are and can only narrow the result.
 */
export function buildDirectSearchOr(
  term: string,
  only?: (spec: DirectSearchFieldSpec) => boolean
): Prisma.NodeWhereInput[] {
  const textFilter = { contains: term, mode: 'insensitive' as const };
  const specs = only ? DIRECT_SEARCH_FIELDS.filter(only) : DIRECT_SEARCH_FIELDS;

  return specs.map((spec): Prisma.NodeWhereInput => {
    switch (spec.kind) {
      case 'scalar':
        return { [spec.field]: textFilter } as Prisma.NodeWhereInput;
      case 'personName':
        return {
          [spec.field]: { OR: [{ firstName: textFilter }, { lastName: textFilter }] },
        } as Prisma.NodeWhereInput;
      case 'relationName':
        return { [spec.field]: { name: textFilter } } as Prisma.NodeWhereInput;
    }
  });
}

/** The `nameSearch` subset — name + description only, no IDs, no people, no org unit. */
export const NAME_SEARCH_ONLY = (spec: DirectSearchFieldSpec) => spec.inNameSearch;

// ─────────────────────────────────────────────────────────────────────────────
// 3. THE RESULT ENVELOPE
// ─────────────────────────────────────────────────────────────────────────────

/** direct — which field matched, and the value that matched it. */
export interface DirectMatch {
  mode: 'direct';
  field: DirectSearchField;
  /** The matched text, for highlighting. Person/org matches carry the related record's name. */
  value: string;
}

/** lineage — where the hit sits relative to the anchor. */
export interface LineageMatch {
  mode: 'lineage';
  direction: 'up' | 'down';
  depth: number;
}

/** One traversed edge. Only ever populated for edges BETWEEN nodes the caller may already see. */
export interface SearchPathEdge {
  linkId: string;
  linkType: string;
  sourceNodeId: string;
  targetNodeId: string;
}

/**
 * cross-domain — how many hops from the anchor, and the edges walked to get there.
 *
 * ⚠ `path` is a SECOND output channel and carries its own authorisation obligation. Resolving edges
 * after the fact would return sourceNodeId/targetNodeId for nodes outside the caller's scope, leaking
 * their existence, identity and relationship while the node list stays clean. The traversal itself
 * must be constrained to the authorised set — a path you cannot see is not a
 * justification you could show an auditor.
 */
export interface CrossDomainMatch {
  mode: 'cross-domain';
  hops: number;
  path: SearchPathEdge[];
}

/**
 * semantic — similarity, never certainty. Proposal-only by construction.
 *
 * `proposedOnly` is a literal `true` rather than a boolean, and is UNCONDITIONAL on the score: no
 * threshold may ever promote a hit into looking like evidence. Under the cite-or-flag doctrine an
 * unsourced answer must refuse rather than approximate, and a cosine distance is not a citation.
 *
 * `score` is included for COMPARISON BETWEEN HITS and nothing else. These weights compress similarity
 * into roughly 0.70–0.90 for everything, so the number is meaningless in isolation — reading 0.81 as
 * "81% confident" would be inventing a statistic. The window fields are the honest part: they say
 * which passage matched, which is what an auditor can actually check.
 */
export interface SemanticMatch {
  mode: 'semantic';
  score: number;
  model: string;
  proposedOnly: true;
  /** Where the matching window sat in the node's composed source. */
  chunkIndex: number;
  chunkStart: number;
  chunkChars: number;
  /** The node's text changed after this vector was written — the hit rests on an outdated reading. */
  stale: boolean;
}

export type SearchMatch = DirectMatch | LineageMatch | CrossDomainMatch | SemanticMatch;

/** A hit is whatever the list surface already returns, plus the explainer. */
export type SearchHit<TNode = unknown> = TNode & { match: SearchMatch };

/** The anchor an anchored mode resolved to. The operator picks it — never chosen silently. */
export interface SearchAnchor {
  id: string;
  name: string;
  omnitrexId: string;
  domainCode: string;
}

export interface SearchEnvelope<TNode = unknown> {
  mode: SearchMode;
  query: string;
  anchor?: SearchAnchor;
  hits: SearchHit<TNode>[];
  /** True when a depth/breadth ceiling stopped the walk — a silent cap reads as "that's everything". */
  truncated: boolean;
}

/**
 * Which declared field matched, for a node the search already returned.
 *
 * Walks DIRECT_SEARCH_FIELDS in declaration order and reports the first hit — the same order the SQL
 * OR is built in, so the explanation matches the reason the row came back. Returns null when nothing
 * matches, which happens legitimately: a node can be in the result set because of a column filter
 * rather than the text term. Null is honest; a guessed field would not be.
 */
export function explainDirectMatch(node: Record<string, any>, term: string): DirectMatch | null {
  if (!term) return null;
  const needle = term.toLowerCase();
  const hit = (v: unknown) => typeof v === 'string' && v.toLowerCase().includes(needle);

  for (const spec of DIRECT_SEARCH_FIELDS) {
    if (spec.kind === 'scalar') {
      const value = node[spec.field];
      if (hit(value)) return { mode: 'direct', field: spec.field, value: value as string };
      continue;
    }

    const related = node[spec.field];
    if (!related || typeof related !== 'object') continue;

    if (spec.kind === 'personName') {
      if (hit(related.firstName) || hit(related.lastName)) {
        const full = [related.firstName, related.lastName].filter(Boolean).join(' ');
        return { mode: 'direct', field: spec.field, value: full };
      }
      continue;
    }

    if (hit(related.name)) {
      return { mode: 'direct', field: spec.field, value: related.name as string };
    }
  }

  return null;
}

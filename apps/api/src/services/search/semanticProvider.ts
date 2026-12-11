/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The seam for the `semantic` search mode. The core declares the mode (services/search/contract.ts) and the
 * shape of its result; an installed extension supplies the search itself by registering a provider from its
 * register() (see src/extensions/index.ts). With no provider registered the mode is
 * not implemented on this installation and refuses with a 501, never a quiet fall back to keyword search.
 */

export interface SemanticCoverage {
  /** Nodes in the tenant that are eligible to be indexed (not soft-deleted). */
  eligible: number;
  /** Nodes the provider's index currently holds. */
  embedded: number;
  /** Of those, how many the provider reports as out of date. */
  stale: number;
  /** eligible - embedded. The nodes semantic search CANNOT reach at all. */
  missing: number;
  modelId: string;
}

export interface SemanticHit {
  nodeId: string;
  score: number;
  /** Where in the node's text the best match sat, as the provider reports it: the explanation, not decoration. */
  chunkIndex: number;
  chunkStart: number;
  chunkChars: number;
  /** True when the provider's index entry for this match no longer matches the node's current text. */
  stale: boolean;
}

export interface SemanticResult {
  hits: SemanticHit[];
  /** Node ids, MOST SIMILAR FIRST. Consumed exactly like the free-text candidate ids. */
  ids: string[];
  scores: Map<string, SemanticHit>;
  /** The same field the free-text candidate result uses, so relevance ordering consumes it unchanged. */
  ranks: Map<string, number>;
  /** Present for structural parity with the free-text producer. Semantic search never falls back — it refuses. */
  fallback: false;
  truncated: boolean;
  coverage: SemanticCoverage;
}

export interface SemanticSearchProvider {
  candidateIds(groupId: string, term: string): Promise<SemanticResult>;
}

/**
 * Thrown by a provider when its index cannot answer on this install. The list
 * route turns it into a 503 SEMANTIC_INDEX_UNAVAILABLE naming the reason.
 */
export class SemanticIndexUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SemanticIndexUnavailable';
  }
}

let provider: SemanticSearchProvider | null = null;

/** Called once by the extension that brings semantic search. A second registration is a wiring error. */
export function registerSemanticSearch(p: SemanticSearchProvider): void {
  if (provider && provider !== p) throw new Error('a semantic search provider is already registered');
  provider = p;
}

/** The registered provider, or null when no installed extension brings semantic search. */
export function semanticSearchProvider(): SemanticSearchProvider | null {
  return provider;
}

/** Test seam: forget the registration. */
export function resetSemanticSearchForTests(): void {
  provider = null;
}

/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The free-text candidate-id producer.
 *
 * WHY RAW SQL, WHEN THE ORM ALREADY DID THIS. Because the ORM's shape cannot be indexed, and that was
 * measured rather than assumed. Prisma renders the person/org branches of the search as LEFT JOINs,
 * so the whole `OR` spans four tables and Postgres can only evaluate it as a post-join filter over a
 * sequential scan — *Rows Removed by Filter: 16,666 per worker* at 50k nodes. An OR whose branches
 * live in different tables is unindexable by construction: the rows the branches test do not exist
 * until the join has been materialised. Adding trigram indexes to that query changed nothing at all
 * (69.2ms → 0.21ms at the predicate, and zero movement end-to-end).
 *
 * THE SHAPE THAT WORKS. One UNION arm per branch, each independently indexable, each hitting its own
 * GIN trigram index. Measured on the same 50k fixture: **1.06 ms**, against 69–133 ms for every other
 * shape tried (including the obvious `headId IN (SELECT ...)` rewrite, which keeps the subplans inside
 * the same OR and still walks 51,574 rows).
 *
 * THIS FUNCTION IS NOT A SECURITY BOUNDARY, AND MUST NEVER BECOME ONE. It returns candidate ids and
 * nothing else. Every one of them is then intersected with the authorised where clause built by
 * services/node/where.ts — tenant, org-unit scope, the private-floor exclusion — and an
 * AND-appended `id IN (...)` can only ever narrow a result set, never widen it. The `groupId` filter
 * below is a performance narrowing and defence in depth; it is deliberately NOT the tenant gate,
 * because a second authorisation implementation is one that will drift out of step with the first.
 * That is the same rule the graph modes follow: a query returns ids, authorisation
 * stays in one place.
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../node/client';

/**
 * Where the candidate path stops being worth it.
 *
 * ⚠ THE FALLBACK IS NOT FREE. Exceeding the ceiling does not *avoid* the candidate query: the query
 * has already run by the time its row count is known. Falling back therefore means paying for the
 * candidate query AND the unindexed predicate, one after the other. A low ceiling (5,000 was measured)
 * sends every low-selectivity search down that path, and the full-text arm (a GIN scan over 132MB of
 * working-doc bodies in the fixture) makes the discarded half expensive: a common term measured 2.77x
 * the no-search control instead of 2.01x, and a domain-scoped one 3.3x.
 *
 * So it sits high enough that real terms land under it and the work already done gets used. Above it
 * a request genuinely pays twice; avoiding that needs a cheap selectivity estimate before the query,
 * which does not exist here. Stated rather than hidden.
 *
 * ⚠ THE EXACT CROSSOVER IS NOT MEASURED. 25,000 is chosen on the argument above (using work already
 * paid for beats discarding it), not on a clean measurement. It only matters once a single term can
 * match tens of thousands of nodes. Measure it against the 50k-node fixture before treating the number
 * as tuned.
 *
 * The measured win is unchanged and is the point: a selective term goes ~142ms → ~10ms at 50k nodes,
 * and a term appearing in ONE working-doc body and nowhere else resolves in ~8ms. (Absolute
 * milliseconds are not comparable across runs; ratios to a no-search control are the honest unit.)
 *
 * NOT a silent cap. `fallback` is returned, the caller re-runs the unindexed predicate, and that
 * predicate returns the SAME rows — nothing is dropped from the user's result set, and the totals
 * still agree with the page. A silent truncation would read as "that's everything".
 */
export const CANDIDATE_CEILING = 25_000;

/**
 * Trigram indexes cannot serve a term shorter than three characters — there is no whole trigram to
 * look up — so for 1- and 2-character terms this path would scan AND pay for the id round trip.
 * Those go straight back to the ORM predicate.
 */
export const MIN_TRIGRAM_TERM = 3;

export interface CandidateResult {
  /**
   * Node ids matching the term across every searched field, ORDERED BY RELEVANCE (descending).
   * Empty array = a real, exact zero. The order is only meaningful when the caller asks for it —
   * `sortBy: 'relevance'` — but it is always computed, because computing it costs one ts_rank_cd
   * over an already-fetched row set.
   */
  ids: string[];
  /** Full-text rank per node id. Absent for ids that matched only by substring (rank 0). */
  ranks: Map<string, number>;
  /** True when the ceiling was hit, or the term is too short — the caller must NOT use `ids`. */
  fallback: boolean;
  /** Why, for logging and for the mode explainer. */
  reason?: 'term-too-short' | 'ceiling-exceeded';
}

/**
 * Resolve the node ids matching `term` across every field the search contract declares.
 *
 * The pattern is built as `'%' || $term || '%'` — exactly as the ORM builds it — so LIKE
 * metacharacters in the term keep their existing meaning. A user searching for `%` matches
 * everything today, and must keep matching everything, because this producer's binding constraint is *same
 * results, less time*. Changing that here would be a semantics change smuggled in as an optimisation.
 */
export async function searchCandidateIds(groupId: string, term: string): Promise<CandidateResult> {
  if (term.length < MIN_TRIGRAM_TERM) {
    return { ids: [], ranks: new Map(), fallback: true, reason: 'term-too-short' };
  }

  // One arm per branch, each independently indexable — that is the entire point, and why they are
  // not folded back into a single WHERE with an OR.
  //
  // The LAST arm is relevance ranking: full-text over the composed document (name + description + notes +
  // working-doc body). It is a DIFFERENT search from the trigram arms above it, not a faster one —
  // trigram finds a literal substring, full-text finds a record that *talks about* a word, with
  // stemming and word boundaries. Both are wanted, so both are unioned and `rank` distinguishes them:
  // a substring-only hit ranks 0, a full-text hit carries its ts_rank_cd.
  const rows = await prisma.$queryRaw<{ id: string; rank: number }[]>(Prisma.sql`
    WITH q AS (SELECT websearch_to_tsquery(neleus_search_config(), ${term}) AS tsq),
    hits AS (
      SELECT id, 0::float4 AS rank FROM "Node" WHERE "groupId" = ${groupId} AND "name" ILIKE ('%' || ${term} || '%')
      UNION ALL
      SELECT id, 0::float4 FROM "Node" WHERE "groupId" = ${groupId} AND "description" ILIKE ('%' || ${term} || '%')
      UNION ALL
      SELECT id, 0::float4 FROM "Node" WHERE "groupId" = ${groupId} AND "omnitrexId" ILIKE ('%' || ${term} || '%')
      UNION ALL
      SELECT id, 0::float4 FROM "Node" WHERE "groupId" = ${groupId} AND "sourceId" ILIKE ('%' || ${term} || '%')
      UNION ALL
      SELECT n.id, 0::float4 FROM "Node" n JOIN "User" u ON u.id = n."headId"
        WHERE n."groupId" = ${groupId}
          AND (u."firstName" ILIKE ('%' || ${term} || '%') OR u."lastName" ILIKE ('%' || ${term} || '%'))
      UNION ALL
      SELECT n.id, 0::float4 FROM "Node" n JOIN "User" u ON u.id = n."assigneeId"
        WHERE n."groupId" = ${groupId}
          AND (u."firstName" ILIKE ('%' || ${term} || '%') OR u."lastName" ILIKE ('%' || ${term} || '%'))
      UNION ALL
      SELECT n.id, 0::float4 FROM "Node" n JOIN "User" u ON u.id = n."delegateId"
        WHERE n."groupId" = ${groupId}
          AND (u."firstName" ILIKE ('%' || ${term} || '%') OR u."lastName" ILIKE ('%' || ${term} || '%'))
      UNION ALL
      SELECT n.id, 0::float4 FROM "Node" n JOIN "Node" o ON o.id = n."orgUnitNodeId"
        WHERE n."groupId" = ${groupId} AND o."name" ILIKE ('%' || ${term} || '%')
      UNION ALL
      SELECT d."nodeId", ts_rank_cd(d."document", q.tsq)
        FROM "NodeSearchDocument" d JOIN "Node" n ON n."id" = d."nodeId", q
        WHERE n."groupId" = ${groupId} AND d."document" @@ q.tsq
    )
    SELECT id, MAX(rank)::float4 AS rank FROM hits
    GROUP BY id
    ORDER BY MAX(rank) DESC, id ASC
    LIMIT ${CANDIDATE_CEILING + 1}
  `);

  if (rows.length > CANDIDATE_CEILING) {
    return { ids: [], ranks: new Map(), fallback: true, reason: 'ceiling-exceeded' };
  }

  return {
    ids: rows.map((r) => r.id),
    ranks: new Map(rows.filter((r) => r.rank > 0).map((r) => [r.id, r.rank])),
    fallback: false,
  };
}

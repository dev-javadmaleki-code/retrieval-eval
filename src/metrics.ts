/**
 * Deterministic retrieval effectiveness metrics.
 *
 * Every function here is pure: same inputs, same outputs, no I/O, no clock,
 * no randomness. All ranks are 1-based (index 0 in `ranked` is rank 1).
 *
 * Relevance is passed as the graded judgment list from the dataset. Entries
 * with `grade > 0` count as relevant for the *binary* metrics (recall,
 * precision, hit rate, MRR, average precision); `grade 0` entries are
 * irrelevant exclusions that can never produce a hit but may still appear in
 * the ideal-ordering computations where they contribute zero gain.
 *
 * Degenerate conventions (documented, consistent everywhere):
 * - `k < 1` yields 0 — there are no positions to score.
 * - A query with no relevant documents (`grade > 0`) scores 0 for recall,
 *   MRR, average precision and NDCG — an empty denominator is a missing
 *   judgment, not a perfect score.
 * - A docId that appears more than once in a ranking counts once, at its
 *   first occurrence — a duplicated run entry can never inflate recall,
 *   precision, average precision or NDCG (MRR and hit rate are insensitive
 *   to repeats by construction).
 *
 * @module metrics
 */

import type { RelevantDoc } from './dataset.js'

/** Minimum rank cutoff; smaller cutoffs score 0 by convention. */
function checkK(k: number): number {
  return k < 1 ? 0 : Math.floor(k)
}

/** Set of docIds with positive grade, i.e. the binary-relevant set. */
function relevantDocIds(relevant: RelevantDoc[]): Set<string> {
  const ids = new Set<string>()
  for (const doc of relevant) {
    if (doc.grade > 0) ids.add(doc.docId)
  }
  return ids
}

/**
 * Recall@K: the fraction of relevant documents (grade > 0) retrieved in the
 * top `k` positions.
 *
 * `recall = |relevant ∩ top-k| / |relevant|`; 0 when the query has no
 * relevant documents. Repeated docIds count once, at their first rank.
 *
 * @example
 * ```ts
 * recallAtK(['d1', 'x', 'd2'], [{ docId: 'd1', grade: 1 }, { docId: 'd2', grade: 1 }], 2)
 * // 0.5 — one of two relevant docs in the first 2 positions
 * ```
 */
export function recallAtK(ranked: string[], relevant: RelevantDoc[], k: number): number {
  const cutoff = checkK(k)
  if (cutoff === 0) return 0
  const rel = relevantDocIds(relevant)
  if (rel.size === 0) return 0
  let hits = 0
  const counted = new Set<string>()
  for (let i = 0; i < Math.min(cutoff, ranked.length); i++) {
    const docId = ranked[i] ?? ''
    if (counted.has(docId)) continue // repeats count once, at first occurrence
    counted.add(docId)
    if (rel.has(docId)) hits++
  }
  return hits / rel.size
}

/**
 * Precision@K: the fraction of the top `k` positions that retrieved a
 * relevant document (grade > 0).
 *
 * `precision = |relevant ∩ top-k| / k`. The denominator is the requested
 * cutoff: a ranking shorter than `k` pads with non-retrieved (non-hit)
 * positions, so returning fewer documents cannot inflate precision.
 *
 * @example
 * ```ts
 * precisionAtK(['d1', 'x'], [{ docId: 'd1', grade: 1 }], 2) // 0.5
 * ```
 */
export function precisionAtK(ranked: string[], relevant: RelevantDoc[], k: number): number {
  const cutoff = checkK(k)
  if (cutoff === 0) return 0
  const rel = relevantDocIds(relevant)
  let hits = 0
  const counted = new Set<string>()
  for (let i = 0; i < Math.min(cutoff, ranked.length); i++) {
    const docId = ranked[i] ?? ''
    if (counted.has(docId)) continue // repeats count once, at first occurrence
    counted.add(docId)
    if (rel.has(docId)) hits++
  }
  return hits / cutoff
}

/**
 * HitRate@K: 1 if any relevant document (grade > 0) appears in the top `k`
 * positions, else 0. Also known as recall@K with denominator "at least one".
 * Useful as a coarse "did we surface anything useful" signal.
 */
export function hitRateAtK(ranked: string[], relevant: RelevantDoc[], k: number): number {
  const cutoff = checkK(k)
  if (cutoff === 0) return 0
  const rel = relevantDocIds(relevant)
  for (let i = 0; i < Math.min(cutoff, ranked.length); i++) {
    if (rel.has(ranked[i] ?? '')) return 1
  }
  return 0
}

/**
 * Mean reciprocal rank: `1 / rank` of the first relevant document
 * (grade > 0) in the ranking, 0 if there is none.
 *
 * @example
 * ```ts
 * mrr(['x', 'y', 'd1'], [{ docId: 'd1', grade: 1 }]) // 1/3 ≈ 0.3333
 * ```
 */
export function mrr(ranked: string[], relevant: RelevantDoc[]): number {
  const rel = relevantDocIds(relevant)
  for (let i = 0; i < ranked.length; i++) {
    if (rel.has(ranked[i] ?? '')) return 1 / (i + 1)
  }
  return 0
}

/**
 * Average precision for a single query: precision at every relevant hit,
 * averaged over the number of relevant documents.
 *
 * `AP = (1/R) · Σ_{i: rank i is relevant} precision@i` where `R` is the
 * number of relevant documents (grade > 0). 0 when `R` is 0. MAP is the mean
 * of AP over queries — see {@link mapScore}.
 *
 * @example
 * ```ts
 * averagePrecision(['d1', 'x', 'd2'], [
 *   { docId: 'd1', grade: 1 },
 *   { docId: 'd2', grade: 1 },
 * ])
 * // (1/1 + 2/3) / 2 = 0.8333
 * ```
 */
export function averagePrecision(ranked: string[], relevant: RelevantDoc[]): number {
  const rel = relevantDocIds(relevant)
  const total = rel.size
  if (total === 0) return 0
  let hits = 0
  let sum = 0
  const counted = new Set<string>()
  for (let i = 0; i < ranked.length; i++) {
    const docId = ranked[i] ?? ''
    if (counted.has(docId)) continue // repeats count once, at first occurrence
    counted.add(docId)
    if (rel.has(docId)) {
      hits++
      sum += hits / (i + 1)
    }
  }
  return sum / total
}

/**
 * Mean average precision over a set of `{ ranked, relevant }` cases: the mean
 * of {@link averagePrecision}. 0 for an empty case list.
 */
export function mapScore(cases: { ranked: string[]; relevant: RelevantDoc[] }[]): number {
  if (cases.length === 0) return 0
  let sum = 0
  for (const c of cases) sum += averagePrecision(c.ranked, c.relevant)
  return sum / cases.length
}

/**
 * Normalized discounted cumulative gain at K, using graded relevance.
 *
 * `DCG@k  = Σ_{i ≤ k, rank i retrieved a judged doc} grade_i / log2(i + 1)`
 *
 * `IDCG@k = Σ_{i ≤ k} g*_i / log2(i + 1)` where `g*` is the full grade list
 * (all judged documents, grade 0 included) sorted descending — the ideal
 * ordering, truncated at `k`.
 *
 * `NDCG@k = DCG@k / IDCG@k`; when there are no judged documents with gain
 * (`IDCG = 0`) the score is 0.
 *
 * @example
 * ```ts
 * ndcgAtK(['d2', 'x', 'd1', 'y', 'd3'], [
 *   { docId: 'd1', grade: 3 },
 *   { docId: 'd2', grade: 2 },
 *   { docId: 'd3', grade: 1 },
 * ], 5)
 * // DCG  = 2/1 + 3/2 + 1/log2(6) = 3.8869
 * // IDCG = 3/1 + 2/log2(3) + 1/2 = 4.7619
 * // NDCG ≈ 0.8162
 * ```
 */
export function ndcgAtK(ranked: string[], relevant: RelevantDoc[], k: number): number {
  const cutoff = checkK(k)
  if (cutoff === 0) return 0
  if (relevant.length === 0) return 0

  const grades = new Map<string, number>()
  for (const doc of relevant) grades.set(doc.docId, doc.grade)

  let dcg = 0
  const counted = new Set<string>()
  for (let i = 0; i < Math.min(cutoff, ranked.length); i++) {
    const docId = ranked[i] ?? ''
    if (counted.has(docId)) continue // repeats count once, at first rank
    counted.add(docId)
    const grade = grades.get(docId)
    if (grade !== undefined) dcg += grade / Math.log2(i + 2)
  }

  const ideal = relevant.map((doc) => doc.grade).sort((a, b) => b - a)
  let idcg = 0
  for (let i = 0; i < Math.min(cutoff, ideal.length); i++) {
    idcg += (ideal[i] ?? 0) / Math.log2(i + 2)
  }

  if (idcg === 0) return 0
  return dcg / idcg
}

/**
 * All metrics for one query, keyed by report name.
 *
 * Keys: `recall@k`, `precision@k`, `hitRate@k`, `ndcg@k` for every `k` in
 * `kValues` (defaults to `[1, 3, 5, 10]`), plus uncut `mrr` and `ap`
 * (average precision). The per-query `ap` aggregates to the system-level
 * `map` in the runner.
 */
export function metricsForCase(
  ranked: string[],
  relevant: RelevantDoc[],
  kValues: number[] = [1, 3, 5, 10]
): Record<string, number> {
  const metrics: Record<string, number> = {}
  for (const k of kValues) metrics[`recall@${k}`] = recallAtK(ranked, relevant, k)
  for (const k of kValues) metrics[`precision@${k}`] = precisionAtK(ranked, relevant, k)
  for (const k of kValues) metrics[`hitRate@${k}`] = hitRateAtK(ranked, relevant, k)
  for (const k of kValues) metrics[`ndcg@${k}`] = ndcgAtK(ranked, relevant, k)
  metrics['mrr'] = mrr(ranked, relevant)
  metrics['ap'] = averagePrecision(ranked, relevant)
  return metrics
}

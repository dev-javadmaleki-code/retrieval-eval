/**
 * Metric engine (specs C and D).
 *
 * All metrics are pure functions of (relevance judgments, ranked IDs) and are
 * ID-based: they measure retrieval correctness against golden relevance
 * judgments — *not* semantic similarity and *not* LLM-as-a-judge quality (see
 * README § "ID-based vs semantic vs LLM-judged" for the distinction).
 *
 * Exact formulas (also rendered into every report):
 *
 * - Recall@K          = |retrieved[:K] ∩ relevant| / |relevant|
 * - Precision@K       = |retrieved[:K] ∩ relevant| / K
 *                       (the denominator is the cutoff K, not min(K, |retrieved|):
 *                       unretrieved slots count as misses, matching trec_eval)
 * - MRR[@K]           = 1 / rank of the first relevant result within the cutoff
 *                       (0 when none is retrieved within the cutoff)
 * - NDCG@K            = DCG@K / IDCG@K with the exponential gain
 *                       DCG@K  = Σ_{i=1..K} (2^rel_i − 1) / log₂(i + 1)
 *                       IDCG@K = DCG@K of the relevance grades sorted in
 *                       descending order (the ideal ranking of the golden set)
 * - MAP[@K]           = mean over queries of
 *                       AP@K = (Σ_{i=1..K} P@i · rel(i)) / |relevant|
 *                       where rel(i) is 1 iff the i-th retrieved document is
 *                       relevant, and P@i = hits(i) / i
 * - context-precision@K (ID-based, RAGAS-inspired)
 *                     = (Σ_{i≤K, rel(i)} P@i) / |{i ≤ K : rel(i)}|
 *                       (0 when no relevant document is retrieved in the top K)
 * - context-recall    = |retrieved ∩ relevant| / |relevant| (full list; this is
 *                       the ID-based counterpart of RAGAS context recall)
 *
 * Graded relevance is used by NDCG only. A relevant document without an
 * explicit grade defaults to grade 1. Grades must be strictly positive
 * (validated in dataset.ts); an unretrieved or non-relevant document has gain 0.
 */
import { ExecutionError } from './errors.js'
import type {
  GoldenRecord,
  MetricDefinition,
  MetricName,
  MetricSpec,
} from './types.js'
import { metricKey } from './types.js'

/** Metric names recognized by {@link parseMetricSpec}. */
export const METRIC_NAMES: readonly MetricName[] = [
  'recall',
  'precision',
  'mrr',
  'ndcg',
  'map',
  'context-precision',
  'context-recall',
]

/** Metrics that require an explicit cutoff (must be spelled `name@K`). */
const REQUIRES_K: readonly MetricName[] = ['recall', 'precision', 'ndcg', 'context-precision']

/** Metrics for which a cutoff is forbidden (full-list semantics). */
const FORBIDS_K: readonly MetricName[] = ['context-recall']

/** Upper bound on a relevance grade: 2^rel − 1 must stay finite in doubles. */
export const MAX_GRADE = 64

/**
 * Precomputed per-query relevance data shared by all metric functions.
 * Built once per query with {@link judgmentFor}.
 */
export interface QueryJudgment {
  /** Set of relevant document IDs (binary view of the judgment). */
  readonly relevant: ReadonlySet<string>
  /** Effective grade per relevant document ID (explicit grade, defaulting to 1). */
  readonly grades: ReadonlyMap<string, number>
  /** |relevant| ≥ 1 by dataset validation. */
  readonly relevantCount: number
}

/** Build the shared per-query judgment from a golden record. */
export function judgmentFor(record: GoldenRecord): QueryJudgment {
  const relevant = new Set(record.relevantIds)
  const grades = new Map<string, number>()
  for (const id of record.relevantIds) {
    grades.set(id, record.grades?.[id] ?? 1)
  }
  return { relevant, grades, relevantCount: record.relevantIds.length }
}

/* ------------------------------------------------------------------ *
 * Primitive metric functions
 * ------------------------------------------------------------------ */

/** Indexed access with an in-range index (noUncheckedIndexedAccess workaround). */
function at(values: readonly string[], index: number): string {
  return values[index] as string
}

export function recallAtK(
  judgment: QueryJudgment,
  retrievedIds: readonly string[],
  k: number
): number {
  const cutoff = Math.min(k, retrievedIds.length)
  let hits = 0
  for (let i = 0; i < cutoff; i++) {
    if (judgment.relevant.has(at(retrievedIds, i))) hits++
  }
  return hits / judgment.relevantCount
}

export function precisionAtK(
  judgment: QueryJudgment,
  retrievedIds: readonly string[],
  k: number
): number {
  const cutoff = Math.min(k, retrievedIds.length)
  let hits = 0
  for (let i = 0; i < cutoff; i++) {
    if (judgment.relevant.has(at(retrievedIds, i))) hits++
  }
  return hits / k
}

export function reciprocalRankAtK(
  judgment: QueryJudgment,
  retrievedIds: readonly string[],
  k?: number
): number {
  const cutoff = k === undefined ? retrievedIds.length : Math.min(k, retrievedIds.length)
  for (let i = 0; i < cutoff; i++) {
    if (judgment.relevant.has(at(retrievedIds, i))) return 1 / (i + 1)
  }
  return 0
}

export function ndcgAtK(
  judgment: QueryJudgment,
  retrievedIds: readonly string[],
  k: number
): number {
  const cutoff = Math.min(k, retrievedIds.length)
  let dcg = 0
  for (let i = 0; i < cutoff; i++) {
    const gain = judgment.grades.get(at(retrievedIds, i)) ?? 0
    if (gain > 0) dcg += (2 ** gain - 1) / Math.log2(i + 2)
  }
  const idealGrades = [...judgment.grades.values()].sort((a, b) => b - a).slice(0, k)
  let idcg = 0
  for (let i = 0; i < idealGrades.length; i++) {
    idcg += (2 ** (idealGrades[i] as number) - 1) / Math.log2(i + 2)
  }
  return idcg === 0 ? 0 : dcg / idcg
}

export function averagePrecisionAtK(
  judgment: QueryJudgment,
  retrievedIds: readonly string[],
  k?: number
): number {
  const cutoff = k === undefined ? retrievedIds.length : Math.min(k, retrievedIds.length)
  let hits = 0
  let weighted = 0
  for (let i = 0; i < cutoff; i++) {
    if (judgment.relevant.has(at(retrievedIds, i))) {
      hits++
      weighted += hits / (i + 1)
    }
  }
  return weighted / judgment.relevantCount
}

export function contextPrecisionAtK(
  judgment: QueryJudgment,
  retrievedIds: readonly string[],
  k: number
): number {
  const cutoff = Math.min(k, retrievedIds.length)
  let hits = 0
  let weighted = 0
  for (let i = 0; i < cutoff; i++) {
    if (judgment.relevant.has(at(retrievedIds, i))) {
      hits++
      weighted += hits / (i + 1)
    }
  }
  return hits === 0 ? 0 : weighted / hits
}

export function contextRecall(
  judgment: QueryJudgment,
  retrievedIds: readonly string[]
): number {
  let hits = 0
  for (const id of retrievedIds) {
    if (judgment.relevant.has(id)) hits++
  }
  return hits / judgment.relevantCount
}

/* ------------------------------------------------------------------ *
 * Spec parsing and the metric registry
 * ------------------------------------------------------------------ */

/**
 * Parse a metric spec string such as `ndcg@10`, `mrr`, `map@5`.
 * Throws an {@link ExecutionError} describing exactly what is wrong otherwise.
 */
export function parseMetricSpec(spec: string): MetricSpec {
  const trimmed = spec.trim()
  if (trimmed.length === 0) {
    throw new ExecutionError(`invalid metric spec '' (expected e.g. 'ndcg@10', 'mrr')`)
  }
  const atIndex = trimmed.indexOf('@')
  const namePart = atIndex === -1 ? trimmed : trimmed.slice(0, atIndex)
  const kPart = atIndex === -1 ? null : trimmed.slice(atIndex + 1)

  if (!(METRIC_NAMES as readonly string[]).includes(namePart)) {
    throw new ExecutionError(
      `invalid metric spec '${spec}': unknown metric '${namePart}' (known: ${METRIC_NAMES.join(', ')})`
    )
  }
  const name = namePart as MetricName

  if (kPart === null) {
    if (REQUIRES_K.includes(name)) {
      throw new ExecutionError(
        `invalid metric spec '${spec}': '${name}' requires a cutoff, e.g. '${name}@10'`
      )
    }
    return { name }
  }
  if (FORBIDS_K.includes(name)) {
    throw new ExecutionError(
      `invalid metric spec '${spec}': '${name}' is computed over the full retrieved list and takes no cutoff`
    )
  }
  if (!/^\d+$/.test(kPart)) {
    throw new ExecutionError(
      `invalid metric spec '${spec}': cutoff must be a positive integer (got '${kPart}')`
    )
  }
  const k = Number(kPart)
  if (k < 1 || !Number.isSafeInteger(k)) {
    throw new ExecutionError(
      `invalid metric spec '${spec}': cutoff must be a positive integer (got '${kPart}')`
    )
  }
  return { name, k }
}

/** Compute one metric for one query. Defense-in-depth on `k` requirements. */
export function computeMetric(
  spec: MetricSpec,
  judgment: QueryJudgment,
  retrievedIds: readonly string[]
): number {
  switch (spec.name) {
    case 'recall':
      return recallAtK(judgment, retrievedIds, requireK(spec))
    case 'precision':
      return precisionAtK(judgment, retrievedIds, requireK(spec))
    case 'mrr':
      return reciprocalRankAtK(judgment, retrievedIds, spec.k)
    case 'ndcg':
      return ndcgAtK(judgment, retrievedIds, requireK(spec))
    case 'map':
      return averagePrecisionAtK(judgment, retrievedIds, spec.k)
    case 'context-precision':
      return contextPrecisionAtK(judgment, retrievedIds, requireK(spec))
    case 'context-recall':
      return contextRecall(judgment, retrievedIds)
  }
}

function requireK(spec: MetricSpec): number {
  if (spec.k === undefined) {
    throw new ExecutionError(`metric '${spec.name}' requires a cutoff`)
  }
  return spec.k
}

/** Human-readable formula per metric, embedded in reports and README parity. */
const FORMULAS: Record<MetricName, string> = {
  recall: 'Recall@K = |retrieved[:K] ∩ relevant| / |relevant|',
  precision: 'Precision@K = |retrieved[:K] ∩ relevant| / K',
  mrr: 'MRR = 1 / rank(first relevant within cutoff); 0 if none',
  ndcg: 'NDCG@K = DCG@K / IDCG@K; DCG@K = Σ_{i=1..K} (2^rel_i − 1)/log₂(i+1); IDCG from grades sorted descending',
  map: 'MAP = mean_q AP@K; AP@K = (Σ_{i=1..K} P@i · rel(i)) / |relevant|',
  'context-precision':
    'context-precision@K = (Σ_{i≤K, rel(i)} P@i) / |{i ≤ K : rel(i)}| — ID-based, RAGAS-inspired',
  'context-recall':
    'context-recall = |retrieved ∩ relevant| / |relevant| — ID-based, RAGAS-inspired',
}

/** Metrics whose value depends on graded relevance (vs binary). */
const GRADED_METRICS: readonly MetricName[] = ['ndcg']

/** Build the report-facing definition for one spec. */
export function metricDefinitionFor(spec: MetricSpec): MetricDefinition {
  const k = spec.k ?? null
  return {
    key: metricKey(spec),
    name: spec.name,
    k,
    formula: FORMULAS[spec.name],
    graded: GRADED_METRICS.includes(spec.name),
  }
}

/** Definitions for a list of specs, keyed by metric key, in spec order. */
export function metricDefinitions(
  specs: readonly MetricSpec[]
): Record<string, MetricDefinition> {
  const definitions: Record<string, MetricDefinition> = {}
  for (const spec of specs) {
    definitions[metricKey(spec)] = metricDefinitionFor(spec)
  }
  return definitions
}

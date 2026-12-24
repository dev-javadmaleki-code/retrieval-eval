/**
 * Evaluation runner: joins datasets with one or more system runs and turns
 * per-query metrics into per-system aggregates, confidence intervals and
 * paired comparisons.
 *
 * The dataset defines the query universe. A run that is missing a query is
 * **zero-filled** — the query scores 0 on every metric and counts toward the
 * system average — because "did not answer" must never silently improve a
 * mean. Run results for queries the dataset does not define are ignored.
 *
 * All statistics are seeded. The bootstrap seed for a system's confidence
 * intervals is derived deterministically from its `systemId` (FNV-1a hash),
 * so CIs are reproducible across runs and machines.
 *
 * @module runner
 */

import { EvalError, type EvalCase, type RunResult, toEvalCase, toRunResult } from './dataset.js'
import { metricsForCase } from './metrics.js'
import { bootstrapCI, pairedBootstrap, type PairedBootstrapResult } from './stats.js'

/** One system's submission: an id plus its ranked results. */
export interface RunInput {
  /** System name; unique within an evaluation. */
  systemId: string
  /** Ranked results for a subset (or all) of the dataset queries. */
  results: RunResult[]
}

/** Options for {@link evaluate}. */
export interface EvaluateOptions {
  /**
   * Rank cutoffs for the `@k` metrics. Default `[1, 3, 5, 10]`. Values must
   * be unique integers ≥ 1.
   */
  kValues?: number[]
}

/** Per-query metrics for one system. */
export interface PerQueryRow {
  systemId: string
  queryId: string
  /** Metric name → value, e.g. `{ 'recall@5': 0.5, mrr: 0.25, ap: 0.3 }`. */
  metrics: Record<string, number>
}

/** Aggregated results for one system. */
export interface SystemResult {
  systemId: string
  /**
   * Metric name → dataset-level mean. `@k` metrics per configured cutoff,
   * plus `mrr` and `map` (mean average precision: the mean of per-query
   * `ap` values).
   */
  metrics: Record<string, number>
  /**
   * 95% percentile bootstrap confidence intervals per metric
   * (`{ low, high }`), computed with a deterministic seed derived from the
   * `systemId`.
   */
  cis: Record<string, { low: number; high: number }>
}

/** Full evaluation output. */
export interface Evaluation {
  /** The rank cutoffs the `@k` metrics were computed at. */
  kValues: number[]
  /** One entry per system, in input order. */
  systems: SystemResult[]
  /**
   * Per-query rows (system-major, then dataset query order). Missing
   * queries are zero-filled rows.
   */
  perQuery: PerQueryRow[]
}

/** Options for {@link compareSystems}. */
export interface CompareOptions {
  /** Restrict the comparison to these metric names. Default: all shared. */
  metrics?: string[]
  /** Bootstrap replicates. Default 2000. */
  n?: number
  /** PRNG seed. Default 1. */
  seed?: number
}

function fnv1a32(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function validateKValues(kValues: number[]): number[] {
  if (kValues.length === 0) throw new EvalError('kValues must not be empty')
  const seen = new Set<number>()
  for (const k of kValues) {
    if (typeof k !== 'number' || !Number.isFinite(k) || Math.floor(k) !== k || k < 1) {
      throw new EvalError(`kValues must be integers >= 1 (got ${k})`)
    }
    if (seen.has(k)) throw new EvalError(`kValues must be unique (duplicate ${k})`)
    seen.add(k)
  }
  return [...kValues]
}

/**
 * Evaluate one or more retrieval systems against a dataset.
 *
 * For every system and every dataset query (in dataset order) the runner
 * computes {@link metricsForCase | per-query metrics}; queries missing from
 * the run are scored as all-zero rows. System metrics are the mean over the
 * dataset's queries (the per-query `ap` mean is reported as `map`), and each
 * metric carries a 95% percentile bootstrap CI seeded from the `systemId`.
 *
 * @throws {@link EvalError} for an empty dataset, empty runs, duplicate or
 * empty `systemId`s, duplicate dataset `queryId`s, or invalid `kValues`.
 *
 * @example
 * ```ts
 * const evaluation = evaluate(
 *   { dataset, runs: [{ systemId: 'bm25', results: run }] },
 *   { kValues: [1, 5, 10] },
 * )
 * evaluation.systems[0]?.metrics['recall@10'] // e.g. 0.4167
 * ```
 */
export function evaluate(
  input: { dataset: EvalCase[]; runs: RunInput[] },
  options: EvaluateOptions = {}
): Evaluation {
  const kValues = validateKValues(options.kValues ?? [1, 3, 5, 10])

  if (input.dataset.length === 0) {
    throw new EvalError('evaluate: dataset must contain at least one case')
  }
  const dataset = input.dataset.map((row, i) => toEvalCase(row, i))
  const seenQueries = new Set<string>()
  for (const [i, c] of dataset.entries()) {
    if (seenQueries.has(c.queryId)) {
      throw new EvalError(`evaluate: duplicate queryId "${c.queryId}" in dataset (row ${i + 1})`)
    }
    seenQueries.add(c.queryId)
  }

  if (input.runs.length === 0) {
    throw new EvalError('evaluate: runs must contain at least one system')
  }
  const seenSystems = new Set<string>()
  for (const run of input.runs) {
    if (typeof run.systemId !== 'string' || run.systemId === '') {
      throw new EvalError('evaluate: every run needs a non-empty systemId')
    }
    if (seenSystems.has(run.systemId)) {
      throw new EvalError(`evaluate: duplicate systemId "${run.systemId}"`)
    }
    seenSystems.add(run.systemId)
  }

  const perQuery: PerQueryRow[] = []
  const systems: SystemResult[] = []

  for (const run of input.runs) {
    // Last occurrence wins for duplicate queryIds (only possible via
    // programmatic construction — parseRun rejects duplicates).
    const rankedByQuery = new Map<string, string[]>()
    for (const result of run.results) {
      const normalized = toRunResult(result, 0)
      rankedByQuery.set(normalized.queryId, normalized.ranked)
    }

    const rows: PerQueryRow[] = []
    for (const case_ of dataset) {
      const ranked = rankedByQuery.get(case_.queryId) ?? [] // zero-fill
      rows.push({
        systemId: run.systemId,
        queryId: case_.queryId,
        metrics: metricsForCase(ranked, case_.relevant, kValues),
      })
    }
    perQuery.push(...rows)

    // Aggregate: mean per metric key; per-query 'ap' is reported as 'map'.
    const sums = new Map<string, number>()
    for (const row of rows) {
      for (const [metric, value] of Object.entries(row.metrics)) {
        sums.set(metric, (sums.get(metric) ?? 0) + value)
      }
    }
    const metrics: Record<string, number> = {}
    const cis: Record<string, { low: number; high: number }> = {}
    const seed = fnv1a32(run.systemId)
    for (const [metric, sum] of sums) {
      const reportName = metric === 'ap' ? 'map' : metric
      const values = rows.map((row) => row.metrics[metric] ?? 0)
      const ci = bootstrapCI(values, { seed })
      metrics[reportName] = sum / rows.length
      cis[reportName] = { low: ci.low, high: ci.high }
    }

    systems.push({ systemId: run.systemId, metrics, cis })
  }

  return { kValues, systems, perQuery }
}

/**
 * Compare two systems per metric with a paired bootstrap over their
 * per-query values (see {@link pairedBootstrap}).
 *
 * The rows must come from the same evaluation (both systems zero-filled
 * over the same dataset), which guarantees aligned query sets; the two
 * systems must cover exactly the same queries. By default every metric
 * present in both systems is compared; pass `options.metrics` to restrict.
 *
 * Returns, per metric, the win/tie/loss replicate counts and the approximate
 * two-sided p-value. Deterministic for a given `seed`.
 *
 * @throws {@link EvalError} if a system has no rows, the query sets differ,
 * or a requested metric is missing from either system.
 *
 * @example
 * ```ts
 * const result = compareSystems(evaluation.systems[0]!, evaluation.systems[1]!, evaluation.perQuery)
 * result['recall@10']?.pValue // 0.034 — candidate wins
 * ```
 */
export function compareSystems(
  a: SystemResult,
  b: SystemResult,
  perQuery: PerQueryRow[],
  options: CompareOptions = {}
): Record<string, PairedBootstrapResult> {
  const rowsA = perQuery.filter((row) => row.systemId === a.systemId)
  const rowsB = perQuery.filter((row) => row.systemId === b.systemId)
  if (rowsA.length === 0 || rowsB.length === 0) {
    throw new EvalError(
      `compareSystems: no per-query rows for "${a.systemId}" and/or "${b.systemId}"`
    )
  }

  const bByQuery = new Map(rowsB.map((row) => [row.queryId, row.metrics]))
  const paired = rowsA.filter((row) => bByQuery.has(row.queryId))
  if (paired.length !== rowsA.length || rowsA.length !== rowsB.length) {
    throw new EvalError(
      `compareSystems: "${a.systemId}" and "${b.systemId}" cover different query sets ` +
        `(${rowsA.length} vs ${rowsB.length} rows)`
    )
  }

  const shared = Object.keys(a.metrics).filter((metric) => metric in b.metrics)
  const metricNames = options.metrics ?? shared
  if (metricNames.length === 0) {
    return {}
  }

  const results: Record<string, PairedBootstrapResult> = {}
  for (const metric of metricNames) {
    if (!(metric in a.metrics) || !(metric in b.metrics)) {
      throw new EvalError(
        `compareSystems: metric "${metric}" is not reported by both "${a.systemId}" and "${b.systemId}"`
      )
    }
    const aValues = paired.map((row) => row.metrics[metric] ?? 0)
    const bValues = paired.map((row) => bByQuery.get(row.queryId)?.[metric] ?? 0)
    results[metric] = pairedBootstrap(aValues, bValues, {
      n: options.n,
      seed: options.seed,
    })
  }
  return results
}

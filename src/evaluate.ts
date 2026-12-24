/**
 * Evaluation pipeline: joins a golden dataset with a retriever trace, computes
 * per-query metrics, aggregates them with descriptive statistics and
 * percentile bootstrap confidence intervals, and attaches warnings.
 *
 * The pipeline is deterministic given (dataset, trace, config): every metric
 * is bootstrapped from a fresh `createRng(config.seed)` stream. It is also a
 * pure function — no I/O, no clock — so reports built from a result are
 * byte-reproducible (see `reporting/report.ts`).
 */
import { ExecutionError, ValidationError, type ValidationIssue } from './core/errors.js'
import { issue } from './core/jsonl.js'
import { computeMetric, judgmentFor } from './core/metrics.js'
import {
  bootstrapMeanCI,
  createRng,
  pairedBootstrapComparison,
  summarize,
} from './core/statistics.js'
import { metricKey } from './core/types.js'
import type {
  AggregateMetric,
  DatasetInfo,
  EvaluationConfig,
  EvaluationResult,
  EvaluationWarning,
  GoldenDataset,
  MetricSpec,
  PairedComparisonOptions,
  PairedRunComparison,
  PerQueryResult,
  RetrieverTrace,
  TraceInfo,
} from './core/types.js'

/** Validate an evaluation configuration. Throws ExecutionError on violation. */
export function validateEvaluationConfig(config: EvaluationConfig): void {
  if (config.metrics.length === 0) {
    throw new ExecutionError('evaluation config: at least one metric is required')
  }
  const seen = new Set<string>()
  for (const spec of config.metrics) {
    const key = metricKey(spec)
    if (seen.has(key)) {
      throw new ExecutionError(`evaluation config: duplicate metric '${key}'`)
    }
    seen.add(key)
  }
  if (!Number.isSafeInteger(config.seed)) {
    throw new ExecutionError(`evaluation config: seed must be a safe integer (got ${config.seed})`)
  }
  if (!Number.isSafeInteger(config.resamples) || config.resamples < 2) {
    throw new ExecutionError(
      `evaluation config: resamples must be an integer ≥ 2 (got ${config.resamples})`
    )
  }
  if (!(config.confidenceLevel > 0 && config.confidenceLevel < 1)) {
    throw new ExecutionError(
      `evaluation config: confidenceLevel must be in (0, 1) (got ${config.confidenceLevel})`
    )
  }
  if (!Number.isSafeInteger(config.minSampleCount) || config.minSampleCount < 1) {
    throw new ExecutionError(
      `evaluation config: minSampleCount must be an integer ≥ 1 (got ${config.minSampleCount})`
    )
  }
  if (config.onMissingTrace !== 'error' && config.onMissingTrace !== 'ignore') {
    throw new ExecutionError(
      `evaluation config: onMissingTrace must be 'error' or 'ignore' (got '${config.onMissingTrace}')`
    )
  }
  if (config.onUnknownTraceQuery !== 'error' && config.onUnknownTraceQuery !== 'ignore') {
    throw new ExecutionError(
      `evaluation config: onUnknownTraceQuery must be 'error' or 'ignore' (got '${config.onUnknownTraceQuery}')`
    )
  }
}

/**
 * Evaluate one retriever trace against one golden dataset.
 *
 * Join policy: golden queries without a trace record and trace records
 * without a golden query are rejected with exact locations by default, or
 * collected and warned about under the corresponding `ignore` policy.
 */
export function evaluate(
  dataset: GoldenDataset,
  trace: RetrieverTrace,
  config: EvaluationConfig
): EvaluationResult {
  validateEvaluationConfig(config)

  const goldenById = new Map(dataset.records.map((record) => [record.queryId, record]))
  const traceById = new Map(trace.records.map((record) => [record.queryId, record]))

  const unknownTraceQueries: string[] = []
  for (const record of trace.records) {
    if (!goldenById.has(record.queryId)) unknownTraceQueries.push(record.queryId)
  }
  const uncoveredQueries: string[] = []
  for (const record of dataset.records) {
    if (!traceById.has(record.queryId)) uncoveredQueries.push(record.queryId)
  }

  if (config.onUnknownTraceQuery === 'error' && unknownTraceQueries.length > 0) {
    const issues: ValidationIssue[] = unknownTraceQueries.map((queryId) => {
      const record = traceById.get(queryId)
      return issue(
        'UNKNOWN_TRACE_QUERY',
        `trace contains query '${queryId}' which is not defined in the golden dataset`,
        record?.line ?? 1,
        1,
        'queryId'
      )
    })
    throw new ValidationError(trace.source?.path ?? trace.name ?? 'trace', issues)
  }
  if (config.onMissingTrace === 'error' && uncoveredQueries.length > 0) {
    const issues: ValidationIssue[] = uncoveredQueries.map((queryId) => {
      const record = goldenById.get(queryId)
      return issue(
        'UNCOVERED_QUERY',
        `golden query '${queryId}' has no trace record`,
        record?.line ?? 1,
        1,
        'queryId'
      )
    })
    throw new ValidationError(dataset.source?.path ?? dataset.name ?? 'dataset', issues)
  }

  const perQuery: PerQueryResult[] = []
  for (const golden of dataset.records) {
    const traceRecord = traceById.get(golden.queryId)
    if (traceRecord === undefined) continue
    const judgment = judgmentFor(golden)
    const metrics: Record<string, number> = {}
    for (const spec of config.metrics) {
      metrics[metricKey(spec)] = computeMetric(spec, judgment, traceRecord.retrievedIds)
    }
    perQuery.push({ queryId: golden.queryId, metrics })
  }

  const aggregate: AggregateMetric[] = []
  const warnings: EvaluationWarning[] = []
  for (const spec of config.metrics) {
    const key = metricKey(spec)
    const values: number[] = []
    for (const queryResult of perQuery) {
      const value = queryResult.metrics[key]
      if (value !== undefined) values.push(value)
    }
    const summary = summarize(values)
    let ci = null
    if (values.length >= 2) {
      ci = bootstrapMeanCI(values, {
        resamples: config.resamples,
        level: config.confidenceLevel,
        rng: createRng(config.seed),
      })
    } else {
      warnings.push({
        code: 'DEGENERATE_SAMPLE',
        message: `metric '${key}' has fewer than 2 evaluated queries; no bootstrap interval computed`,
        scope: key,
      })
    }
    if (values.length >= 2 && values.length < config.minSampleCount) {
      warnings.push({
        code: 'SMALL_SAMPLE',
        message:
          `metric '${key}' aggregates only ${values.length} queries (below the configured ` +
          `minimum of ${config.minSampleCount}); bootstrap intervals will be wide and unstable`,
        scope: key,
      })
    }
    aggregate.push({ key, summary, ci })
  }

  if (uncoveredQueries.length > 0) {
    warnings.push({
      code: 'UNCOVERED_QUERIES',
      message: `${uncoveredQueries.length} golden ${uncoveredQueries.length === 1 ? 'query has' : 'queries have'} no trace record and ${uncoveredQueries.length === 1 ? 'was' : 'were'} excluded: ${uncoveredQueries.join(', ')}`,
      scope: null,
    })
  }
  if (unknownTraceQueries.length > 0) {
    warnings.push({
      code: 'IGNORED_UNKNOWN_TRACE_QUERIES',
      message: `${unknownTraceQueries.length} trace ${unknownTraceQueries.length === 1 ? 'record' : 'records'} reference queries absent from the golden dataset and ${unknownTraceQueries.length === 1 ? 'was' : 'were'} ignored: ${unknownTraceQueries.join(', ')}`,
      scope: null,
    })
  }

  const datasetInfo: DatasetInfo = {
    name: dataset.name,
    source: dataset.source,
    queryCount: dataset.records.length,
    gradedQueryCount: dataset.records.filter((record) => record.grades !== undefined).length,
  }
  const traceInfo: TraceInfo = {
    name: trace.name,
    source: trace.source,
    recordCount: trace.records.length,
    matchedQueryCount: perQuery.length,
    uncoveredQueries,
    unknownTraceQueries,
  }

  return { config, dataset: datasetInfo, trace: traceInfo, perQuery, aggregate, warnings }
}

/** Map of metric key → aggregate mean for a result (used by gates and diffs). */
export function aggregateMeans(result: EvaluationResult): Record<string, number> {
  const means: Record<string, number> = {}
  for (const metric of result.aggregate) means[metric.key] = metric.summary.mean
  return means
}

/**
 * Paired comparison of two evaluations over their common queries.
 *
 * Only queries traced in BOTH runs and metrics computed in BOTH runs are
 * compared; mismatches produce warnings rather than silent exclusion. Each
 * metric is resampled with a fresh `createRng(options.seed)` stream.
 */
export function compareEvaluations(
  resultA: EvaluationResult,
  resultB: EvaluationResult,
  options: PairedComparisonOptions
): PairedRunComparison {
  const labelA = resultA.trace.name ?? 'run A'
  const labelB = resultB.trace.name ?? 'run B'

  const queriesA = resultA.perQuery
  const queriesB = new Map(resultB.perQuery.map((q) => [q.queryId, q]))
  const commonQueries = queriesA.filter((q) => queriesB.has(q.queryId))
  const commonQueryIds = new Set(commonQueries.map((q) => q.queryId))

  const warnings: EvaluationWarning[] = []
  const unpairedCount = resultA.perQuery.length + resultB.perQuery.length - 2 * commonQueries.length
  if (unpairedCount > 0) {
    warnings.push({
      code: 'QUERY_SET_MISMATCH',
      message: `${unpairedCount} ${unpairedCount === 1 ? 'query' : 'queries'} not traced in both runs; excluded from the paired comparison`,
      scope: null,
    })
  }

  const keysA = resultA.config.metrics.map((spec: MetricSpec) => metricKey(spec))
  const keysB = new Set(resultB.config.metrics.map((spec: MetricSpec) => metricKey(spec)))
  const commonKeys = keysA.filter((key) => keysB.has(key))

  const onlyInA = keysA.filter((key) => !keysB.has(key))
  const onlyInB = [...keysB].filter((key) => !new Set(keysA).has(key))
  for (const key of [...onlyInA, ...onlyInB]) {
    warnings.push({
      code: 'METRIC_SET_MISMATCH',
      message: `metric '${key}' was not computed in both runs; excluded from the comparison`,
      scope: key,
    })
  }

  const metrics = []
  for (const key of commonKeys) {
    const valuesA: number[] = []
    const valuesB: number[] = []
    for (const query of commonQueries) {
      const valueA = query.metrics[key]
      const queryB = queriesB.get(query.queryId)
      const valueB = queryB?.metrics[key]
      if (valueA !== undefined && valueB !== undefined) {
        valuesA.push(valueA)
        valuesB.push(valueB)
      }
    }
    if (valuesA.length < 2) {
      warnings.push({
        code: 'DEGENERATE_SAMPLE',
        message: `metric '${key}' has fewer than 2 paired queries; no interval or p-value computed`,
        scope: key,
      })
    } else if (valuesA.length < options.minSampleCount) {
      warnings.push({
        code: 'SMALL_SAMPLE',
        message:
          `metric '${key}' compares only ${valuesA.length} paired queries (below the configured ` +
          `minimum of ${options.minSampleCount}); intervals and p-values will be unstable`,
        scope: key,
      })
    }
    metrics.push(
      pairedBootstrapComparison(key, valuesA, valuesB, {
        resamples: options.resamples,
        level: options.confidenceLevel,
        alpha: options.alpha,
        rng: createRng(options.seed),
      })
    )
  }

  return { labelA, labelB, metrics, warnings, options }
}

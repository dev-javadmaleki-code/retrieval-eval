/**
 * Public type surface.
 *
 * Every type exported here is re-exported from the package root and covered by
 * the API-contract test (`tests/contracts/public-api.test.ts`), which pins the
 * public surface so breaking changes are visible in review.
 */

/* ------------------------------------------------------------------ *
 * Golden dataset (A)
 * ------------------------------------------------------------------ */

/**
 * One relevance judgment: a query, the set of documents/chunks relevant to it,
 * and optional per-document relevance grades.
 *
 * Grades are non-negative numbers (trec_eval-style 0/1/2/3 by convention, but
 * any non-negative finite number is accepted). A relevant document without an
 * explicit grade defaults to grade 1 (binary relevance); see DECISIONS.md.
 */
export interface GoldenRecord {
  readonly queryId: string
  readonly query: string
  /** Document/chunk IDs judged relevant to the query. Non-empty, no duplicates. */
  readonly relevantIds: readonly string[]
  /** Optional relevance grades keyed by document ID. Keys must appear in relevantIds. */
  readonly grades?: Readonly<Record<string, number>>
  /** Optional free-form record metadata. */
  readonly metadata?: Readonly<Record<string, unknown>>
  /** 1-based physical line the record was parsed from (error reporting, reports). */
  readonly line: number
}

/**
 * Identity of the file a dataset/trace was loaded from. `sha256` is computed
 * over the raw file bytes (before any BOM stripping), so two byte-identical
 * files always produce the same identity.
 */
export interface SourceInfo {
  readonly path: string
  readonly sha256: string
  readonly byteSize: number
  /** Number of non-empty lines (records) in the file. */
  readonly lineCount: number
}

/** A validated golden dataset: parsed records plus (when file-backed) identity. */
export interface GoldenDataset {
  readonly records: readonly GoldenRecord[]
  /** Present when the dataset was loaded with `loadGoldenDataset`. */
  readonly source: SourceInfo | null
  /** Optional dataset-level name, propagated into reports. */
  readonly name: string | null
}

/* ------------------------------------------------------------------ *
 * Retriever trace (B)
 * ------------------------------------------------------------------ */

/**
 * One retrieval execution: the ranked document IDs a retriever produced for a
 * query, plus optional scores and metadata. Array order defines ranking order
 * (rank 1 = index 0).
 */
export interface TraceRecord {
  readonly queryId: string
  /** Ranked document IDs; rank 1 is index 0. May be empty. No duplicates. */
  readonly retrievedIds: readonly string[]
  /** Optional retriever scores, position-aligned with retrievedIds. */
  readonly scores?: readonly number[]
  /** Optional retriever identity, e.g. { name: "bm25", version: "1.2" }. */
  readonly retriever?: Readonly<Record<string, unknown>>
  /** Optional execution metadata, e.g. { runId, timestamp, durationMs }. */
  readonly execution?: Readonly<Record<string, unknown>>
  /** Optional free-form record metadata. */
  readonly metadata?: Readonly<Record<string, unknown>>
  /** 1-based physical line the record was parsed from (error reporting, reports). */
  readonly line: number
}

/** A validated trace: parsed records plus (when file-backed) identity. */
export interface RetrieverTrace {
  readonly records: readonly TraceRecord[]
  readonly source: SourceInfo | null
  readonly name: string | null
}

/* ------------------------------------------------------------------ *
 * Metrics (C, D)
 * ------------------------------------------------------------------ */

/** Metric names supported by the evaluation engine. */
export type MetricName =
  | 'recall'
  | 'precision'
  | 'mrr'
  | 'ndcg'
  | 'map'
  | 'context-precision'
  | 'context-recall'

/**
 * A metric instantiation. `k` is the ranking cutoff; when omitted the metric
 * is computed over the full retrieved list (for `mrr`/`map`). The report key of
 * a spec is `metricKey(spec)`: `ndcg@10` with k, bare name without.
 */
export interface MetricSpec {
  readonly name: MetricName
  readonly k?: number | undefined
}

/** Canonical report/registry key for a metric spec (e.g. `ndcg@10`, `mrr`). */
export function metricKey(spec: MetricSpec): string {
  return spec.k === undefined ? spec.name : `${spec.name}@${spec.k}`
}

/** Metric definition used in reports: display name, formula, and whether grades are used. */
export interface MetricDefinition {
  readonly key: string
  readonly name: MetricName
  readonly k: number | null
  /** The formula as documented in the README, rendered into reports. */
  readonly formula: string
  /** Whether the metric uses graded relevance (and how ungraded relevant docs default). */
  readonly graded: boolean
}

/* ------------------------------------------------------------------ *
 * Evaluation (C, D, E, F)
 * ------------------------------------------------------------------ */

/** Policy for golden queries that have no trace record. */
export type MissingTracePolicy = 'error' | 'ignore'

/** Policy for trace records whose queryId is absent from the golden dataset. */
export type UnknownTraceQueryPolicy = 'error' | 'ignore'

/** Configuration for a single evaluation run. */
export interface EvaluationConfig {
  /** Metrics to compute, in report order. Must be non-empty and deduplicated. */
  readonly metrics: readonly MetricSpec[]
  /** RNG seed for bootstrap resampling. Same seed ⇒ identical statistics. */
  readonly seed: number
  /** Number of bootstrap resamples (B). Must be ≥ 2. */
  readonly resamples: number
  /** Confidence level for intervals, e.g. 0.95 for a 95% CI. Must be in (0, 1). */
  readonly confidenceLevel: number
  /**
   * Sample size below which per-metric aggregates carry a SMALL_SAMPLE
   * warning (bootstrap intervals get wide quickly; see README §Statistics).
   */
  readonly minSampleCount: number
  readonly onMissingTrace: MissingTracePolicy
  readonly onUnknownTraceQuery: UnknownTraceQueryPolicy
}

/** Per-query metric values, in dataset order. */
export interface PerQueryResult {
  readonly queryId: string
  readonly metrics: Readonly<Record<string, number>>
}

/** Descriptive statistics of a per-query metric distribution. */
export interface SummaryStatistics {
  readonly n: number
  readonly mean: number
  readonly median: number
  readonly min: number
  readonly max: number
  /** Sample standard deviation (n−1 denominator); 0 when n ≤ 1. */
  readonly stddev: number
  /** Standard error of the mean; 0 when n ≤ 1. */
  readonly sem: number
}

/** Percentile bootstrap confidence interval for a mean. */
export interface BootstrapCI {
  readonly level: number
  readonly resamples: number
  readonly method: 'percentile'
  readonly low: number
  readonly high: number
}

/** Aggregate entry for one metric. */
export interface AggregateMetric {
  readonly key: string
  readonly summary: SummaryStatistics
  /** Null when the sample is too degenerate to bootstrap (n < 2). */
  readonly ci: BootstrapCI | null
}

/** Machine-readable warning attached to an evaluation or comparison. */
export interface EvaluationWarning {
  readonly code:
    | 'SMALL_SAMPLE'
    | 'DEGENERATE_SAMPLE'
    | 'UNCOVERED_QUERIES'
    | 'IGNORED_UNKNOWN_TRACE_QUERIES'
    | 'METRIC_SET_MISMATCH'
    | 'QUERY_SET_MISMATCH'
  readonly message: string
  /** Metric or query the warning applies to, when applicable. */
  readonly scope: string | null
}

/** Dataset identity block shared by results and reports. */
export interface DatasetInfo {
  readonly name: string | null
  readonly source: SourceInfo | null
  readonly queryCount: number
  readonly gradedQueryCount: number
}

/** Trace identity block shared by results and reports. */
export interface TraceInfo {
  readonly name: string | null
  readonly source: SourceInfo | null
  readonly recordCount: number
  readonly matchedQueryCount: number
  /** Golden query IDs without a trace record (empty unless ignored). */
  readonly uncoveredQueries: readonly string[]
  /** Trace query IDs unknown to the golden dataset (empty unless ignored). */
  readonly unknownTraceQueries: readonly string[]
}

/** Result of `evaluate(dataset, trace, config)`. */
export interface EvaluationResult {
  readonly config: EvaluationConfig
  readonly dataset: DatasetInfo
  readonly trace: TraceInfo
  /** Queries evaluated, in dataset order. */
  readonly perQuery: readonly PerQueryResult[]
  /** Aggregates in config order. */
  readonly aggregate: readonly AggregateMetric[]
  readonly warnings: readonly EvaluationWarning[]
}

/** Metric definitions keyed by metric key; part of every report. */
export type MetricDefinitions = Readonly<Record<string, MetricDefinition>>

/** Non-volatile reproducibility block embedded in every report. */
export interface ReproducibilityInfo {
  readonly seed: number
  readonly prng: 'mulberry32 (splitmix32-scrambled)'
  readonly resamples: number
  readonly toolVersion: string
}

/**
 * Volatile execution metadata. The report builder is a pure function of its
 * inputs; the CLI fills these in (or omits them under `--deterministic`) so
 * that same inputs ⇒ identical report bytes.
 */
export interface ExecutionMetadata {
  readonly generatedAt: string | null
  readonly nodeVersion: string | null
  readonly durationMs: number | null
}

/** Full evaluation report object (JSON serialization target). */
export interface EvaluationReport {
  readonly schemaVersion: 1
  readonly tool: { readonly name: 'retrieval-eval'; readonly version: string }
  readonly dataset: DatasetInfo
  readonly trace: TraceInfo
  readonly config: EvaluationConfig
  readonly metricDefinitions: MetricDefinitions
  readonly perQuery: readonly PerQueryResult[]
  readonly aggregate: Readonly<Record<string, AggregateMetric>>
  readonly warnings: readonly EvaluationWarning[]
  readonly execution: ExecutionMetadata
  readonly reproducibility: ReproducibilityInfo
  /** Present when a quality gate (thresholds / baseline) was applied. */
  readonly gate: GateOutcome | null
}

/* ------------------------------------------------------------------ *
 * Thresholds and baseline gates (G)
 * ------------------------------------------------------------------ */

/** A threshold constraint on an aggregate metric mean. */
export interface Threshold {
  readonly metric: string
  readonly operator: '>=' | '<='
  readonly value: number
}

/** Outcome of evaluating one threshold against an aggregate. */
export interface ThresholdResult {
  readonly threshold: Threshold
  /** Mean the threshold was compared to; null when the metric was not computed. */
  readonly actual: number | null
  readonly passed: boolean
}

/** Quality-gate verdict attached to a report / returned by the CLI. */
export interface GateOutcome {
  readonly mode: 'thresholds' | 'baseline' | 'both' | 'none'
  readonly passed: boolean
  readonly thresholds: readonly ThresholdResult[]
  readonly baseline: BaselineComparisonOutcome | null
  readonly failures: readonly string[]
}

/** Result of comparing a run against a baseline report. */
export interface BaselineComparisonOutcome {
  readonly baselinePath: string | null
  /** Absolute tolerance applied to every metric (default 0). */
  readonly tolerance: number
  readonly results: readonly {
    readonly metric: string
    readonly baseline: number
    readonly current: number
    /** current − baseline */
    readonly delta: number
    readonly passed: boolean
  }[]
  /** Metrics present in the baseline but not computed in the current run. */
  readonly missingMetrics: readonly string[]
}

/** Report-level diff between two evaluation runs. */
export interface MetricDiff {
  readonly metric: string
  readonly baseline: number | null
  readonly current: number | null
  readonly delta: number | null
  /** (current − baseline) / |baseline|; null when baseline is 0 or missing. */
  readonly relativeDelta: number | null
}

export interface ReportDiff {
  readonly metrics: readonly MetricDiff[]
  /** Metric keys present only in the current report. */
  readonly added: readonly string[]
  /** Metric keys present only in the baseline report. */
  readonly removed: readonly string[]
  readonly identical: boolean
}

/* ------------------------------------------------------------------ *
 * Paired run comparison (E)
 * ------------------------------------------------------------------ */

/** Paired bootstrap comparison of one metric between two runs. */
export interface PairedComparison {
  readonly metric: string
  readonly nPairs: number
  readonly meanA: number
  readonly meanB: number
  /** meanA − meanB (mean per-query difference). */
  readonly meanDiff: number
  /** Percentile bootstrap CI of the mean difference. Null when nPairs < 2. */
  readonly ci: BootstrapCI | null
  /** Two-sided p-value with add-one correction; in (0, 1]. */
  readonly pValue: number
  readonly alpha: number
  readonly significant: boolean
}

/** Pure result of `compareEvaluations(resultA, resultB, options)`. */
export interface PairedRunComparison {
  /** Display label of run A / run B. */
  readonly labelA: string
  readonly labelB: string
  /** Per-metric paired comparisons, in the metric order of run A. */
  readonly metrics: readonly PairedComparison[]
  readonly warnings: readonly EvaluationWarning[]
  readonly options: PairedComparisonOptions
}

/** Serialized paired-comparison report. */
export interface ComparisonReport {
  readonly schemaVersion: 1
  readonly tool: { readonly name: 'retrieval-eval'; readonly version: string }
  readonly runs: { readonly a: string; readonly b: string }
  readonly options: PairedComparisonOptions
  readonly metrics: readonly PairedComparison[]
  readonly warnings: readonly EvaluationWarning[]
  readonly execution: ExecutionMetadata
  readonly reproducibility: ReproducibilityInfo
  readonly gate: ComparisonGateOutcome
}

/** Options for a paired run comparison. */
export interface PairedComparisonOptions {
  /** RNG seed; the same indices are drawn for both runs (paired resampling). */
  readonly seed: number
  readonly resamples: number
  /** Significance level for two-sided p-values (default 0.05). */
  readonly alpha: number
  /** Confidence level for the CI of the mean difference. */
  readonly confidenceLevel: number
  readonly minSampleCount: number
}

/** Gate outcome for a paired comparison (regression = significantly worse). */
export interface ComparisonGateOutcome {
  readonly passed: boolean
  /** Metrics significantly worse in run B than run A (p < alpha, meanDiff < 0). */
  readonly regressions: readonly string[]
  /** Metrics significantly better in run B than run A (p < alpha, meanDiff > 0). */
  readonly improvements: readonly string[]
}

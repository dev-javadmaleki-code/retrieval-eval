/**
 * Report building (spec F).
 *
 * `buildEvaluationReport` and `buildComparisonReport` are pure projections of
 * their inputs: no clock, no randomness, no I/O. Same inputs in, byte-identical
 * JSON out (pinned by a property test). Volatile execution metadata is passed
 * in by the caller (the CLI fills real values, or omits them entirely under
 * `--deterministic`).
 */
import { metricDefinitions } from '../core/metrics.js'
import { metricKey } from '../core/types.js'
import { VERSION } from '../version.js'
import type {
  ComparisonReport,
  EvaluationReport,
  EvaluationResult,
  ExecutionMetadata,
  GateOutcome,
  PairedRunComparison,
  ComparisonGateOutcome,
} from '../core/types.js'

const NULL_EXECUTION: ExecutionMetadata = {
  generatedAt: null,
  nodeVersion: null,
  durationMs: null,
}

export interface BuildReportOptions {
  /** Volatile metadata; defaults to all-null (fully deterministic output). */
  readonly execution?: ExecutionMetadata | undefined
  /** Quality-gate outcome to embed in the report. */
  readonly gate?: GateOutcome | null | undefined
}

/** Build the full evaluation report object from an evaluation result. */
export function buildEvaluationReport(
  result: EvaluationResult,
  options: BuildReportOptions = {}
): EvaluationReport {
  const aggregate: Record<string, EvaluationReport['aggregate'][string]> = {}
  for (const metric of result.aggregate) aggregate[metric.key] = metric

  return {
    schemaVersion: 1,
    tool: { name: 'retrieval-eval', version: VERSION },
    dataset: result.dataset,
    trace: result.trace,
    config: result.config,
    metricDefinitions: metricDefinitions(result.config.metrics),
    perQuery: result.perQuery,
    aggregate,
    warnings: result.warnings,
    execution: options.execution ?? NULL_EXECUTION,
    reproducibility: {
      seed: result.config.seed,
      prng: 'mulberry32 (splitmix32-scrambled)',
      resamples: result.config.resamples,
      toolVersion: VERSION,
    },
    gate: options.gate ?? null,
  }
}

export interface BuildComparisonReportOptions {
  readonly execution?: ExecutionMetadata | undefined
}

/** Build the paired-comparison report object. */
export function buildComparisonReport(
  comparison: PairedRunComparison,
  options: BuildComparisonReportOptions = {}
): ComparisonReport {
  const regressions: string[] = []
  const improvements: string[] = []
  for (const metric of comparison.metrics) {
    if (!metric.significant) continue
    // meanDiff = mean(A) − mean(B): positive means run B is significantly
    // worse than run A (a regression for B), negative means an improvement.
    if (metric.meanDiff > 0) regressions.push(metric.metric)
    else improvements.push(metric.metric)
  }
  const gate: ComparisonGateOutcome = {
    passed: regressions.length === 0,
    regressions,
    improvements,
  }
  return {
    schemaVersion: 1,
    tool: { name: 'retrieval-eval', version: VERSION },
    runs: { a: comparison.labelA, b: comparison.labelB },
    options: comparison.options,
    metrics: comparison.metrics,
    warnings: comparison.warnings,
    execution: options.execution ?? NULL_EXECUTION,
    reproducibility: {
      seed: comparison.options.seed,
      prng: 'mulberry32 (splitmix32-scrambled)',
      resamples: comparison.options.resamples,
      toolVersion: VERSION,
    },
    gate,
  }
}

/** Metric keys of a report in config order (used by diff tooling). */
export function reportMetricKeys(report: EvaluationReport): string[] {
  return report.config.metrics.map((spec) => metricKey(spec))
}

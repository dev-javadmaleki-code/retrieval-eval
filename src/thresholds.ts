/**
 * Quality gates (spec G): thresholds and baseline comparisons.
 *
 * A threshold pins an aggregate metric mean, e.g. `ndcg@10>=0.40`. A baseline
 * comparison compares the current run against a previously written report and
 * fails when any baseline metric regressed beyond an absolute tolerance.
 *
 * Both gates feed a {@link GateOutcome} that the CLI attaches to the report
 * and maps to exit code 1 (quality regression) when it fails.
 */
import { ExecutionError } from './core/errors.js'
import { parseMetricSpec } from './core/metrics.js'
import { metricKey } from './core/types.js'
import type {
  BaselineComparisonOutcome,
  EvaluationReport,
  EvaluationResult,
  GateOutcome,
  Threshold,
  ThresholdResult,
} from './core/types.js'
import { aggregateMeans } from './evaluate.js'

const THRESHOLD_PATTERN = /^\s*(.+?)\s*(>=|<=)\s*(\S+)\s*$/

/**
 * Parse a threshold spec like `ndcg@10>=0.4` (whitespace around the operator
 * is allowed). The metric part is validated with the metric-spec parser so
 * `recall@10 >= 0.8` and `recall@10>=0.80` normalize identically.
 */
export function parseThreshold(spec: string): Threshold {
  const match = THRESHOLD_PATTERN.exec(spec)
  if (match === null) {
    throw new ExecutionError(
      `invalid threshold '${spec}': expected '<metric>>=<value>' or '<metric><=<value>', e.g. 'ndcg@10>=0.4'`
    )
  }
  const metricSpec = parseMetricSpec(match[1] as string)
  const operator = match[2] as '>=' | '<='
  const rawValue = match[3] as string
  const value = Number(rawValue)
  if (!Number.isFinite(value)) {
    throw new ExecutionError(
      `invalid threshold '${spec}': value must be a finite number (got '${rawValue}')`
    )
  }
  return { metric: metricKey(metricSpec), operator, value }
}

/** Evaluate thresholds against a result's aggregate means (see `aggregateMeans`). */
export function evaluateThresholds(
  thresholds: readonly Threshold[],
  means: Readonly<Record<string, number>>
): ThresholdResult[] {
  return thresholds.map((threshold) => {
    const actual = means[threshold.metric]
    if (actual === undefined) {
      return {
        threshold,
        actual: null,
        passed: false,
      }
    }
    const passed =
      threshold.operator === '>=' ? actual >= threshold.value : actual <= threshold.value
    return { threshold, actual, passed }
  })
}

/**
 * Compare the current run against a baseline report.
 *
 * Every metric present in the baseline must be computed by the current run;
 * missing baseline metrics count as failures (a regression cannot be
 * verified). A metric regresses when `current < baseline − tolerance`.
 */
export function compareAgainstBaseline(
  baseline: EvaluationReport,
  current: EvaluationResult,
  tolerance: number,
  baselinePath: string | null
): BaselineComparisonOutcome {
  if (!(tolerance >= 0) || !Number.isFinite(tolerance)) {
    throw new ExecutionError(
      `baseline tolerance must be a non-negative finite number (got ${tolerance})`
    )
  }
  const currentMeans = aggregateMeans(current)
  const results: BaselineComparisonOutcome['results'][number][] = []
  const missingMetrics: string[] = []
  for (const [metric, baselineMetric] of Object.entries(baseline.aggregate)) {
    const baselineValue = baselineMetric.summary.mean
    const currentMean = currentMeans[metric]
    if (currentMean === undefined) {
      missingMetrics.push(metric)
      continue
    }
    const delta = currentMean - baselineValue
    results.push({
      metric,
      baseline: baselineValue,
      current: currentMean,
      delta,
      passed: currentMean >= baselineValue - tolerance,
    })
  }
  return { baselinePath, tolerance, results, missingMetrics }
}

/** Assemble the combined gate outcome for a report. */
export function buildGateOutcome(
  thresholds: readonly ThresholdResult[],
  baseline: BaselineComparisonOutcome | null
): GateOutcome {
  const failures: string[] = []
  for (const result of thresholds) {
    if (!result.passed) {
      const { metric, operator, value } = result.threshold
      if (result.actual === null) {
        failures.push(`threshold ${metric}${operator}${value}: metric was not computed by this run`)
      } else {
        failures.push(
          `threshold ${metric}${operator}${value} failed (actual ${result.actual.toFixed(4)})`
        )
      }
    }
  }
  if (baseline !== null) {
    for (const result of baseline.results) {
      if (!result.passed) {
        failures.push(
          `baseline regression on ${result.metric}: ${result.current.toFixed(4)} < ` +
            `${result.baseline.toFixed(4)} (tolerance ${baseline.tolerance})`
        )
      }
    }
    for (const metric of baseline.missingMetrics) {
      failures.push(`baseline metric ${metric} was not computed by this run`)
    }
  }
  const mode: GateOutcome['mode'] =
    thresholds.length > 0 && baseline !== null
      ? 'both'
      : thresholds.length > 0
        ? 'thresholds'
        : baseline !== null
          ? 'baseline'
          : 'none'
  return {
    mode,
    passed: failures.length === 0,
    thresholds,
    baseline,
    failures,
  }
}

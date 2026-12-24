/**
 * CI quality gates: threshold checks over an {@link Evaluation} that turn
 * metric numbers into a binary ship / do-not-ship decision with a report
 * oriented around the CLI exit code.
 *
 * @module gate
 */

import { EvalError } from './dataset.js'
import type { Evaluation } from './runner.js'

/** A threshold requirement on a single metric. */
export interface Threshold {
  /** Minimum allowed value (inclusive). */
  min?: number
  /** Maximum allowed value (inclusive) — for "lower is better" metrics. */
  max?: number
}

/** One violated requirement. */
export interface GateFailure {
  /** The system that failed. */
  system: string
  /** The metric that failed, e.g. `'recall@10'` or `'mrr'`. */
  metric: string
  /** The observed value (`NaN` when the metric was not reported at all). */
  value: number
  /** Human-readable requirement, e.g. `'recall@10 >= 0.5'`. */
  requirement: string
}

/** Gate verdict: passed plus every failure with full context. */
export interface GateResult {
  /** True when no requirement was violated. */
  passed: boolean
  /** Every violated requirement, in threshold declaration order. */
  failures: GateFailure[]
}

/**
 * Threshold-based quality gate over evaluation metrics.
 *
 * Metric names are the keys of {@link SystemResult.metrics} —
 * `'recall@10'`, `'precision@5'`, `'ndcg@10'`, `'mrr'`, `'map'`, or any
 * custom metric a caller computed into the evaluation. Every system in the
 * evaluation is checked against every threshold; the gate passes only when
 * all systems satisfy all requirements.
 *
 * A threshold on a metric the evaluation does not report **fails** with
 * `value: NaN` — a typo'd metric name must never pass silently.
 *
 * @example
 * ```ts
 * const gate = new QualityGate({ 'recall@10': { min: 0.5 }, mrr: { min: 0.6 } })
 * const result = gate.check(evaluation)
 * if (!result.passed) process.exitCode = 1
 * ```
 */
export class QualityGate {
  private readonly thresholds: Record<string, Threshold>

  /**
   * @throws {@link EvalError} if a metric name is empty, a threshold has no
   * bound, a bound is not finite, or `min > max`.
   */
  constructor(thresholds: Record<string, Threshold>) {
    for (const [metric, threshold] of Object.entries(thresholds)) {
      if (metric === '') throw new EvalError('QualityGate: metric name must not be empty')
      const hasMin = threshold.min !== undefined
      const hasMax = threshold.max !== undefined
      if (!hasMin && !hasMax) {
        throw new EvalError(`QualityGate: threshold for "${metric}" needs a min and/or max`)
      }
      if (hasMin && !Number.isFinite(threshold.min)) {
        throw new EvalError(`QualityGate: min for "${metric}" must be a finite number`)
      }
      if (hasMax && !Number.isFinite(threshold.max)) {
        throw new EvalError(`QualityGate: max for "${metric}" must be a finite number`)
      }
      if (hasMin && hasMax && threshold.min! > threshold.max!) {
        throw new EvalError(`QualityGate: min > max for "${metric}"`)
      }
    }
    this.thresholds = { ...thresholds }
  }

  /** The configured thresholds (deep copy — mutating it never affects the gate). */
  get thresholdsSpec(): Record<string, Threshold> {
    const copy: Record<string, Threshold> = {}
    for (const [metric, threshold] of Object.entries(this.thresholds)) {
      copy[metric] = { ...threshold }
    }
    return copy
  }

  /**
   * Check an evaluation. Failures are ordered by threshold declaration
   * order, then system order, so reports are stable across runs.
   */
  check(evaluation: Evaluation): GateResult {
    const failures: GateFailure[] = []
    for (const [metric, threshold] of Object.entries(this.thresholds)) {
      for (const system of evaluation.systems) {
        const value = system.metrics[metric]
        if (value === undefined) {
          failures.push({
            system: system.systemId,
            metric,
            value: Number.NaN,
            requirement: `metric "${metric}" must be reported (not present in evaluation)`,
          })
          continue
        }
        if (threshold.min !== undefined && value < threshold.min) {
          failures.push({
            system: system.systemId,
            metric,
            value,
            requirement: `${metric} >= ${threshold.min}`,
          })
        }
        if (threshold.max !== undefined && value > threshold.max) {
          failures.push({
            system: system.systemId,
            metric,
            value,
            requirement: `${metric} <= ${threshold.max}`,
          })
        }
      }
    }
    return { passed: failures.length === 0, failures }
  }
}

function formatValue(value: number): string {
  return Number.isNaN(value) ? 'n/a' : value.toFixed(4)
}

/**
 * Render a {@link GateResult} as a human-readable report. The last line
 * always names the exit code the CLI should use: 0 on pass, 1 on failure.
 *
 * @example
 * ```text
 * Quality gate: FAIL — 1 failure
 *
 *   bm25  recall@10 = 0.4167  (required recall@10 >= 0.5000)
 *
 * Exit code: 1
 * ```
 */
export function formatGateReport(result: GateResult): string {
  if (result.passed) {
    return ['Quality gate: PASS', '', 'All systems satisfy all thresholds.', 'Exit code: 0'].join(
      '\n'
    )
  }

  const lines = [`Quality gate: FAIL — ${result.failures.length} failure(s)`, '']
  for (const failure of result.failures) {
    const requirement = failure.requirement.replace(
      /(>=|<=)\s*(-?\d+(?:\.\d+)?)/,
      (_m, op: string, num: string) => `${op} ${Number(num).toFixed(4)}`
    )
    lines.push(
      `  ${failure.system}  ${failure.metric} = ${formatValue(failure.value)}  (required ${requirement})`
    )
  }
  lines.push('', 'Exit code: 1')
  return lines.join('\n')
}

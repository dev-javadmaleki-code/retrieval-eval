/**
 * Run-to-run report diffs (spec F).
 *
 * `diffReports` compares the aggregate means of two evaluation reports: shared
 * metrics get a delta (absolute and relative), metrics appearing in only one
 * report are listed as added/removed. `identical` means "same metric sets and
 * same means" — byte-level reproducibility is guaranteed separately by the
 * report builders and pinned by a property test.
 */
import type { EvaluationReport, MetricDiff, ReportDiff } from '../core/types.js'

export function diffReports(baseline: EvaluationReport, current: EvaluationReport): ReportDiff {
  const baselineKeys = new Set(Object.keys(baseline.aggregate))
  const currentKeys = new Set(Object.keys(current.aggregate))

  const metrics: MetricDiff[] = []
  const added: string[] = []
  const removed: string[] = []
  let allEqual = true

  for (const key of Object.keys(baseline.aggregate)) {
    if (!currentKeys.has(key)) {
      removed.push(key)
      allEqual = false
      metrics.push({
        metric: key,
        baseline: baseline.aggregate[key]?.summary.mean ?? null,
        current: null,
        delta: null,
        relativeDelta: null,
      })
      continue
    }
    const baselineMean = baseline.aggregate[key]?.summary.mean as number
    const currentMean = current.aggregate[key]?.summary.mean as number
    const delta = currentMean - baselineMean
    if (delta !== 0) allEqual = false
    metrics.push({
      metric: key,
      baseline: baselineMean,
      current: currentMean,
      delta,
      relativeDelta: baselineMean === 0 ? null : delta / Math.abs(baselineMean),
    })
  }
  for (const key of Object.keys(current.aggregate)) {
    if (!baselineKeys.has(key)) {
      added.push(key)
      allEqual = false
      metrics.push({
        metric: key,
        baseline: null,
        current: current.aggregate[key]?.summary.mean ?? null,
        delta: null,
        relativeDelta: null,
      })
    }
  }

  return {
    metrics,
    added,
    removed,
    identical: allEqual && added.length === 0 && removed.length === 0,
  }
}

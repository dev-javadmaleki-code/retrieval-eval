import { describe, expect, it } from 'vitest'
import { ExecutionError } from '../../src/core/errors.js'
import type { EvaluationReport } from '../../src/core/types.js'
import { buildEvaluationReport } from '../../src/reporting/report.js'
import {
  buildGateOutcome,
  compareAgainstBaseline,
  evaluateThresholds,
  parseThreshold,
} from '../../src/thresholds.js'
import { evaluate } from '../../src/evaluate.js'
import { HAND_CALCULATED_GOLDEN, HAND_CALCULATED_TRACE } from '../fixtures/hand-calculated.js'

const config = {
  metrics: [{ name: 'ndcg', k: 3 }, { name: 'mrr' }, { name: 'recall', k: 3 }] as const,
  seed: 42,
  resamples: 500,
  confidenceLevel: 0.95,
  minSampleCount: 30,
  onMissingTrace: 'error',
  onUnknownTraceQuery: 'error',
} as const

const result = evaluate(
  { records: HAND_CALCULATED_GOLDEN, source: null, name: null },
  { records: HAND_CALCULATED_TRACE, source: null, name: null },
  config
)
const report: EvaluationReport = buildEvaluationReport(result)

describe('parseThreshold', () => {
  it('parses specs with optional whitespace and normalizes metric keys', () => {
    expect(parseThreshold('ndcg@3>=0.4')).toEqual({ metric: 'ndcg@3', operator: '>=', value: 0.4 })
    expect(parseThreshold('ndcg@3 >= 0.4')).toEqual({
      metric: 'ndcg@3',
      operator: '>=',
      value: 0.4,
    })
    expect(parseThreshold('recall@3 <= 0.9')).toEqual({
      metric: 'recall@3',
      operator: '<=',
      value: 0.9,
    })
  })

  it('rejects malformed specs with precise messages', () => {
    const invalid = ['', 'ndcg@3', 'ndcg@3>0.4', 'ndcg@3>=abc', 'unknown@3>=0.4', 'recall>=0.4']
    for (const spec of invalid) {
      expect(() => parseThreshold(spec), spec).toThrow(ExecutionError)
    }
    expect(() => parseThreshold('ndcg@3>0.4')).toThrow("expected '<metric>>=<value>'")
  })
})

describe('evaluateThresholds', () => {
  it('compares means with >= and <= and reports misses', () => {
    const thresholds = [
      parseThreshold('ndcg@3>=0.4'),
      parseThreshold('ndcg@3<=0.4'),
      parseThreshold('mrr>=0.9'),
      // valid metric that this run did not compute → unverifiable (actual null)
      parseThreshold('recall@3>=0.1'),
    ]
    const results = evaluateThresholds(thresholds, {
      'ndcg@3': 0.4068783634,
      mrr: 0.5833333333333334,
    })
    expect(results.map((entry) => entry.passed)).toEqual([true, false, false, false])
    expect(results[3]?.actual).toBeNull()
    expect(results[0]?.actual).toBeCloseTo(0.4068783634, 9)
  })
})

describe('compareAgainstBaseline', () => {
  it('fails metrics that regressed beyond the tolerance', () => {
    const outcome = compareAgainstBaseline(report, result, 0.05, 'baseline.json')
    // Current run matches the baseline (it is the same numbers) → all pass.
    expect(outcome.results.map((entry) => entry.passed)).toEqual([true, true, true])
    expect(outcome.missingMetrics).toEqual([])
    expect(outcome.tolerance).toBe(0.05)
    expect(outcome.baselinePath).toBe('baseline.json')

    const weaker = {
      ...result,
      aggregate: result.aggregate.map((metric) =>
        metric.key === 'ndcg@3' ? { ...metric, summary: { ...metric.summary, mean: 0.2 } } : metric
      ),
    }
    const regressed = compareAgainstBaseline(report, weaker, 0.05, null)
    const ndcgEntry = regressed.results.find((entry) => entry.metric === 'ndcg@3')
    expect(ndcgEntry?.passed).toBe(false)
    expect(ndcgEntry?.delta).toBeCloseTo(0.2 - 0.4068783634, 9)
    expect(regressed.results.find((entry) => entry.metric === 'mrr')?.passed).toBe(true)
  })

  it('counts baseline metrics missing from the current run as unverifiable', () => {
    // a current run that only computed mrr (narrow the aggregate itself)
    const restricted = {
      ...result,
      aggregate: result.aggregate.filter((metric) => metric.key === 'mrr'),
    }
    const outcome = compareAgainstBaseline(report, restricted, 0, null)
    expect([...outcome.missingMetrics].sort()).toEqual(['ndcg@3', 'recall@3'])
    expect(outcome.results.map((entry) => entry.metric)).toEqual(['mrr'])
  })

  it('rejects negative or non-finite tolerances', () => {
    expect(() => compareAgainstBaseline(report, result, -0.1, null)).toThrow(ExecutionError)
    expect(() => compareAgainstBaseline(report, result, Number.NaN, null)).toThrow(ExecutionError)
  })
})

describe('buildGateOutcome', () => {
  it('assembles failures from thresholds and baseline into a verdict', () => {
    const thresholdResults = evaluateThresholds([parseThreshold('mrr>=0.9')], {
      mrr: 0.5833333333333334,
    })
    const gate = buildGateOutcome(thresholdResults, null)
    expect(gate.mode).toBe('thresholds')
    expect(gate.passed).toBe(false)
    expect(gate.failures[0]).toContain('mrr>=0.9 failed')

    const passing = buildGateOutcome(
      evaluateThresholds([parseThreshold('mrr>=0.5')], { mrr: 0.5833333333333334 }),
      null
    )
    expect(passing.passed).toBe(true)
    expect(passing.failures).toEqual([])
  })

  it('derives the gate mode from its inputs', () => {
    const baseline = compareAgainstBaseline(report, result, 0, 'b.json')
    expect(buildGateOutcome([], baseline).mode).toBe('baseline')
    const both = buildGateOutcome(
      evaluateThresholds([parseThreshold('mrr>=0.5')], { mrr: 0.6 }),
      baseline
    )
    expect(both.mode).toBe('both')
    expect(buildGateOutcome([], null).mode).toBe('none')
  })

  it('reports missing-metric threshold failures explicitly', () => {
    const gate = buildGateOutcome(
      evaluateThresholds([parseThreshold('map@5>=0.2')], { mrr: 0.5 }),
      null
    )
    expect(gate.passed).toBe(false)
    expect(gate.failures[0]).toContain('metric was not computed by this run')
  })
})

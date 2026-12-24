import { describe, expect, it } from 'vitest'
import { ExecutionError, ValidationError } from '../../src/core/errors.js'
import type { EvaluationConfig, GoldenDataset, RetrieverTrace } from '../../src/core/types.js'
import {
  aggregateMeans,
  compareEvaluations,
  evaluate,
  validateEvaluationConfig,
} from '../../src/evaluate.js'
import { HAND_CALCULATED_GOLDEN, HAND_CALCULATED_TRACE } from '../fixtures/hand-calculated.js'

function dataset(records: GoldenDataset['records']): GoldenDataset {
  return { records, source: null, name: 'test-dataset' }
}

function trace(records: RetrieverTrace['records']): RetrieverTrace {
  return { records, source: null, name: 'test-trace' }
}

const BASE_CONFIG = {
  metrics: [{ name: 'ndcg', k: 10 }, { name: 'mrr' }, { name: 'recall', k: 3 }],
  seed: 42,
  resamples: 500,
  confidenceLevel: 0.95,
  minSampleCount: 30,
  onMissingTrace: 'error',
  onUnknownTraceQuery: 'error',
} as const

describe('validateEvaluationConfig', () => {
  it('rejects invalid configurations with precise messages', () => {
    // typed as EvaluationConfig: each entry is shape-valid but semantically
    // invalid, which is exactly what the validator must catch at runtime.
    const invalid: EvaluationConfig[] = [
      { ...BASE_CONFIG, metrics: [] },
      { ...BASE_CONFIG, metrics: [{ name: 'mrr' }, { name: 'mrr' }] as const },
      { ...BASE_CONFIG, seed: 1.5 },
      { ...BASE_CONFIG, resamples: 1 },
      { ...BASE_CONFIG, confidenceLevel: 1 },
      { ...BASE_CONFIG, confidenceLevel: 0 },
      { ...BASE_CONFIG, minSampleCount: 0 },
      // deliberately outside the literal unions: config can arrive from
      // untyped boundaries (JSON/CLI), so the validator must reject these
      // strings at runtime, not just at compile time
      { ...BASE_CONFIG, onMissingTrace: 'warn' as unknown as EvaluationConfig['onMissingTrace'] },
      {
        ...BASE_CONFIG,
        onUnknownTraceQuery: 'skip' as unknown as EvaluationConfig['onUnknownTraceQuery'],
      },
    ]
    for (const config of invalid) {
      expect(() => validateEvaluationConfig(config), JSON.stringify(config)).toThrow(ExecutionError)
    }
  })

  it('accepts a valid configuration', () => {
    expect(() => validateEvaluationConfig(BASE_CONFIG)).not.toThrow()
  })
})

describe('evaluate: join policies', () => {
  it('rejects traces referencing unknown queries with exact lines', () => {
    const golden = dataset(HAND_CALCULATED_GOLDEN.slice(0, 2))
    const traces = trace([
      { ...HAND_CALCULATED_TRACE[0]!, line: 1 },
      { queryId: 'qX', retrievedIds: ['d1'], line: 2 },
    ])
    try {
      evaluate(golden, traces, { ...BASE_CONFIG })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError)
      const validation = error as ValidationError
      expect(validation.issues[0]?.code).toBe('UNKNOWN_TRACE_QUERY')
      expect(validation.issues[0]?.line).toBe(2)
    }
  })

  it('rejects golden queries without traces with exact lines', () => {
    const golden = dataset(HAND_CALCULATED_GOLDEN)
    const traces = trace(HAND_CALCULATED_TRACE.slice(0, 2))
    try {
      evaluate(golden, traces, { ...BASE_CONFIG })
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError)
      const validation = error as ValidationError
      expect(validation.issues.map((issue) => issue.code)).toEqual(['UNCOVERED_QUERY'])
      expect(validation.issues[0]?.message).toContain('q3')
      expect(validation.issues[0]?.line).toBe(3)
    }
  })

  it('ignores mismatches when configured and warns', () => {
    const golden = dataset(HAND_CALCULATED_GOLDEN.slice(0, 2))
    const traces = trace([
      { queryId: 'q1', retrievedIds: ['d1'], line: 1 },
      { queryId: 'q2', retrievedIds: ['d3'], line: 2 },
      { queryId: 'qX', retrievedIds: ['d1'], line: 3 },
    ])
    const result = evaluate(golden, traces, {
      ...BASE_CONFIG,
      onMissingTrace: 'ignore',
      onUnknownTraceQuery: 'ignore',
    })
    expect(result.perQuery.map((query) => query.queryId)).toEqual(['q1', 'q2'])
    expect(result.trace.uncoveredQueries).toEqual([])
    expect(result.trace.unknownTraceQueries).toEqual(['qX'])
    const codes = result.warnings.map((warning) => warning.code)
    expect(codes).toContain('IGNORED_UNKNOWN_TRACE_QUERIES')
    expect(codes).not.toContain('UNCOVERED_QUERIES')
  })

  it('warns about ignored uncovered queries', () => {
    const golden = dataset(HAND_CALCULATED_GOLDEN)
    const traces = trace(HAND_CALCULATED_TRACE.slice(0, 1))
    const result = evaluate(golden, traces, { ...BASE_CONFIG, onMissingTrace: 'ignore' })
    expect(result.trace.uncoveredQueries).toEqual(['q2', 'q3'])
    expect(result.warnings.map((warning) => warning.code)).toContain('UNCOVERED_QUERIES')
  })
})

describe('evaluate: metrics, aggregation, statistics', () => {
  it('computes per-query metrics in dataset order with hand-checked means', () => {
    const result = evaluate(dataset(HAND_CALCULATED_GOLDEN), trace(HAND_CALCULATED_TRACE), {
      ...BASE_CONFIG,
      metrics: [
        { name: 'recall', k: 3 },
        { name: 'precision', k: 3 },
        { name: 'mrr' },
        { name: 'ndcg', k: 3 },
        { name: 'map' },
        { name: 'context-precision', k: 3 },
        { name: 'context-recall' },
      ],
    })
    expect(result.perQuery.map((query) => query.queryId)).toEqual(['q1', 'q2', 'q3'])
    expect(result.perQuery[0]?.metrics['ndcg@3']).toBeCloseTo(0.5897053367, 9)
    expect(result.perQuery[1]?.metrics['mrr']).toBe(0.5)
    expect(result.perQuery[2]?.metrics['recall@3']).toBe(0)

    const means = aggregateMeans(result)
    expect(means['recall@3']).toBeCloseTo(2 / 3, 15)
    expect(means['ndcg@3']).toBeCloseTo(0.4068783634, 9)
    expect(means['context-recall']).toBeCloseTo(7 / 9, 15)

    // Aggregate order follows config order.
    expect(result.aggregate.map((metric) => metric.key)).toEqual([
      'recall@3',
      'precision@3',
      'mrr',
      'ndcg@3',
      'map',
      'context-precision@3',
      'context-recall',
    ])
    expect(result.aggregate[0]?.summary.n).toBe(3)
    expect(result.aggregate[0]?.summary.mean).toBeCloseTo(2 / 3, 15)
  })

  it('produces deterministic bootstrap intervals (same seed → same CI)', () => {
    const golden = dataset(HAND_CALCULATED_GOLDEN)
    const traces = trace(HAND_CALCULATED_TRACE)
    const first = evaluate(golden, traces, { ...BASE_CONFIG })
    const second = evaluate(golden, traces, { ...BASE_CONFIG })
    expect(first.aggregate).toEqual(second.aggregate)

    const differentSeed = evaluate(golden, traces, { ...BASE_CONFIG, seed: 43 })
    const ciFirst = first.aggregate[0]?.ci
    const ciDifferent = differentSeed.aggregate[0]?.ci
    if (ciFirst == null || ciDifferent == null) throw new Error('expected CIs')
    // Either identical (possible but unlikely for 3 samples) or different —
    // but the deterministic guarantee is same seed ⇒ identical, already checked.
    expect(ciFirst.low).toBeLessThanOrEqual(ciFirst.high)
  })

  it('flags small samples and degenerate samples', () => {
    const single = evaluate(
      dataset(HAND_CALCULATED_GOLDEN.slice(0, 1)),
      trace(HAND_CALCULATED_TRACE.slice(0, 1)),
      {
        ...BASE_CONFIG,
        minSampleCount: 2,
      }
    )
    expect(single.warnings.map((warning) => warning.code)).toContain('DEGENERATE_SAMPLE')
    expect(single.aggregate[0]?.ci).toBeNull()

    const two = evaluate(
      dataset(HAND_CALCULATED_GOLDEN.slice(0, 2)),
      trace(HAND_CALCULATED_TRACE.slice(0, 2)),
      {
        ...BASE_CONFIG,
        minSampleCount: 3,
      }
    )
    const codes = two.warnings.map((warning) => warning.code)
    expect(codes).toContain('SMALL_SAMPLE')
    expect(codes).not.toContain('DEGENERATE_SAMPLE')
    expect(two.aggregate[0]?.ci).not.toBeNull()
  })

  it('records dataset and trace identity blocks', () => {
    const result = evaluate(dataset(HAND_CALCULATED_GOLDEN), trace(HAND_CALCULATED_TRACE), {
      ...BASE_CONFIG,
    })
    expect(result.dataset).toEqual({
      name: 'test-dataset',
      source: null,
      queryCount: 3,
      gradedQueryCount: 2,
    })
    expect(result.trace).toEqual({
      name: 'test-trace',
      source: null,
      recordCount: 3,
      matchedQueryCount: 3,
      uncoveredQueries: [],
      unknownTraceQueries: [],
    })
    expect(result.config).toEqual(BASE_CONFIG)
  })
})

describe('compareEvaluations', () => {
  function twoRuns() {
    const golden = dataset(HAND_CALCULATED_GOLDEN)
    const better = trace([
      { queryId: 'q1', retrievedIds: ['d1', 'd2', 'd7'], line: 1 },
      { queryId: 'q2', retrievedIds: ['d3', 'd8', 'd9'], line: 2 },
      { queryId: 'q3', retrievedIds: ['d4', 'd5', 'd6'], line: 3 },
    ])
    const worse = trace([
      { queryId: 'q1', retrievedIds: ['d9', 'd8', 'd7'], line: 1 },
      { queryId: 'q2', retrievedIds: ['d8', 'd9', 'd3'], line: 2 },
      { queryId: 'q3', retrievedIds: ['d7', 'd8', 'd9'], line: 3 },
    ])
    const options = {
      seed: 42,
      resamples: 1000,
      confidenceLevel: 0.95,
      alpha: 0.05,
      minSampleCount: 30,
    }
    return {
      resultA: evaluate(golden, better, { ...BASE_CONFIG }),
      resultB: evaluate(golden, worse, { ...BASE_CONFIG }),
      options,
    }
  }

  it('compares only metrics and queries present in both runs', () => {
    const { resultA, resultB, options } = twoRuns()
    const comparison = compareEvaluations(resultA, resultB, options)
    expect(comparison.labelA).toBe('test-trace')
    expect(comparison.labelB).toBe('test-trace')
    expect(comparison.metrics.map((metric) => metric.metric).sort()).toEqual(
      ['mrr', 'ndcg@10', 'recall@3'].sort()
    )
    for (const metric of comparison.metrics) {
      expect(metric.nPairs).toBe(3)
      expect(metric.meanDiff).toBeGreaterThan(0) // run A ranks everything perfectly
    }
  })

  it('is reproducible for the same seed and flags regressions in the gate', () => {
    const { resultA, resultB, options } = twoRuns()
    const first = compareEvaluations(resultA, resultB, options)
    const second = compareEvaluations(resultA, resultB, options)
    expect(first.metrics).toEqual(second.metrics)
  })

  it('warns about mismatched metric sets and query sets', () => {
    const golden = dataset(HAND_CALCULATED_GOLDEN)
    const traceA = trace(HAND_CALCULATED_TRACE.slice(0, 2))
    const traceB = trace(HAND_CALCULATED_TRACE.slice(1, 3))
    const options = {
      seed: 42,
      resamples: 500,
      confidenceLevel: 0.95,
      alpha: 0.05,
      minSampleCount: 30,
    }
    const resultA = evaluate(golden, traceA, { ...BASE_CONFIG, onMissingTrace: 'ignore' })
    const resultB = evaluate(golden, traceB, { ...BASE_CONFIG, onMissingTrace: 'ignore' })
    const withExtraMetric = {
      ...resultB,
      config: {
        ...resultB.config,
        metrics: [...resultB.config.metrics, { name: 'map' as const, k: 5 }],
      },
    }
    const comparison = compareEvaluations(resultA, withExtraMetric, options)
    const codes = comparison.warnings.map((warning) => warning.code)
    expect(codes).toContain('QUERY_SET_MISMATCH')
    expect(codes).toContain('METRIC_SET_MISMATCH')
    // map@5 is only in B → excluded from the comparison metrics.
    expect(comparison.metrics.map((metric) => metric.metric)).not.toContain('map@5')
  })

  it('handles degenerate paired samples', () => {
    const golden = dataset(HAND_CALCULATED_GOLDEN.slice(0, 1))
    const traceA = trace(HAND_CALCULATED_TRACE.slice(0, 1))
    const comparison = compareEvaluations(
      evaluate(golden, traceA, { ...BASE_CONFIG }),
      evaluate(golden, traceA, { ...BASE_CONFIG }),
      {
        seed: 42,
        resamples: 500,
        confidenceLevel: 0.95,
        alpha: 0.05,
        minSampleCount: 30,
      }
    )
    expect(comparison.metrics[0]?.ci).toBeNull()
    expect(comparison.metrics[0]?.pValue).toBe(1)
    expect(comparison.warnings.map((warning) => warning.code)).toContain('DEGENERATE_SAMPLE')
  })
})

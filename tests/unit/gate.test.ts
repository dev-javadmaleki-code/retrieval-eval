import { describe, expect, it } from 'vitest'
import { QualityGate, formatGateReport } from '../../src/gate.js'
import { evaluate, type Evaluation, type SystemResult } from '../../src/runner.js'
import { EvalError, parseDataset, parseRun } from '../../src/dataset.js'

function system(id: string, metrics: Record<string, number>): SystemResult {
  return { systemId: id, metrics, cis: {} }
}

function evaluation(...systems: SystemResult[]): Evaluation {
  return { kValues: [10], systems, perQuery: [] }
}

describe('QualityGate — construction', () => {
  it('accepts min, max and combined thresholds', () => {
    expect(
      () => new QualityGate({ mrr: { min: 0.5 }, p95ms: { max: 250 }, x: { min: 0, max: 1 } })
    ).not.toThrow()
  })

  it('rejects an empty metric name', () => {
    expect(() => new QualityGate({ '': { min: 0 } })).toThrow(EvalError)
  })

  it('rejects thresholds without any bound', () => {
    expect(() => new QualityGate({ mrr: {} })).toThrow(/needs a min and\/or max/)
  })

  it('rejects non-finite bounds', () => {
    expect(() => new QualityGate({ mrr: { min: Number.POSITIVE_INFINITY } })).toThrow(/finite/)
    expect(() => new QualityGate({ mrr: { max: Number.NaN } })).toThrow(/finite/)
  })

  it('rejects min > max', () => {
    expect(() => new QualityGate({ mrr: { min: 0.9, max: 0.1 } })).toThrow(/min > max/)
  })

  it('exposes a copy of the thresholds', () => {
    const spec = { mrr: { min: 0.5 } }
    const gate = new QualityGate(spec)
    gate.thresholdsSpec['mrr']!.min = 0.9
    expect(gate.thresholdsSpec).toEqual({ mrr: { min: 0.5 } })
    expect(spec['mrr']?.min).toBe(0.5)
  })
})

describe('QualityGate — check', () => {
  it('passes when every system meets every min threshold (inclusive bounds)', () => {
    const gate = new QualityGate({ mrr: { min: 0.5 }, 'recall@10': { min: 0.4 } })
    const result = gate.check(
      evaluation(
        system('a', { mrr: 0.6, 'recall@10': 0.5 }),
        system('b', { mrr: 0.5, 'recall@10': 0.4 })
      )
    )
    expect(result.passed).toBe(true)
    expect(result.failures).toEqual([])
  })

  it('fails below a min threshold with value and requirement', () => {
    const gate = new QualityGate({ mrr: { min: 0.5 } })
    const result = gate.check(evaluation(system('bm25', { mrr: 0.4167 })))
    expect(result.passed).toBe(false)
    expect(result.failures).toEqual([
      { system: 'bm25', metric: 'mrr', value: 0.4167, requirement: 'mrr >= 0.5' },
    ])
  })

  it('fails above a max threshold (latency-like, lower-is-better metrics)', () => {
    const gate = new QualityGate({ p95LatencyMs: { max: 100 } })
    const result = gate.check(evaluation(system('vector', { p95LatencyMs: 120 })))
    expect(result.passed).toBe(false)
    expect(result.failures[0]?.requirement).toBe('p95LatencyMs <= 100')
    // inclusive upper bound: exactly 100 passes
    expect(gate.check(evaluation(system('ok', { p95LatencyMs: 100 }))).passed).toBe(true)
  })

  it('a threshold on a metric the evaluation does not report fails with NaN', () => {
    const gate = new QualityGate({ 'recall@10': { min: 0.5 } })
    const result = gate.check(evaluation(system('a', { mrr: 0.9 })))
    expect(result.passed).toBe(false)
    expect(result.failures[0]?.metric).toBe('recall@10')
    expect(result.failures[0]?.value).toBeNaN()
    expect(result.failures[0]?.requirement).toContain('must be reported')
  })

  it('lists failures across systems and metrics in declaration order', () => {
    const gate = new QualityGate({ mrr: { min: 0.6 }, 'recall@10': { min: 0.5 } })
    const result = gate.check(
      evaluation(
        system('a', { mrr: 0.7, 'recall@10': 0.4 }),
        system('b', { mrr: 0.5, 'recall@10': 0.3 }),
        system('c', { mrr: 0.9, 'recall@10': 0.8 })
      )
    )
    expect(result.passed).toBe(false)
    // threshold declaration order (mrr, recall@10), then system order
    expect(result.failures.map((f) => `${f.system}:${f.metric}`)).toEqual([
      'b:mrr',
      'a:recall@10',
      'b:recall@10',
    ])
  })

  it('an evaluation with no systems passes vacuously (nothing to check)', () => {
    const gate = new QualityGate({ mrr: { min: 0.5 } })
    expect(gate.check(evaluation()).passed).toBe(true)
  })

  it('end-to-end with evaluate(): inclusive bound passes, stricter bound fails', () => {
    const dataset = parseDataset(
      [
        '{"queryId":"q1","query":"a","relevant":[{"docId":"d1","grade":1}]}',
        '{"queryId":"q2","query":"b","relevant":[{"docId":"d2","grade":1}]}',
      ].join('\n')
    )
    const results = parseRun('{"queryId":"q1","ranked":["d1"]}\n{"queryId":"q2","ranked":["x"]}\n')
    const ev = evaluate({ dataset, runs: [{ systemId: 'sys', results }] })
    // mean recall@1 = (1 + 0) / 2 = 0.5 — exactly at the inclusive bound
    expect(new QualityGate({ 'recall@1': { min: 0.5 } }).check(ev).passed).toBe(true)
    expect(new QualityGate({ 'recall@1': { min: 0.6 } }).check(ev).passed).toBe(false)
  })
})

describe('formatGateReport', () => {
  it('renders a passing verdict with exit code 0', () => {
    const text = formatGateReport({ passed: true, failures: [] })
    expect(text).toContain('Quality gate: PASS')
    expect(text).toContain('Exit code: 0')
  })

  it('renders each failure with system, metric, value and requirement', () => {
    const text = formatGateReport({
      passed: false,
      failures: [
        { system: 'bm25', metric: 'recall@10', value: 0.4167, requirement: 'recall@10 >= 0.5' },
        {
          system: 'vector',
          metric: 'p95LatencyMs',
          value: 120,
          requirement: 'p95LatencyMs <= 100',
        },
      ],
    })
    expect(text).toContain('Quality gate: FAIL — 2 failure(s)')
    expect(text).toContain('bm25  recall@10 = 0.4167')
    expect(text).toContain('(required recall@10 >= 0.5000)')
    expect(text).toContain('vector  p95LatencyMs = 120.0000')
    expect(text).toContain('(required p95LatencyMs <= 100.0000)')
    expect(text.trimEnd().endsWith('Exit code: 1')).toBe(true)
  })

  it('renders unreported metrics as n/a', () => {
    const text = formatGateReport({
      passed: false,
      failures: [
        {
          system: 'sys',
          metric: 'recall@10',
          value: Number.NaN,
          requirement: 'metric "recall@10" must be reported (not present in evaluation)',
        },
      ],
    })
    expect(text).toContain('recall@10 = n/a')
    expect(text).toContain('must be reported')
  })
})

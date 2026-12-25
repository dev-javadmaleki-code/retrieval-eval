/**
 * Contract tests: the public API surface of the package. These tests fail
 * whenever an exported symbol is removed, renamed or changes its documented
 * behavior — the guarantees downstream users build against.
 */
import { describe, expect, it } from 'vitest'
import * as retrievalEval from '../../src/index.js'
import {
  QualityGate,
  evaluate,
  hitRateAtK,
  mapScore,
  mulberry32,
  mrr,
  ndcgAtK,
  parseDataset,
  parseRun,
  recallAtK,
} from '../../src/index.js'

const DATASET_JSONL = [
  '{"queryId":"q1","query":"sqlite storage","relevant":[{"docId":"a","grade":3},{"docId":"b","grade":1}]}',
  '{"queryId":"q2","query":"hybrid search","relevant":[{"docId":"c","grade":2}]}',
].join('\n')

describe('public API surface', () => {
  it('exports the documented functions and classes', () => {
    expect(typeof evaluate).toBe('function')
    expect(typeof parseDataset).toBe('function')
    expect(typeof parseRun).toBe('function')
    expect(typeof QualityGate).toBe('function')
    expect(typeof recallAtK).toBe('function')
    expect(typeof ndcgAtK).toBe('function')
    expect(typeof mrr).toBe('function')
    expect(typeof mapScore).toBe('function')
    expect(typeof hitRateAtK).toBe('function')
    expect(typeof mulberry32).toBe('function')
    expect(typeof retrievalEval.bootstrapCI).toBe('function')
    expect(typeof retrievalEval.compareSystems).toBe('function')
    expect(typeof retrievalEval.pairedBootstrap).toBe('function')
    expect(typeof retrievalEval.markdownReport).toBe('function')
    expect(typeof retrievalEval.parseJsonl).toBe('function')
    expect(typeof retrievalEval.loadFile).toBe('function')
  })

  it('graded metrics agree with their documented examples', () => {
    const relevant = [
      { docId: 'a', grade: 3 },
      { docId: 'b', grade: 1 },
    ]
    // both relevant docs in the first two positions → perfect recall@2
    expect(recallAtK(['a', 'b', 'x'], relevant, 2)).toBe(1)
    // one of two → 0.5 (the docstring's own example)
    expect(recallAtK(['x', 'a', 'b'], relevant, 2)).toBe(0.5)
    // a perfect ranking is a perfect NDCG
    expect(ndcgAtK(['a', 'b'], relevant, 2)).toBeCloseTo(1, 12)
    // NDCG degrades when a highly relevant doc sinks
    expect(ndcgAtK(['b', 'x', 'a'], relevant, 3)).toBeLessThan(1)
    expect(mrr(['x', 'a'], relevant)).toBe(0.5)
    expect(mrr(['x', 'x', 'a'], relevant)).toBeCloseTo(1 / 3, 12)
    expect(
      mapScore([
        { ranked: ['a', 'x', 'b'], relevant },
        { ranked: ['a', 'b'], relevant },
      ])
    ).toBeGreaterThan(0)
  })

  it('parseDataset round-trips and rejects malformed rows with EvalError', () => {
    const dataset = parseDataset(DATASET_JSONL)
    expect(dataset).toHaveLength(2)
    expect(dataset[0]?.queryId).toBe('q1')
    expect(dataset[0]?.relevant[0]).toEqual({ docId: 'a', grade: 3 })
    expect(() => parseDataset('{"queryId":"q1","query":"dup"}')).toThrow(retrievalEval.EvalError)
    expect(() =>
      parseDataset('{"queryId":"q1","query":"x","relevant":[{"docId":"a","grade":0}]}')
    ).not.toThrow() // grade 0 is the documented exclusion marker
  })

  it('parseRun accepts ranked runs and evaluate produces the aggregate contract', () => {
    const dataset = parseDataset(DATASET_JSONL)
    const results = parseRun(
      ['{"queryId":"q1","ranked":["a","b","x"]}', '{"queryId":"q2","ranked":["c","y"]}'].join('\n')
    )
    const evaluation = evaluate(
      { dataset, runs: [{ systemId: 'baseline', results }] },
      { kValues: [2] }
    )
    expect(evaluation.systems).toHaveLength(1)
    const metrics = evaluation.systems[0]?.metrics
    expect(metrics?.['recall@2']).toBe(1)
    expect(metrics?.mrr).toBe(1)
    expect(metrics?.map).toBeCloseTo(1, 12)
  })

  it('QualityGate enforces thresholds and reports the failing metric', () => {
    const gate = new QualityGate({ 'recall@5': { min: 0.99 } })
    const pass = gate.check({
      systems: [{ systemId: 's', metrics: { 'recall@5': 1 } }],
    } as never)
    expect(pass.passed).toBe(true)
    const fail = gate.check({
      systems: [{ systemId: 's', metrics: { 'recall@5': 0.4 } }],
    } as never)
    expect(fail.passed).toBe(false)
    expect(fail.failures.some((f) => f.metric === 'recall@5')).toBe(true)
  })

  it('mulberry32 is a deterministic seeded PRNG', () => {
    const a = mulberry32(42)
    const b = mulberry32(42)
    const seqA = Array.from({ length: 5 }, () => a())
    const seqB = Array.from({ length: 5 }, () => b())
    expect(seqA).toEqual(seqB)
    for (const value of seqA) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
    }
  })
})

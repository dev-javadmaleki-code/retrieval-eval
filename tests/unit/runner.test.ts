import { describe, expect, it } from 'vitest'
import { evaluate, compareSystems } from '../../src/runner.js'
import { EvalError, type EvalCase, type RunResult } from '../../src/dataset.js'

// Shared dataset (3 queries, graded relevance):
//   q1: d1 = 2, d2 = 1
//   q2: d3 = 1
//   q3: d4 = 1, d5 = 1, d6 = 2
const dataset: EvalCase[] = [
  {
    queryId: 'q1',
    query: 'hybrid search',
    relevant: [
      { docId: 'd1', grade: 2 },
      { docId: 'd2', grade: 1 },
    ],
  },
  { queryId: 'q2', query: 'rerankers', relevant: [{ docId: 'd3', grade: 1 }] },
  {
    queryId: 'q3',
    query: 'chunking',
    relevant: [
      { docId: 'd4', grade: 1 },
      { docId: 'd5', grade: 1 },
      { docId: 'd6', grade: 2 },
    ],
  },
]

// System A covers every query.
const runA: RunResult[] = [
  { queryId: 'q1', ranked: ['d1', 'x', 'd2'] },
  { queryId: 'q2', ranked: ['y', 'd3'] },
  { queryId: 'q3', ranked: ['d4'] },
]

// System B is missing q3 entirely (zero-filled) and ranks differently.
const runB: RunResult[] = [
  { queryId: 'q1', ranked: ['x', 'd1', 'd2'] },
  { queryId: 'q2', ranked: ['d3'] },
]

function makeEvaluation() {
  return evaluate({
    dataset,
    runs: [
      { systemId: 'A', results: runA },
      { systemId: 'B', results: runB },
    ],
  })
}

describe('evaluate — structure', () => {
  it('default kValues are [1, 3, 5, 10]; custom values are respected', () => {
    expect(makeEvaluation().kValues).toEqual([1, 3, 5, 10])
    const custom = evaluate(
      { dataset, runs: [{ systemId: 'A', results: runA }] },
      { kValues: [1, 2] }
    )
    expect(custom.kValues).toEqual([1, 2])
    expect(Object.keys(custom.systems[0]?.metrics ?? {})).toContain('recall@2')
    expect(Object.keys(custom.systems[0]?.metrics ?? {})).not.toContain('recall@3')
  })

  it('perQuery has one row per system × dataset query, system-major', () => {
    const evaluation = makeEvaluation()
    expect(evaluation.perQuery.map((r) => `${r.systemId}:${r.queryId}`)).toEqual([
      'A:q1',
      'A:q2',
      'A:q3',
      'B:q1',
      'B:q2',
      'B:q3',
    ])
  })

  it('is deterministic: two runs of evaluate deep-equal', () => {
    expect(makeEvaluation()).toEqual(makeEvaluation())
  })

  it('run results for queryIds outside the dataset are ignored', () => {
    const evaluation = evaluate({
      dataset,
      runs: [{ systemId: 'A', results: [...runA, { queryId: 'q99', ranked: ['zz'] }] }],
    })
    expect(evaluation.perQuery).toHaveLength(3)
    expect(evaluation.systems[0]?.metrics).toEqual(makeEvaluationSingle().systems[0]?.metrics)
  })

  it('duplicate queryIds within a run (programmatic) — last occurrence wins', () => {
    const evaluation = evaluate({
      dataset: [{ queryId: 'q1', query: 'x', relevant: [{ docId: 'd1', grade: 1 }] }],
      runs: [
        {
          systemId: 'A',
          results: [
            { queryId: 'q1', ranked: ['d1'] },
            { queryId: 'q1', ranked: ['x'] },
          ],
        },
      ],
    })
    expect(evaluation.perQuery[0]?.metrics['recall@1']).toBe(0)
  })
})

function makeEvaluationSingle() {
  return evaluate({ dataset, runs: [{ systemId: 'A', results: runA }] })
}

describe('evaluate — metric values match manual computation', () => {
  it('system A aggregate metrics (hand-computed)', () => {
    const a = makeEvaluation().systems[0]
    expect(a?.systemId).toBe('A')
    // recall@1: q1 = 1/2 (d1 top-1), q2 = 0 ('y' top-1), q3 = 1/3 (d4 top-1) → 5/18
    expect(a?.metrics['recall@1']).toBeCloseTo(5 / 18, 12)
    // precision@1: q1 = 1, q2 = 0, q3 = 1 → 2/3
    expect(a?.metrics['precision@1']).toBeCloseTo(2 / 3, 12)
    // hitRate@1: q1 = 1, q2 = 0, q3 = 1 → 2/3
    expect(a?.metrics['hitRate@1']).toBeCloseTo(2 / 3, 12)
    // ndcg@1: q1 = 2/2 = 1, q2 = 0, q3 = 1/2 (ideal grade 2) → 1/2
    expect(a?.metrics['ndcg@1']).toBeCloseTo(0.5, 12)
    // mrr: q1 = 1, q2 = 1/2, q3 = 1 → 5/6
    expect(a?.metrics['mrr']).toBeCloseTo(5 / 6, 12)
    // map: (5/6 + 1/2 + 1/3) / 3 = 5/9
    expect(a?.metrics['map']).toBeCloseTo(5 / 9, 12)
  })

  it('system A per-query metrics match the metric functions (q1)', () => {
    const row = makeEvaluation().perQuery.find((r) => r.systemId === 'A' && r.queryId === 'q1')
    expect(row?.metrics['mrr']).toBe(1)
    expect(row?.metrics['ap']).toBeCloseTo(5 / 6, 12)
    expect(row?.metrics['recall@3']).toBe(1)
    expect(row?.metrics['ndcg@3']).toBeCloseTo((2 / 1 + 1 / 2) / (2 / 1 + 1 / Math.log2(3)), 12)
  })

  it('per-query "ap" is renamed to system-level "map"', () => {
    const evaluation = makeEvaluation()
    const keys = Object.keys(evaluation.systems[0]?.metrics ?? {})
    expect(keys).toContain('map')
    expect(keys).not.toContain('ap')
    // per-query rows keep the "ap" name
    expect(Object.keys(evaluation.perQuery[0]?.metrics ?? {})).toContain('ap')
  })

  it('queries missing from a run count as zero rows', () => {
    const evaluation = makeEvaluation()
    const q3 = evaluation.perQuery.find((r) => r.systemId === 'B' && r.queryId === 'q3')
    expect(q3).toBeDefined()
    for (const value of Object.values(q3?.metrics ?? {})) {
      expect(value).toBe(0)
    }
    // B aggregates include the zero: mrr = (1/2 + 1 + 0) / 3 = 1/2
    expect(evaluation.systems[1]?.metrics['mrr']).toBeCloseTo(0.5, 12)
    // recall@1 = (0 + 1 + 0) / 3 = 1/3 — zero-fill drags the mean down
    expect(evaluation.systems[1]?.metrics['recall@1']).toBeCloseTo(1 / 3, 12)
    // map = (7/12 + 1 + 0) / 3
    expect(evaluation.systems[1]?.metrics['map']).toBeCloseTo(7 / 36 + 1 / 3, 12)
  })
})

describe('evaluate — confidence intervals', () => {
  it('every system metric has a CI with the same key set', () => {
    const evaluation = makeEvaluation()
    for (const system of evaluation.systems) {
      expect(Object.keys(system.cis).sort()).toEqual(Object.keys(system.metrics).sort())
    }
  })

  it('CI bounds are ordered low ≤ high', () => {
    for (const system of makeEvaluation().systems) {
      for (const [metric, ci] of Object.entries(system.cis)) {
        expect(ci.low, `${system.systemId} ${metric}`).toBeLessThanOrEqual(ci.high)
      }
    }
  })

  it('the mrr interval brackets the aggregate (deterministic seed)', () => {
    const a = makeEvaluation().systems[0]
    const ci = a?.cis['mrr']
    expect(ci).toBeDefined()
    expect(ci?.low).toBeLessThanOrEqual(5 / 6)
    expect(ci?.high).toBeGreaterThanOrEqual(5 / 6)
  })

  it('CIs are deterministic across evaluations (seeded by systemId)', () => {
    expect(makeEvaluation().systems[1]?.cis).toEqual(makeEvaluation().systems[1]?.cis)
  })
})

describe('evaluate — validation', () => {
  it('rejects an empty dataset', () => {
    expect(() => evaluate({ dataset: [], runs: [{ systemId: 'A', results: [] }] })).toThrow(
      /at least one case/
    )
  })

  it('rejects an empty runs list', () => {
    expect(() => evaluate({ dataset, runs: [] })).toThrow(/at least one system/)
  })

  it('rejects duplicate or empty systemIds', () => {
    expect(() =>
      evaluate({
        dataset,
        runs: [
          { systemId: 'A', results: runA },
          { systemId: 'A', results: runB },
        ],
      })
    ).toThrow(/duplicate systemId "A"/)
    expect(() => evaluate({ dataset, runs: [{ systemId: '', results: runA }] })).toThrow(
      /non-empty systemId/
    )
  })

  it('rejects duplicate dataset queryIds', () => {
    const dup: EvalCase[] = [...dataset, { ...dataset[0]! }]
    expect(() => evaluate({ dataset: dup, runs: [{ systemId: 'A', results: runA }] })).toThrow(
      /duplicate queryId "q1"/
    )
  })

  it('rejects invalid kValues', () => {
    const run = { systemId: 'A', results: runA }
    expect(() => evaluate({ dataset, runs: [run] }, { kValues: [] })).toThrow(EvalError)
    expect(() => evaluate({ dataset, runs: [run] }, { kValues: [0] })).toThrow(/integers >= 1/)
    expect(() => evaluate({ dataset, runs: [run] }, { kValues: [1.5] })).toThrow(/integers >= 1/)
    expect(() => evaluate({ dataset, runs: [run] }, { kValues: [1, 1] })).toThrow(/unique/)
  })

  it('rejects malformed dataset cases (programmatic input is validated too)', () => {
    const bad = [{ queryId: 'q1', query: 'x', relevant: [{ docId: 'd', grade: -1 }] }]
    expect(() => evaluate({ dataset: bad, runs: [{ systemId: 'A', results: runA }] })).toThrow(
      /grade/
    )
  })
})

describe('compareSystems', () => {
  it('compares two systems per metric over aligned per-query rows', () => {
    const evaluation = makeEvaluation()
    const result = compareSystems(
      evaluation.systems[0]!,
      evaluation.systems[1]!,
      evaluation.perQuery
    )
    expect(Object.keys(result)).toContain('mrr')
    const mrr = result['mrr']!
    expect(mrr.wins + mrr.ties + mrr.losses).toBe(2000)
    // A mrr = [1, 0.5, 1] vs B mrr = [0.5, 1, 0]: paired diffs [0.5, -0.5, 1]
    // mean diff = +1/3 → A wins most replicates
    expect(mrr.wins).toBeGreaterThan(mrr.losses)
  })

  it('is deterministic for a given seed', () => {
    const evaluation = makeEvaluation()
    const first = compareSystems(
      evaluation.systems[0]!,
      evaluation.systems[1]!,
      evaluation.perQuery
    )
    const second = compareSystems(
      evaluation.systems[0]!,
      evaluation.systems[1]!,
      evaluation.perQuery
    )
    expect(first).toEqual(second)
  })

  it('options.metrics restricts the comparison', () => {
    const evaluation = makeEvaluation()
    const result = compareSystems(
      evaluation.systems[0]!,
      evaluation.systems[1]!,
      evaluation.perQuery,
      { metrics: ['mrr'] }
    )
    expect(Object.keys(result)).toEqual(['mrr'])
  })

  it('a requested metric missing from either system throws', () => {
    const evaluation = makeEvaluation()
    expect(() =>
      compareSystems(evaluation.systems[0]!, evaluation.systems[1]!, evaluation.perQuery, {
        metrics: ['recall@99'],
      })
    ).toThrow(/not reported by both/)
  })

  it('mismatched query coverage throws', () => {
    const evaluation = makeEvaluation()
    const rows = evaluation.perQuery.filter(
      (r) => r.systemId === 'B' && r.queryId !== 'q3' // B now covers only 2 queries
    )
    expect(() =>
      compareSystems(evaluation.systems[0]!, evaluation.systems[1]!, [
        ...evaluation.perQuery.filter((r) => r.systemId === 'A'),
        ...rows,
      ])
    ).toThrow(/different query sets/)
  })

  it('a system with no rows throws', () => {
    const evaluation = makeEvaluation()
    expect(() => compareSystems(evaluation.systems[0]!, evaluation.systems[1]!, [])).toThrow(
      /no per-query rows/
    )
  })
})

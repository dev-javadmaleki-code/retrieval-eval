import { describe, expect, it } from 'vitest'
import {
  averagePrecision,
  hitRateAtK,
  mapScore,
  metricsForCase,
  mrr,
  ndcgAtK,
  precisionAtK,
  recallAtK,
} from '../../src/metrics.js'
import type { RelevantDoc } from '../../src/dataset.js'

const rel = (docId: string, grade = 1): RelevantDoc => ({ docId, grade })

describe('recallAtK (partial hits)', () => {
  // 4 relevant docs (d1..d4); ranked hits d1 at rank 2 and d3 at rank 4.
  const relevant = [rel('d1'), rel('d2'), rel('d3'), rel('d4')]
  const ranked = ['x', 'd1', 'y', 'd3']

  it('counts hits within the cutoff over all relevant docs', () => {
    // recall@4 = |{d1, d3}| / |{d1..d4}| = 2/4 = 0.5
    expect(recallAtK(ranked, relevant, 4)).toBeCloseTo(0.5, 12)
    // recall@2 = 1/4 (only d1 within top-2)
    expect(recallAtK(ranked, relevant, 2)).toBeCloseTo(0.25, 12)
    // recall@1 = 0 ('x' at rank 1)
    expect(recallAtK(ranked, relevant, 1)).toBe(0)
  })

  it('a cutoff beyond the ranking covers the whole ranking', () => {
    // recall@10 = 2/4 — ranked has length 4, same two hits
    expect(recallAtK(ranked, relevant, 10)).toBeCloseTo(0.5, 12)
  })

  it('grade 0 judgments never count as relevant', () => {
    const graded = [rel('d1', 0), rel('d2', 1)]
    // relevant set = {d2}; ranked top-2 = [d1, d2] → 1/1
    expect(recallAtK(['d1', 'd2'], graded, 2)).toBe(1)
  })

  it('returns 0 with no relevant docs, empty ranking, or k < 1', () => {
    expect(recallAtK(ranked, [], 4)).toBe(0)
    expect(recallAtK([], relevant, 4)).toBe(0)
    expect(recallAtK(ranked, relevant, 0)).toBe(0)
  })

  it('non-integer k truncates toward zero', () => {
    expect(recallAtK(ranked, relevant, 2.9)).toBeCloseTo(recallAtK(ranked, relevant, 2), 12)
  })
})

describe('duplicate docIds in a ranking', () => {
  // Found by the property suite: a run listing the same document twice used
  // to count it twice and pushed recall/AP/NDCG above 1.
  const relevant = [rel('d2')]

  it('counts a repeated doc once, at its first rank, in every metric', () => {
    expect(recallAtK(['d2', 'd2'], relevant, 2)).toBe(1) // used to be 2
    expect(precisionAtK(['d2', 'd2'], relevant, 2)).toBe(0.5) // used to be 1
    expect(averagePrecision(['d2', 'd2'], relevant)).toBe(1) // used to be 2
    expect(ndcgAtK(['d2', 'd2'], relevant, 2)).toBeCloseTo(1, 12) // used to be > 1
    // a repeat inside the window does not promote later docs into it
    expect(recallAtK(['d2', 'd2', 'd3'], [rel('d2'), rel('d3')], 2)).toBe(0.5)
  })

  it('keeps every metricsForCase value within [0, 1]', () => {
    const metrics = metricsForCase(['d2', 'd2'], relevant, [1, 2, 10])
    for (const value of Object.values(metrics)) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
  })
})

describe('precisionAtK', () => {
  const relevant = [rel('d1'), rel('d2'), rel('d3'), rel('d4')]
  const ranked = ['x', 'd1', 'y', 'd3']

  it('divides hits by the requested cutoff k', () => {
    // precision@4 = 2/4 (d1, d3 in top-4)
    expect(precisionAtK(ranked, relevant, 4)).toBeCloseTo(0.5, 12)
    // precision@2 = 1/2 (d1 in top-2)
    expect(precisionAtK(ranked, relevant, 2)).toBeCloseTo(0.5, 12)
    // precision@1 = 0/1
    expect(precisionAtK(ranked, relevant, 1)).toBe(0)
  })

  it('pads with non-hits when the ranking is shorter than k', () => {
    // precision@10 = 2/10 — returning fewer docs cannot inflate precision
    expect(precisionAtK(ranked, relevant, 10)).toBeCloseTo(0.2, 12)
    expect(precisionAtK(['d1'], relevant, 5)).toBeCloseTo(0.2, 12)
  })

  it('returns 0 for empty ranking, no relevant, or k < 1', () => {
    expect(precisionAtK([], relevant, 5)).toBe(0)
    expect(precisionAtK(ranked, [], 5)).toBe(0)
    expect(precisionAtK(ranked, relevant, 0)).toBe(0)
  })
})

describe('hitRateAtK', () => {
  const relevant = [rel('d1'), rel('d2')]
  const ranked = ['x', 'd1', 'd2']

  it('is 1 when any relevant doc is within the cutoff, else 0', () => {
    expect(hitRateAtK(ranked, relevant, 1)).toBe(0)
    expect(hitRateAtK(ranked, relevant, 2)).toBe(1)
    expect(hitRateAtK(ranked, relevant, 3)).toBe(1)
    expect(hitRateAtK(['z', 'z2'], relevant, 2)).toBe(0)
  })

  it('returns 0 for empty ranking or k < 1', () => {
    expect(hitRateAtK([], relevant, 3)).toBe(0)
    expect(hitRateAtK(ranked, relevant, 0)).toBe(0)
  })
})

describe('mrr', () => {
  it('first hit at rank 3 → 1/3', () => {
    expect(mrr(['x', 'y', 'd1'], [rel('d1')])).toBeCloseTo(1 / 3, 12)
  })

  it('no hit → 0', () => {
    expect(mrr(['x', 'y'], [rel('d1')])).toBe(0)
  })

  it('hit at rank 1 → 1', () => {
    expect(mrr(['d1', 'x'], [rel('d1')])).toBe(1)
  })

  it('grade 0 doc at rank 1 is not a hit', () => {
    expect(mrr(['d1', 'd2'], [rel('d1', 0), rel('d2')])).toBeCloseTo(1 / 2, 12)
  })

  it('empty ranking or no relevant → 0', () => {
    expect(mrr([], [rel('d1')])).toBe(0)
    expect(mrr(['d1'], [])).toBe(0)
  })
})

describe('averagePrecision', () => {
  it('sums precision at each hit, divided by the number of relevant docs', () => {
    // relevant = {d1, d2}; hits at rank 1 (precision 1/1) and rank 3
    // (precision 2/3): AP = (1/1 + 2/3) / 2 = 5/6 ≈ 0.8333
    expect(averagePrecision(['d1', 'x', 'd2'], [rel('d1'), rel('d2')])).toBeCloseTo(5 / 6, 12)
  })

  it('single relevant doc at rank 3 → 1/3', () => {
    expect(averagePrecision(['x', 'x', 'd3'], [rel('d3')])).toBeCloseTo(1 / 3, 12)
  })

  it('perfect ranking → 1', () => {
    expect(averagePrecision(['d1', 'd2'], [rel('d1'), rel('d2')])).toBe(1)
  })

  it('no hit or no relevant → 0', () => {
    expect(averagePrecision(['x'], [rel('d1')])).toBe(0)
    expect(averagePrecision(['d1'], [])).toBe(0)
  })
})

describe('mapScore', () => {
  it('means average precision over cases (two cases)', () => {
    // case 1: AP = (1/1 + 2/3) / 2 = 5/6
    const case1 = { ranked: ['d1', 'x', 'd2'], relevant: [rel('d1'), rel('d2')] }
    // case 2: AP = (1/3) / 1 = 1/3
    const case2 = { ranked: ['x', 'x', 'd3'], relevant: [rel('d3')] }
    // MAP = (5/6 + 1/3) / 2 = 7/12 ≈ 0.5833
    expect(mapScore([case1, case2])).toBeCloseTo(7 / 12, 12)
  })

  it('empty case list → 0', () => {
    expect(mapScore([])).toBe(0)
  })
})

describe('ndcgAtK (graded)', () => {
  // Worked example, computed by hand:
  //
  //   relevant grades: d1 = 3, d2 = 2, d3 = 1
  //   ranked (k = 5):  [d2, x, d1, y, d3]
  //
  //   DCG@5  = Σ grade_i / log2(i + 1) over judged docs in the top 5:
  //            rank 1: d2 (grade 2) → 2 / log2(2)  = 2 / 1        = 2
  //            rank 3: d1 (grade 3) → 3 / log2(4)  = 3 / 2        = 1.5
  //            rank 5: d3 (grade 1) → 1 / log2(6)  = 1 / 2.584963 = 0.386853
  //            DCG  = 2 + 1.5 + 0.386853 = 3.886853
  //
  //   IDCG@5 = ideal ordering of ALL grades [3, 2, 1], truncated at k = 5:
  //            rank 1: 3 / log2(2) = 3
  //            rank 2: 2 / log2(3) = 2 / 1.584963 = 1.261860
  //            rank 3: 1 / log2(4) = 0.5
  //            IDCG = 3 + 1.261860 + 0.5 = 4.761860
  //
  //   NDCG@5 = 3.886853 / 4.761860 ≈ 0.816247
  const relevant = [rel('d1', 3), rel('d2', 2), rel('d3', 1)]
  const ranked = ['d2', 'x', 'd1', 'y', 'd3']

  it('full worked example (grades [3,2,1], grade-2 doc ranked first)', () => {
    const dcg = 2 / 1 + 3 / 2 + 1 / Math.log2(6) // 3.886853
    const idcg = 3 / 1 + 2 / Math.log2(3) + 1 / 2 // 4.761860
    expect(ndcgAtK(ranked, relevant, 5)).toBeCloseTo(dcg / idcg, 12)
    expect(ndcgAtK(ranked, relevant, 5)).toBeCloseTo(0.816246, 5)
  })

  it('k truncates both DCG and IDCG (k = 3)', () => {
    // DCG@3  = 2/1 + 3/2                    = 3.5        (d3 falls outside)
    // IDCG@3 = 3/1 + 2/log2(3) + 1/log2(4)  = 4.761860   (all three grades fit)
    const dcg = 2 / 1 + 3 / 2
    const idcg = 3 / 1 + 2 / Math.log2(3) + 1 / 2
    expect(ndcgAtK(ranked, relevant, 3)).toBeCloseTo(dcg / idcg, 12)
  })

  it('IDCG truncation at k = 2 (ideal list longer than cutoff)', () => {
    // DCG@2  = 2/1 + 0             = 2        (x at rank 2 is unjudged)
    // IDCG@2 = 3/1 + 2/log2(3)     = 4.261860 (grade 1 dropped)
    expect(ndcgAtK(['d2', 'x'], relevant, 2)).toBeCloseTo(2 / (3 + 2 / Math.log2(3)), 12)
  })

  it('ideal ordering scores exactly 1', () => {
    expect(ndcgAtK(['d1', 'd2', 'd3'], relevant, 3)).toBe(1)
    expect(ndcgAtK(['d1', 'd2', 'd3'], relevant, 10)).toBe(1)
  })

  it('grade-0 judgments contribute zero gain and never displace real grades', () => {
    // relevant {d1: 0, d2: 1}; ranked [d1, d2]:
    //   DCG  = 0/log2(2) + 1/log2(3) = 0.630930
    //   IDCG = ideal [1, 0]          = 1 + 0 = 1
    const graded = [rel('d1', 0), rel('d2', 1)]
    expect(ndcgAtK(['d1', 'd2'], graded, 2)).toBeCloseTo(1 / Math.log2(3), 12)
  })

  it('no relevant docs (IDCG = 0) → 0, including all grade-0 judgments', () => {
    expect(ndcgAtK(ranked, [], 5)).toBe(0)
    expect(ndcgAtK(['d1'], [rel('d1', 0)], 5)).toBe(0)
  })

  it('unjudged docs only → 0; empty ranked → 0; k < 1 → 0', () => {
    expect(ndcgAtK(['x', 'y', 'z'], relevant, 3)).toBe(0)
    expect(ndcgAtK([], relevant, 3)).toBe(0)
    expect(ndcgAtK(ranked, relevant, 0)).toBe(0)
  })

  it('ranked longer than k only counts the top-k slice', () => {
    // [d2, x] within k = 2 — same as the k = 2 case above
    expect(ndcgAtK([...ranked, 'd1', 'd3'], relevant, 2)).toBeCloseTo(
      2 / (3 + 2 / Math.log2(3)),
      12
    )
  })
})

describe('metricsForCase', () => {
  it('exposes @k metrics per cutoff plus mrr and ap (default cutoffs)', () => {
    const metrics = metricsForCase(['d1', 'x'], [rel('d1'), rel('d2')])
    expect(Object.keys(metrics)).toEqual([
      'recall@1',
      'recall@3',
      'recall@5',
      'recall@10',
      'precision@1',
      'precision@3',
      'precision@5',
      'precision@10',
      'hitRate@1',
      'hitRate@3',
      'hitRate@5',
      'hitRate@10',
      'ndcg@1',
      'ndcg@3',
      'ndcg@5',
      'ndcg@10',
      'mrr',
      'ap',
    ])
  })

  it('values match the individual metric functions', () => {
    const ranked = ['x', 'd1']
    const relevant = [rel('d1', 2), rel('d2', 1)]
    const metrics = metricsForCase(ranked, relevant, [2])
    expect(metrics['recall@2']).toBe(recallAtK(ranked, relevant, 2))
    expect(metrics['precision@2']).toBe(precisionAtK(ranked, relevant, 2))
    expect(metrics['hitRate@2']).toBe(hitRateAtK(ranked, relevant, 2))
    expect(metrics['ndcg@2']).toBe(ndcgAtK(ranked, relevant, 2))
    expect(metrics['mrr']).toBe(mrr(ranked, relevant))
    expect(metrics['ap']).toBe(averagePrecision(ranked, relevant))
  })

  it('custom kValues replace the defaults', () => {
    const metrics = metricsForCase(['d1'], [rel('d1')], [1, 2])
    expect(Object.keys(metrics)).toContain('recall@2')
    expect(Object.keys(metrics)).not.toContain('recall@3')
  })
})

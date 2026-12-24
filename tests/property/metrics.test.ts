/**
 * Property-based tests (fast-check): metric laws that must hold for every
 * input, not just curated examples. Generators produce arbitrary judged
 * corpora from a small doc-id universe so ranked lists and judgment sets
 * overlap naturally (realistic hits and misses, duplicate ids in rankings).
 */
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { formatJsonl, parseDataset, parseRun } from '../../src/dataset.js'
import { mrr, metricsForCase, ndcgAtK, recallAtK } from '../../src/metrics.js'
import { bootstrapCI } from '../../src/stats.js'

const DOC_ID = fc.integer({ min: 0, max: 40 }).map((n) => `d${n}`)

/** Judged set: unique doc ids, grades 1–3 (0 = irrelevant exclusion, keep > 0). */
const relevantArb = fc.uniqueArray(
  fc.record({ docId: DOC_ID, grade: fc.integer({ min: 1, max: 3 }) }),
  { selector: (entry) => entry.docId }
)

/** Arbitrary ranking: any docs from the universe, in any order, with repeats. */
const rankedArb = fc.array(DOC_ID, { maxLength: 12 })

/** Judged set with at least one entry (for properties that need a judgment). */
const nonEmptyRelevantArb = fc.uniqueArray(
  fc.record({ docId: DOC_ID, grade: fc.integer({ min: 1, max: 3 }) }),
  { selector: (entry) => entry.docId, minLength: 1 }
)

describe('metric properties', () => {
  it('every per-query metric lies in [0, 1]', () => {
    fc.assert(
      fc.property(rankedArb, relevantArb, (ranked, relevant) => {
        const metrics = metricsForCase(ranked, relevant, [1, 3, 5, 10])
        for (const value of Object.values(metrics)) {
          expect(value).toBeGreaterThanOrEqual(0)
          expect(value).toBeLessThanOrEqual(1)
        }
      })
    )
  })

  it('recall is monotone non-decreasing in k', () => {
    fc.assert(
      fc.property(rankedArb, relevantArb, (ranked, relevant) => {
        for (let k = 1; k < 10; k++) {
          expect(recallAtK(ranked, relevant, k)).toBeLessThanOrEqual(
            recallAtK(ranked, relevant, k + 1)
          )
        }
      })
    )
  })

  it('grading in descending relevance order yields perfect NDCG at every k', () => {
    fc.assert(
      fc.property(nonEmptyRelevantArb, (relevant) => {
        const ideal = [...relevant]
          .sort((a, b) => b.grade - a.grade || (a.docId < b.docId ? -1 : 1))
          .map((entry) => entry.docId)
        for (const k of [1, 3, 5, 10]) {
          expect(ndcgAtK(ideal, relevant, k)).toBeCloseTo(1, 12)
        }
        expect(recallAtK(ideal, relevant, relevant.length)).toBe(1)
      })
    )
  })

  it('mrr is 1 when the top result is judged relevant, and lies in (0, 1] on any hit', () => {
    fc.assert(
      fc.property(rankedArb, relevantArb, (ranked, relevant) => {
        const first = ranked[0]
        if (first !== undefined && relevant.some((entry) => entry.docId === first)) {
          expect(mrr(ranked, relevant)).toBe(1)
        }
        // range only asserted when a judged doc actually appears in the ranking
        const hasHit = ranked.some((id) => relevant.some((entry) => entry.docId === id))
        const value = mrr(ranked, relevant)
        if (hasHit) {
          expect(value).toBeGreaterThan(0)
          expect(value).toBeLessThanOrEqual(1)
        }
      })
    )
  })

  it('permuting the tail beyond k leaves recall@k unchanged', () => {
    fc.assert(
      fc.property(rankedArb, relevantArb, (ranked, relevant) => {
        const k = 4
        if (ranked.length <= k) return
        const head = ranked.slice(0, k)
        const tail = ranked.slice(k)
        // ranked.length > k guarantees a non-empty tail
        const rotated = [...head, ...tail.slice(1), tail[0]!]
        expect(recallAtK(rotated, relevant, k)).toBe(recallAtK(ranked, relevant, k))
      })
    )
  })
})

describe('parser properties', () => {
  const caseArb = fc
    .uniqueArray(fc.integer({ min: 0, max: 999 }), { minLength: 1, maxLength: 20 })
    .chain((ids) =>
      fc.array(relevantArb, { minLength: ids.length, maxLength: ids.length }).map((relevants) =>
        ids.map((id, i) => ({
          queryId: `q${id}`,
          query: `query ${id}`,
          relevant: relevants[i] ?? [],
        }))
      )
    )

  it('datasets round-trip through formatJsonl → parseDataset', () => {
    fc.assert(
      fc.property(caseArb, (cases) => {
        expect(parseDataset(formatJsonl(cases))).toEqual(cases)
      })
    )
  })

  it('runs round-trip through formatJsonl → parseRun', () => {
    fc.assert(
      fc.property(caseArb, (cases) => {
        const rows = cases.map((c) => ({
          queryId: c.queryId,
          ranked: c.relevant.map((r) => r.docId),
        }))
        expect(parseRun(formatJsonl(rows))).toEqual(rows)
      })
    )
  })
})

describe('statistics properties', () => {
  it('bootstrapCI is seed-deterministic, ordered, and bounded by the samples', () => {
    // metric magnitudes (≥ 0.001): subnormal doubles can invert percentile
    // bounds by one ulp — outside the value range this library ever sees
    const samplesArb = fc.array(fc.double({ min: 0.001, max: 1, noNaN: true }), {
      minLength: 2,
      maxLength: 50,
    })
    fc.assert(
      fc.property(samplesArb, fc.integer({ min: 0, max: 999 }), (samples, seed) => {
        const options = { resamples: 200, seed }
        const first = bootstrapCI(samples, options)
        const second = bootstrapCI(samples, options)
        expect(second).toEqual(first) // same seed → identical interval
        expect(first.low).toBeLessThanOrEqual(first.high)
        // resample means are averages of the samples, so bounds stay inside
        // the sample range up to floating-point rounding (sum/n can round one
        // ulp above the maximum sample — a convex combination, not a sample)
        const min = Math.min(...samples)
        const max = Math.max(...samples)
        const tolerance = 1e-12
        expect(first.low).toBeGreaterThanOrEqual(min - tolerance)
        expect(first.high).toBeLessThanOrEqual(max + tolerance)
      })
    )
  })
})

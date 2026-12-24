import { describe, expect, it } from 'vitest'
import { ExecutionError } from '../../src/core/errors.js'
import {
  bootstrapMeanCI,
  createRng,
  mulberry32,
  pairedBootstrapComparison,
  quantile,
  splitmix32,
  summarize,
} from '../../src/core/statistics.js'

describe('seeded PRNG (mulberry32 + splitmix32)', () => {
  it('produces the documented reference outputs (pinned constants)', () => {
    // These values are the reference output of the algorithm as documented
    // in src/core/statistics.ts. They pin the implementation against
    // accidental changes to the mixing constants.
    expect(splitmix32(42)).toBe(551831576)
    const rng = createRng(42)
    expect(rng()).toBeCloseTo(0.4777817412, 10)
    expect(rng()).toBeCloseTo(0.6772579707, 10)
    expect(rng()).toBeCloseTo(0.5981040478, 10)
    expect(rng()).toBeCloseTo(0.3190901913, 10)
    expect(rng()).toBeCloseTo(0.5291802159, 10)

    const zero = createRng(0)
    expect(zero()).toBeCloseTo(0.6789431223, 10)
    expect(zero()).toBeCloseTo(0.121781748, 10)
  })

  it('createRng(seed) equals mulberry32(splitmix32(seed))', () => {
    const a = createRng(1234)
    const b = mulberry32(splitmix32(1234))
    for (let i = 0; i < 100; i++) expect(a()).toBe(b())
  })

  it('is deterministic: same seed, same sequence', () => {
    const first = createRng(7)
    const second = createRng(7)
    const firstValues = Array.from({ length: 1000 }, () => first())
    const secondValues = Array.from({ length: 1000 }, () => second())
    expect(firstValues).toEqual(secondValues)
  })

  it('different seeds produce different streams', () => {
    const a = createRng(1)
    const b = createRng(2)
    const aValues = Array.from({ length: 50 }, () => a())
    const bValues = Array.from({ length: 50 }, () => b())
    expect(aValues).not.toEqual(bValues)
  })

  it('returns floats in [0, 1) and splitmix32 returns uint32 values', () => {
    const rng = createRng(99)
    for (let i = 0; i < 10_000; i++) {
      const value = rng()
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
    }
    for (const seed of [0, 1, 42, 0x7fffffff, -1, -123456]) {
      const scrambled = splitmix32(seed)
      expect(Number.isInteger(scrambled)).toBe(true)
      expect(scrambled).toBeGreaterThanOrEqual(0)
      expect(scrambled).toBeLessThanOrEqual(0xffffffff)
    }
  })

  it('is roughly uniform (mean of 100k draws near 0.5)', () => {
    const rng = createRng(2024)
    let sum = 0
    const draws = 100_000
    for (let i = 0; i < draws; i++) sum += rng()
    const mean = sum / draws
    expect(mean).toBeGreaterThan(0.49)
    expect(mean).toBeLessThan(0.51)
  })
})

describe('quantile (Hyndman & Fan type 7, linear interpolation)', () => {
  it('computes hand-checked interpolated quantiles', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5) // h = 1.5 → between 2 and 3
    expect(quantile([10, 20], 0.25)).toBe(12.5) // h = 0.25 → 10 + 0.25·(20−10)
    expect(quantile([1, 2, 3, 4, 5], 0.75)).toBe(4) // h = 3 → exact index
    expect(quantile([1, 2, 3, 4, 5], 0)).toBe(1)
    expect(quantile([1, 2, 3, 4, 5], 1)).toBe(5)
    expect(quantile([7], 0.9)).toBe(7)
  })

  it('requires a non-empty sample', () => {
    expect(() => quantile([], 0.5)).toThrow(ExecutionError)
  })
})

describe('summarize', () => {
  it('computes hand-checked descriptive statistics', () => {
    // Sample [1, 2, 3, 4]:
    //   mean = 2.5, median = 2.5, min = 1, max = 4
    //   sample variance = ((1.5)² + (0.5)² + (0.5)² + (1.5)²) / 3 = 5/3
    //   stddev = √(5/3) = 1.2909944487358056, sem = stddev / 2
    const summary = summarize([1, 2, 3, 4])
    expect(summary.n).toBe(4)
    expect(summary.mean).toBe(2.5)
    expect(summary.median).toBe(2.5)
    expect(summary.min).toBe(1)
    expect(summary.max).toBe(4)
    expect(summary.stddev).toBeCloseTo(1.2909944487358056, 15)
    expect(summary.sem).toBeCloseTo(0.6454972243679028, 15)
  })

  it('handles single-value samples (stddev and sem defined as 0)', () => {
    const summary = summarize([3.5])
    expect(summary).toEqual({ n: 1, mean: 3.5, median: 3.5, min: 3.5, max: 3.5, stddev: 0, sem: 0 })
  })

  it('requires a non-empty sample', () => {
    expect(() => summarize([])).toThrow(ExecutionError)
  })
})

describe('bootstrapMeanCI (percentile method)', () => {
  it('is reproducible: same seed, same interval', () => {
    const values = [0.1, 0.4, 0.35, 0.8, 0.55, 0.2, 0.9, 0.65, 0.3, 0.75]
    const first = bootstrapMeanCI(values, {
      resamples: 500,
      level: 0.95,
      rng: createRng(42),
    })
    const second = bootstrapMeanCI(values, {
      resamples: 500,
      level: 0.95,
      rng: createRng(42),
    })
    expect(first).toEqual(second)
  })

  it('different seeds typically produce different intervals', () => {
    const values = [0.1, 0.4, 0.35, 0.8, 0.55, 0.2, 0.9, 0.65, 0.3, 0.75]
    const first = bootstrapMeanCI(values, { resamples: 500, level: 0.95, rng: createRng(1) })
    const second = bootstrapMeanCI(values, { resamples: 500, level: 0.95, rng: createRng(2) })
    expect(first.low).not.toBe(second.low)
  })

  it('collapses to the value itself for a constant sample', () => {
    const ci = bootstrapMeanCI([5, 5, 5, 5], { resamples: 100, level: 0.95, rng: createRng(3) })
    expect(ci.low).toBe(5)
    expect(ci.high).toBe(5)
    expect(ci.method).toBe('percentile')
    expect(ci.level).toBe(0.95)
    expect(ci.resamples).toBe(100)
  })

  it('matches the hand-derived interval for a two-point sample', () => {
    // Resampling [0, 1]: every resampled mean is in {0, 0.5, 1}; with B large,
    // the 2.5%/97.5% quantiles land inside the all-0 and all-1 blocks.
    const ci = bootstrapMeanCI([0, 1], { resamples: 2000, level: 0.95, rng: createRng(9) })
    expect(ci.low).toBe(0)
    expect(ci.high).toBe(1)
  })

  it('produces ordered intervals that track the mean', () => {
    const values = [0.05, 0.1, 0.15, 0.9, 0.95]
    const ci = bootstrapMeanCI(values, { resamples: 1000, level: 0.9, rng: createRng(11) })
    expect(ci.low).toBeLessThanOrEqual(ci.high)
    expect(ci.low).toBeLessThanOrEqual(0.95)
    expect(ci.high).toBeGreaterThanOrEqual(0.05)
  })

  it('rejects invalid options and degenerate samples', () => {
    const rng = createRng(1)
    expect(() => bootstrapMeanCI([1, 2], { resamples: 1, level: 0.95, rng })).toThrow(
      ExecutionError
    )
    expect(() => bootstrapMeanCI([1, 2], { resamples: 100, level: 1, rng })).toThrow(ExecutionError)
    expect(() => bootstrapMeanCI([1, 2], { resamples: 100, level: 0, rng })).toThrow(ExecutionError)
    expect(() => bootstrapMeanCI([1], { resamples: 100, level: 0.95, rng })).toThrow(ExecutionError)
    expect(() => bootstrapMeanCI([], { resamples: 100, level: 0.95, rng })).toThrow(ExecutionError)
  })
})

describe('pairedBootstrapComparison', () => {
  it('detects a constant improvement with the hand-derived p-value', () => {
    // A = [1,1,1,1] vs B = [0,0,0,0]: every resampled mean difference is 1.
    // p = 2 · (0 + 1)/(B + 1) = 2/(B+1); with B = 1999 → 0.001.
    const comparison = pairedBootstrapComparison('ndcg@10', [1, 1, 1, 1], [0, 0, 0, 0], {
      resamples: 1999,
      level: 0.95,
      alpha: 0.05,
      rng: createRng(42),
    })
    expect(comparison.meanDiff).toBe(1)
    expect(comparison.ci?.low).toBe(1)
    expect(comparison.ci?.high).toBe(1)
    expect(comparison.pValue).toBeCloseTo(2 / 2000, 15)
    expect(comparison.significant).toBe(true)
  })

  it('never reports significance for identical runs (p = 1)', () => {
    const values = [0.2, 0.5, 0.7, 0.9, 0.1, 0.35]
    const comparison = pairedBootstrapComparison('mrr', values, [...values], {
      resamples: 500,
      level: 0.95,
      alpha: 0.05,
      rng: createRng(7),
    })
    expect(comparison.meanDiff).toBe(0)
    expect(comparison.pValue).toBe(1)
    expect(comparison.significant).toBe(false)
  })

  it('uses the same resampled indices for both runs (paired design)', () => {
    // Per-query differences are all ≈ 0.1, so the interval collapses onto the
    // constant difference; reproducibility requires identical resample indices.
    const a = [0.9, 0.3, 0.9, 0.3]
    const b = [0.8, 0.2, 0.8, 0.2]
    const first = pairedBootstrapComparison('map', a, b, {
      resamples: 300,
      level: 0.95,
      alpha: 0.05,
      rng: createRng(5),
    })
    const second = pairedBootstrapComparison('map', a, b, {
      resamples: 300,
      level: 0.95,
      alpha: 0.05,
      rng: createRng(5),
    })
    expect(first).toEqual(second)
    expect(first.meanDiff).toBeCloseTo(0.1, 12)
    expect(first.ci?.low).toBeCloseTo(0.1, 12)
    expect(first.ci?.high).toBeCloseTo(0.1, 12)
    expect(first.significant).toBe(true)
  })

  it('handles degenerate samples (n < 2) without an interval', () => {
    const comparison = pairedBootstrapComparison('mrr', [0.5], [0.4], {
      resamples: 100,
      level: 0.95,
      alpha: 0.05,
      rng: createRng(1),
    })
    expect(comparison.nPairs).toBe(1)
    expect(comparison.meanDiff).toBeCloseTo(0.1, 15)
    expect(comparison.ci).toBeNull()
    expect(comparison.pValue).toBe(1)
    expect(comparison.significant).toBe(false)
  })

  it('rejects misaligned samples and invalid options', () => {
    const rng = createRng(1)
    expect(() =>
      pairedBootstrapComparison('mrr', [1, 2], [1], {
        resamples: 100,
        level: 0.95,
        alpha: 0.05,
        rng,
      })
    ).toThrow(ExecutionError)
    expect(() =>
      pairedBootstrapComparison('mrr', [1, 2], [1, 2], {
        resamples: 10,
        level: 0.95,
        alpha: 1,
        rng,
      })
    ).toThrow(ExecutionError)
    expect(() =>
      pairedBootstrapComparison('mrr', [1, 2], [1, 2], {
        resamples: 10,
        level: 0.95,
        alpha: 0,
        rng,
      })
    ).toThrow(ExecutionError)
  })

  it('p-values are never 0 (add-one correction)', () => {
    const a = [1, 1, 1, 1, 1, 1]
    const b = [0, 0, 0, 0, 0, 0]
    const comparison = pairedBootstrapComparison('ndcg@3', a, b, {
      resamples: 5000,
      level: 0.99,
      alpha: 0.05,
      rng: createRng(21),
    })
    expect(comparison.pValue).toBeGreaterThan(0)
    expect(comparison.pValue).toBeLessThanOrEqual(1)
  })
})

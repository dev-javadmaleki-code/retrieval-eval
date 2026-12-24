import { describe, expect, it } from 'vitest'
import { bootstrapCI, mean, mulberry32, pairedBootstrap, stddev } from '../../src/stats.js'
import { EvalError } from '../../src/dataset.js'

describe('mulberry32', () => {
  it('same seed → identical sequence', () => {
    const a = mulberry32(42)
    const b = mulberry32(42)
    for (let i = 0; i < 10; i++) {
      expect(a()).toBe(b())
    }
  })

  it('different seeds → different sequences', () => {
    expect(mulberry32(1)()).not.toBe(mulberry32(2)())
  })

  it('produces floats in [0, 1) and a non-degenerate spread', () => {
    const rand = mulberry32(7)
    const distinct = new Set<number>()
    for (let i = 0; i < 10_000; i++) {
      const v = rand()
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
      distinct.add(v)
    }
    expect(distinct.size).toBeGreaterThan(9_000)
  })

  it('normalizes non-integer and negative seeds deterministically', () => {
    const a = mulberry32(-1)
    const b = mulberry32(0xffffffff)
    expect(a()).toBe(b())
    expect(a()).toBe(b())
  })
})

describe('mean', () => {
  it('computes the arithmetic mean', () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5)
    expect(mean([5])).toBe(5)
    expect(mean([0.5, 0.25])).toBeCloseTo(0.375, 12)
  })

  it('returns 0 for an empty array', () => {
    expect(mean([])).toBe(0)
  })
})

describe('stddev', () => {
  it('computes the sample standard deviation (n - 1)', () => {
    // classic worked example: mean = 5, Σ(x-5)² = 32, s² = 32/7, s ≈ 2.138090
    expect(stddev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(Math.sqrt(32 / 7), 12)
  })

  it('returns 0 for fewer than two values', () => {
    expect(stddev([])).toBe(0)
    expect(stddev([4])).toBe(0)
  })
})

describe('bootstrapCI', () => {
  // symmetric, low-skew fixture: 1..10 repeated three times (mean 5.5)
  const values = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
  ]

  it('same seed → byte-identical bounds', () => {
    expect(bootstrapCI(values, { seed: 9 })).toEqual(bootstrapCI(values, { seed: 9 }))
  })

  it('estimate is the sample mean; n is the sample size', () => {
    const ci = bootstrapCI(values, { seed: 1 })
    expect(ci.estimate).toBe(mean(values))
    expect(ci.n).toBe(values.length)
  })

  it('the interval brackets the estimate for normal-ish data', () => {
    const ci = bootstrapCI(values, { seed: 3 })
    expect(ci.low).toBeLessThan(ci.estimate)
    expect(ci.high).toBeGreaterThan(ci.estimate)
    // and is tight relative to the data range [1, 10] (95% of the
    // resampled-mean spread, roughly ±2σ/√n)
    expect(ci.high - ci.low).toBeLessThan(2.5)
  })

  it('smaller alpha widens the interval', () => {
    const narrow = bootstrapCI(values, { seed: 5, alpha: 0.5 })
    const wide = bootstrapCI(values, { seed: 5, alpha: 0.01 })
    expect(narrow.high - narrow.low).toBeLessThan(wide.high - wide.low)
  })

  it('constant input → degenerate interval at that constant', () => {
    const ci = bootstrapCI([0.5, 0.5, 0.5], { seed: 11 })
    expect(ci).toEqual({ estimate: 0.5, low: 0.5, high: 0.5, n: 3 })
  })

  it('empty input → zeros with n = 0', () => {
    expect(bootstrapCI([], { seed: 1 })).toEqual({ estimate: 0, low: 0, high: 0, n: 0 })
  })

  it('rejects invalid n and alpha', () => {
    expect(() => bootstrapCI(values, { n: 0 })).toThrow(EvalError)
    expect(() => bootstrapCI(values, { n: 1.5 })).toThrow(EvalError)
    expect(() => bootstrapCI(values, { alpha: 0 })).toThrow(EvalError)
    expect(() => bootstrapCI(values, { alpha: 1 })).toThrow(EvalError)
    expect(() => bootstrapCI(values, { alpha: 1.5 })).toThrow(EvalError)
  })

  it('n = 1 draws a single replicate: bounds are both that resample mean', () => {
    const ci = bootstrapCI([0, 1], { n: 1, seed: 1 })
    expect(ci.n).toBe(2)
    expect(ci.low).toBe(ci.high)
  })
})

describe('pairedBootstrap', () => {
  it('obvious winner: wins ≫ losses and pValue < 0.05', () => {
    // constant paired shift of +3: every replicate has meanA > meanB
    const b = Array.from({ length: 20 }, (_, i) => i)
    const a = b.map((v, i) => (i === 5 ? v - 10 : v + 3))
    const result = pairedBootstrap(a, b, { seed: 1 })
    expect(result.wins).toBeGreaterThan(result.losses * 10)
    expect(result.pValue).toBeLessThan(0.05)
    expect(result.wins + result.ties + result.losses).toBe(2000)
  })

  it('all-winner case: pValue = 0', () => {
    const result = pairedBootstrap([10, 11], [0, 1], { seed: 2 })
    expect(result.wins).toBe(2000)
    expect(result.losses).toBe(0)
    expect(result.pValue).toBe(0)
  })

  it('identical arrays → all ties, pValue = 1', () => {
    const a = [0.3, 0.7, 0.5, 0.2, 0.9]
    const result = pairedBootstrap(a, [...a], { seed: 4 })
    expect(result.ties).toBe(2000)
    expect(result.wins).toBe(0)
    expect(result.losses).toBe(0)
    expect(result.pValue).toBe(1)
  })

  it('same seed → identical results', () => {
    const a = [0.9, 0.1, 0.5]
    const b = [0.4, 0.2, 0.8]
    expect(pairedBootstrap(a, b, { seed: 6 })).toEqual(pairedBootstrap(a, b, { seed: 6 }))
  })

  it('rejects mismatched or empty inputs and invalid n', () => {
    expect(() => pairedBootstrap([1, 2], [1])).toThrow(/equal length/)
    expect(() => pairedBootstrap([], [])).toThrow(/at least one pair/)
    expect(() => pairedBootstrap([1], [1], { n: 0 })).toThrow(EvalError)
  })
})

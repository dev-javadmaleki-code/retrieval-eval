/**
 * Statistical engine (spec E): deterministic PRNG, percentile bootstrap
 * confidence intervals, paired bootstrap comparisons, and summaries.
 *
 * ## Determinism
 *
 * All randomness comes from **mulberry32**, a small 32-bit PRNG in the public
 * domain (widely circulated via bryc's JavaScript PRNG collection). The raw
 * seed is first scrambled with **splitmix32** so that small/adjacent seeds
 * (0, 1, 2, …) still yield well-separated streams; the scrambling also
 * normalizes any integer to a uint32. Both algorithms are pure integer
 * arithmetic with `Math.imul`, so a given (seed, sample) pair produces
 * byte-identical results on every platform and Node version.
 *
 * Each aggregate metric is bootstrapped with a *fresh* `createRng(seed)`
 * stream, so a metric's interval depends only on its own values and the seed
 * — adding or removing other metrics never changes it.
 *
 * ## Intervals are not significance tests
 *
 * The bootstrap intervals describe the uncertainty of each *mean*. Two
 * intervals overlapping (or not) says nothing definitive about the
 * difference between runs: for that, use {@link pairedBootstrapComparison},
 * which resamples the per-query differences of a matched query set.
 */
import { ExecutionError } from './errors.js'
import type { BootstrapCI, PairedComparison, SummaryStatistics } from './types.js'

/* ------------------------------------------------------------------ *
 * Seeded PRNG
 * ------------------------------------------------------------------ */

/**
 * splitmix32 finalizer: scramble an integer to a well-distributed uint32.
 * Used purely to seed mulberry32 (golden-ratio increments avoid the weak
 * short streams that tiny seeds produce).
 */
export function splitmix32(seed: number): number {
  let state = seed | 0
  state = (state + 0x9e3779b9) | 0
  let scrambled = state ^ (state >>> 16)
  scrambled = Math.imul(scrambled, 0x21f0aaad)
  scrambled = scrambled ^ (scrambled >>> 15)
  scrambled = Math.imul(scrambled, 0x735a2d97)
  return (scrambled ^ (scrambled >>> 15)) >>> 0
}

/**
 * mulberry32: a 32-bit PRNG returning floats in [0, 1). Reference
 * implementation; output is pinned by unit tests so accidental changes to
 * the constants are caught.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The PRNG used by all bootstrap code: mulberry32 seeded via splitmix32. */
export function createRng(seed: number): () => number {
  return mulberry32(splitmix32(seed))
}

/* ------------------------------------------------------------------ *
 * Quantiles and summaries
 * ------------------------------------------------------------------ */

/**
 * Empirical quantile with linear interpolation (Hyndman & Fan "type 7", the
 * R default): index h = (n − 1)·p between adjacent order statistics.
 * `values` must be sorted ascending.
 */
export function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) throw new ExecutionError('quantile of an empty sample')
  if (sorted.length === 1) return sorted[0] as number
  if (p <= 0) return sorted[0] as number
  if (p >= 1) return sorted[sorted.length - 1] as number
  const h = (sorted.length - 1) * p
  const low = Math.floor(h)
  const high = Math.ceil(h)
  const lowValue = sorted[low] as number
  const highValue = sorted[high] as number
  return lowValue + (h - low) * (highValue - lowValue)
}

/** Descriptive statistics of a sample. `stddev` is the sample (n−1) version. */
export function summarize(values: readonly number[]): SummaryStatistics {
  if (values.length === 0) throw new ExecutionError('summary of an empty sample')
  let sum = 0
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const value of values) {
    sum += value
    if (value < min) min = value
    if (value > max) max = value
  }
  const n = values.length
  const mean = sum / n
  let variance = 0
  if (n > 1) {
    for (const value of values) variance += (value - mean) ** 2
    variance /= n - 1
  }
  const stddev = Math.sqrt(variance)
  return {
    n,
    mean,
    median: quantile(
      [...values].sort((a, b) => a - b),
      0.5
    ),
    min,
    max,
    stddev,
    sem: n > 1 ? stddev / Math.sqrt(n) : 0,
  }
}

/* ------------------------------------------------------------------ *
 * Bootstrap confidence intervals (percentile method)
 * ------------------------------------------------------------------ */

export interface BootstrapOptions {
  /** Resample count B ≥ 2. More resamples ⇒ tighter, more stable quantiles. */
  readonly resamples: number
  /** Confidence level in (0, 1), e.g. 0.95. */
  readonly level: number
  /** Source of randomness; use `createRng(seed)` for reproducibility. */
  readonly rng: () => number
}

function validateBootstrapOptions(options: BootstrapOptions): void {
  if (!Number.isSafeInteger(options.resamples) || options.resamples < 2) {
    throw new ExecutionError(`resamples must be an integer ≥ 2 (got ${options.resamples})`)
  }
  if (!(options.level > 0 && options.level < 1)) {
    throw new ExecutionError(`confidence level must be in (0, 1) (got ${options.level})`)
  }
}

/**
 * Percentile bootstrap CI for the mean: draw B resamples of size n with
 * replacement, take the mean of each, and report the α/2 and 1−α/2 empirical
 * quantiles of those means (α = 1 − level). Requires n ≥ 2; callers decide
 * how to report degenerate samples.
 */
export function bootstrapMeanCI(values: readonly number[], options: BootstrapOptions): BootstrapCI {
  validateBootstrapOptions(options)
  if (values.length < 2) {
    throw new ExecutionError('bootstrapMeanCI requires at least 2 values')
  }
  const n = values.length
  const rng = options.rng
  const means: number[] = new Array<number>(options.resamples)
  for (let b = 0; b < options.resamples; b++) {
    let sum = 0
    for (let i = 0; i < n; i++) {
      const index = Math.floor(rng() * n)
      sum += values[index] as number
    }
    means[b] = sum / n
  }
  means.sort((a, b) => a - b)
  const alpha = 1 - options.level
  return {
    level: options.level,
    resamples: options.resamples,
    method: 'percentile',
    low: quantile(means, alpha / 2),
    high: quantile(means, 1 - alpha / 2),
  }
}

/* ------------------------------------------------------------------ *
 * Paired bootstrap comparison
 * ------------------------------------------------------------------ */

export interface PairedBootstrapOptions extends BootstrapOptions {
  /** Significance level for the two-sided p-value, in (0, 1). */
  readonly alpha: number
}

/**
 * Paired bootstrap comparison of two runs over the *same* queries.
 *
 * For each of B resamples, one set of query indices is drawn and applied to
 * BOTH samples (that is what makes the comparison paired); the resampled mean
 * difference d̄* = mean(A*) − mean(B*) is collected. Returns:
 *
 * - the observed mean difference and its percentile bootstrap CI,
 * - a two-sided p-value computed from the fraction of resampled mean
 *   differences on each side of zero, with the add-one correction
 *   (p is never 0; see Phipson & Smyth 2010, cited in RESEARCH.md).
 *
 * When fewer than 2 pairs are available, `ci` is null, `pValue` is 1 and the
 * comparison is not significant — the caller attaches a DEGENERATE_SAMPLE
 * warning.
 */
export function pairedBootstrapComparison(
  metric: string,
  valuesA: readonly number[],
  valuesB: readonly number[],
  options: PairedBootstrapOptions
): PairedComparison {
  validateBootstrapOptions(options)
  if (!(options.alpha > 0 && options.alpha < 1)) {
    throw new ExecutionError(`alpha must be in (0, 1) (got ${options.alpha})`)
  }
  if (valuesA.length !== valuesB.length) {
    throw new ExecutionError(
      `paired comparison requires aligned samples (got ${valuesA.length} and ${valuesB.length} values)`
    )
  }
  const n = valuesA.length
  const meanA = mean(valuesA)
  const meanB = mean(valuesB)
  // The paired estimator is the mean of per-query differences, which is not
  // always bit-identical to meanA − meanB under floating-point rounding.
  const diffs: number[] = new Array<number>(n)
  for (let i = 0; i < n; i++) {
    diffs[i] = (valuesA[i] as number) - (valuesB[i] as number)
  }
  const meanDiff = mean(diffs)
  if (n < 2) {
    return {
      metric,
      nPairs: n,
      meanA,
      meanB,
      meanDiff,
      ci: null,
      pValue: 1,
      alpha: options.alpha,
      significant: false,
    }
  }

  const rng = options.rng
  const resampledMeans: number[] = new Array<number>(options.resamples)
  let countNonNegative = 0
  let countNonPositive = 0
  for (let b = 0; b < options.resamples; b++) {
    let sum = 0
    for (let i = 0; i < n; i++) {
      const index = Math.floor(rng() * n)
      sum += diffs[index] as number
    }
    const meanStar = sum / n
    resampledMeans[b] = meanStar
    if (meanStar >= 0) countNonNegative++
    if (meanStar <= 0) countNonPositive++
  }
  resampledMeans.sort((a, b) => a - b)
  const alpha = 1 - options.level
  const pGreaterThanZero = (countNonNegative + 1) / (options.resamples + 1)
  const pLessThanZero = (countNonPositive + 1) / (options.resamples + 1)
  const pValue = Math.min(1, 2 * Math.min(pGreaterThanZero, pLessThanZero))
  return {
    metric,
    nPairs: n,
    meanA,
    meanB,
    meanDiff,
    ci: {
      level: options.level,
      resamples: options.resamples,
      method: 'percentile',
      low: quantile(resampledMeans, alpha / 2),
      high: quantile(resampledMeans, 1 - alpha / 2),
    },
    pValue,
    alpha: options.alpha,
    significant: pValue < options.alpha,
  }
}

function mean(values: readonly number[]): number {
  let sum = 0
  for (const value of values) sum += value
  return values.length === 0 ? 0 : sum / values.length
}

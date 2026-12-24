/**
 * Seeded statistics for offline evaluation.
 *
 * Everything here is deterministic: every random procedure takes an integer
 * seed and uses the {@link mulberry32} PRNG, so a given seed reproduces the
 * exact same confidence bounds and p-values on every machine, every run.
 * That is what makes these procedures safe to use as CI quality gates —
 * a flaky gate is worse than no gate.
 *
 * @module stats
 */

import { EvalError } from './dataset.js'

/**
 * The mulberry32 PRNG: small, fast, good statistical quality for simulation.
 * Returns a function producing floats in `[0, 1)`. The same seed always
 * produces the same sequence.
 *
 * @example
 * ```ts
 * const rand = mulberry32(42)
 * rand() // 0.7311463... — same on every machine
 * ```
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Arithmetic mean. 0 for an empty array (an empty average is "no value",
 * not an error — callers gate on emptiness themselves).
 */
export function mean(values: number[]): number {
  if (values.length === 0) return 0
  let sum = 0
  for (const v of values) sum += v
  return sum / values.length
}

/**
 * Sample standard deviation (Bessel-corrected, `n - 1` denominator).
 * 0 for fewer than two values.
 */
export function stddev(values: number[]): number {
  if (values.length < 2) return 0
  const m = mean(values)
  let acc = 0
  for (const v of values) acc += (v - m) * (v - m)
  return Math.sqrt(acc / (values.length - 1))
}

/** Options for {@link bootstrapCI}. */
export interface BootstrapCIOptions {
  /** Number of bootstrap replicates (resampled means). Default 2000. */
  n?: number
  /** PRNG seed; identical seeds produce identical bounds. Default 1. */
  seed?: number
  /** Two-sided error rate; the interval covers `1 - alpha`. Default 0.05. */
  alpha?: number
}

/** Percentile bootstrap confidence interval for the mean. */
export interface BootstrapCIResult {
  /** The point estimate: the sample mean of the input values. */
  estimate: number
  /** Lower bound (the `alpha/2` percentile of resampled means). */
  low: number
  /** Upper bound (the `1 - alpha/2` percentile of resampled means). */
  high: number
  /** The sample size: how many input values the interval describes. */
  n: number
}

/**
 * Percentile bootstrap confidence interval for the mean.
 *
 * Draws `n` replicates; each replicate resamples `values.length` items with
 * replacement (seeded) and takes their mean. The replicate means are sorted
 * and the bounds are read at the `alpha/2` and `1 - alpha/2` percentiles
 * using the **nearest-rank** method (`ceil(p · N)`-th smallest) — an order
 * statistic, so the bounds are always actually-observed replicate means with
 * no interpolation between them.
 *
 * Why percentile bootstrap rather than a t-based interval: per-query metric
 * values are bounded in [0, 1], frequently zero-inflated and skewed —
 * normal-theory intervals can fall outside the legal range. The bootstrap
 * makes no distributional assumption beyond "the sample represents the
 * population", at the cost of Monte-Carlo error (controlled by `n` and the
 * seed).
 *
 * An empty input returns `{ estimate: 0, low: 0, high: 0, n: 0 }`.
 *
 * @example
 * ```ts
 * bootstrapCI([0.2, 0.4, 0.5, 0.9], { seed: 7 })
 * // { estimate: 0.5, low: 0.3, high: 0.725, n: 4 } — deterministic
 * ```
 */
export function bootstrapCI(values: number[], options: BootstrapCIOptions = {}): BootstrapCIResult {
  const { n = 2000, seed = 1, alpha = 0.05 } = options
  if (values.length === 0) return { estimate: 0, low: 0, high: 0, n: 0 }
  if (!Number.isFinite(n) || n < 1 || Math.floor(n) !== n) {
    throw new EvalError(`bootstrapCI: n must be a positive integer (got ${n})`)
  }
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha >= 1) {
    throw new EvalError(`bootstrapCI: alpha must be in (0, 1) (got ${alpha})`)
  }

  const rand = mulberry32(seed)
  const size = values.length
  const means: number[] = []
  for (let rep = 0; rep < n; rep++) {
    let sum = 0
    for (let i = 0; i < size; i++) {
      sum += values[Math.floor(rand() * size)] ?? 0
    }
    means.push(sum / size)
  }
  means.sort((a, b) => a - b)

  // Nearest-rank percentiles: the ceil(p·N)-th smallest (1-based).
  const lowRank = Math.min(Math.max(Math.ceil((alpha / 2) * n), 1), n)
  const highRank = Math.min(Math.max(Math.ceil((1 - alpha / 2) * n), 1), n)
  return {
    estimate: mean(values),
    low: means[lowRank - 1] ?? 0,
    high: means[highRank - 1] ?? 0,
    n: size,
  }
}

/** Options for {@link pairedBootstrap}. */
export interface PairedBootstrapOptions {
  /** Number of bootstrap replicates. Default 2000. */
  n?: number
  /** PRNG seed; identical seeds produce identical results. Default 1. */
  seed?: number
}

/** Paired bootstrap comparison of two systems over the same queries. */
export interface PairedBootstrapResult {
  /** Replicates where mean(a) > mean(b). */
  wins: number
  /** Replicates where mean(a) === mean(b). */
  ties: number
  /** Replicates where mean(b) > mean(a). */
  losses: number
  /** Approximate two-sided p-value; see below. */
  pValue: number
}

/**
 * Paired bootstrap comparison: are `a` and `b` different?
 *
 * `a` and `b` must be aligned per-query metric values for the same queries
 * (same length, same order — the pairing is what removes query difficulty as
 * a confounder). Each replicate resamples *query indices* with replacement
 * and compares the mean of `a` vs the mean of `b` over that index sample,
 * tallying wins / ties / losses.
 *
 * `pValue = min(1, 2 · min(wins/n, losses/n))`; if every replicate ties,
 * there is no evidence of any difference and `pValue = 1`.
 *
 * **This is an approximate two-sided sign test over bootstrap replicates,
 * not a t-test.** It makes no normality or variance-homogeneity assumption
 * and uses no test statistic beyond sign counts; ties carry no evidence for
 * either side. Treat `pValue < 0.05` as "worth a closer look", and prefer the
 * reported win/loss/tie counts over the single number.
 *
 * @throws {@link EvalError} if the arrays differ in length or are empty.
 */
export function pairedBootstrap(
  a: number[],
  b: number[],
  options: PairedBootstrapOptions = {}
): PairedBootstrapResult {
  const { n = 2000, seed = 1 } = options
  if (a.length !== b.length) {
    throw new EvalError(
      `pairedBootstrap: arrays must have equal length (${a.length} vs ${b.length})`
    )
  }
  if (a.length === 0) {
    throw new EvalError('pairedBootstrap: requires at least one pair of values')
  }
  if (!Number.isFinite(n) || n < 1 || Math.floor(n) !== n) {
    throw new EvalError(`pairedBootstrap: n must be a positive integer (got ${n})`)
  }

  const rand = mulberry32(seed)
  const size = a.length
  let wins = 0
  let losses = 0
  let ties = 0
  for (let rep = 0; rep < n; rep++) {
    let sumA = 0
    let sumB = 0
    for (let i = 0; i < size; i++) {
      const idx = Math.floor(rand() * size)
      sumA += a[idx] ?? 0
      sumB += b[idx] ?? 0
    }
    const meanA = sumA / size
    const meanB = sumB / size
    if (meanA > meanB) wins++
    else if (meanB > meanA) losses++
    else ties++
  }

  const pValue = wins + losses === 0 ? 1 : Math.min(1, 2 * Math.min(wins / n, losses / n))
  return { wins, ties, losses, pValue }
}

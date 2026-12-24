# Benchmarks

## Environment

| Item    | Value                                                                                                                                    |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime | Node.js v24.23.0 (development/CI container)                                                                                              |
| OS      | Linux (GitHub-hosted-class container)                                                                                                    |
| Date    | 2026-12-24                                                                                                                               |
| Engine  | tinybench (warm-up 10 iterations, 500 ms measurement window per task)                                                                    |
| Corpus  | 200 queries × 5 unique graded docs, 10-doc result lists drawn (seeded) from a 100-doc pool, so every query has realistic hits and misses |

Reproduce:

```bash
npm install
npm run build
npm run bench
```

## Results (measured 2026-12-24)

| Benchmark                                                           |   ops/sec | avg (ms) | p99 (ms) |
| ------------------------------------------------------------------- | --------: | -------: | -------: |
| parseDataset (200-row JSONL)                                        |     3,071 |     0.33 |     0.44 |
| parseRun (200-row JSONL)                                            |     4,804 |     0.21 |     0.25 |
| evaluate, 1 system, k=[1,3,5,10] (200 queries)                      |         9 |   108.48 |   120.45 |
| evaluate 2 systems + paired bootstrap (200 queries, 2000 resamples) |         4 |   267.81 |   278.80 |
| ndcgAtK (pure, 10-doc ranking)                                      | 1,838,521 |   0.0006 |   0.0010 |
| bootstrapCI (200 samples, 2000 resamples)                           |       184 |     5.57 |    11.42 |

## Reading the numbers honestly

- **`evaluate`'s cost is the statistics, not the metrics.** One evaluation of 200 queries at k=[1,3,5,10] computes 18 per-metric aggregate means _and 18 bootstrap CIs of 2,000 resamples each_ by default — that is ~7.2 million resample draws and explains the ~108 ms. The pure metric math is nanoseconds-to-microseconds (ndcgAtK: 1.8 M ops/s). If you need metric-only evaluation, the loop over `metricsForCase` (or `evaluate` with the CI step skipped at the API level you use) is orders of magnitude cheaper.
- **Parsing is I/O-cheap**: 200-row JSONL parses in a fraction of a millisecond with full validation (types, unique ids, grade ranges, exact issue locations).
- **The paired comparison task is one evaluation of two systems plus the paired bootstrap** (2,000 resamples over aligned 200-query pairs) at ~268 ms — still comfortably below a CI pipeline's patience, and deterministic (seeded) so it never flakes.

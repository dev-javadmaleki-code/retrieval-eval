# Testing

## Test policy

- **Hand-calculated golden values.** Metric tests assert literal constants derived on paper from the 3-query fixture; the derivations are written as comments next to the assertions. A formula change that keeps tests green is impossible without also changing the number a human computed independently.
- **Property-based tests** (`tests/property/metrics.test.ts`, fast-check, 8 properties × 100 runs each): metric bounds in [0, 1] for arbitrary rankings/judgments; recall monotone in k; descending-grade order yields perfect NDCG at every k; MRR is 1 when the top result is judged and lies in (0, 1] on any hit; recall@k is invariant to permuting the tail beyond k; datasets and runs round-trip through `formatJsonl → parse`; bootstrapCI is seed-deterministic, ordered, and within the sample range up to floating-point rounding.
- **Determinism tests.** Same inputs + seed → identical reports and CIs; different seeds still produce valid intervals.
- **No network, no real time.** File loading goes through the same `loadFile` wrapper used by production; nothing sleeps.

## Suite inventory (291 cases + 8 properties, 16 files)

| Area                   | Files                    | What is covered                                                                                                                                                                                                                                         |
| ---------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Parsing (library)      | `dataset`                | JSONL grammar, validation messages (row + field named), unique-id rules, ENOENT propagation, `formatJsonl`                                                                                                                                              |
| Metrics                | `metrics`                | recall/precision/hitRate@k, MRR, NDCG (exponential gain, hand values), MAP/AP, grade-0 exclusions                                                                                                                                                       |
| Statistics             | `stats`                  | mean/stddev, seeded mulberry32 determinism, percentile bootstrap CI bounds, paired bootstrap wins/ties/losses + p-value                                                                                                                                 |
| Runner                 | `evaluate`               | per-query rows and zero-fill for missing queries, duplicate/system validation, aggregate means, determinism, small-sample flags                                                                                                                         |
| Gates                  | `thresholds`             | spec parsing (`metric@k>=v`), operator evaluation, unverifiable metrics (valid name, not computed by the run → actual null), baseline comparison with tolerance, missing baseline metrics                                                               |
| Reporting              | `reporting`              | report structure, JSON round-trip + byte-determinism, CSV escaping (RFC 4180), markdown tables with pipe escaping, failing gates, diffing (added/removed/identical metrics, zero baselines), comparison reports with the corrected regression direction |
| Golden datasets (core) | `core-dataset`           | strict validation with line/column/fieldPath, duplicate queryId with first-definition reference, grade rules, file identity (sha256/size/lines)                                                                                                         |
| CLI (v2)               | `cli-core` (integration) | `evaluate`/`compare` end-to-end: deterministic byte-identical reports, format selection, threshold/baseline gates with exit codes 0/1/2, lenient missing/unknown trace policies, ENOENT mapping, paired comparison regressions in run B                 |
| CLI (library)          | `cli`                    | `runCli` usage/help/version, option validation, gate exit codes, `--out`, `--k`, `--format`, `--run` labels                                                                                                                                             |
| Properties             | `property/metrics`       | the 8 fast-check properties above                                                                                                                                                                                                                       |

## Invariants under test

1. **Metrics are bounded**: every metric ∈ [0, 1] for arbitrary valid inputs (property).
2. **Monotonicity**: recall@k is non-decreasing in k; permuting the tail beyond k never changes recall@k (property).
3. **Perfection is recognizable**: a grade-descending ranking yields NDCG 1 at every k and full recall at |relevant| (property).
4. **Reproducibility**: same seed → identical bootstrap intervals; `--deterministic` → byte-identical reports.
5. **Honest unverifiability**: a threshold on a metric the run did not compute reports `actual: null` and fails closed (a baseline metric missing from the current run is listed as unverifiable).

## Coverage gates

CI enforces 85/80/85/85 over `src/`. Current: 95.4 / 89.7 / 96.2 / 95.5 (291 cases). Property tests complement — they are not counted differently.

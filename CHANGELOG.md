# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Contract tests (6 cases) for the public API surface: exports, graded
  metric examples from the docstrings, parseDataset/parseRun validation and
  round-trips, evaluate aggregate contract, QualityGate failure reporting,
  mulberry32 determinism.
- Runnable offline examples/ (quick-start: golden dataset → evaluate →
  QualityGate → markdown report with bootstrap CIs).

### Added

- Optional LangChain.js adapter (`retrieval-eval/langchain` subpath export):
  `evaluateRetriever` runs any BaseRetriever over a judged golden dataset —
  queries to `retriever.invoke()`, documents reduced to ids
  (metadata.id, falling back to document id) in rank order — and feeds the
  standard evaluate pipeline (metrics, bootstrap CIs, QualityGate
  semantics). `@langchain/core` is an optional peer dependency; 6 adapter
  tests against real interfaces with a deterministic scripted retriever.

### Added

- `docs/` engineering documentation set: ARCHITECTURE (Mermaid pipeline
  diagrams, comparison semantics), DECISIONS (10-entry log incl. the
  gate-direction postmortem), TESTING, BENCHMARKS (measured), SECURITY,
  RESEARCH (NDCG/MRR/MAP origins, Efron percentile bootstrap, paired
  designs).
- `tests/property/metrics.test.ts` — 8 fast-check properties (metric
  bounds and monotonicity, perfect-ranking identities, tail-permutation
  invariance, JSONL round-trips, seeded bootstrap determinism and
  ordering), 100 runs each.
- `benchmarks/run.mjs` — tinybench suite: parse/evaluate/paired-bootstrap
  costs with the honest note that evaluate's price is its 18 default
  bootstrap CIs, not the metric math; `npm run bench`.
- README: Mermaid architecture diagram and documentation index.

### Fixed

- Comparison gate direction was inverted: with `meanDiff = mean(A) − mean(B)` a
  positive, significant difference means run B is _worse_, but the gate
  classified it as an improvement (and vice versa) — a regression could pass
  CI green. `buildComparisonReport` now classifies positive significant
  differences as regressions, and the `ComparisonGateOutcome` doc comments
  state the corrected semantics.
- Removed dead `commonQueryIds` computation in `compareEvaluations`.
- Rankings that repeat a docId no longer inflate metrics: recall@k,
  precision@k, average precision and NDCG@k now count each document once,
  at its first occurrence (found by the property suite — `recall@2` of
  `["d2", "d2"]` against a single relevant doc returned 2). MRR and hit rate
  are insensitive to repeats by construction.

### Added

- 23 vitest cases for the previously untested core surfaces: golden-dataset
  parsing and file loading (validation issues with line/column/field paths,
  duplicate detection, file identity) and the `evaluate`/`compare` CLI
  end-to-end (help/version dispatch, deterministic byte-identical reports,
  format selection, threshold and baseline gates with exit codes 0/1/2,
  lenient missing/unknown trace policies, ENOENT mapping, paired comparison
  regressions) — 291 cases total, whole-tree coverage 95.4/89.7/96.2/95.5.

## [0.1.0] — 2026-12-23

Initial release.

### Added

- Deterministic retrieval metrics with hand-verified formulas: `recallAtK`,
  `precisionAtK`, `hitRateAtK`, `mrr`, `averagePrecision`, `mapScore`, graded
  `ndcgAtK`, and the `metricsForCase` convenience aggregator.
- Seeded statistics: `mulberry32` PRNG, `mean`, sample `stddev`, percentile
  `bootstrapCI` (nearest-rank), and `pairedBootstrap` system comparison.
- JSONL dataset/run parsing with strict validation (`parseJsonl`,
  `parseDataset`, `parseRun`, `loadFile`, `formatJsonl` round-trip).
- `evaluate` runner producing per-query rows, per-system aggregates and
  reproducible bootstrap confidence intervals (per-system deterministic seeds).
- CI quality gates: `QualityGate` threshold checks over evaluation metrics and
  a human-readable, exit-code oriented `formatGateReport`.
- Markdown reporting with confidence-interval columns and best-per-metric
  bolding (`markdownReport`).
- `retrieval-eval` CLI: dataset/run loading, gate enforcement, `md`/`json`
  output, file output, exit codes 0/1/2 wired for CI pipelines.
- 161 offline tests (unit + integration) with enforced coverage thresholds
  (85/80/85/85) and zero runtime dependencies.

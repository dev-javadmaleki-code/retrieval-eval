# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

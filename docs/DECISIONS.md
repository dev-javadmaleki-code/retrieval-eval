# Engineering decisions

Numbered log of significant design decisions, newest last.

## D1 — Determinism as a product feature

**Decision.** Every random surface (bootstrap resampling, paired comparison) reads a seeded mulberry32 stream; the seed is recorded in the report and `--deterministic` produces byte-identical outputs by omitting timestamps/durations.

**Why.** A CI quality gate that flakes on randomness is worse than no gate. Same inputs + same seed must give the same verdict — enforced by tests and by the `--deterministic` report mode.

## D2 — Hand-calculated golden fixtures

**Decision.** Metric tests assert literal constants derived by hand from a 3-query fixture (e.g. `mrr = 0.5833…`), documented inline with the derivation (`1/3 + 1/2 + 1/4` over three queries).

**Why.** A formula bug that happens to satisfy a self-referential test (compute with the formula, assert against the formula) is invisible; hand-derived numbers name the expected result independently of the implementation.

## D3 — Strict JSONL validation with exact locations

**Decision.** Parsers reject (in one pass, collecting all issues): syntax errors, unknown fields, missing fields, wrong types, empty/whitespace ids, duplicate ids within `relevantIds`, duplicate `queryId` across the file, grades for non-relevant docs, out-of-range grades — each issue carrying its 1-based line, column, and field path.

**Why.** Evaluation results are only as trustworthy as their inputs; a dataset with a duplicated query or a typo'd docId silently shifts metrics. Fail loudly, at the exact byte, before any number is produced.

## D4 — Graded relevance, zero as exclusion

**Decision.** `relevant` entries carry grades; `0` explicitly marks judged-irrelevant exclusions that can never count as hits; NDCG uses exponential gain.

**Why.** Real judgments are graded (marginally vs. highly relevant). Binary metrics (recall, MRR) treat any grade > 0 as a hit; NDCG/MAP exploit the grades.

## D5 — Percentile bootstrap, nearest rank

**Decision.** CIs are percentile bootstrap intervals with nearest-rank quantiles (the ceil(p·N)-th smallest resample mean) — no normal approximation, no interpolation.

**Why.** Metric distributions are skewed and bounded at [0, 1]; the percentile method makes no distributional assumption, and nearest-rank always returns an actually-observed resample mean (documented caveat: `sum/n` rounding means a resample mean can sit one ulp outside the sample range — a convex-combination effect, not a bound violation; tested with relative tolerance in the property suite).

## D6 — Comparison gate direction (postmortem)

**Decision.** `meanDiff = mean(A) − mean(B)`; a **positive** significant difference is a regression for run B; the gate fails on regressions. The `ComparisonGateOutcome` doc comments state the direction.

**Why (postmortem).** The original implementation classified `meanDiff < 0` as a regression — inverted. A run that got significantly _worse_ than the baseline would have **passed** CI green. Found by a test whose fixture (meanA 0.8 > meanB 0.5) contradicted the classification; fixed in source, not by weakening the test.

## D7 — Paired, not unpaired, comparison

**Decision.** System comparisons are paired: per-query metric deltas resampled jointly, requiring aligned query sets; unpaired queries are excluded with an explicit warning.

**Why.** Retrieval systems are evaluated on the same queries — the paired estimator kills between-query variance. Comparing unpaired samples wastes statistical power and mixes corpora.

## D8 — Gates map to exit codes

**Decision.** The CLI maps verdicts to exit codes: 0 pass, 1 quality regression (threshold or baseline failure), 2 invalid input, 3 execution failure.

**Why.** The gate must be usable as a CI step (`- run: retrieval-eval …` fails the job on regression) without parsing output.

## D9 — Two layers: root library API + v2 evaluation core

**Decision.** The root modules (documented, tested) stay the library surface; the richer golden-dataset/baseline/comparison pipeline (`src/core`, `src/reporting`, `src/cli`) powers the v2 CLI with `evaluate`/`compare` subcommands.

**Why.** Same rationale as the other portfolio libraries: a stable documented surface while the tooling layer grows. Both layers are fully tested (291 cases) and share the JSONL grammar.

## D10 — Small-sample warnings instead of silent CIs

**Decision.** Below a configurable per-metric sample count, the report carries a small-sample warning rather than presenting a fragile interval as if it were solid.

**Why.** A 95% CI over 4 queries is technically computable and practically meaningless; the honest move is to say so in the artifact the tool produces.

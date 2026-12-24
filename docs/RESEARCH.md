# Engineering research

Notes grounding the evaluation methods implemented here; see `docs/DECISIONS.md` for the decision log.

## IR metrics and where they came from

- **Recall@k / Precision@k** — set-based measures over the top-k cutoffs. Recall (the fraction of relevant documents found in the top k) is the grounding-coverage metric for RAG: every relevant chunk must be _available_ to the generator.
- **MRR** (Voorhees, TREC-8 question answering track popularized it) — `1/rank` of the first relevant hit; the right measure when one good answer suffices.
- **NDCG@k** (Järvelin & Kekäläinen, TOIS 2002; Burges et al. for the log-position discount used widely today) — graded gain discounted logarithmically by position, normalized by the ideal ordering. Captures "highly relevant should rank above marginally relevant," which binary metrics cannot.
- **MAP** — mean of per-query average precision; rewards ranking all relevant documents high, not just one.

The choice matters because different failure modes are invisible to different metrics: a system can have perfect MRR (first hit right) and terrible recall@10, and vice versa. This library computes all of them per query precisely so gates can pin the metric that matches the product failure mode.

## Bootstrap percentile intervals — Efron

Efron's bootstrap (1979, _Annals of Statistics_) resamples the observed sample with replacement; the percentile interval (Efron & Tibshirani's _Introduction to the Bootstrap_, 1993) reads the 2.5%/97.5% quantiles of the resampled statistic's distribution. It is distribution-free, which matters here: per-query metrics are bounded, skewed, often bimodal (many 0s and 1s) — a normal-approximation CI (mean ± 1.96·se) can overshoot [0, 1] on exactly those shapes.

**Applied here.** Nearest-rank quantiles over 2,000 resamples, seeded mulberry32 (D1, D5). One honest caveat surfaced by property testing: a resample mean is `sum/n`, which can round one ulp outside the sample range — bounds are convex-combination results, not subsampled values.

## Paired designs — the paired bootstrap

Comparing two retrieval systems over the same query set is a textbook paired experiment: the per-query delta removes between-query variance entirely. The p-value comes from resampling the aligned deltas and counting how often the resampled mean flips sign (wins/ties/losses, two-sided). This is strictly more powerful than comparing two independent CIs — overlapping intervals do _not_ imply no significant difference (a common CI misuse; see Krzywinski & Altman, "Points of Significance: Error bars", _Nature Methods_ 2013 — this library never asks users to eyeball overlapping intervals for that reason).

## CI quality gates and regressions

The baseline comparison (fail when a metric regressed beyond a tolerance) plus the paired comparison (fail when the regression is significant) encode two different philosophies: tolerances guard small drift ("don't sweat 0.2% noise"), significance guards real change ("if it's real and negative, stop"). Thresholds pin absolute floors ("never ship below recall@10 = 0.5"). This library offers all three because production teams need different gates at different maturity stages.

## Why deterministic evaluation

Reproducible CI verdicts require seeded randomness end to end. This is the same discipline as the portfolio's other gates (`llm-resilience`'s seeded routing, `hybrid-retrieval-engine`'s deterministic rankings): a gate that flakes randomly trains people to re-run until green, which is worse than no gate.

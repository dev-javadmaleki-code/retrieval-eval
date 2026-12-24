# retrieval-eval

**Deterministic retrieval evaluation toolkit: Recall/Precision@K, MRR, NDCG, MAP, bootstrap statistics and CI quality gates.**

[![CI](https://github.com/dev-javadmaleki-code/retrieval-eval/actions/workflows/ci.yml/badge.svg)](https://github.com/dev-javadmaleki-code/retrieval-eval/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

`retrieval-eval` scores retrieval systems (BM25, vector search, hybrid RAG pipelines, rerankers) against a judged dataset — offline, reproducibly, and with statistics you can put in a CI pipeline. Hand it a JSONL dataset of graded relevance judgments plus one JSONL run per system, and it returns per-query metrics, per-system aggregates with bootstrap confidence intervals, paired system comparisons, a markdown/JSON report, and a pass/fail quality gate wired to a process exit code.

- **Deterministic** — every metric is pure, every statistical procedure is seeded; the same inputs produce byte-identical reports on every machine.
- **Zero runtime dependencies** — pure TypeScript on native Node.js APIs.
- **CI-native** — exit code 0 (pass) / 1 (gate failure) / 2 (usage error) plus a `QualityGate` class for programmatic gating.
- **Honest statistics** — percentile bootstrap confidence intervals and a paired sign-test-style comparison, with no normality assumptions.

> Part of the [ai-engineering-portfolio](https://github.com/dev-javadmaleki-code/ai-engineering-portfolio) collection.

## Table of contents

1. [The engineering problem](#the-engineering-problem)
2. [Features](#features)
3. [Installation](#installation)
4. [Quick start](#quick-start)
5. [Input formats](#input-formats)
6. [Metrics reference](#metrics-reference)
7. [Statistics](#statistics)
8. [CI quality gates](#ci-quality-gates)
9. [API reference](#api-reference)
10. [Architecture](#architecture)
11. [Design decisions](#design-decisions)
12. [Testing strategy](#testing-strategy)
13. [Roadmap](#roadmap)
14. [License](#license)

## The engineering problem

Retrieval is the half of RAG nobody demos. The generation step gets the screenshots; the retrieval step quietly decides what the model sees. Teams ship changes to chunking, embedding models, hybrid fusion weights and rerankers based on vibe and a handful of ad-hoc queries — and the first sign of trouble is a production incident three weeks later ("the bot stopped finding the refund policy").

Doing better requires two things that are boring and hard:

1. **Offline evaluation with real judgments.** A frozen set of queries, each with judged documents and relevance grades. Without it, every "improvement" is unfalsifiable.
2. **Statistics that survive automation.** A mean over 30 queries is noisy. `0.44 vs 0.41` on a small set is usually noise. If an eval cannot tell you _how confident_ it is, it will eventually block a good change or wave through a bad one — and then people stop trusting the gate.

And once evaluation runs in CI, one more property becomes non-negotiable: **determinism**. A flaky quality gate is worse than no gate — it trains engineers to hit "re-run" until it passes. Every random procedure here (bootstrap resampling, paired comparisons) takes an explicit integer seed, so a given dataset + runs + seed produces the exact same numbers, bounds and verdicts on every machine, every run, forever.

That is the whole product: judged data in, honest numbers out, a gate you can wire to a pipeline and trust on Monday morning.

## Features

| Capability                                                                             | Where                               |
| -------------------------------------------------------------------------------------- | ----------------------------------- |
| Recall@K, Precision@K, HitRate@K, MRR, MAP, graded NDCG@K                              | `metrics` module                    |
| Percentile bootstrap confidence intervals (nearest-rank)                               | `bootstrapCI`                       |
| Paired system comparison with win/tie/loss counts and an approximate sign-test p-value | `pairedBootstrap`, `compareSystems` |
| Strict JSONL dataset/run parsing with line-numbered errors                             | `parseDataset`, `parseRun`          |
| Multi-system evaluation with zero-filled missing queries                               | `evaluate`                          |
| Threshold quality gates over any metric                                                | `QualityGate`, `formatGateReport`   |
| Markdown report with CI columns and best-per-metric bolding                            | `markdownReport`                    |
| CLI with `md`/`json` output, `--out`, and CI exit codes                                | `retrieval-eval` (bin)              |
| Seeded PRNG (`mulberry32`), mean, sample stddev                                        | `stats` module                      |

## Installation

```bash
npm install retrieval-eval
```

Requirements: Node.js ≥ 20. Zero runtime dependencies. TypeScript types ship with the package.

## Quick start

### 1. Write a dataset (JSONL, one case per line)

```jsonl
{"queryId":"q1","query":"how do refunds work","relevant":[{"docId":"d1","grade":3},{"docId":"d2","grade":1},{"docId":"d9","grade":0}]}
{"queryId":"q2","query":"delete my account","relevant":[{"docId":"d4","grade":2}]}
{"queryId":"q3","query":"sla guarantees","relevant":[{"docId":"d7","grade":1},{"docId":"d8","grade":2}]}
```

`grade > 0` is graded relevance (1 = marginal, 3 = highly relevant). `grade 0` marks a judged-irrelevant document — it can never count as a hit, which lets you record known distractors inside the same file.

### 2. Export runs from your systems (JSONL, one ranked list per line)

```jsonl
{"queryId":"q1","ranked":["d1","d9","d2","x1"]}
{"queryId":"q2","ranked":["x1","d4"]}
{"queryId":"q3","ranked":["d8","d7"]}
```

A run may cover fewer queries than the dataset — missing queries are scored as all-zero rows (see [design decisions](#design-decisions)).

### 3. Evaluate (CLI)

```bash
npx retrieval-eval \
  --dataset dataset.jsonl \
  --run bm25=bm25.jsonl \
  --run vector=vector.jsonl \
  --k 1,3,5,10 \
  --format md
```

Output (excerpt):

```markdown
# Retrieval evaluation report

Systems: 2 — queries: 3 — k values: 1, 3, 5, 10

| System | `recall@1`                  | `recall@3`              | `ndcg@10` | `mrr`                       | `map`                       |
| ------ | --------------------------- | ----------------------- | --------- | --------------------------- | --------------------------- |
| bm25   | 0.3333 [0.0000, 0.6667]     | 0.6667 [0.3333, 1.0000] | …         | 0.5833 [0.3333, 0.8333]     | 0.4444 [0.2222, 0.6667]     |
| vector | **0.6667 [0.3333, 1.0000]** | 0.6667 [0.3333, 1.0000] | …         | **0.9167 [0.7500, 1.0000]** | **0.6111 [0.3889, 0.8333]** |

Cells show `estimate [low, high]` — 95% percentile bootstrap confidence intervals
(2,000 resamples, deterministic per-system seeds). Best value per metric is bolded.
```

Exit codes: `0` evaluation succeeded · `1` quality gate failed · `2` usage/file error. That is the entire CI contract.

### 4. Evaluate (library)

```ts
import { loadFile, parseDataset, parseRun, evaluate, markdownReport } from 'retrieval-eval'

const dataset = parseDataset(await loadFile('dataset.jsonl'))

const evaluation = evaluate(
  {
    dataset,
    runs: [
      { systemId: 'bm25', results: parseRun(await loadFile('bm25.jsonl')) },
      { systemId: 'vector', results: parseRun(await loadFile('vector.jsonl')) },
    ],
  },
  { kValues: [1, 3, 5, 10] }
)

for (const system of evaluation.systems) {
  console.log(system.systemId, system.metrics['recall@10'], system.cis['recall@10'])
}

console.log(markdownReport(evaluation))
```

## Input formats

Both inputs are newline-delimited JSON (JSONL): one JSON object per physical line, blank lines ignored, invalid JSON rejected with the line number.

**Dataset rows** — `EvalCase`:

```ts
interface EvalCase {
  queryId: string // unique across the dataset; the join key
  query: string // raw query text (informational)
  relevant: { docId: string; grade: number }[] // unique docIds, grades >= 0
}
```

**Run rows** — `RunResult`:

```ts
interface RunResult {
  queryId: string // unique within a run
  ranked: string[] // docIds in rank order (index 0 = rank 1)
}
```

Validation is strict and fails fast: `parseDataset` and `parseRun` throw `EvalError` naming the row and the field (duplicate `queryId`s, negative grades, non-string ranked entries, duplicate `docId`s within a judgment list, …). `formatJsonl` serializes rows back to JSONL and round-trips with `parseJsonl`.

## Metrics reference

All ranks are 1-based; `@k` metrics score the top `k` positions. Binary metrics treat `grade > 0` as relevant. Every convention for degenerate cases (no relevant docs, `k < 1`, empty ranking) returns `0` — a missing judgment is never a perfect score.

| Metric                          | Formula                                                                                                 | Use it when                                                                                  |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `recallAtK`                     | `                                                                                                       | relevant ∩ top-k                                                                             | /    | relevant                                                                             | `   | every relevant doc must be _available_ to the generator (grounding, citation coverage) |
| `precisionAtK`                  | `                                                                                                       | relevant ∩ top-k                                                                             | / k` | the prompt has a token budget — junk in the context window costs money and attention |
| `hitRateAtK`                    | `1 if any hit in top-k else 0`                                                                          | coarse smoke metric; the answer needs just one good chunk (FAQ-style)                        |
| `mrr`                           | `1 / rank of first relevant`                                                                            | the first good doc is what matters (single-answer, agent tool selection)                     |
| `averagePrecision` / `mapScore` | `(1/R) Σ precision@hit-rank` over hits, averaged over queries                                           | ranking quality as one number; rewards retrieving _all_ relevant docs _early_                |
| `ndcgAtK`                       | `DCG@k / IDCG@k`, `DCG = Σ grade_i / log2(i+1)` over hits, `IDCG` = ideal grade ordering truncated at k | judgments are graded (partial vs highly relevant) — the default for editorial-grade datasets |

Worked NDCG example (grades `d1=3, d2=2, d3=1`, ranked `[d2, x, d1, y, d3]`, k=5):

```text
DCG  = 2/log2(2) + 3/log2(4) + 1/log2(6) = 2 + 1.5 + 0.38685 = 3.88685
IDCG = 3/log2(2) + 2/log2(3) + 1/log2(4) = 3 + 1.26186 + 0.5  = 4.76186
NDCG = 3.88685 / 4.76186 ≈ 0.81625
```

## Statistics

### Bootstrap confidence intervals

`bootstrapCI(values)` computes a percentile bootstrap interval for the mean: it resamples `values.length` items with replacement (2,000 replicates by default, seeded), takes each resample's mean, sorts them, and reads the `alpha/2` and `1 - alpha/2` percentiles **by nearest rank** (`ceil(p·N)`-th smallest). The result is an interval that contains the true mean with ~95% coverage under resampling, with bounds that are always actually-observed resample means.

Per-query metric values are bounded in `[0, 1]`, often zero-inflated and skewed — exactly the regime where a t-based interval misbehaves (it can produce bounds outside the legal range). The bootstrap needs no distributional assumption; its price is Monte-Carlo error, controlled by the replicate count and (reproducibly) by the seed.

### Paired comparison

`compareSystems(a, b, perQuery)` runs `pairedBootstrap` per metric over the two systems' aligned per-query values: each replicate resamples _query indices_ and compares resampled means, tallying wins/ties/losses. Pairing removes query difficulty as a confounder — hard queries hurt both systems equally, so the comparison isolates the system difference.

The p-value is `min(1, 2·min(wins/n, losses/n))`, with all-ties mapping to `1`. **This is an approximate two-sided sign test over bootstrap replicates, not a t-test** — no normality or variance-homogeneity assumption, ties carry no evidence. Prefer the win/loss counts to the single number: "1,914 wins / 62 losses" is more informative than "p = 0.031".

### Determinism

- `mulberry32(seed)` supplies all randomness; the same seed always yields the same stream.
- `evaluate` derives each system's CI seed deterministically from its `systemId` (FNV-1a hash), so CIs are stable even as systems are added or reordered.
- `bootstrapCI`/`pairedBootstrap` default to `seed = 1`; pass an explicit seed to make comparisons reproducible in your own code.
- Consequence: an eval report is a pure function of (dataset, runs, kValues, seeds). Diff two reports and you are diffing two retrieval systems, not two dice rolls.

## CI quality gates

Define thresholds in a `gate.json` (metric names are the keys of `SystemResult.metrics`):

```json
{
  "recall@10": { "min": 0.5 },
  "ndcg@10": { "min": 0.45 },
  "mrr": { "min": 0.6 },
  "p95LatencyMs": { "max": 250 }
}
```

Wire the CLI into GitHub Actions — the exit code is the gate:

```yaml
name: retrieval-eval
on: [push]
jobs:
  eval:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - name: Evaluate retrieval quality (fails the build on regression)
        # runs are produced beforehand by your own retrieval pipeline;
        # the exit code is the gate: 0 pass, 1 gate failure, 2 usage error
        run: |
          npx retrieval-eval \
            --dataset eval/dataset.jsonl \
            --run candidate=eval/candidate.jsonl \
            --run baseline=eval/baseline.jsonl \
            --gate eval/gate.json \
            --out eval-report.md
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: eval-report
          path: eval-report.md
```

Programmatically:

```ts
import { QualityGate, evaluate, formatGateReport } from 'retrieval-eval'

const evaluation = evaluate({ dataset, runs })
const gate = new QualityGate({ 'recall@10': { min: 0.5 }, mrr: { min: 0.6 } })
const result = gate.check(evaluation)

if (!result.passed) {
  console.error(formatGateReport(result)) // human-readable, exit-code oriented
  process.exitCode = 1
}
```

Gate semantics: every system must satisfy every threshold (bounds inclusive). A threshold naming a metric the evaluation does not report **fails** with `value: NaN` — a typo'd metric name never passes silently.

## API reference

Public surface (all from the package root; see the generated `dist/index.d.ts` for full TSDoc):

**Dataset & runs** — `EvalCase`, `RelevantDoc`, `RunResult`, `EvalError`, `parseJsonl(text)`, `parseDataset(text)`, `parseRun(text)`, `loadFile(path)`, `formatJsonl(rows)`

**Metrics** (pure, deterministic) — `recallAtK(ranked, relevant, k)`, `precisionAtK(…)`, `hitRateAtK(…)`, `mrr(ranked, relevant)`, `averagePrecision(…)`, `mapScore(cases)`, `ndcgAtK(…)`, `metricsForCase(ranked, relevant, kValues?)`

**Statistics** — `mulberry32(seed)`, `mean(values)`, `stddev(values)`, `bootstrapCI(values, {n, seed, alpha}) → {estimate, low, high, n}`, `pairedBootstrap(a, b, {n, seed}) → {wins, ties, losses, pValue}`

**Runner** — `evaluate({dataset, runs}, {kValues?}) → Evaluation`, `compareSystems(a, b, perQuery, {metrics?, n?, seed?})`. `Evaluation = { kValues, systems: SystemResult[], perQuery: PerQueryRow[] }`, `SystemResult = { systemId, metrics: Record<string, number>, cis: Record<string, {low, high}> }`.

**Gates & reporting** — `QualityGate` (`new QualityGate(thresholds)`, `.check(evaluation)`), `formatGateReport(result)`, `markdownReport(evaluation, {includeCI?})`

**CLI** — `retrieval-eval` (bin, also `runCli(argv, {stdout?, stderr?})` from `dist/cli.js`): flags `--dataset`, `--run <id>=<file>` (repeatable), `--gate`, `--k <csv>`, `--format md|json`, `--out <file>`, `--help`.

## Architecture

```mermaid
flowchart TB
    DS["dataset.jsonl<br/>queryId · query · relevant [{docId, grade}]"] --> PARSE["parseDataset<br/>(strict, line-numbered EvalError)"]
    RUN["run(s).jsonl<br/>queryId · ranked [docId]"] --> PRUN["parseRun<br/>(strict, queryId-unique)"]
    PARSE --> EVAL["runner.ts evaluate()"]
    PRUN --> EVAL
    STATS["stats.ts<br/>mulberry32 · bootstrapCI · pairedBootstrap"] -->|"seeded resampling"| EVAL
    EVAL --> GATE["QualityGate<br/>thresholds → exit code"]
    EVAL --> REPORT["markdown / JSON report"]
```

The same pipeline as an ASCII sketch:

```text
                JSONL files                       pure TypeScript, zero deps
 ┌──────────────────────────────┐
 │ dataset.jsonl   run(s).jsonl │
 └──────┬───────────────┬───────┘
        │ parseDataset  │ parseRun          ┌─────────────────────────────┐
        │ (strict,      │ (strict,          │ stats.ts                    │
        │  line-numbered│  queryId-         │ mulberry32 · mean · stddev  │
        │  EvalError)   │  unique)          │ bootstrapCI · pairedBootstrap│
        ▼               ▼                   └──────────▲──────────────────┘
 ┌────────────────────────────────┐                     │ seeded resampling
 │ runner.ts  evaluate()          │─────────────────────┘
 │  · zero-fill missing queries   │      per-system seed = hash(systemId)
 │  · metricsForCase per query    │
 │  · mean per metric → systems   │        ┌────────────────────────┐
 │  · compareSystems (paired)     │        │ gate.ts                │
 └──────┬─────────────────────────┘        │ QualityGate.check()    │
        │ Evaluation                        │ formatGateReport()     │
        ▼                                   └──────────▲─────────────┘
 ┌────────────────────────────────┐                     │ Evaluation
 │ report.ts  markdownReport()    │                     │
 └──────┬─────────────────────────┘                     │
        │                                              │
        ▼                                              ▼
 ┌───────────────────────────────────────────────────────────────┐
 │ cli.ts (bin)  --dataset/--run/--gate/--k/--format/--out       │
 │   exit 0 = pass · exit 1 = gate failure · exit 2 = usage error│
 └───────────────────────────────────────────────────────────────┘
```

Module layout: `src/dataset.ts` (parse/validate/serialize), `src/metrics.ts` (pure effectiveness metrics), `src/stats.ts` (seeded statistics), `src/runner.ts` (join + aggregate + CIs + comparisons), `src/gate.ts` (thresholds), `src/report.ts` (markdown), `src/cli.ts` (bin + `runCli`), `src/index.ts` (public exports — CLI internals are deliberately not re-exported from the root).

## Design decisions

**Percentile bootstrap, not a t-test.** Per-query metric values live in `[0, 1]`, pile up at 0 and 1, and come from a fixed query set — not a sample from a normal population. A t-interval's assumptions fail exactly here (bounds can land outside `[0,1]`; tiny samples wreck the variance estimate). The percentile bootstrap trades parametric assumptions for resampling, and its error is controllable and _reproducible_ via the seed.

**Nearest-rank percentiles, not interpolated.** `ceil(p·N)`-th smallest is an order statistic: the reported bound is a value a resample actually produced. Interpolated percentiles would report numbers that occurred zero times — a small lie that matters when a gate threshold sits exactly at a bound.

**Per-query zero-fill for missing queries.** A system that returns nothing for a query did not "not answer that question" — it failed it. Zero-filling keeps the denominator honest (all systems averaged over the full dataset) and makes partial runs comparable without inflating means. The cost: a run covering 90% of the dataset gets no benefit of the doubt on the missing 10%. Run results for queries outside the dataset are ignored — the dataset defines the universe.

**Seeds derived from `systemId`s.** CIs stay stable when you add a third system or reorder the input, instead of shifting because a shared RNG stream advanced differently. Cross-system comparisons use their own explicit seed.

**`grade 0` as an explicit exclusion.** Judged-irrelevant documents recorded in the dataset can never count as hits, but participate in NDCG's ideal ordering with zero gain — numerically inert, but the _data_ says "this distractor was considered and rejected", which is worth keeping in the file that humans curate.

**Strict parsing with line numbers.** An eval tool that silently skips malformed rows produces confident nonsense. Errors name the row and the offending field, and point at the physical line so they survive edits to the JSONL.

## Testing strategy

161 offline tests, fully deterministic, no network, no fixtures on disk beyond `os.tmpdir()` scratch directories:

- **`tests/unit/dataset.test.ts`** (30) — JSONL parsing (valid/invalid with physical line numbers, blank-line handling), every `parseDataset`/`parseRun` validation branch, `formatJsonl` round-trips, `loadFile` against a real temp file.
- **`tests/unit/metrics.test.ts`** (32) — every metric against hand-computed fixtures; the NDCG worked example above is asserted from the literal hand math in comments; edge cases (empty ranking, `k < 1`, no relevant docs, grade-0 exclusions, cutoffs beyond the ranking length, IDCG truncation).
- **`tests/unit/stats.test.ts`** (21) — `mulberry32` determinism and range; mean/sample-stddev worked examples; bootstrap determinism (same seed → identical bounds), estimate bracketing, alpha monotonicity, degenerate inputs, invalid-option rejection; paired bootstrap obvious-winner / all-ties / error cases.
- **`tests/unit/runner.test.ts`** (25) — aggregates match manual computation; zero-filled missing queries; CI keys and determinism; every validation branch; `compareSystems` alignment, restriction and error paths.
- **`tests/unit/gate.test.ts`** (16) — min/max/inclusive bounds, missing-metric NaN failure, multi-system failure ordering, constructor validation, `formatGateReport` text, end-to-end with `evaluate`.
- **`tests/unit/cli.test.ts`** (27) — the full flag surface against temp-dir fixtures: happy path, gate pass/fail exit codes, JSON shape, `--out`, `--k`, and every usage/file error branch.
- **`tests/integration/report.test.ts`** (10) — markdown table shape, column order, CI cell format, best-per-metric bolding, ties, `n/a` cells, degenerate evaluations.

Coverage thresholds are enforced in CI (`vitest run --coverage`, see `vitest.config.ts`): 85% statements / 80% branches / 85% functions / 85% lines — current: 95.4 / 89.7 / 96.2 / 95.5 (291 cases).

## Documentation

| Document                                     | Contents                                                                     |
| -------------------------------------------- | ---------------------------------------------------------------------------- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Two-layer overview with Mermaid diagrams, comparison semantics, module rules |
| [docs/DECISIONS.md](docs/DECISIONS.md)       | 10-entry decision log incl. the comparison-gate direction postmortem         |
| [docs/TESTING.md](docs/TESTING.md)           | Test policy, 291-case inventory, 8 fast-check properties, coverage gates     |
| [docs/BENCHMARKS.md](docs/BENCHMARKS.md)     | Measured parse/evaluate/bootstrap costs (`npm run bench`)                    |
| [docs/SECURITY.md](docs/SECURITY.md)         | Untrusted-input validation, path handling, supply chain                      |
| [docs/RESEARCH.md](docs/RESEARCH.md)         | IR metrics (NDCG/MRR/MAP), Efron's percentile bootstrap, paired designs      |

## LangChain.js adapter (optional)

Evaluate a LangChain retriever on the same golden datasets, seeded
statistics and CI gates, via a subpath export:

```bash
npm install retrieval-eval @langchain/core   # peer dependency, optional
```

```ts
import { parseDataset, QualityGate } from 'retrieval-eval'
import { evaluateRetriever } from 'retrieval-eval/langchain'

const dataset = parseDataset(await loadFile('golden.jsonl'))
const evaluation = await evaluateRetriever(retriever, dataset, { k: 10 })
expect(new QualityGate({ 'recall@10': { min: 0.5 } }).check(evaluation).passed).toBe(true)
```

Each golden case's query goes to `retriever.invoke()`; returned documents are
reduced to their ids (`metadata.id`, falling back to the document `id`) in
rank order and scored against the case's judgments through the standard
`evaluate` pipeline. Documents without a resolvable id score as misses —
retrievers should carry their corpus ids in `metadata.id` (this portfolio's
`hybrid-retrieval-engine/langchain` adapter does). The adapter is
**optional**: `@langchain/core` is an optional peer dependency. Tested
(6 cases) against the real interfaces with a deterministic scripted
retriever.

## Roadmap

- Per-significance aggregation (trec_eval-style `set` topics) and macro vs micro averaging toggles.
- Additional metrics: judged-only coverage, rank-biased precision (RBP), expected reciprocal rank (ERR).
- `--compare a,b` CLI flag that renders the paired-bootstrap table without writing code.
- Significance-aware gates ("fail if the drop vs baseline is significant at α").
- Python-free labeling helpers: inter-annotator agreement (Krippendorff's α) over duplicate judgments.

## License

[MIT](LICENSE) © 2026 dev-javadmaleki-code

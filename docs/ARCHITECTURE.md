# Architecture

## System overview

`retrieval-eval` measures retrieval quality deterministically. It ships **two layers**:

- **The documented library API** (`src/` root): `parseDataset`/`parseRun` (strict JSONL validation), pure metrics (recall/precision/hitRate@k, MRR, NDCG, MAP), seeded statistics (mulberry32 bootstrap, paired comparison), the `evaluate` runner, `QualityGate`, markdown reporting, and the `retrieval-eval` CLI bin.
- **The evaluation core** (`src/core/`, `src/reporting/`, `src/cli/`): the richer pipeline behind the v2 CLI (`evaluate`/`compare` subcommands) — golden datasets with graded relevance and exact error locations, confidence intervals, baselines, thresholds, and JSON/CSV/markdown comparison reports.

```mermaid
flowchart TB
    GOLD["golden.jsonl<br/>queryId · query · relevant [{docId, grade}]"] --> PARSE["parseGoldenDataset / parseDataset<br/>strict validation, line:column issues"]
    TRACE["trace.jsonl / run.jsonl<br/>queryId · ranked [docId]"] --> PARSERUN["parseRetrieverTrace / parseRun"]
    PARSE --> EVAL["evaluate<br/>per-query metrics + aggregate means"]
    PARSERUN --> EVAL
    EVAL --> STATS["seeded bootstrap<br/>mulberry32 + percentile CIs"]
    STATS --> COMPARE["compareEvaluations<br/>paired per-query deltas, p-values"]
    COMPARE --> GATE["gate: thresholds + baseline<br/>exit code 0/1/2/3"]
    EVAL --> REPORT["reports: JSON · CSV · markdown"]
```

## The metric pipeline (core layer)

```mermaid
flowchart LR
    Q["query"] --> J["join with judgments"]
    J --> M["metrics per query:<br/>recall@k, precision@k, ndcg@k, mrr, map"]
    M --> AGG["aggregate: mean per metric"]
    AGG --> CI["bootstrap CI per metric<br/>(seeded, deterministic)"]
    CI --> D["paired comparison vs baseline:<br/>meanDiff = mean(A) − mean(B), p-value"]
    D --> G["gate: regression = significant<br/>meanDiff > 0 (run B worse)"]
```

## Key semantics

**Judged relevance.** Grades > 0 are graded relevance (1 = marginal, 3 = highly relevant); `0` marks an irrelevant exclusion that can never count as a hit. NDCG uses exponential gain with the Lucene/ATIRE non-negative idf cousin for graded discounting decisions — see `docs/RESEARCH.md`.

**Determinism.** Bootstrap resampling reads a seeded mulberry32 stream (seed per run, recorded in reports); the same inputs and seed produce byte-identical reports (`--deterministic` omits timestamps). Paired comparison is over aligned per-query pairs — both runs must trace the same queries; unpaired queries are excluded with a warning.

**Direction of comparisons.** `meanDiff = mean(A) − mean(B)`; a _positive_ significant difference means run B is worse (a regression for B). The gate classifies significant positive differences as regressions and negative ones as improvements; the CLI exits 1 on regressions. (This direction was inverted before it was fixed — see DECISIONS D6 for the postmortem.)

## Module boundaries

```mermaid
flowchart LR
    index[index.ts library API] --> dataset[dataset / metrics / stats / runner / gate / report / cli]
    cli2[cli/cli.ts v2 CLI] --> core[core: dataset, trace, metrics, statistics, evaluate, thresholds, events, errors]
    cli2 --> reporting[reporting: json, csv, markdown, diff, report]
    core --> adapters[core jsonl + locate: byte-exact issue locations]
    reporting --> core
    dataset -.->|same JSONL grammar| core
```

Rules: the root modules never import `src/core/` or `src/reporting/`; the v2 CLI depends only on the core layer. Zero runtime dependencies; Node ≥ 20.

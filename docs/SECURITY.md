# Security review

Threat model: a deterministic evaluation CLI that reads dataset/trace files the operator names and writes reports. The interesting risks are untrusted input files, path handling, and CI misuse.

## Findings and mitigations

**Untrusted JSONL input — validated before use.** Datasets and traces are attacker-influenced in shared-benchmark scenarios. The parsers run strict structural validation (types, uniqueness, ranges) in one pass and report every issue with line/column/field-path; no field is ever `eval`'d or interpolated into code. Query texts are treated as data only (no metric uses them), so prompt-injection content inside `query` cannot affect execution — it only flows into reports, where CSV writers escape per RFC 4180 and markdown writers escape pipes so injected `|` cannot break or smuggle table rows.

**Path handling.** `--out` writes exactly the report files (`report.json/csv/md`, `comparison.json/csv/md`) into the directory the operator names; no path components come from input data. `--baseline` reads one named file. Nothing is deleted; output directories are created with `mkdir`.

**Supply chain.** Zero runtime dependencies; the dev-only tree (vitest, fast-check, tinybench, eslint, prettier, tsup, typescript, `@types/node`) is pinned by the lockfile and audited on install. No postinstall scripts.

**Denial of service.** Inputs are bounded by the operator's own files. Bootstrap cost is linear in queries × resamples × metrics (see `docs/BENCHMARKS.md`); `--resamples` is validated (integer ≥ 2) so a typo like 2,000,000 fails fast instead of hanging CI. JSONL parsing is single-pass.

**Secrets.** Reports contain queries, doc ids, grades and metric values. Nothing in this tool's output includes credentials, environment variables, or file contents beyond the evaluated data itself. (Privacy-aware redaction of prompt content is `genai-otel-kit`'s job in this portfolio.)

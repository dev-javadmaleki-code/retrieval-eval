# Examples

Runnable, fully offline examples against the built package. Build first,
then run:

```bash
npm run build
node examples/quick-start.mjs
```

- **quick-start.mjs** — parse a golden dataset from JSONL, score a
  deterministic mock retriever through `evaluate`, enforce a `QualityGate`
  threshold (the same exit-code semantics the CLI uses in CI), and print the
  markdown report.

Swap the mock rankings for your retriever's output — anything that can
produce `{ queryId, ranked }` rows works, including the optional
`retrieval-eval/langchain` adapter (`evaluateRetriever`).

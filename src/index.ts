/**
 * retrieval-eval — deterministic retrieval evaluation toolkit.
 *
 * Recall/Precision@K, MRR, NDCG, MAP, bootstrap statistics and CI quality
 * gates for retrieval (RAG) systems. Pure metrics, seeded statistics, JSONL
 * in, markdown/JSON out, exit codes wired for CI — zero runtime
 * dependencies.
 *
 * ```ts
 * import { parseDataset, parseRun, evaluate, QualityGate } from 'retrieval-eval'
 *
 * const dataset = parseDataset(await loadFile('qa.jsonl'))
 * const evaluation = evaluate(
 *   { dataset, runs: [{ systemId: 'bm25', results: parseRun(await loadFile('bm25.jsonl')) }] },
 *   { kValues: [1, 3, 5, 10] },
 * )
 * const gate = new QualityGate({ 'recall@10': { min: 0.5 }, mrr: { min: 0.6 } })
 * console.log(gate.check(evaluation).passed) // ship / do-not-ship
 * ```
 *
 * @packageDocumentation
 */

// Dataset & run loading
export {
  EvalError,
  formatJsonl,
  loadFile,
  parseDataset,
  parseJsonl,
  parseRun,
  type EvalCase,
  type RelevantDoc,
  type RunResult,
} from './dataset.js'

// Metrics
export {
  averagePrecision,
  hitRateAtK,
  mapScore,
  metricsForCase,
  mrr,
  ndcgAtK,
  precisionAtK,
  recallAtK,
} from './metrics.js'

// Statistics
export {
  bootstrapCI,
  mean,
  mulberry32,
  pairedBootstrap,
  stddev,
  type BootstrapCIOptions,
  type BootstrapCIResult,
  type PairedBootstrapOptions,
  type PairedBootstrapResult,
} from './stats.js'

// Evaluation runner
export {
  compareSystems,
  evaluate,
  type CompareOptions,
  type Evaluation,
  type EvaluateOptions,
  type PerQueryRow,
  type RunInput,
  type SystemResult,
} from './runner.js'

// Quality gates
export {
  QualityGate,
  formatGateReport,
  type GateFailure,
  type GateResult,
  type Threshold,
} from './gate.js'

// Reporting
export { markdownReport, type MarkdownReportOptions } from './report.js'

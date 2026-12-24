/**
 * The `retrieval-eval` command-line interface (spec G).
 *
 * Commands:
 * - `evaluate` — validate inputs, compute metrics/statistics, write reports,
 *   and apply a quality gate (thresholds and/or a baseline report).
 * - `compare` — paired statistical comparison of two traces on one dataset.
 *
 * Exit codes (also documented in README §CLI):
 * - 0 success, 1 quality regression, 2 invalid input, 3 execution failure.
 *
 * `runCli` returns the exit code instead of calling `process.exit`, so tests
 * can drive the whole CLI in-process with injected stdout/stderr writers.
 * `bin.ts` is the thin executable shim around it.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'
import { loadGoldenDataset } from '../core/dataset.js'
import { ExecutionError, ValidationError, errorMessage } from '../core/errors.js'
import { parseMetricSpec } from '../core/metrics.js'
import { metricKey, type EvaluationConfig, type MetricSpec } from '../core/types.js'
import { loadRetrieverTrace } from '../core/trace.js'
import {
  aggregateMeans,
  compareEvaluations,
  evaluate,
  validateEvaluationConfig,
} from '../evaluate.js'
import { comparisonReportToCsv, evaluationReportToCsv } from '../reporting/csv.js'
import {
  parseEvaluationReport,
  serializeComparisonReport,
  serializeEvaluationReport,
} from '../reporting/json.js'
import { comparisonReportToMarkdown, evaluationReportToMarkdown } from '../reporting/markdown.js'
import { buildComparisonReport, buildEvaluationReport } from '../reporting/report.js'
import {
  buildGateOutcome,
  compareAgainstBaseline,
  evaluateThresholds,
  parseThreshold,
} from '../thresholds.js'
import { VERSION } from '../version.js'
import { EXIT_CODES } from './exit-codes.js'

export interface CliIo {
  readonly stdout: (line: string) => void
  readonly stderr: (line: string) => void
}

const DEFAULT_METRICS =
  'recall@10,precision@10,mrr,ndcg@10,map@10,context-precision@10,context-recall'

const HELP = `retrieval-eval v${VERSION} — deterministic retrieval evaluation and CI quality gates

Usage:
  retrieval-eval evaluate --dataset <golden.jsonl> --trace <trace.jsonl> [options]
  retrieval-eval compare --dataset <golden.jsonl> --trace-a <a.jsonl> --trace-b <b.jsonl> [options]
  retrieval-eval --help | --version

evaluate options:
  --dataset <path>                 golden JSONL dataset (required)
  --trace <path>                   retriever trace JSONL (required)
  --metrics <list>                 comma-separated metric specs
                                   (default: ${DEFAULT_METRICS})
  --threshold <spec>               quality gate, repeatable: '<metric>>=<value>' or '<metric><=<value>'
  --baseline <report.json>         fail when metrics regress vs a previous report
  --baseline-tolerance <number>    absolute tolerance for baseline comparisons (default 0)
  --out <dir>                      output directory (default retrieval-eval-report)
  --format <list>                  report formats: json,csv,md (default all three)
  --seed <int>                     bootstrap RNG seed (default 42)
  --resamples <int>                bootstrap resample count (default 2000)
  --confidence <number>            confidence level (default 0.95)
  --min-samples <int>              small-sample warning threshold (default 30)
  --allow-missing-traces           do not fail when golden queries lack traces
  --allow-unknown-trace-queries    do not fail when traces reference unknown queries
  --name <label>                   dataset label recorded in the report
  --deterministic                  omit timestamps/durations (byte-identical reports)

compare options:
  --trace-a <path>                 baseline trace (required)
  --trace-b <path>                 challenger trace (required)
  --label-a / --label-b <label>    display labels (default: trace file paths)
  --alpha <number>                 significance level (default 0.05)
  --fail-on-regression             exit 1 when a metric is significantly worse
  plus --dataset, --metrics, --out, --format, --seed, --resamples,
  --confidence, --min-samples, --deterministic as in evaluate

Exit codes: 0 success, 1 quality regression, 2 invalid input, 3 execution failure.`

/* ------------------------------------------------------------------ *
 * Argument helpers
 * ------------------------------------------------------------------ */

function parseIntegerOption(
  name: string,
  raw: string,
  options: { min: number; max?: number }
): number {
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < options.min) {
    throw new ExecutionError(`option --${name} must be an integer ≥ ${options.min} (got '${raw}')`)
  }
  if (options.max !== undefined && value > options.max) {
    throw new ExecutionError(`option --${name} must be ≤ ${options.max} (got '${raw}')`)
  }
  return value
}

function parseFloatOption(name: string, raw: string, min: number, max: number): number {
  const value = Number(raw)
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new ExecutionError(`option --${name} must be a number in [${min}, ${max}] (got '${raw}')`)
  }
  return value
}

function parseMetricsOption(raw: string): MetricSpec[] {
  return raw.split(',').map((spec) => parseMetricSpec(spec))
}

function parseFormatsOption(raw: string): Set<'json' | 'csv' | 'md'> {
  const formats = new Set<'json' | 'csv' | 'md'>()
  for (const part of raw.split(',')) {
    const format = part.trim()
    if (format !== 'json' && format !== 'csv' && format !== 'md') {
      throw new ExecutionError(
        `option --format: unknown format '${format}' (supported: json, csv, md)`
      )
    }
    formats.add(format)
  }
  return formats
}

/**
 * Load an input file, mapping the common "user pointed at a bad path" fs
 * errors to a friendly invalid-input message (exit code 2); anything else
 * surfaces as an execution failure (exit code 3) via the top-level catch.
 */
async function loadInput<T>(kind: string, path: string, load: () => Promise<T>): Promise<T> {
  try {
    return await load()
  } catch (error) {
    if (error instanceof ValidationError) throw error
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') throw new ExecutionError(`${kind} file not found: ${path}`)
    if (code === 'EISDIR')
      throw new ExecutionError(`${kind} path is a directory, not a file: ${path}`)
    if (code === 'ENOTDIR') throw new ExecutionError(`${kind} path is not a file: ${path}`)
    if (code === 'EACCES') throw new ExecutionError(`${kind} file is not readable: ${path}`)
    throw error
  }
}

interface ReportFile {
  readonly name: string
  readonly content: string
}

async function writeReports(
  outDir: string,
  formats: Set<'json' | 'csv' | 'md'>,
  files: { json: ReportFile; csv: ReportFile; md: ReportFile }
): Promise<void> {
  await mkdir(outDir, { recursive: true })
  for (const format of formats) {
    const file = files[format]
    await writeFile(`${outDir}/${file.name}`, file.content, 'utf-8')
  }
}

function executionMetadata(deterministic: boolean, durationMs: number) {
  return deterministic
    ? { generatedAt: null, nodeVersion: null, durationMs: null }
    : { generatedAt: new Date().toISOString(), nodeVersion: process.version, durationMs }
}

function printValidationIssues(io: CliIo, error: ValidationError): void {
  io.stderr(
    `invalid input: ${error.issues.length} validation ${error.issues.length === 1 ? 'issue' : 'issues'} in ${error.source}`
  )
  for (const issue of error.issues) {
    const at = issue.fieldPath === '' ? '' : ` at ${issue.fieldPath}`
    io.stderr(
      `  ${error.source}:${issue.line}:${issue.column}${at} [${issue.code}] ${issue.message}`
    )
  }
}

/* ------------------------------------------------------------------ *
 * Main entry
 * ------------------------------------------------------------------ */

export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  if (argv.length === 0) {
    io.stderr(HELP)
    io.stderr('')
    io.stderr('error: missing command (expected evaluate or compare)')
    return EXIT_CODES.INVALID_INPUT
  }
  const command = argv[0]
  if (command === '--help' || command === '-h' || command === 'help') {
    io.stdout(HELP)
    return EXIT_CODES.SUCCESS
  }
  if (command === '--version' || command === '-V') {
    io.stdout(`retrieval-eval v${VERSION}`)
    return EXIT_CODES.SUCCESS
  }
  if (command !== 'evaluate' && command !== 'compare') {
    io.stderr(HELP)
    io.stderr('')
    io.stderr(`error: unknown command '${command}' (expected evaluate or compare)`)
    return EXIT_CODES.INVALID_INPUT
  }
  try {
    return command === 'evaluate'
      ? await runEvaluate(argv.slice(1), io)
      : await runCompare(argv.slice(1), io)
  } catch (error) {
    if (error instanceof ValidationError) {
      printValidationIssues(io, error)
      return EXIT_CODES.INVALID_INPUT
    }
    if (error instanceof ExecutionError) {
      io.stderr(`invalid input: ${error.message}`)
      return EXIT_CODES.INVALID_INPUT
    }
    io.stderr(`execution failure: ${errorMessage(error)}`)
    return EXIT_CODES.EXECUTION_FAILURE
  }
}

/* ------------------------------------------------------------------ *
 * evaluate
 * ------------------------------------------------------------------ */

const evaluateOptions = {
  dataset: { type: 'string' },
  trace: { type: 'string' },
  metrics: { type: 'string', default: DEFAULT_METRICS },
  out: { type: 'string', default: 'retrieval-eval-report' },
  format: { type: 'string', default: 'json,csv,md' },
  seed: { type: 'string', default: '42' },
  resamples: { type: 'string', default: '2000' },
  confidence: { type: 'string', default: '0.95' },
  'min-samples': { type: 'string', default: '30' },
  threshold: { type: 'string', multiple: true, default: [] as string[] },
  baseline: { type: 'string' },
  'baseline-tolerance': { type: 'string', default: '0' },
  'allow-missing-traces': { type: 'boolean', default: false },
  'allow-unknown-trace-queries': { type: 'boolean', default: false },
  deterministic: { type: 'boolean', default: false },
  name: { type: 'string' },
} satisfies ParseArgsOptionsConfig

async function runEvaluate(args: readonly string[], io: CliIo): Promise<number> {
  let values: {
    dataset?: string
    trace?: string
    metrics: string
    out: string
    format: string
    seed: string
    resamples: string
    confidence: string
    'min-samples': string
    threshold: string[]
    baseline?: string
    'baseline-tolerance': string
    'allow-missing-traces': boolean
    'allow-unknown-trace-queries': boolean
    deterministic: boolean
    name?: string
  }
  try {
    values = parseArgs({
      args: [...args],
      options: evaluateOptions,
      strict: true,
      allowPositionals: false,
    }).values
  } catch (error) {
    throw new ExecutionError(`invalid arguments: ${errorMessage(error)}`)
  }
  if (values.dataset === undefined)
    throw new ExecutionError("option --dataset is required for 'evaluate'")
  if (values.trace === undefined)
    throw new ExecutionError("option --trace is required for 'evaluate'")
  const datasetPath = values.dataset
  const tracePath = values.trace

  const metrics = parseMetricsOption(values.metrics)
  const seed = parseIntegerOption('seed', values.seed, { min: -0x8000_0000, max: 0x7fff_ffff })
  const resamples = parseIntegerOption('resamples', values.resamples, { min: 2 })
  const confidence = parseFloatOption('confidence', values.confidence, 0.01, 0.999)
  const minSamples = parseIntegerOption('min-samples', values['min-samples'], { min: 1 })
  const formats = parseFormatsOption(values.format)
  const thresholds = values.threshold.map((spec) => parseThreshold(spec))
  const baselineTolerance = parseFloatOption(
    'baseline-tolerance',
    values['baseline-tolerance'],
    0,
    1e12
  )
  if (values.baseline === undefined && baselineTolerance !== 0) {
    throw new ExecutionError('option --baseline-tolerance requires --baseline')
  }

  const dataset = await loadInput('dataset', datasetPath, () =>
    loadGoldenDataset(datasetPath, { name: values.name })
  )
  const trace = await loadInput('trace', tracePath, () => loadRetrieverTrace(tracePath))

  const config: EvaluationConfig = {
    metrics,
    seed,
    resamples,
    confidenceLevel: confidence,
    minSampleCount: minSamples,
    onMissingTrace: values['allow-missing-traces'] ? 'ignore' : 'error',
    onUnknownTraceQuery: values['allow-unknown-trace-queries'] ? 'ignore' : 'error',
  }
  validateEvaluationConfig(config)

  const startedAt = process.hrtime.bigint()
  const result = evaluate(dataset, trace, config)
  const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6

  let baselineOutcome = null
  if (values.baseline !== undefined) {
    const baselinePath = values.baseline
    const baselineReport = await loadInput('baseline report', baselinePath, async () => {
      const text = await readFile(baselinePath, 'utf-8')
      return parseEvaluationReport(text)
    })
    baselineOutcome = compareAgainstBaseline(
      baselineReport,
      result,
      baselineTolerance,
      baselinePath
    )
  }
  const thresholdResults = evaluateThresholds(thresholds, aggregateMeans(result))
  const gate = buildGateOutcome(thresholdResults, baselineOutcome)

  const report = buildEvaluationReport(result, {
    execution: executionMetadata(values.deterministic, durationMs),
    gate,
  })

  await writeReports(values.out, formats, {
    json: { name: 'report.json', content: serializeEvaluationReport(report) },
    csv: { name: 'report.csv', content: evaluationReportToCsv(report) },
    md: { name: 'report.md', content: evaluationReportToMarkdown(report) },
  })

  io.stdout(`retrieval-eval v${VERSION} — evaluation summary`)
  io.stdout(
    `dataset: ${datasetPath} (${report.dataset.queryCount} queries, ${report.dataset.gradedQueryCount} graded)`
  )
  io.stdout(
    `trace:   ${tracePath} (${report.trace.recordCount} records, ${report.trace.matchedQueryCount} matched)`
  )
  io.stdout(
    `metrics: ${report.config.metrics.map((spec) => metricKey(spec)).join(', ')} ` +
      `(seed ${report.config.seed}, ${report.config.resamples} resamples, ${(report.config.confidenceLevel * 100).toFixed(0)}% level)`
  )
  for (const metric of Object.values(report.aggregate)) {
    const ci =
      metric.ci === null
        ? 'no CI (degenerate sample)'
        : `CI [${metric.ci.low.toFixed(4)}, ${metric.ci.high.toFixed(4)}]`
    io.stdout(
      `  ${metric.key.padEnd(20)} mean ${metric.summary.mean.toFixed(4)}  ${ci}  n=${metric.summary.n}`
    )
  }
  for (const warning of report.warnings) {
    io.stderr(`warning: [${warning.code}] ${warning.message}`)
  }
  if (gate.mode !== 'none') {
    io.stdout(gate.passed ? 'quality gate: PASS' : 'quality gate: FAIL')
    for (const failure of gate.failures) io.stderr(`  failed: ${failure}`)
  }
  io.stdout(`reports written to: ${values.out}`)
  return gate.passed ? EXIT_CODES.SUCCESS : EXIT_CODES.QUALITY_REGRESSION
}

/* ------------------------------------------------------------------ *
 * compare
 * ------------------------------------------------------------------ */

const compareOptions = {
  dataset: { type: 'string' },
  'trace-a': { type: 'string' },
  'trace-b': { type: 'string' },
  metrics: { type: 'string', default: DEFAULT_METRICS },
  out: { type: 'string', default: 'retrieval-eval-comparison' },
  format: { type: 'string', default: 'json,csv,md' },
  seed: { type: 'string', default: '42' },
  resamples: { type: 'string', default: '2000' },
  confidence: { type: 'string', default: '0.95' },
  'min-samples': { type: 'string', default: '30' },
  alpha: { type: 'string', default: '0.05' },
  'label-a': { type: 'string' },
  'label-b': { type: 'string' },
  'fail-on-regression': { type: 'boolean', default: false },
  deterministic: { type: 'boolean', default: false },
} satisfies ParseArgsOptionsConfig

async function runCompare(args: readonly string[], io: CliIo): Promise<number> {
  let values: {
    dataset?: string
    'trace-a'?: string
    'trace-b'?: string
    metrics: string
    out: string
    format: string
    seed: string
    resamples: string
    confidence: string
    'min-samples': string
    alpha: string
    'label-a'?: string
    'label-b'?: string
    'fail-on-regression': boolean
    deterministic: boolean
  }
  try {
    values = parseArgs({
      args: [...args],
      options: compareOptions,
      strict: true,
      allowPositionals: false,
    }).values
  } catch (error) {
    throw new ExecutionError(`invalid arguments: ${errorMessage(error)}`)
  }
  if (values.dataset === undefined)
    throw new ExecutionError("option --dataset is required for 'compare'")
  if (values['trace-a'] === undefined)
    throw new ExecutionError("option --trace-a is required for 'compare'")
  if (values['trace-b'] === undefined)
    throw new ExecutionError("option --trace-b is required for 'compare'")
  const datasetPath = values.dataset
  const traceAPath = values['trace-a']
  const traceBPath = values['trace-b']

  const metrics = parseMetricsOption(values.metrics)
  const seed = parseIntegerOption('seed', values.seed, { min: -0x8000_0000, max: 0x7fff_ffff })
  const resamples = parseIntegerOption('resamples', values.resamples, { min: 2 })
  const confidence = parseFloatOption('confidence', values.confidence, 0.01, 0.999)
  const minSamples = parseIntegerOption('min-samples', values['min-samples'], { min: 1 })
  const alpha = parseFloatOption('alpha', values.alpha, 0.001, 0.5)
  const formats = parseFormatsOption(values.format)

  const dataset = await loadInput('dataset', datasetPath, () => loadGoldenDataset(datasetPath))
  const traceA = await loadInput('trace-a', traceAPath, () =>
    loadRetrieverTrace(traceAPath, { name: values['label-a'] })
  )
  const traceB = await loadInput('trace-b', traceBPath, () =>
    loadRetrieverTrace(traceBPath, { name: values['label-b'] })
  )

  const evaluationConfig: EvaluationConfig = {
    metrics,
    seed,
    resamples,
    confidenceLevel: confidence,
    minSampleCount: minSamples,
    onMissingTrace: 'error',
    onUnknownTraceQuery: 'error',
  }
  const resultA = evaluate(dataset, traceA, evaluationConfig)
  const resultB = evaluate(dataset, traceB, evaluationConfig)

  const startedAt = process.hrtime.bigint()
  const comparison = compareEvaluations(resultA, resultB, {
    seed,
    resamples,
    confidenceLevel: confidence,
    alpha,
    minSampleCount: minSamples,
  })
  const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6

  const report = buildComparisonReport(comparison, {
    execution: executionMetadata(values.deterministic, durationMs),
  })

  await writeReports(values.out, formats, {
    json: { name: 'comparison.json', content: serializeComparisonReport(report) },
    csv: { name: 'comparison.csv', content: comparisonReportToCsv(report) },
    md: { name: 'comparison.md', content: comparisonReportToMarkdown(report) },
  })

  io.stdout(`retrieval-eval v${VERSION} — paired comparison summary`)
  io.stdout(`runs: ${report.runs.a} vs ${report.runs.b}`)
  io.stdout(
    `options: ${report.options.resamples} resamples, seed ${report.options.seed}, α=${report.options.alpha}`
  )
  for (const metric of report.metrics) {
    const ci =
      metric.ci === null
        ? 'no CI (degenerate sample)'
        : `CI [${metric.ci.low.toFixed(4)}, ${metric.ci.high.toFixed(4)}]`
    io.stdout(
      `  ${metric.metric.padEnd(20)} meanDiff ${metric.meanDiff.toFixed(4)}  ${ci}  p=${metric.pValue.toFixed(4)}${metric.significant ? ' (significant)' : ''}`
    )
  }
  for (const warning of report.warnings) {
    io.stderr(`warning: [${warning.code}] ${warning.message}`)
  }
  if (report.gate.regressions.length > 0) {
    io.stdout(`significant regressions in ${report.runs.b}: ${report.gate.regressions.join(', ')}`)
  }
  if (report.gate.improvements.length > 0) {
    io.stdout(
      `significant improvements in ${report.runs.b}: ${report.gate.improvements.join(', ')}`
    )
  }
  if (values['fail-on-regression'] && !report.gate.passed) {
    io.stdout('comparison gate: FAIL')
    return EXIT_CODES.QUALITY_REGRESSION
  }
  io.stdout(`reports written to: ${values.out}`)
  return EXIT_CODES.SUCCESS
}

#!/usr/bin/env node
/**
 * `retrieval-eval` command-line interface.
 *
 * Evaluates one or more retrieval runs against a judged JSONL dataset,
 * optionally enforces a quality gate, and prints a markdown or JSON report.
 * Designed for CI pipelines: exit code 0 = pass, 1 = gate failure,
 * 2 = usage/file error.
 *
 * ```bash
 * retrieval-eval --dataset qa.jsonl --run bm25=bm25.jsonl --run vector=vector.jsonl \
 *   --gate gate.json --k 1,3,10 --format md --out report.md
 * ```
 *
 * @module cli
 */

import { writeFile } from 'node:fs/promises'
import { EvalError, loadFile, parseDataset, parseRun } from './dataset.js'
import { QualityGate, formatGateReport, type GateResult, type Threshold } from './gate.js'
import { markdownReport } from './report.js'
import { evaluate, type Evaluation } from './runner.js'

/** Injectable output sinks; each receives complete lines. Defaults to `process.stdout` / `process.stderr`. */
export interface CliIO {
  stdout?: (text: string) => void
  stderr?: (text: string) => void
}

/** Internal: a usage error (exit code 2, hint appended). */
class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

const HELP = `retrieval-eval — deterministic retrieval evaluation toolkit

Usage:
  retrieval-eval --dataset <file.jsonl> --run <systemId>=<file.jsonl> [--run ...]
                  [--gate <gate.json>] [--k 1,3,5,10] [--format md|json] [--out <file>]

Options:
  --dataset <file.jsonl>    judged dataset, one case per line:
                            {"queryId":"q1","query":"...","relevant":[{"docId":"d1","grade":3}]}
  --run <id>=<file.jsonl>   ranked run, one result per line:
                            {"queryId":"q1","ranked":["d1","d9","d2"]}
                            repeatable — one per system.
  --gate <gate.json>        thresholds: {"recall@10":{"min":0.5},"mrr":{"min":0.6}}
  --k <csv>                 rank cutoffs for @k metrics (default: 1,3,5,10)
  --format <md|json>        report format (default: md)
  --out <file>              write the report to <file> (it is also printed)
  -h, --help                show this help

Exit codes:
  0  evaluation succeeded (gate passed, or no gate was given)
  1  quality gate failure
  2  usage or file error
`

interface ParsedArgs {
  help: boolean
  dataset?: string
  runs: { systemId: string; file: string }[]
  gate?: string
  kValues?: number[]
  format: 'md' | 'json'
  out?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireValue(argv: string[], i: number, flag: string): string {
  const value = argv[i + 1]
  if (value === undefined || value === '') {
    throw new UsageError(`flag ${flag} requires a value`)
  }
  return value
}

function once(current: string | undefined, value: string, flag: string): string {
  if (current !== undefined) throw new UsageError(`flag ${flag} may only be given once`)
  return value
}

function parseKValues(spec: string): number[] {
  const parts = spec.split(',').map((part) => part.trim())
  if (parts.some((part) => part === '')) {
    throw new UsageError(`--k expects a comma-separated list of integers >= 1 (got "${spec}")`)
  }
  const kValues = parts.map((part) => {
    const k = Number(part)
    if (!Number.isInteger(k) || k < 1) {
      throw new UsageError(`--k expects a comma-separated list of integers >= 1 (got "${spec}")`)
    }
    return k
  })
  if (new Set(kValues).size !== kValues.length) {
    throw new UsageError(`--k values must be unique (got "${spec}")`)
  }
  return kValues
}

function parseRunSpec(spec: string): { systemId: string; file: string } {
  const eq = spec.indexOf('=')
  if (eq <= 0 || eq === spec.length - 1) {
    throw new UsageError(`--run expects <systemId>=<file.jsonl> (got "${spec}")`)
  }
  return { systemId: spec.slice(0, eq), file: spec.slice(eq + 1) }
}

function parseArgs(argv: string[]): ParsedArgs {
  const args: ParsedArgs = { help: false, runs: [], format: 'md' }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? ''
    switch (arg) {
      case '--help':
      case '-h':
        args.help = true
        break
      case '--dataset':
        args.dataset = once(args.dataset, requireValue(argv, i, arg), arg)
        i++
        break
      case '--run': {
        args.runs.push(parseRunSpec(requireValue(argv, i, arg)))
        i++
        break
      }
      case '--gate':
        args.gate = once(args.gate, requireValue(argv, i, arg), arg)
        i++
        break
      case '--k':
        args.kValues = parseKValues(requireValue(argv, i, arg))
        i++
        break
      case '--format': {
        const value = requireValue(argv, i, arg)
        if (value !== 'md' && value !== 'json') {
          throw new UsageError(`--format must be "md" or "json" (got "${value}")`)
        }
        args.format = value
        i++
        break
      }
      case '--out':
        args.out = once(args.out, requireValue(argv, i, arg), arg)
        i++
        break
      default:
        if (arg.startsWith('--')) throw new UsageError(`unknown flag "${arg}"`)
        throw new UsageError(`unexpected argument "${arg}"`)
    }
  }
  return args
}

/** JSON serialization of the evaluation (plus gate verdict, when given). NaN values serialize as null. */
function jsonReport(evaluation: Evaluation, gate?: GateResult): string {
  return JSON.stringify({ ...evaluation, gate }, null, 2) + '\n'
}

/**
 * Run the CLI against `argv` (excluding `node` and the script path).
 *
 * Returns the process exit code: 0 on success (gate passed or absent),
 * 1 when a quality gate failed, 2 for usage or file errors. Never throws —
 * all failures are reported through `stderr` as `error: …` lines.
 *
 * @example
 * ```ts
 * const code = await runCli(['--dataset', 'qa.jsonl', '--run', 'bm25=run.jsonl'])
 * ```
 */
export async function runCli(argv: string[], io: CliIO = {}): Promise<number> {
  const writeOut = io.stdout ?? ((text: string) => process.stdout.write(text))
  const writeErr = io.stderr ?? ((text: string) => process.stderr.write(text))

  try {
    const args = parseArgs(argv)
    if (args.help) {
      writeOut(HELP)
      return 0
    }
    if (args.dataset === undefined) throw new UsageError('missing required flag --dataset')
    if (args.runs.length === 0) throw new UsageError('missing required flag --run')

    const dataset = parseDataset(await loadFile(args.dataset))
    const runs = []
    for (const spec of args.runs) {
      const results = parseRun(await loadFile(spec.file))
      runs.push({ systemId: spec.systemId, results })
    }

    const evaluation = evaluate({ dataset, runs }, { kValues: args.kValues })

    let gateResult: GateResult | undefined
    if (args.gate !== undefined) {
      let gateConfig: unknown
      try {
        gateConfig = JSON.parse(await loadFile(args.gate))
      } catch (err) {
        if (err instanceof EvalError) throw err
        const reason = err instanceof Error ? err.message : String(err)
        throw new EvalError(`cannot parse gate file "${args.gate}": ${reason}`)
      }
      if (!isRecord(gateConfig)) {
        throw new EvalError(`gate file "${args.gate}" must contain a JSON object of thresholds`)
      }
      const gate = new QualityGate(gateConfig as Record<string, Threshold>)
      gateResult = gate.check(evaluation)
    }

    const report =
      args.format === 'json'
        ? jsonReport(evaluation, gateResult)
        : markdownReport(evaluation) +
          (gateResult ? '\n' + formatGateReport(gateResult) + '\n' : '')

    if (args.out !== undefined) {
      await writeFile(args.out, report, 'utf8')
    }
    writeOut(report)
    return gateResult !== undefined && !gateResult.passed ? 1 : 0
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (err instanceof UsageError) {
      writeErr(`error: ${message}\nRun retrieval-eval --help for usage.\n`)
    } else {
      writeErr(`error: ${message}\n`)
    }
    return 2
  }
}

// Default entry point: only run when executed directly (node dist/cli.js …),
// not when imported as a module (e.g. by tests).
if (import.meta.url === `file://${process.argv[1]}`) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exit(code)
  })
}

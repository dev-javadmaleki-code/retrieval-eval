import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { runCli } from '../../src/cli/cli.js'

/**
 * Golden set (from tests/fixtures/hand-calculated.ts) with known metrics:
 * mrr = 0.5833… for the good trace. traceB is worse on every query.
 */
const GOLDEN = [
  '{"queryId":"q1","query":"hybrid retrieval","relevantIds":["d1","d2"],"grades":{"d1":3,"d2":1}}',
  '{"queryId":"q2","query":"lexical ranking","relevantIds":["d3"],"grades":{"d3":2}}',
  '{"queryId":"q3","query":"vector search","relevantIds":["d4","d5","d6"]}',
].join('\n')

const TRACE_A = [
  '{"queryId":"q1","retrievedIds":["d2","d7","d1","d9"]}',
  '{"queryId":"q2","retrievedIds":["d8","d3","d9"]}',
  '{"queryId":"q3","retrievedIds":["d7","d8","d9","d4"]}',
].join('\n')

// worse than A on every query (q3 retrieves no relevant document at all)
const TRACE_B = [
  '{"queryId":"q1","retrievedIds":["d7","d9","d2","d1"]}',
  '{"queryId":"q2","retrievedIds":["d8","d9","d3"]}',
  '{"queryId":"q3","retrievedIds":["d9","d8","d7","d1"]}',
].join('\n')

const TRACE_MISSING_QUERY = [
  '{"queryId":"q1","retrievedIds":["d2","d7","d1","d9"]}',
  '{"queryId":"q2","retrievedIds":["d8","d3","d9"]}',
].join('\n')

const TRACE_UNKNOWN_QUERY = [
  '{"queryId":"q1","retrievedIds":["d2","d7","d1","d9"]}',
  '{"queryId":"q2","retrievedIds":["d8","d3","d9"]}',
  '{"queryId":"q3","retrievedIds":["d7","d8","d9","d4"]}',
  '{"queryId":"q9","retrievedIds":["d1"]}',
].join('\n')

const GOLDEN_DUPLICATE = `${GOLDEN}\n${GOLDEN.split('\n')[0]}\n`

class Io {
  readonly stdoutLines: string[] = []
  readonly stderrLines: string[] = []
  readonly io = {
    stdout: (line: string): void => {
      this.stdoutLines.push(line)
    },
    stderr: (line: string): void => {
      this.stderrLines.push(line)
    },
  }
  get out(): string {
    return this.stdoutLines.join('\n')
  }
  get err(): string {
    return this.stderrLines.join('\n')
  }
}

let dir: string
let golden: string
let traceA: string
let traceB: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cli-core-'))
  golden = join(dir, 'golden.jsonl')
  traceA = join(dir, 'trace-a.jsonl')
  traceB = join(dir, 'trace-b.jsonl')
  await writeFile(golden, GOLDEN, 'utf-8')
  await writeFile(traceA, TRACE_A, 'utf-8')
  await writeFile(traceB, TRACE_B, 'utf-8')
  await writeFile(join(dir, 'missing.jsonl'), TRACE_MISSING_QUERY, 'utf-8')
  await writeFile(join(dir, 'unknown.jsonl'), TRACE_UNKNOWN_QUERY, 'utf-8')
  await writeFile(join(dir, 'dup.jsonl'), GOLDEN_DUPLICATE, 'utf-8')
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('retrieval-eval CLI — top-level dispatch', () => {
  it('prints help and exits 0 for --help, and 2 with guidance when empty', async () => {
    const help = new Io()
    expect(await runCli(['--help'], help.io)).toBe(0)
    expect(help.out).toContain('Usage:')
    expect(await runCli(['help'], new Io().io)).toBe(0)

    const empty = new Io()
    expect(await runCli([], empty.io)).toBe(2)
    expect(empty.err).toContain('missing command')

    const unknown = new Io()
    expect(await runCli(['warp'], unknown.io)).toBe(2)
    expect(unknown.err).toContain("unknown command 'warp'")
  })

  it('prints its version for --version', async () => {
    const io = new Io()
    expect(await runCli(['--version'], io.io)).toBe(0)
    expect(io.out).toMatch(/^retrieval-eval v\d+\.\d+\.\d+$/)
  })
})

describe('retrieval-eval CLI — evaluate', () => {
  it('writes deterministic json/csv/md reports and exits 0 without a gate', async () => {
    const out1 = join(dir, 'run1')
    const out2 = join(dir, 'run2')
    const first = new Io()
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          traceA,
          '--out',
          out1,
          '--metrics',
          'mrr,ndcg@3',
          '--resamples',
          '200',
          '--deterministic',
        ],
        first.io
      )
    ).toBe(0)
    expect(first.out).toContain('evaluation summary')
    expect(first.out).toContain('reports written to')

    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          traceA,
          '--out',
          out2,
          '--metrics',
          'mrr,ndcg@3',
          '--resamples',
          '200',
          '--deterministic',
        ],
        new Io().io
      )
    ).toBe(0)
    for (const name of ['report.json', 'report.csv', 'report.md']) {
      const a = await readFile(join(out1, name), 'utf-8')
      const b = await readFile(join(out2, name), 'utf-8')
      expect(a).toBe(b) // --deterministic → byte-identical
    }
    const json = JSON.parse(await readFile(join(out1, 'report.json'), 'utf-8')) as {
      aggregate: Record<string, { summary: { mean: number } }>
    }
    expect(json.aggregate['mrr']?.summary.mean).toBeCloseTo(0.5833333333333334, 9)
    const markdown = await readFile(join(out1, 'report.md'), 'utf-8')
    expect(markdown).toContain('# Retrieval evaluation report')
  })

  it('honors --format json by writing only report.json', async () => {
    const out = join(dir, 'json-only')
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          traceA,
          '--out',
          out,
          '--metrics',
          'mrr',
          '--resamples',
          '100',
          '--format',
          'json',
          '--deterministic',
        ],
        new Io().io
      )
    ).toBe(0)
    expect(await readdir(out)).toEqual(['report.json'])
  })

  it('passes and fails threshold gates with exit codes 0 and 1', async () => {
    const pass = new Io()
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          traceA,
          '--out',
          join(dir, 'gate-pass'),
          '--metrics',
          'mrr',
          '--resamples',
          '100',
          '--threshold',
          'mrr>=0.5',
          '--deterministic',
        ],
        pass.io
      )
    ).toBe(0)
    expect(pass.out).toContain('quality gate: PASS')

    const fail = new Io()
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          traceA,
          '--out',
          join(dir, 'gate-fail'),
          '--metrics',
          'mrr',
          '--resamples',
          '100',
          '--threshold',
          'mrr>=0.9',
          '--deterministic',
        ],
        fail.io
      )
    ).toBe(1)
    expect(fail.out).toContain('quality gate: FAIL')
    expect(fail.err).toContain('failed: threshold mrr>=0.9 failed')
  })

  it('detects regressions against a baseline report (exit 1)', async () => {
    const baselineDir = join(dir, 'baseline-run')
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          traceA,
          '--out',
          baselineDir,
          '--metrics',
          'mrr',
          '--resamples',
          '100',
          '--deterministic',
        ],
        new Io().io
      )
    ).toBe(0)

    // same numbers as the baseline → pass
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          traceA,
          '--out',
          join(dir, 'same-run'),
          '--metrics',
          'mrr',
          '--resamples',
          '100',
          '--baseline',
          join(baselineDir, 'report.json'),
          '--deterministic',
        ],
        new Io().io
      )
    ).toBe(0)

    // the weaker trace regresses mrr → exit 1 with a baseline regression line
    const regressed = new Io()
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          traceB,
          '--out',
          join(dir, 'worse-run'),
          '--metrics',
          'mrr',
          '--resamples',
          '100',
          '--baseline',
          join(baselineDir, 'report.json'),
          '--deterministic',
        ],
        regressed.io
      )
    ).toBe(1)
    expect(regressed.out).toContain('quality gate: FAIL')
    expect(regressed.err).toContain('baseline regression on mrr')
  })

  it('downgrades missing traces and unknown trace queries to warnings when allowed', async () => {
    const strictMissing = new Io()
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          join(dir, 'missing.jsonl'),
          '--out',
          join(dir, 'missing-run'),
          '--metrics',
          'mrr',
          '--resamples',
          '100',
        ],
        strictMissing.io
      )
    ).toBe(2)
    expect(strictMissing.err).toContain('invalid input')

    const lenientMissing = new Io()
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          join(dir, 'missing.jsonl'),
          '--out',
          join(dir, 'missing-lenient'),
          '--metrics',
          'mrr',
          '--resamples',
          '100',
          '--allow-missing-traces',
          '--deterministic',
        ],
        lenientMissing.io
      )
    ).toBe(0)
    expect(lenientMissing.err).toContain('warning')

    const lenientUnknown = new Io()
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          golden,
          '--trace',
          join(dir, 'unknown.jsonl'),
          '--out',
          join(dir, 'unknown-lenient'),
          '--metrics',
          'mrr',
          '--resamples',
          '100',
          '--allow-unknown-trace-queries',
          '--deterministic',
        ],
        lenientUnknown.io
      )
    ).toBe(0)
  })

  it('rejects bad invocations with exit code 2', async () => {
    const cases: string[][] = [
      ['evaluate'],
      ['evaluate', '--dataset', golden],
      ['evaluate', '--trace', traceA],
      ['evaluate', '--dataset', golden, '--trace', traceA, '--metrics', 'bogus-metric'],
      ['evaluate', '--dataset', golden, '--trace', traceA, '--seed', '1.5'],
      ['evaluate', '--dataset', golden, '--trace', traceA, '--resamples', '1'],
      ['evaluate', '--dataset', golden, '--trace', traceA, '--confidence', '1'],
      ['evaluate', '--dataset', golden, '--trace', traceA, '--format', 'xml'],
      ['evaluate', '--dataset', golden, '--trace', traceA, '--baseline-tolerance', '0.1'],
      ['evaluate', '--dataset', golden, '--trace', traceA, '--threshold', 'mrr~0.5'],
      ['evaluate', '--dataset', golden, '--trace', traceA, '--no-such-flag'],
    ]
    for (const args of cases) {
      const io = new Io()
      expect(await runCli(args, io.io), args.join(' ')).toBe(2)
      expect(io.err.length).toBeGreaterThan(0)
    }
  })

  it('maps unreadable datasets to exit 2 with a clear message', async () => {
    const missing = new Io()
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          join(dir, 'nope.jsonl'),
          '--trace',
          traceA,
          '--out',
          join(dir, 'x'),
        ],
        missing.io
      )
    ).toBe(2)
    expect(missing.err).toContain('dataset file not found')

    const malformed = new Io()
    expect(
      await runCli(
        [
          'evaluate',
          '--dataset',
          join(dir, 'dup.jsonl'),
          '--trace',
          traceA,
          '--out',
          join(dir, 'y'),
        ],
        malformed.io
      )
    ).toBe(2)
    expect(malformed.err).toContain('duplicate queryId')
    expect(malformed.err).toMatch(/dup\.jsonl:\d+:\d+/)
  })
})

describe('retrieval-eval CLI — compare', () => {
  it('compares two traces and reports regressions in run B', async () => {
    const io = new Io()
    expect(
      await runCli(
        [
          'compare',
          '--dataset',
          golden,
          '--trace-a',
          traceA,
          '--trace-b',
          traceB,
          '--metrics',
          'mrr',
          '--resamples',
          '200',
          '--label-a',
          'bm25',
          '--label-b',
          'dense',
          '--out',
          join(dir, 'comparison'),
          '--deterministic',
        ],
        io.io
      )
    ).toBe(0)
    expect(io.out).toContain('bm25 vs dense')
    expect(io.out).toContain('significant regressions in dense: mrr')
    const csv = await readFile(join(dir, 'comparison', 'comparison.csv'), 'utf-8')
    expect(csv.split('\n')[0]).toBe(
      'metric,pairs,mean_a,mean_b,mean_diff,ci_low,ci_high,p_value,significant'
    )
    const json = JSON.parse(
      await readFile(join(dir, 'comparison', 'comparison.json'), 'utf-8')
    ) as {
      gate: { regressions: string[]; improvements: string[]; passed: boolean }
    }
    expect(json.gate.regressions).toContain('mrr')
    expect(json.gate.improvements).toEqual([])
    expect(json.gate.passed).toBe(false)
  })

  it('exits 1 with --fail-on-regression when run B regresses', async () => {
    const io = new Io()
    expect(
      await runCli(
        [
          'compare',
          '--dataset',
          golden,
          '--trace-a',
          traceA,
          '--trace-b',
          traceB,
          '--metrics',
          'mrr',
          '--resamples',
          '200',
          '--fail-on-regression',
          '--out',
          join(dir, 'comparison-fail'),
          '--deterministic',
        ],
        io.io
      )
    ).toBe(1)
    expect(io.out).toContain('comparison gate: FAIL')
  })

  it('exits 0 for identical runs and requires all inputs', async () => {
    const same = new Io()
    expect(
      await runCli(
        [
          'compare',
          '--dataset',
          golden,
          '--trace-a',
          traceA,
          '--trace-b',
          traceA,
          '--metrics',
          'mrr',
          '--resamples',
          '100',
          '--out',
          join(dir, 'comparison-same'),
          '--deterministic',
        ],
        same.io
      )
    ).toBe(0)
    expect(same.out).toContain('reports written to')

    const missing = new Io()
    expect(await runCli(['compare', '--dataset', golden, '--trace-a', traceA], missing.io)).toBe(2)
    expect(missing.err).toContain('--trace-b')
  })
})

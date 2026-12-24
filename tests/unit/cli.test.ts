import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from '../../src/cli.js'

const datasetJsonl = [
  '{"queryId":"q1","query":"hybrid search","relevant":[{"docId":"d1","grade":2},{"docId":"d2","grade":1}]}',
  '{"queryId":"q2","query":"rerankers","relevant":[{"docId":"d3","grade":1}]}',
  '{"queryId":"q3","query":"chunking","relevant":[{"docId":"d4","grade":1},{"docId":"d5","grade":1},{"docId":"d6","grade":2}]}',
].join('\n')

const runGoodJsonl = [
  '{"queryId":"q1","ranked":["d1","x","d2"]}',
  '{"queryId":"q2","ranked":["y","d3"]}',
  '{"queryId":"q3","ranked":["d4"]}',
].join('\n')

const runWeakJsonl = [
  '{"queryId":"q1","ranked":["x","d1","d2"]}',
  '{"queryId":"q2","ranked":["z"]}',
].join('\n')

let dir: string

function capture() {
  let out = ''
  let err = ''
  return {
    stdout: (text: string) => {
      out += text
    },
    stderr: (text: string) => {
      err += text
    },
    text: () => out,
    errText: () => err,
  }
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'retrieval-eval-cli-'))
  await writeFile(join(dir, 'dataset.jsonl'), datasetJsonl, 'utf8')
  await writeFile(join(dir, 'good.jsonl'), runGoodJsonl, 'utf8')
  await writeFile(join(dir, 'weak.jsonl'), runWeakJsonl, 'utf8')
  await writeFile(
    join(dir, 'gate-strict.json'),
    JSON.stringify({ 'recall@10': { min: 0.99 }, mrr: { min: 0.95 } }),
    'utf8'
  )
  await writeFile(
    join(dir, 'gate-loose.json'),
    JSON.stringify({ 'recall@10': { min: 0.01 } }),
    'utf8'
  )
  await writeFile(join(dir, 'gate-broken.json'), '{not json', 'utf8')
  await writeFile(join(dir, 'gate-array.json'), '[1,2]', 'utf8')
  await writeFile(join(dir, 'bad-dataset.jsonl'), '{"queryId":"q1"}\n{oops}\n', 'utf8')
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

function paths() {
  return {
    dataset: join(dir, 'dataset.jsonl'),
    good: join(dir, 'good.jsonl'),
    weak: join(dir, 'weak.jsonl'),
  }
}

describe('runCli — happy path', () => {
  it('exit 0 with a markdown table over two systems', async () => {
    const io = capture()
    const { dataset, good, weak } = paths()
    const code = await runCli(
      ['--dataset', dataset, '--run', `good=${good}`, '--run', `weak=${weak}`],
      io
    )
    expect(code).toBe(0)
    expect(io.errText()).toBe('')
    expect(io.text()).toContain('# Retrieval evaluation report')
    expect(io.text()).toContain('Systems: 2 — queries: 3 — k values: 1, 3, 5, 10')
    expect(io.text()).toContain('| System |')
    expect(io.text()).toContain('| `recall@1` |')
    expect(io.text()).toContain('| good |')
    expect(io.text()).toContain('| weak |')
  })

  it('missing queries in a run still evaluate (zero-filled rows, exit 0)', async () => {
    const io = capture()
    const { dataset, weak } = paths()
    const code = await runCli(['--dataset', dataset, '--run', `weak=${weak}`], io)
    expect(code).toBe(0)
    expect(io.text()).toContain('queries: 3')
  })

  it('--k restricts the cutoffs', async () => {
    const io = capture()
    const { dataset, good } = paths()
    const code = await runCli(['--dataset', dataset, '--run', `a=${good}`, '--k', '1,2'], io)
    expect(code).toBe(0)
    expect(io.text()).toContain('`recall@2`')
    expect(io.text()).not.toContain('`recall@3`')
  })

  it('--out writes the report to a file (and still prints it)', async () => {
    const io = capture()
    const { dataset, good } = paths()
    const outPath = join(dir, 'out-report.md')
    const code = await runCli(['--dataset', dataset, '--run', `a=${good}`, '--out', outPath], io)
    expect(code).toBe(0)
    const written = await readFile(outPath, 'utf8')
    expect(written).toBe(io.text())
    expect(written).toContain('# Retrieval evaluation report')
  })

  it('--format json emits a parseable evaluation document', async () => {
    const io = capture()
    const { dataset, good, weak } = paths()
    const code = await runCli(
      ['--dataset', dataset, '--run', `good=${good}`, '--run', `weak=${weak}`, '--format', 'json'],
      io
    )
    expect(code).toBe(0)
    const parsed = JSON.parse(io.text()) as {
      kValues: number[]
      systems: { systemId: string; metrics: Record<string, number> }[]
      perQuery: unknown[]
    }
    expect(parsed.kValues).toEqual([1, 3, 5, 10])
    expect(parsed.systems).toHaveLength(2)
    expect(parsed.systems[0]?.metrics['mrr']).toBeTypeOf('number')
    expect(parsed.perQuery).toHaveLength(6)
    expect(parsed.systems[0]?.systemId).toBe('good')
  })
})

describe('runCli — quality gates', () => {
  it('gate failure → exit 1 with the failure list in the report', async () => {
    const io = capture()
    const { dataset, good } = paths()
    const code = await runCli(
      ['--dataset', dataset, '--run', `good=${good}`, '--gate', join(dir, 'gate-strict.json')],
      io
    )
    expect(code).toBe(1)
    expect(io.text()).toContain('Quality gate: FAIL')
    expect(io.text()).toContain('recall@10')
    expect(io.text()).toContain('Exit code: 1')
  })

  it('gate pass → exit 0 with a PASS report', async () => {
    const io = capture()
    const { dataset, good } = paths()
    const code = await runCli(
      ['--dataset', dataset, '--run', `good=${good}`, '--gate', join(dir, 'gate-loose.json')],
      io
    )
    expect(code).toBe(0)
    expect(io.text()).toContain('Quality gate: PASS')
    expect(io.text()).toContain('Exit code: 0')
  })

  it('gate verdict is embedded in the JSON output', async () => {
    const io = capture()
    const { dataset, good } = paths()
    const code = await runCli(
      [
        '--dataset',
        dataset,
        '--run',
        `good=${good}`,
        '--gate',
        join(dir, 'gate-strict.json'),
        '--format',
        'json',
      ],
      io
    )
    expect(code).toBe(1)
    const parsed = JSON.parse(io.text()) as { gate?: { passed: boolean; failures: unknown[] } }
    expect(parsed.gate?.passed).toBe(false)
    expect(parsed.gate?.failures.length).toBeGreaterThan(0)
  })

  it('unparseable gate file → exit 2', async () => {
    const io = capture()
    const { dataset, good } = paths()
    const code = await runCli(
      ['--dataset', dataset, '--run', `good=${good}`, '--gate', join(dir, 'gate-broken.json')],
      io
    )
    expect(code).toBe(2)
    expect(io.errText()).toContain('error:')
  })

  it('gate file that is not an object → exit 2', async () => {
    const io = capture()
    const { dataset, good } = paths()
    const code = await runCli(
      ['--dataset', dataset, '--run', `good=${good}`, '--gate', join(dir, 'gate-array.json')],
      io
    )
    expect(code).toBe(2)
    expect(io.errText()).toContain('thresholds')
  })
})

describe('runCli — usage and file errors (exit 2)', () => {
  it('missing --dataset', async () => {
    const io = capture()
    expect(await runCli(['--run', `a=${join(dir, 'good.jsonl')}`], io)).toBe(2)
    expect(io.errText()).toContain('--dataset')
  })

  it('missing --run', async () => {
    const io = capture()
    expect(await runCli(['--dataset', join(dir, 'dataset.jsonl')], io)).toBe(2)
    expect(io.errText()).toContain('--run')
  })

  it('missing run file (ENOENT)', async () => {
    const io = capture()
    const code = await runCli(
      ['--dataset', join(dir, 'dataset.jsonl'), '--run', 'a=no-such-file.jsonl'],
      io
    )
    expect(code).toBe(2)
    expect(io.errText()).toContain('error:')
  })

  it('unknown flag', async () => {
    const io = capture()
    expect(await runCli(['--bogus'], io)).toBe(2)
    expect(io.errText()).toContain('unknown flag "--bogus"')
  })

  it('unexpected positional argument', async () => {
    const io = capture()
    expect(await runCli(['stray'], io)).toBe(2)
    expect(io.errText()).toContain('unexpected argument "stray"')
  })

  it('flag without a value', async () => {
    const io = capture()
    expect(await runCli(['--dataset'], io)).toBe(2)
    expect(io.errText()).toContain('requires a value')
  })

  it('empty string value for a flag', async () => {
    const io = capture()
    expect(await runCli(['--dataset', ''], io)).toBe(2)
    expect(io.errText()).toContain('requires a value')
  })

  it('duplicate non-repeatable flags', async () => {
    const io = capture()
    const { dataset, good } = paths()
    expect(
      await runCli(['--dataset', dataset, '--dataset', dataset, '--run', `a=${good}`], io)
    ).toBe(2)
    expect(io.errText()).toContain('may only be given once')
  })

  it('invalid --format', async () => {
    const io = capture()
    const { dataset, good } = paths()
    expect(await runCli(['--dataset', dataset, '--run', `a=${good}`, '--format', 'xml'], io)).toBe(
      2
    )
    expect(io.errText()).toContain('--format')
  })

  it('invalid --k specs: non-integer, below 1, duplicates', async () => {
    const { dataset, good } = paths()
    for (const spec of ['a,b', '0,1', '1,1', '1,,2']) {
      const io = capture()
      expect(await runCli(['--dataset', dataset, '--run', `a=${good}`, '--k', spec], io)).toBe(2)
      expect(io.errText()).toContain('--k')
    }
  })

  it('malformed --run specs', async () => {
    const { dataset } = paths()
    for (const spec of ['nofile', '=file.jsonl', 'sys=']) {
      const io = capture()
      expect(await runCli(['--dataset', dataset, '--run', spec], io)).toBe(2)
      expect(io.errText()).toContain('--run expects')
    }
  })

  it('invalid dataset JSONL reports the physical line number', async () => {
    const io = capture()
    await writeFile(join(dir, 'bad-dataset.jsonl'), '{"queryId":"q1"}\n{oops}\n', 'utf8')
    const code = await runCli(
      ['--dataset', join(dir, 'bad-dataset.jsonl'), '--run', `a=${join(dir, 'good.jsonl')}`],
      io
    )
    expect(code).toBe(2)
    expect(io.errText()).toContain('line 2')
  })

  it('dataset validation errors surface as exit 2', async () => {
    const io = capture()
    await writeFile(
      join(dir, 'invalid-dataset.jsonl'),
      '{"queryId":"q1","query":"x","relevant":[{"docId":"d","grade":-1}]}\n',
      'utf8'
    )
    const code = await runCli(
      ['--dataset', join(dir, 'invalid-dataset.jsonl'), '--run', `a=${join(dir, 'good.jsonl')}`],
      io
    )
    expect(code).toBe(2)
    expect(io.errText()).toContain('grade')
  })

  it('--out to an unwritable path → exit 2', async () => {
    const io = capture()
    const { dataset, good } = paths()
    const code = await runCli(
      ['--dataset', dataset, '--run', `a=${good}`, '--out', '/nonexistent-dir/report.md'],
      io
    )
    expect(code).toBe(2)
    expect(io.errText()).toContain('error:')
  })
})

describe('runCli — help and default IO', () => {
  it('--help prints usage and exits 0', async () => {
    const io = capture()
    expect(await runCli(['--help'], io)).toBe(0)
    expect(io.text()).toContain('--dataset')
    expect(io.text()).toContain('Exit codes')
  })

  it('-h is an alias for --help', async () => {
    const io = capture()
    expect(await runCli(['-h'], io)).toBe(0)
    expect(io.text()).toContain('Usage:')
  })

  it('uses process.stdout / process.stderr when no IO is provided', async () => {
    // --help writes to the real stdout; a bad flag writes to the real stderr
    expect(await runCli(['--help'])).toBe(0)
    expect(await runCli(['--nope'])).toBe(2)
  })
})

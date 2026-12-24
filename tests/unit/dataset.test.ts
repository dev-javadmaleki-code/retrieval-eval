import { describe, expect, it } from 'vitest'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  EvalError,
  formatJsonl,
  loadFile,
  parseDataset,
  parseJsonl,
  parseRun,
} from '../../src/dataset.js'

describe('parseJsonl', () => {
  it('parses one JSON value per line', () => {
    expect(parseJsonl('{"a":1}\n{"a":2}\n')).toEqual([{ a: 1 }, { a: 2 }])
  })

  it('skips blank and whitespace-only lines', () => {
    const text = '{"a":1}\n\n   \t\n{"a":2}\n\n'
    expect(parseJsonl(text)).toEqual([{ a: 1 }, { a: 2 }])
  })

  it('accepts scalar and array rows', () => {
    expect(parseJsonl('42\n"hi"\n[1,2]\nnull\n')).toEqual([42, 'hi', [1, 2], null])
  })

  it('returns [] for empty and whitespace-only input', () => {
    expect(parseJsonl('')).toEqual([])
    expect(parseJsonl('\n\n  \n')).toEqual([])
  })

  it('throws EvalError naming the line number on invalid JSON', () => {
    expect(() => parseJsonl('{"a":1}\n{oops}\n')).toThrow(EvalError)
    expect(() => parseJsonl('{"a":1}\n{oops}\n')).toThrow(/line 2/)
  })

  it('line numbers count blank lines (physical numbering)', () => {
    expect(() => parseJsonl('{"a":1}\n\n\n{bad\n')).toThrow(/line 4/)
  })

  it('EvalError is an Error with name "EvalError"', () => {
    try {
      parseJsonl('nope')
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(Error)
      expect((err as EvalError).name).toBe('EvalError')
    }
  })
})

describe('parseDataset', () => {
  const valid = [
    JSON.stringify({
      queryId: 'q1',
      query: 'what is rust',
      relevant: [
        { docId: 'd1', grade: 3 },
        { docId: 'd2', grade: 1 },
      ],
    }),
    JSON.stringify({
      queryId: 'q2',
      query: 'vector search',
      relevant: [{ docId: 'd9', grade: 0 }],
    }),
  ].join('\n')

  it('parses valid cases with graded and zero-grade judgments', () => {
    const cases = parseDataset(valid)
    expect(cases).toHaveLength(2)
    expect(cases[0]).toEqual({
      queryId: 'q1',
      query: 'what is rust',
      relevant: [
        { docId: 'd1', grade: 3 },
        { docId: 'd2', grade: 1 },
      ],
    })
    // grade 0 = irrelevant exclusion, still a valid judgment
    expect(cases[1]?.relevant).toEqual([{ docId: 'd9', grade: 0 }])
  })

  it('rejects non-object rows', () => {
    expect(() => parseDataset('42\n')).toThrow(EvalError)
    expect(() => parseDataset('[]\n')).toThrow(/dataset row 1: must be a JSON object/)
  })

  it('rejects missing or empty queryId', () => {
    expect(() => parseDataset('{"query":"x","relevant":[]}\n')).toThrow(/queryId/)
    expect(() => parseDataset('{"queryId":"","query":"x","relevant":[]}\n')).toThrow(/queryId/)
  })

  it('rejects non-string query', () => {
    expect(() => parseDataset('{"queryId":"q","query":7,"relevant":[]}\n')).toThrow(/query/)
  })

  it('rejects non-array relevant', () => {
    expect(() => parseDataset('{"queryId":"q","query":"x","relevant":"d1"}\n')).toThrow(/relevant/)
  })

  it('rejects relevant entries without docId', () => {
    const row = JSON.stringify({ queryId: 'q', query: 'x', relevant: [{ grade: 1 }] })
    expect(() => parseDataset(`${row}\n`)).toThrow(/relevant\[0\]\.docId/)
  })

  it('rejects negative or non-finite grades', () => {
    const row = (grade: unknown) =>
      JSON.stringify({ queryId: 'q', query: 'x', relevant: [{ docId: 'd', grade }] })
    expect(() => parseDataset(`${row(-1)}\n`)).toThrow(/grade/)
    expect(() => parseDataset(`${row('2')}\n`)).toThrow(/grade/)
    expect(() => parseDataset(`${row(null)}\n`)).toThrow(/grade/)
  })

  it('rejects duplicate docIds within one case', () => {
    const row = JSON.stringify({
      queryId: 'q',
      query: 'x',
      relevant: [
        { docId: 'd', grade: 1 },
        { docId: 'd', grade: 2 },
      ],
    })
    expect(() => parseDataset(`${row}\n`)).toThrow(/duplicate docId "d"/)
  })

  it('rejects duplicate queryIds across cases', () => {
    const row = JSON.stringify({ queryId: 'q', query: 'x', relevant: [] })
    expect(() => parseDataset(`${row}\n${row}\n`)).toThrow(/duplicate queryId "q"/)
  })

  it('error messages name the 1-based row number', () => {
    const ok = JSON.stringify({ queryId: 'q1', query: 'x', relevant: [] })
    const bad = JSON.stringify({ queryId: '', query: 'x', relevant: [] })
    expect(() => parseDataset(`${ok}\n${bad}\n`)).toThrow(/dataset row 2/)
  })

  it('accepts an empty relevant list (pure non-retrieval query)', () => {
    expect(parseDataset('{"queryId":"q","query":"x","relevant":[]}\n')).toEqual([
      { queryId: 'q', query: 'x', relevant: [] },
    ])
  })
})

describe('parseRun', () => {
  it('parses valid run rows', () => {
    const run = parseRun('{"queryId":"q1","ranked":["d1","d2"]}\n{"queryId":"q2","ranked":[]}\n')
    expect(run).toEqual([
      { queryId: 'q1', ranked: ['d1', 'd2'] },
      { queryId: 'q2', ranked: [] },
    ])
  })

  it('rejects ranked entries that are not strings', () => {
    expect(() => parseRun('{"queryId":"q1","ranked":["d1",2]}\n')).toThrow(/ranked\[1\]/)
  })

  it('rejects missing or non-array ranked', () => {
    expect(() => parseRun('{"queryId":"q1"}\n')).toThrow(/ranked/)
    expect(() => parseRun('{"queryId":"q1","ranked":"d1"}\n')).toThrow(/ranked/)
  })

  it('rejects missing or empty queryId', () => {
    expect(() => parseRun('{"ranked":[]}\n')).toThrow(/queryId/)
    expect(() => parseRun('{"queryId":"","ranked":[]}\n')).toThrow(/queryId/)
  })

  it('rejects non-object rows', () => {
    expect(() => parseRun('"nope"\n')).toThrow(/must be a JSON object/)
  })

  it('rejects duplicate queryIds within the run', () => {
    expect(() => parseRun('{"queryId":"q","ranked":[]}\n{"queryId":"q","ranked":["d"]}\n')).toThrow(
      /duplicate queryId "q" in run/
    )
  })
})

describe('formatJsonl', () => {
  it('serializes rows one per line with a trailing newline', () => {
    expect(formatJsonl([{ a: 1 }, { b: 2 }])).toBe('{"a":1}\n{"b":2}\n')
    expect(formatJsonl([{ a: 1 }])).toBe('{"a":1}\n')
  })

  it('serializes [] to the empty string', () => {
    expect(formatJsonl([])).toBe('')
  })

  it('round-trips through parseJsonl', () => {
    const rows = [
      { queryId: 'q1', query: 'hello', relevant: [{ docId: 'd1', grade: 2 }] },
      { queryId: 'q2', query: 'world', relevant: [] },
    ]
    expect(parseJsonl(formatJsonl(rows))).toEqual(rows)
  })

  it('round-trips blank-line handling', () => {
    const text = '{"a":1}\n\n{"b":2}\n'
    expect(formatJsonl(parseJsonl(text))).toBe('{"a":1}\n{"b":2}\n')
  })
})

describe('loadFile', () => {
  it('reads a UTF-8 file from disk', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'retrieval-eval-dataset-'))
    const path = join(dir, 'round-trip.jsonl')
    const rows = [{ queryId: 'q', query: 'x', relevant: [{ docId: 'd', grade: 1 }] }]
    await writeFile(path, formatJsonl(rows), 'utf8')
    expect(parseDataset(await loadFile(path))).toEqual(rows)
  })

  it('propagates ENOENT for missing files', async () => {
    await expect(loadFile('/nonexistent/retrieval-eval-missing.jsonl')).rejects.toThrow(/ENOENT/)
  })
})

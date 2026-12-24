import { describe, expect, it } from 'vitest'
import { MAX_JSON_DEPTH, scanJsonLine } from '../../src/core/locate.js'

describe('scanJsonLine: values round-trip', () => {
  it('parses the fixture record with exact key locations', () => {
    const line = '{"queryId": "q1", "relevantIds": ["d1", "d2"], "grades": {"d1": 3}}'
    const scan = scanJsonLine(line)
    expect(scan.ok).toBe(true)
    if (!scan.ok) return
    expect(scan.value).toEqual({
      queryId: 'q1',
      relevantIds: ['d1', 'd2'],
      grades: { d1: 3 },
    })
    // 1-based columns: '{'=1, '"queryId"' starts at column 2
    expect(scan.locations.get('')).toBe(1)
    expect(scan.locations.get('queryId')).toBe(2)
    expect(scan.locations.get('relevantIds')).toBe(19)
    expect(scan.locations.get('relevantIds[0]')).toBe(35)
    expect(scan.locations.get('relevantIds[1]')).toBe(41)
    expect(scan.locations.get('grades')).toBe(48)
    expect(scan.locations.get('grades.d1')).toBe(59)
  })

  it('parses all JSON value types', () => {
    for (const [text, value] of [
      ['null', null],
      ['true', true],
      ['false', false],
      ['0', 0],
      ['-0', -0],
      ['42', 42],
      ['-42', -42],
      ['3.5', 3.5],
      ['-3.5e-2', -0.035],
      ['1E+2', 100],
      ['""', ''],
      ['"hello"', 'hello'],
      ['[]', []],
      ['{}', {}],
      ['[1, "two", null, [false]]', [1, 'two', null, [false]]],
      ['{"a": {"b": [1, {"c": 2}]}}', { a: { b: [1, { c: 2 }] } }],
    ] as const) {
      const scan = scanJsonLine(text)
      expect(scan.ok, text).toBe(true)
      if (scan.ok) expect(scan.value).toEqual(value)
    }
  })

  it('decodes all string escapes including surrogate pairs', () => {
    const scan = scanJsonLine('"a\\"b\\\\c\\/d\\be\\ff\\ng\\rh\\ti\\u0041\\u00e9\\ud83d\\ude00z"')
    expect(scan.ok).toBe(true)
    if (scan.ok) {
      expect(scan.value).toBe('a"b\\c/d\be\ff\ng\rh\tiA\u00e9\ud83d\ude00z')
    }
  })

  it('accepts surrounding whitespace and reports the root at the first value char', () => {
    const scan = scanJsonLine('   [1]  ')
    expect(scan.ok).toBe(true)
    if (scan.ok) {
      expect(scan.value).toEqual([1])
      expect(scan.locations.get('')).toBe(4)
      expect(scan.locations.get('[0]')).toBe(5)
    }
  })

  it('records nested paths through arrays of objects', () => {
    const scan = scanJsonLine('{"retriever": {"params": {"bm25": {"k1": 1.2}}}}')
    expect(scan.ok).toBe(true)
    if (scan.ok) {
      expect(scan.locations.has('retriever.params.bm25.k1')).toBe(true)
    }
  })
})

describe('scanJsonLine: syntax errors report exact columns', () => {
  const cases: readonly [string, number, string][] = [
    ['', 1, 'expected a JSON value'],
    ['   ', 1, 'expected a JSON value'],
    ['[1, 2', 6, "expected ',' or ']' in array"],
    ['{"a": 1', 8, "expected ',' or '}' in object"],
    ['{"a" 1}', 6, "expected ':' after object key 'a'"],
    ['{"a": 1,}', 9, "expected a string object key or '}'"],
    ['[1,]', 4, "unexpected character ']'"],
    ['[1 2]', 4, "expected ',' or ']' in array"],
    ['{"a": 1} trailing', 10, 'unexpected trailing content'],
    ['nul', 1, "invalid literal (expected 'null')"],
    ['tru', 1, "invalid literal (expected 'true')"],
    ['falsy', 1, "invalid literal (expected 'false')"],
    ['01', 2, 'numbers cannot have leading zeros'],
    ['- 1', 2, "expected a digit after '-'"],
    ['1.', 3, "expected a digit after '.'"],
    ['1e', 3, 'expected a digit in exponent'],
    ['1e+', 4, 'expected a digit in exponent'],
    ['.', 1, "unexpected character '.'"],
    ['@', 1, "unexpected character '@'"],
    ['"abc', 4, 'unterminated string'],
    ['"a\\q"', 3, "invalid escape sequence '\\q' in string"],
    ['"a\\u12g4"', 7, 'invalid \\u escape: expected four hexadecimal digits'],
    ['"a\nb"', 3, 'unescaped control character (U+000a) in string'],
    ['{a: 1}', 2, "expected a string object key or '}'"],
    ['[', 2, 'unexpected end of line'],
    ['{', 2, "expected a string object key or '}'"],
  ]
  for (const [line, column, message] of cases) {
    it(`reports ${JSON.stringify(line)} at column ${column}`, () => {
      const scan = scanJsonLine(line)
      expect(scan.ok).toBe(false)
      if (scan.ok) return
      expect(scan.issue.column).toBe(column)
      expect(scan.issue.message).toContain(message)
    })
  }

  it('rejects duplicate object keys with both columns', () => {
    const scan = scanJsonLine('{"a": 1, "a": 2}')
    expect(scan.ok).toBe(false)
    if (scan.ok) return
    expect(scan.issue.message).toContain("duplicate object key 'a'")
    expect(scan.issue.message).toContain('first seen at column 2')
    expect(scan.issue.column).toBe(10)
  })

  it('rejects nesting deeper than MAX_JSON_DEPTH', () => {
    const deep = '['.repeat(MAX_JSON_DEPTH + 2) + ']'.repeat(MAX_JSON_DEPTH + 2)
    const scan = scanJsonLine(deep)
    expect(scan.ok).toBe(false)
    if (scan.ok) return
    expect(scan.issue.message).toContain('maximum JSON nesting depth (64) exceeded')
  })

  it('accepts nesting exactly at MAX_JSON_DEPTH', () => {
    const ok = '['.repeat(MAX_JSON_DEPTH) + ']'.repeat(MAX_JSON_DEPTH)
    expect(scanJsonLine(ok).ok).toBe(true)
  })
})

describe('scanJsonLine: strictness beyond JSON.parse', () => {
  it('rejects what JSON.parse tolerates or misreads', () => {
    // JSON.parse accepts all of these; the scanner either rejects or
    // reinterprets them with precise errors.
    expect(scanJsonLine('{"a": 1, "a": 2}').ok).toBe(false) // duplicate keys
    expect(scanJsonLine('NaN').ok).toBe(false)
    expect(scanJsonLine('Infinity').ok).toBe(false)
    expect(scanJsonLine("'single'").ok).toBe(false)
    expect(scanJsonLine('// comment').ok).toBe(false)
    expect(scanJsonLine('[1,]').ok).toBe(false) // trailing comma
  })
})

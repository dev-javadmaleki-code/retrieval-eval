/**
 * Position-tracking JSON scanner for single JSONL lines.
 *
 * The validation layer needs *exact* error locations (line, column, field
 * path) for malformed records. `JSON.parse` cannot provide that: it reports a
 * byte offset inside a V8-specific message and silently accepts duplicate
 * object keys. This module is a strict, single-line JSON scanner that:
 *
 * - builds the parsed value *and* a map from field path → 1-based column,
 * - rejects duplicate object keys (reporting both columns),
 * - rejects trailing garbage, leading zeros, invalid escapes, control
 *   characters in strings, and non-JSON literals (`NaN`, `Infinity`,
 *   single-quoted strings, comments),
 * - enforces a nesting depth limit (64) to bound the stack on untrusted input.
 *
 * Field paths use dotted object keys and `[index]` array segments, e.g.
 * `queryId`, `relevantIds[2]`, `grades.d3`. Object keys point at the opening
 * quote of the key token; array elements and the root value point at the
 * first character of the value. Columns count UTF-16 code units, which matches
 * what editors show for ASCII content.
 *
 * The scanner is intentionally strict-but-standard: any line it accepts is
 * also accepted by `JSON.parse`, with the same resulting value.
 */

/** Maximum nesting depth accepted before the scan fails. */
export const MAX_JSON_DEPTH = 64

export interface JsonLineIssue {
  readonly message: string
  /** 1-based column of the offending character. */
  readonly column: number
}

export type ScanResult =
  | { readonly ok: true; readonly value: unknown; readonly locations: ReadonlyMap<string, number> }
  | { readonly ok: false; readonly issue: JsonLineIssue }

/** Internal control-flow sentinel; never escapes this module. */
class ScanAbort extends Error {
  constructor(readonly issue: JsonLineIssue) {
    super(issue.message)
  }
}

const WHITESPACE = new Set([' ', '\t', '\n', '\r'])

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= '0' && char <= '9'
}

function isHexDigit(char: string | undefined): boolean {
  return (
    char !== undefined &&
    ((char >= '0' && char <= '9') || (char >= 'a' && char <= 'f') || (char >= 'A' && char <= 'F'))
  )
}

/**
 * Scan one JSONL line. Returns the parsed value plus key positions on
 * success, or a single issue with an exact column on failure.
 */
export function scanJsonLine(line: string): ScanResult {
  const locations = new Map<string, number>()
  let pos = 0

  const fail = (message: string, column: number): never => {
    // Column may be line.length + 1 when the error is "unexpected end of
    // line" — one past the last character, matching compiler conventions.
    throw new ScanAbort({ message, column })
  }

  const column = (): number => pos + 1

  const skipWhitespace = (): void => {
    while (pos < line.length && WHITESPACE.has(line[pos] as string)) pos++
  }

  const scanString = (): string => {
    if (line[pos] !== '"') fail('expected a string', column())
    pos++ // consume opening quote
    let value = ''
    while (true) {
      if (pos >= line.length) fail('unterminated string', line.length)
      const char = line[pos] as string
      if (char === '"') {
        pos++
        return value
      }
      if (char === '\\') {
        const escapeColumn = column()
        pos++
        if (pos >= line.length) fail('unterminated escape sequence', line.length)
        const escape = line[pos] as string
        switch (escape) {
          case '"':
            value += '"'
            pos++
            break
          case '\\':
            value += '\\'
            pos++
            break
          case '/':
            value += '/'
            pos++
            break
          case 'b':
            value += '\b'
            pos++
            break
          case 'f':
            value += '\f'
            pos++
            break
          case 'n':
            value += '\n'
            pos++
            break
          case 'r':
            value += '\r'
            pos++
            break
          case 't':
            value += '\t'
            pos++
            break
          case 'u': {
            pos++
            let hex = ''
            for (let i = 0; i < 4; i++) {
              if (!isHexDigit(line[pos])) {
                fail('invalid \\u escape: expected four hexadecimal digits', column())
              }
              hex += line[pos]
              pos++
            }
            value += String.fromCharCode(Number.parseInt(hex, 16))
            break
          }
          default:
            fail(`invalid escape sequence '\\${escape}' in string`, escapeColumn)
        }
        continue
      }
      const code = char.charCodeAt(0)
      if (code < 0x20) {
        fail(
          `unescaped control character (U+${code.toString(16).padStart(4, '0')}) in string`,
          column()
        )
      }
      value += char
      pos++
    }
  }

  const scanNumber = (): { readonly value: number } => {
    const start = pos
    if (line[pos] === '-') pos++
    if (line[pos] === '0') {
      pos++
      if (isDigit(line[pos])) fail('numbers cannot have leading zeros', column())
    } else if (isDigit(line[pos])) {
      while (isDigit(line[pos])) pos++
    } else {
      fail("expected a digit after '-'", column())
    }
    if (line[pos] === '.') {
      pos++
      if (!isDigit(line[pos])) fail("expected a digit after '.'", column())
      while (isDigit(line[pos])) pos++
    }
    if (line[pos] === 'e' || line[pos] === 'E') {
      pos++
      if (line[pos] === '+' || line[pos] === '-') pos++
      if (!isDigit(line[pos])) fail('expected a digit in exponent', column())
      while (isDigit(line[pos])) pos++
    }
    return { value: Number(line.slice(start, pos)) }
  }

  const scanLiteral = (text: string): { readonly value: unknown } => {
    if (!line.startsWith(text, pos)) fail(`invalid literal (expected '${text}')`, column())
    pos += text.length
    return { value: text === 'null' ? null : text === 'true' }
  }

  const scanObject = (path: string, depth: number): { readonly value: Record<string, unknown> } => {
    pos++ // consume '{'
    const seenKeys = new Set<string>()
    const record: Record<string, unknown> = {}
    skipWhitespace()
    if (line[pos] === '}') {
      pos++
      return { value: record }
    }
    while (true) {
      const keyStart = column()
      if (line[pos] !== '"') fail("expected a string object key or '}'", keyStart)
      const key = scanString()
      const keyPath = path === '' ? key : `${path}.${key}`
      if (seenKeys.has(key)) {
        const firstColumn = locations.get(keyPath)
        fail(
          `duplicate object key '${key}'` +
            (firstColumn === undefined ? '' : ` (first seen at column ${firstColumn})`),
          keyStart
        )
      }
      seenKeys.add(key)
      locations.set(keyPath, keyStart)
      skipWhitespace()
      if (line[pos] !== ':') fail(`expected ':' after object key '${key}'`, column())
      pos++
      skipWhitespace()
      record[key] = scanValue(keyPath, depth + 1)
      skipWhitespace()
      if (line[pos] === ',') {
        pos++
        skipWhitespace()
        continue
      }
      if (line[pos] === '}') {
        pos++
        return { value: record }
      }
      fail(`expected ',' or '}' in object`, column())
    }
  }

  const scanArray = (path: string, depth: number): { readonly value: unknown[] } => {
    pos++ // consume '['
    const items: unknown[] = []
    skipWhitespace()
    if (line[pos] === ']') {
      pos++
      return { value: items }
    }
    while (true) {
      skipWhitespace()
      locations.set(`${path}[${items.length}]`, column())
      items.push(scanValue(`${path}[${items.length}]`, depth + 1))
      skipWhitespace()
      if (line[pos] === ',') {
        pos++
        continue
      }
      if (line[pos] === ']') {
        pos++
        return { value: items }
      }
      fail(`expected ',' or ']' in array`, column())
    }
  }

  function scanValue(path: string, depth: number): unknown {
    if (depth > MAX_JSON_DEPTH) {
      fail(`maximum JSON nesting depth (${MAX_JSON_DEPTH}) exceeded`, column())
    }
    const char = line[pos]
    if (char === '{') return scanObject(path, depth).value
    if (char === '[') return scanArray(path, depth).value
    if (char === '"') return scanString()
    if (char === '-' || isDigit(char)) return scanNumber().value
    if (char === 't') return scanLiteral('true').value
    if (char === 'f') return scanLiteral('false').value
    if (char === 'n') return scanLiteral('null').value
    if (char === undefined) fail('unexpected end of line: expected a JSON value', column())
    fail(`unexpected character '${char}'`, column())
  }

  try {
    skipWhitespace()
    if (pos >= line.length) fail('expected a JSON value', 1)
    locations.set('', column())
    const value = scanValue('', 0)
    skipWhitespace()
    if (pos < line.length) {
      fail(`unexpected trailing content after JSON value ('${line[pos]}')`, column())
    }
    return { ok: true, value, locations }
  } catch (error) {
    if (error instanceof ScanAbort) return { ok: false, issue: error.issue }
    throw error
  }
}

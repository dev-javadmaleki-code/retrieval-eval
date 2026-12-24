/**
 * Dataset and run-file loading for retrieval evaluation.
 *
 * An *evaluation dataset* fixes the ground truth: for every query, the set of
 * documents judged relevant, each with an optional relevance grade. A *run*
 * is what a retrieval system produced: a ranked document list per query.
 *
 * Both are newline-delimited JSON (JSONL) so they can be produced by any
 * stack, diffed in code review, and streamed. Parsing is strict: malformed
 * input fails with {@link EvalError} carrying row/line context instead of
 * being silently coerced.
 *
 * @module dataset
 */

import { readFile } from 'node:fs/promises'

/** A judged document: `docId` with a relevance `grade`. */
export interface RelevantDoc {
  /** Identifier of the judged document. Must match the ids used in runs. */
  docId: string
  /**
   * Relevance grade. `0` marks a document as an irrelevant exclusion (it can
   * never count as a hit); values greater than `0` are graded relevance
   * (e.g. 1 = marginally relevant, 3 = highly relevant).
   */
  grade: number
}

/** One evaluation case: a query plus its relevance judgments. */
export interface EvalCase {
  /** Unique query identifier; the join key between dataset and runs. */
  queryId: string
  /** The raw query text (informational; not used by any metric). */
  query: string
  /** Judged documents. `docId`s must be unique within the list. */
  relevant: RelevantDoc[]
}

/** One system's result for a single query. */
export interface RunResult {
  /** Query identifier; must match a dataset `queryId` (or it is ignored). */
  queryId: string
  /** Documents in rank order (index 0 = rank 1). Entries are document ids. */
  ranked: string[]
}

/** Error thrown for malformed dataset/run input or invalid evaluation shapes. */
export class EvalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EvalError'
  }
}

/**
 * Parse newline-delimited JSON text into an array of values.
 *
 * Blank lines (including whitespace-only lines) are skipped. A line that is
 * not valid JSON throws {@link EvalError} naming the 1-based physical line
 * number, so error messages survive file edits.
 *
 * @example
 * ```ts
 * const rows = parseJsonl('{"a":1}\n\n{"a":2}\n') // [{ a: 1 }, { a: 2 }]
 * ```
 */
export function parseJsonl(text: string): unknown[] {
  const rows: unknown[] = []
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (line.trim() === '') continue
    try {
      rows.push(JSON.parse(line))
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      throw new EvalError(`invalid JSON at line ${i + 1}: ${reason}`)
    }
  }
  return rows
}

/** True when `value` is a plain (non-null, non-array) object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(row: number, reason: string): never {
  throw new EvalError(`dataset row ${row}: ${reason}`)
}

/** Validate a parsed JSONL row as an {@link EvalCase}. @internal */
export function toEvalCase(row: unknown, index: number): EvalCase {
  const rowNo = index + 1
  if (!isRecord(row)) fail(rowNo, 'must be a JSON object')
  const queryId = row.queryId
  if (typeof queryId !== 'string' || queryId === '')
    fail(rowNo, 'queryId must be a non-empty string')
  const query = row.query
  if (typeof query !== 'string') fail(rowNo, 'query must be a string')
  const relevantRaw = row.relevant
  if (!Array.isArray(relevantRaw)) fail(rowNo, 'relevant must be an array')

  const relevant: RelevantDoc[] = []
  const seen = new Set<string>()
  for (const [j, entry] of relevantRaw.entries()) {
    if (!isRecord(entry)) fail(rowNo, `relevant[${j}] must be an object`)
    const docId = entry.docId
    if (typeof docId !== 'string' || docId === '') {
      fail(rowNo, `relevant[${j}].docId must be a non-empty string`)
    }
    const grade = entry.grade
    if (typeof grade !== 'number' || !Number.isFinite(grade) || grade < 0) {
      fail(rowNo, `relevant[${j}].grade must be a non-negative finite number`)
    }
    if (seen.has(docId)) fail(rowNo, `duplicate docId "${docId}" in relevant list`)
    seen.add(docId)
    relevant.push({ docId, grade })
  }

  return { queryId, query, relevant }
}

/** Validate a parsed JSONL row as a {@link RunResult}. @internal */
export function toRunResult(row: unknown, index: number): RunResult {
  const rowNo = index + 1
  if (!isRecord(row)) fail(rowNo, 'must be a JSON object')
  const queryId = row.queryId
  if (typeof queryId !== 'string' || queryId === '')
    fail(rowNo, 'queryId must be a non-empty string')
  const rankedRaw = row.ranked
  if (!Array.isArray(rankedRaw)) fail(rowNo, 'ranked must be an array of strings')
  for (const [j, doc] of rankedRaw.entries()) {
    if (typeof doc !== 'string') fail(rowNo, `ranked[${j}] must be a string`)
  }
  return { queryId, ranked: [...rankedRaw] }
}

function assertUniqueQueryIds(rows: { queryId: string }[], kind: 'dataset' | 'run'): void {
  const seen = new Set<string>()
  for (const [i, row] of rows.entries()) {
    if (seen.has(row.queryId)) {
      throw new EvalError(`duplicate queryId "${row.queryId}" in ${kind} (row ${i + 1})`)
    }
    seen.add(row.queryId)
  }
}

/**
 * Parse JSONL text into validated {@link EvalCase} rows.
 *
 * Validation: rows are objects; `queryId` is a non-empty string unique across
 * the dataset; `query` is a string; `relevant` is an array of
 * `{ docId, grade }` objects with non-empty string `docId`s unique within the
 * case and non-negative finite grades.
 *
 * @throws {@link EvalError} on the first invalid row (row and field named).
 */
export function parseDataset(text: string): EvalCase[] {
  const rows = parseJsonl(text).map(toEvalCase)
  assertUniqueQueryIds(rows, 'dataset')
  return rows
}

/**
 * Parse JSONL text into validated {@link RunResult} rows.
 *
 * Validation: rows are objects; `queryId` is a non-empty string unique across
 * the run; `ranked` is an array whose entries are all strings. Runs may cover
 * fewer queries than the dataset (missing queries score zero in `evaluate`)
 * and may contain queries the dataset does not know (those are ignored).
 *
 * @throws {@link EvalError} on the first invalid row (row and field named).
 */
export function parseRun(text: string): RunResult[] {
  const rows = parseJsonl(text).map(toRunResult)
  assertUniqueQueryIds(rows, 'run')
  return rows
}

/**
 * Read a UTF-8 text file. Thin wrapper over `node:fs/promises` so callers can
 * stay async without importing Node APIs. Filesystem errors propagate as
 * raised by the platform (e.g. `ENOENT`).
 */
export async function loadFile(path: string): Promise<string> {
  return readFile(path, 'utf8')
}

/**
 * Serialize rows to JSONL (one `JSON.stringify` line per row, newline
 * terminated; `[]` serializes to the empty string).
 *
 * Round-trips with {@link parseJsonl}:
 * `parseJsonl(formatJsonl(rows))` deep-equals `rows` for JSON-safe values.
 *
 * @example
 * ```ts
 * formatJsonl([{ queryId: 'q1', query: 'hi', relevant: [] }])
 * // '{"queryId":"q1","query":"hi","relevant":[]}\n'
 * ```
 */
export function formatJsonl(rows: unknown[]): string {
  if (rows.length === 0) return ''
  return rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
}

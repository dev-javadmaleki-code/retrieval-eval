/**
 * Retriever trace loading and validation (spec B).
 *
 * A trace is a JSONL file where every non-empty line records one retrieval
 * execution:
 *
 * ```json
 * {"queryId": "q1", "retrievedIds": ["d5", "d2"], "scores": [0.91, 0.84],
 *  "retriever": {"name": "bm25", "version": "1.2"},
 *  "execution": {"runId": "r-17", "durationMs": 12.3}}
 * ```
 *
 * Array order defines the ranking (index 0 = rank 1). Validation mirrors the
 * golden dataset: exact field set, exact types, no duplicate IDs within a
 * ranking, scores aligned with the ranking, and — because one trace file
 * describes exactly one execution per query — no duplicate `queryId` across
 * the file (see DECISIONS.md). Unlike `relevantIds`, `retrievedIds` may be an
 * empty array: a retriever that returns nothing is a valid (if poor) result.
 */
import { ValidationError, type ValidationIssue } from './errors.js'
import { countJsonlLines, isPlainObject, iterateJsonlLines, issue, readJsonlFile } from './jsonl.js'
import { scanJsonLine, type ScanResult } from './locate.js'
import type { RetrieverTrace, SourceInfo, TraceRecord } from './types.js'

const TRACE_FIELDS = [
  'queryId',
  'retrievedIds',
  'scores',
  'retriever',
  'execution',
  'metadata',
] as const

export interface LoadTraceOptions {
  /** Optional trace name propagated into reports. */
  readonly name?: string | undefined
}

/** Parse and validate a retriever trace from JSONL text. */
export function parseRetrieverTrace(
  text: string,
  label = 'trace',
  options?: LoadTraceOptions
): RetrieverTrace {
  const issues: ValidationIssue[] = []
  const records: TraceRecord[] = []
  const seenQueryIds = new Map<string, number>()

  if (countJsonlLines(text) === 0) {
    issues.push(issue('EMPTY_FILE', 'trace contains no records', 1, 1, ''))
    throw new ValidationError(label, issues)
  }

  for (const { line, text: lineText } of iterateJsonlLines(text)) {
    const scan: ScanResult = scanJsonLine(lineText)
    if (!scan.ok) {
      issues.push(
        issue('SYNTAX', `invalid JSON: ${scan.issue.message}`, line, scan.issue.column, '')
      )
      continue
    }
    const record = validateTraceRecord(scan.value, line, scan.locations, issues)
    if (record === null) continue
    const firstLine = seenQueryIds.get(record.queryId)
    if (firstLine !== undefined) {
      issues.push(
        issue(
          'DUPLICATE',
          `duplicate queryId '${record.queryId}' (first traced at line ${firstLine}); a trace file holds one execution per query`,
          line,
          scan.locations.get('queryId'),
          'queryId'
        )
      )
      continue
    }
    seenQueryIds.set(record.queryId, line)
    records.push(record)
  }

  if (issues.length > 0) throw new ValidationError(label, issues)

  return { records, source: null, name: options?.name ?? null }
}

/** Load, validate, and identify a retriever trace from a JSONL file. */
export async function loadRetrieverTrace(
  path: string,
  options?: LoadTraceOptions
): Promise<RetrieverTrace> {
  const file = await readJsonlFile(path)
  if (file.utf8Error !== undefined) {
    throw new ValidationError(path, [
      { code: 'NOT_UTF8', message: file.utf8Error, line: 1, column: 1, fieldPath: '' },
    ])
  }
  const trace = parseRetrieverTrace(file.text, path, options)
  const source: SourceInfo = {
    path,
    sha256: file.sha256,
    byteSize: file.byteSize,
    lineCount: trace.records.length,
  }
  return { ...trace, source }
}

function validateTraceRecord(
  value: unknown,
  line: number,
  locations: ReadonlyMap<string, number>,
  issues: ValidationIssue[]
): TraceRecord | null {
  const before = issues.length
  if (!isPlainObject(value)) {
    issues.push(issue('TYPE', 'record must be a JSON object', line, locations.get(''), ''))
    return null
  }

  for (const key of Object.keys(value)) {
    if (!(TRACE_FIELDS as readonly string[]).includes(key)) {
      issues.push(
        issue(
          'UNKNOWN_FIELD',
          `unknown field '${key}' (allowed fields: ${TRACE_FIELDS.join(', ')})`,
          line,
          locations.get(key),
          key
        )
      )
    }
  }

  const queryId = requireNonEmptyString(value, 'queryId', line, locations, issues)
  const retrievedIds = requireRetrievedIds(value, line, locations, issues)
  const scores = validateScores(value, retrievedIds, line, locations, issues)
  for (const field of ['retriever', 'execution', 'metadata'] as const) {
    if (value[field] !== undefined && !isPlainObject(value[field])) {
      issues.push(
        issue('TYPE', `field '${field}' must be an object`, line, locations.get(field), field)
      )
    }
  }

  if (issues.length !== before) return null
  if (queryId === null || retrievedIds === null) return null

  const record: TraceRecord =
    scores === null ? { queryId, retrievedIds, line } : { queryId, retrievedIds, scores, line }
  const enriched: TraceRecord =
    value.retriever !== undefined
      ? { ...record, retriever: value.retriever as Record<string, unknown> }
      : record
  const withExecution: TraceRecord =
    value.execution !== undefined
      ? { ...enriched, execution: value.execution as Record<string, unknown> }
      : enriched
  return value.metadata !== undefined
    ? { ...withExecution, metadata: value.metadata as Record<string, unknown> }
    : withExecution
}

function requireNonEmptyString(
  value: Record<string, unknown>,
  field: string,
  line: number,
  locations: ReadonlyMap<string, number>,
  issues: ValidationIssue[]
): string | null {
  const raw = value[field]
  if (raw === undefined) {
    issues.push(
      issue('MISSING_FIELD', `missing required field '${field}'`, line, locations.get(''), field)
    )
    return null
  }
  if (typeof raw !== 'string') {
    issues.push(
      issue('TYPE', `field '${field}' must be a string`, line, locations.get(field), field)
    )
    return null
  }
  if (raw.trim().length === 0) {
    issues.push(
      issue(
        'EMPTY_FIELD',
        `field '${field}' must not be empty or whitespace`,
        line,
        locations.get(field),
        field
      )
    )
    return null
  }
  return raw
}

function requireRetrievedIds(
  value: Record<string, unknown>,
  line: number,
  locations: ReadonlyMap<string, number>,
  issues: ValidationIssue[]
): string[] | null {
  const raw = value.retrievedIds
  if (raw === undefined) {
    issues.push(
      issue(
        'MISSING_FIELD',
        "missing required field 'retrievedIds'",
        line,
        locations.get(''),
        'retrievedIds'
      )
    )
    return null
  }
  if (!Array.isArray(raw)) {
    issues.push(
      issue(
        'TYPE',
        "field 'retrievedIds' must be an array of document IDs",
        line,
        locations.get('retrievedIds'),
        'retrievedIds'
      )
    )
    return null
  }
  const ids: string[] = []
  const seen = new Map<string, number>()
  let valid = true
  for (let index = 0; index < raw.length; index++) {
    const element = raw[index]
    const path = `retrievedIds[${index}]`
    const column = locations.get(path)
    if (typeof element !== 'string') {
      issues.push(issue('TYPE', `${path} must be a string`, line, column, path))
      valid = false
      continue
    }
    if (element.trim().length === 0) {
      issues.push(
        issue('EMPTY_FIELD', `${path} must not be empty or whitespace`, line, column, path)
      )
      valid = false
      continue
    }
    const firstIndex = seen.get(element)
    if (firstIndex !== undefined) {
      issues.push(
        issue(
          'DUPLICATE',
          `${path} duplicates '${element}' (first seen at retrievedIds[${firstIndex}]); a ranking cannot contain the same document twice`,
          line,
          column,
          path
        )
      )
      valid = false
      continue
    }
    seen.set(element, index)
    ids.push(element)
  }
  return valid ? ids : null
}

function validateScores(
  value: Record<string, unknown>,
  retrievedIds: string[] | null,
  line: number,
  locations: ReadonlyMap<string, number>,
  issues: ValidationIssue[]
): number[] | null {
  const raw = value.scores
  if (raw === undefined) return null
  if (!Array.isArray(raw)) {
    issues.push(
      issue(
        'TYPE',
        "field 'scores' must be an array of numbers",
        line,
        locations.get('scores'),
        'scores'
      )
    )
    return null
  }
  const scores: number[] = []
  let valid = true
  for (let index = 0; index < raw.length; index++) {
    const element = raw[index]
    const path = `scores[${index}]`
    if (typeof element !== 'number' || !Number.isFinite(element)) {
      issues.push(issue('TYPE', `${path} must be a finite number`, line, locations.get(path), path))
      valid = false
      continue
    }
    scores.push(element)
  }
  if (retrievedIds !== null && raw.length !== retrievedIds.length) {
    issues.push(
      issue(
        'LENGTH_MISMATCH',
        `field 'scores' has ${raw.length} elements but 'retrievedIds' has ${retrievedIds.length}; scores must align with the ranking`,
        line,
        locations.get('scores'),
        'scores'
      )
    )
    valid = false
  }
  return valid ? scores : null
}

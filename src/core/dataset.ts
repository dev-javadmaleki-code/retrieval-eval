/**
 * Golden dataset loading and validation (spec A).
 *
 * A golden dataset is a JSONL file where every non-empty line is a record:
 *
 * ```json
 * {"queryId": "q1", "query": "what is vector search?", "relevantIds": ["d1", "d2"],
 *  "grades": {"d1": 3, "d2": 1}, "metadata": {"notes": "hand-verified"}}
 * ```
 *
 * Validation is strict: exact field set (unknown fields are rejected), exact
 * types, non-empty IDs, no duplicate IDs within `relevantIds`, grades only
 * for relevant documents and strictly positive, and no duplicate `queryId`
 * across the file. Every violation is reported with its 1-based line, column,
 * and field path; all issues are collected in one pass before throwing.
 */
import { ValidationError, type ValidationIssue } from './errors.js'
import { MAX_GRADE } from './metrics.js'
import { countJsonlLines, isPlainObject, iterateJsonlLines, issue, readJsonlFile } from './jsonl.js'
import { scanJsonLine, type ScanResult } from './locate.js'
import type { GoldenDataset, GoldenRecord, SourceInfo } from './types.js'

const GOLDEN_FIELDS = ['queryId', 'query', 'relevantIds', 'grades', 'metadata'] as const

export interface LoadDatasetOptions {
  /** Optional dataset name propagated into reports. */
  readonly name?: string | undefined
}

/**
 * Parse and validate a golden dataset from JSONL text.
 * `label` is used in error messages (usually the file path).
 */
export function parseGoldenDataset(
  text: string,
  label = 'dataset',
  options?: LoadDatasetOptions
): GoldenDataset {
  const issues: ValidationIssue[] = []
  const records: GoldenRecord[] = []
  const seenQueryIds = new Map<string, number>()

  if (countJsonlLines(text) === 0) {
    issues.push(issue('EMPTY_FILE', 'dataset contains no records', 1, 1, ''))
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
    const record = validateGoldenRecord(scan.value, line, scan.locations, issues)
    if (record === null) continue
    const firstLine = seenQueryIds.get(record.queryId)
    if (firstLine !== undefined) {
      issues.push(
        issue(
          'DUPLICATE',
          `duplicate queryId '${record.queryId}' (first defined at line ${firstLine})`,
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

  return {
    records,
    source: null,
    name: options?.name ?? null,
  }
}

/**
 * Load, validate, and identify a golden dataset from a JSONL file.
 * Computes the SHA-256 of the raw bytes so reports can pin dataset identity.
 * File-system errors propagate (ENOENT, EACCES, …); the CLI maps them.
 */
export async function loadGoldenDataset(
  path: string,
  options?: LoadDatasetOptions
): Promise<GoldenDataset> {
  const file = await readJsonlFile(path)
  if (file.utf8Error !== undefined) {
    throw new ValidationError(path, [
      { code: 'NOT_UTF8', message: file.utf8Error, line: 1, column: 1, fieldPath: '' },
    ])
  }
  const dataset = parseGoldenDataset(file.text, path, options)
  const source: SourceInfo = {
    path,
    sha256: file.sha256,
    byteSize: file.byteSize,
    lineCount: dataset.records.length,
  }
  return { ...dataset, source }
}

/**
 * Validate one scanned line against the golden-record schema, accumulating
 * issues. Returns the typed record, or null when any issue was found.
 */
function validateGoldenRecord(
  value: unknown,
  line: number,
  locations: ReadonlyMap<string, number>,
  issues: ValidationIssue[]
): GoldenRecord | null {
  const before = issues.length
  if (!isPlainObject(value)) {
    issues.push(issue('TYPE', 'record must be a JSON object', line, locations.get(''), ''))
    return null
  }

  for (const key of Object.keys(value)) {
    if (!(GOLDEN_FIELDS as readonly string[]).includes(key)) {
      issues.push(
        issue(
          'UNKNOWN_FIELD',
          `unknown field '${key}' (allowed fields: ${GOLDEN_FIELDS.join(', ')})`,
          line,
          locations.get(key),
          key
        )
      )
    }
  }

  const queryId = requireNonEmptyString(value, 'queryId', line, locations, issues)
  const query = requireNonEmptyString(value, 'query', line, locations, issues)

  const relevantIds = requireRelevantIds(value, line, locations, issues)
  const grades = validateGrades(value, relevantIds, line, locations, issues)
  validateMetadataField(value, line, locations, issues)

  if (issues.length !== before) return null
  if (queryId === null || query === null || relevantIds === null) return null

  const record: GoldenRecord =
    grades === null
      ? { queryId, query, relevantIds, line }
      : { queryId, query, relevantIds, grades, line }
  const metadata = value.metadata
  if (metadata !== undefined) return { ...record, metadata: metadata as Record<string, unknown> }
  return record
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

function requireRelevantIds(
  value: Record<string, unknown>,
  line: number,
  locations: ReadonlyMap<string, number>,
  issues: ValidationIssue[]
): string[] | null {
  const raw = value.relevantIds
  if (raw === undefined) {
    issues.push(
      issue(
        'MISSING_FIELD',
        "missing required field 'relevantIds'",
        line,
        locations.get(''),
        'relevantIds'
      )
    )
    return null
  }
  if (!Array.isArray(raw)) {
    issues.push(
      issue(
        'TYPE',
        "field 'relevantIds' must be an array of document IDs",
        line,
        locations.get('relevantIds'),
        'relevantIds'
      )
    )
    return null
  }
  if (raw.length === 0) {
    issues.push(
      issue(
        'EMPTY',
        "field 'relevantIds' must contain at least one document ID",
        line,
        locations.get('relevantIds'),
        'relevantIds'
      )
    )
    return null
  }
  const ids: string[] = []
  const seen = new Map<string, number>()
  let valid = true
  for (let index = 0; index < raw.length; index++) {
    const element = raw[index]
    const path = `relevantIds[${index}]`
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
          `${path} duplicates '${element}' (first seen at relevantIds[${firstIndex}])`,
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

/**
 * Validate the optional `grades` map: keys must be relevant document IDs and
 * values strictly positive finite numbers within the supported gain range
 * (a grade of 0 would contradict membership in `relevantIds`; grades above
 * MAX_GRADE would overflow the exponential NDCG gain — see DECISIONS.md).
 */
function validateGrades(
  value: Record<string, unknown>,
  relevantIds: string[] | null,
  line: number,
  locations: ReadonlyMap<string, number>,
  issues: ValidationIssue[]
): Record<string, number> | null {
  const raw = value.grades
  if (raw === undefined) return null
  if (!isPlainObject(raw)) {
    issues.push(
      issue(
        'TYPE',
        "field 'grades' must be an object mapping document IDs to grades",
        line,
        locations.get('grades'),
        'grades'
      )
    )
    return null
  }
  const relevant = new Set(relevantIds ?? [])
  const grades: Record<string, number> = {}
  let valid = true
  for (const [docId, grade] of Object.entries(raw)) {
    const path = `grades.${docId}`
    const column = locations.get(path)
    if (!relevant.has(docId)) {
      issues.push(
        issue(
          'GRADES_NOT_RELEVANT',
          `grade for '${docId}' is invalid: document is not in relevantIds`,
          line,
          column,
          path
        )
      )
      valid = false
      continue
    }
    if (typeof grade !== 'number' || !Number.isFinite(grade)) {
      issues.push(issue('TYPE', `${path} must be a finite number`, line, column, path))
      valid = false
      continue
    }
    if (grade <= 0 || grade > MAX_GRADE) {
      issues.push(
        issue(
          'TYPE',
          `${path} must be a grade in (0, ${MAX_GRADE}] (irrelevant documents must be removed from relevantIds instead)`,
          line,
          column,
          path
        )
      )
      valid = false
      continue
    }
    grades[docId] = grade
  }
  return valid ? grades : null
}

function validateMetadataField(
  value: Record<string, unknown>,
  line: number,
  locations: ReadonlyMap<string, number>,
  issues: ValidationIssue[]
): void {
  if (value.metadata === undefined) return
  if (!isPlainObject(value.metadata)) {
    issues.push(
      issue(
        'TYPE',
        "field 'metadata' must be an object",
        line,
        locations.get('metadata'),
        'metadata'
      )
    )
  }
}

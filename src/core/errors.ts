/**
 * Error taxonomy.
 *
 * Two error classes cross the public API boundary, each with a stable `code`
 * string so callers (and the CI gate) can branch on error class without
 * matching human-readable text:
 *
 * - {@link ValidationError} — the user-provided input (golden dataset or trace
 *   JSONL) is malformed. Carries every {@link ValidationIssue} collected in a
 *   single pass, with exact 1-based line/column and field-path locations.
 *   The CLI maps this to exit code 2 ("invalid input").
 * - {@link ExecutionError} — the evaluation itself failed (I/O errors, invalid
 *   configuration combinations, …). The CLI maps this to exit code 3
 *   ("execution failure").
 */

/** Stable machine-readable reason codes for a single validation issue. */
export type ValidationIssueCode =
  | 'SYNTAX'
  | 'MISSING_FIELD'
  | 'UNKNOWN_FIELD'
  | 'TYPE'
  | 'EMPTY'
  | 'DUPLICATE'
  | 'GRADES_NOT_RELEVANT'
  | 'LENGTH_MISMATCH'
  | 'NOT_UTF8'
  | 'EMPTY_FILE'
  | 'EMPTY_FIELD'
  /** Golden query with no trace record (join mismatch, strict policy). */
  | 'UNCOVERED_QUERY'
  /** Trace record whose queryId is unknown to the golden dataset (strict policy). */
  | 'UNKNOWN_TRACE_QUERY'

/**
 * One concrete problem found in an input file.
 *
 * `line` and `column` are 1-based. `column` points at the first character of
 * the offending token: the JSON key for object-field problems, the element
 * for array-element problems, and the first non-whitespace character for
 * record-level problems. `fieldPath` uses dotted object keys plus `[index]`
 * array segments (e.g. `grades.d3`, `relevantIds[2]`); it is `''` when the
 * problem concerns the record as a whole.
 */
export interface ValidationIssue {
  readonly code: ValidationIssueCode
  readonly message: string
  readonly line: number
  readonly column: number
  readonly fieldPath: string
}

/** Format a single issue for human-facing output (`file:line:col — message`). */
export function formatValidationIssue(issue: ValidationIssue): string {
  const at = issue.fieldPath ? ` at ${issue.fieldPath}` : ''
  return `line ${issue.line}, column ${issue.column}${at}: ${issue.message}`
}

/** Thrown when a golden dataset or retriever trace fails validation. */
export class ValidationError extends Error {
  readonly code = 'E_VALIDATION' as const
  readonly issues: readonly ValidationIssue[]

  constructor(
    /** Human label for the offending input, usually the file path. */
    readonly source: string,
    issues: readonly ValidationIssue[]
  ) {
    super(
      `${source}: ${issues.length} validation ${issues.length === 1 ? 'issue' : 'issues'}\n` +
        issues.map((issue) => `  - ${formatValidationIssue(issue)}`).join('\n')
    )
    this.name = 'ValidationError'
    this.issues = issues
  }
}

/** Thrown when an evaluation cannot run (I/O, configuration, internal errors). */
export class ExecutionError extends Error {
  readonly code = 'E_EXECUTION' as const

  constructor(
    message: string,
    override readonly cause?: unknown
  ) {
    super(message)
    this.name = 'ExecutionError'
  }
}

/** Normalizes unknown thrown values into a message string. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

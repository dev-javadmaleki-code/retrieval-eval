/**
 * Shared JSONL plumbing: byte-level file reading with strict UTF-8 validation,
 * SHA-256 content identity, and line iteration with BOM/CRLF normalization.
 *
 * Used by both `dataset.ts` (golden relevance judgments) and `trace.ts`
 * (retriever traces); see DECISIONS.md for the format rules (empty lines are
 * skipped, a BOM is accepted at the start of the file only, lone `\r` line
 * endings are not supported).
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { ValidationIssue } from './errors.js'

/** Result of reading a JSONL file: decoded text plus byte-level identity. */
export interface LoadedJsonlFile {
  readonly text: string
  readonly sha256: string
  readonly byteSize: number
  /**
   * Present when the raw bytes could not be decoded as strict UTF-8 (in which
   * case `text` is empty). Callers surface this as a validation issue.
   */
  readonly utf8Error?: string
}

/**
 * Read `path` as raw bytes, compute its SHA-256, and decode it as strict
 * UTF-8. A BOM (U+FEFF) at the start of the decoded text is stripped so the
 * first record parses normally; a BOM anywhere else is treated as content and
 * will surface as a syntax error at its exact position.
 *
 * File-system errors (ENOENT, EACCES, …) propagate unchanged; callers own the
 * policy of mapping them to exit codes.
 */
export async function readJsonlFile(path: string): Promise<LoadedJsonlFile> {
  const bytes = await readFile(path)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false })
  let text: string
  try {
    text = decoder.decode(bytes)
  } catch {
    return {
      text: '',
      sha256,
      byteSize: bytes.byteLength,
      utf8Error: 'file is not valid UTF-8 (invalid byte sequences present)',
    }
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return { text, sha256, byteSize: bytes.byteLength }
}

/** A single physical line, 1-based number, and its content after `\r` stripping. */
export interface JsonlLine {
  readonly line: number
  readonly text: string
}

/**
 * Iterate physical lines of a decoded JSONL file. Strips one trailing `\r`
 * per line (CRLF normalization) and yields only lines that contain at least
 * one non-whitespace character — blank and whitespace-only lines are skipped
 * per the format rules.
 */
export function* iterateJsonlLines(text: string): Generator<JsonlLine> {
  const physical = text.split('\n')
  for (let index = 0; index < physical.length; index++) {
    let lineText = physical[index] as string
    if (lineText.endsWith('\r')) lineText = lineText.slice(0, -1)
    if (lineText.trim().length === 0) continue
    yield { line: index + 1, text: lineText }
  }
}

/** Type guard: a plain JSON object (record), not null/array/other. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Count of non-empty lines in a JSONL text (used for `SourceInfo.lineCount`). */
export function countJsonlLines(text: string): number {
  let count = 0
  for (const _ of iterateJsonlLines(text)) count++
  return count
}

/** Build a validation issue with defaults derived from a scan location. */
export function issue(
  code: ValidationIssue['code'],
  message: string,
  line: number,
  column: number | undefined,
  fieldPath: string
): ValidationIssue {
  return {
    code,
    message,
    line,
    column: column ?? 1,
    fieldPath,
  }
}

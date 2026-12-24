/**
 * JSON serialization of reports (spec F).
 *
 * Serialization is `JSON.stringify(report, null, 2)` plus a trailing newline.
 * Because the report builders construct objects with a fixed property order
 * and V8's `Number.prototype.toString` is specified by ECMA-262 (shortest
 * round-trip representation), identical report objects always serialize to
 * identical bytes across platforms and Node versions.
 */
import type { ComparisonReport, EvaluationReport } from '../core/types.js'

export function serializeEvaluationReport(report: EvaluationReport): string {
  return `${JSON.stringify(report, null, 2)}\n`
}

export function serializeComparisonReport(report: ComparisonReport): string {
  return `${JSON.stringify(report, null, 2)}\n`
}

/**
 * Parse a previously written evaluation report (baseline gates).
 * Performs the minimal structural validation needed to trust its aggregate
 * block; anything malformed raises with a descriptive message.
 */
export function parseEvaluationReport(text: string): EvaluationReport {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error(`baseline report is not valid JSON (${(error as Error).message})`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('baseline report must be a JSON object')
  }
  const report = parsed as Record<string, unknown>
  if (report.schemaVersion !== 1) {
    throw new Error(
      `unsupported baseline report schemaVersion (got ${String(report.schemaVersion)})`
    )
  }
  if (
    typeof report.aggregate !== 'object' ||
    report.aggregate === null ||
    Array.isArray(report.aggregate)
  ) {
    throw new Error('baseline report is missing its aggregate block')
  }
  for (const [metric, entry] of Object.entries(report.aggregate)) {
    const entryRecord = entry as { summary?: { mean?: unknown } } | null
    const valid =
      typeof entry === 'object' &&
      entry !== null &&
      !Array.isArray(entry) &&
      typeof entryRecord?.summary?.mean === 'number'
    if (!valid) {
      throw new Error(`baseline report aggregate entry '${metric}' has no numeric summary.mean`)
    }
  }
  return parsed as unknown as EvaluationReport
}

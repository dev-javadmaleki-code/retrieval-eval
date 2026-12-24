/**
 * CSV serialization of reports (spec F).
 *
 * One flat table with a `scope` column: aggregate rows first (metric order =
 * evaluation config order), then per-query rows (dataset order, metric order
 * within a query). Intervals belong to aggregate means only; per-query rows
 * leave the CI columns empty. Fields containing commas, quotes, or newlines
 * are RFC 4180-escaped; line endings are `\n`.
 */
import type { ComparisonReport, EvaluationReport } from '../core/types.js'

const CSV_HEADER = 'scope,query_id,metric,value,ci_low,ci_high,samples'

function csvField(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`
  }
  return value
}

function formatNumber(value: number): string {
  return String(value)
}

export function evaluationReportToCsv(report: EvaluationReport): string {
  const rows: string[] = [CSV_HEADER]
  for (const metric of Object.values(report.aggregate)) {
    rows.push(
      [
        'aggregate',
        '',
        metric.key,
        formatNumber(metric.summary.mean),
        metric.ci === null ? '' : formatNumber(metric.ci.low),
        metric.ci === null ? '' : formatNumber(metric.ci.high),
        String(metric.summary.n),
      ].join(',')
    )
  }
  for (const query of report.perQuery) {
    for (const [metric, value] of Object.entries(query.metrics)) {
      rows.push(
        ['query', csvField(query.queryId), metric, formatNumber(value), '', '', ''].join(',')
      )
    }
  }
  return `${rows.join('\n')}\n`
}

const COMPARISON_HEADER = 'metric,pairs,mean_a,mean_b,mean_diff,ci_low,ci_high,p_value,significant'

export function comparisonReportToCsv(report: ComparisonReport): string {
  const rows: string[] = [COMPARISON_HEADER]
  for (const metric of report.metrics) {
    rows.push(
      [
        csvField(metric.metric),
        String(metric.nPairs),
        formatNumber(metric.meanA),
        formatNumber(metric.meanB),
        formatNumber(metric.meanDiff),
        metric.ci === null ? '' : formatNumber(metric.ci.low),
        metric.ci === null ? '' : formatNumber(metric.ci.high),
        formatNumber(metric.pValue),
        metric.significant ? 'true' : 'false',
      ].join(',')
    )
  }
  return `${rows.join('\n')}\n`
}

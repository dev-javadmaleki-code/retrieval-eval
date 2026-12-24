/**
 * Markdown report rendering for evaluations.
 *
 * @module report
 */

import type { Evaluation, SystemResult } from './runner.js'

/** Options for {@link markdownReport}. */
export interface MarkdownReportOptions {
  /** Include 95% bootstrap CI columns (`0.42 [0.38, 0.47]`). Default true. */
  includeCI?: boolean
}

function fmt(value: number): string {
  return value.toFixed(4)
}

function cell(system: SystemResult, metric: string, includeCI: boolean, best: boolean): string {
  const value = system.metrics[metric] ?? Number.NaN
  const estimate = Number.isNaN(value) ? 'n/a' : fmt(value)
  let text = estimate
  if (includeCI) {
    const ci = system.cis[metric]
    if (ci) text += ` [${fmt(ci.low)}, ${fmt(ci.high)}]`
  }
  return best ? `**${text}**` : text
}

/**
 * Render an evaluation as a systems × metrics markdown table.
 *
 * Metric columns follow the evaluation's metric order (`recall@k`,
 * `precision@k`, `hitRate@k`, `ndcg@k` per cutoff, then `mrr` and `map`).
 * With `includeCI` (default) each cell is `estimate [low, high]`. The best
 * value per metric column is **bolded** — ties are all bolded.
 *
 * @example
 * ```ts
 * markdownReport(evaluation) // → markdown string
 * markdownReport(evaluation, { includeCI: false })
 * ```
 */
export function markdownReport(
  evaluation: Evaluation,
  options: MarkdownReportOptions = {}
): string {
  const includeCI = options.includeCI ?? true
  const systems = evaluation.systems
  const metricNames = systems.length > 0 ? Object.keys(systems[0]!.metrics) : []
  const queryCount = new Set(evaluation.perQuery.map((row) => row.queryId)).size

  const lines: string[] = []
  lines.push('# Retrieval evaluation report', '')
  lines.push(
    `Systems: ${systems.length} — queries: ${queryCount} — k values: ${evaluation.kValues.join(', ')}`
  )
  lines.push('')

  if (systems.length === 0 || metricNames.length === 0) {
    lines.push('_No systems or metrics to report._')
    return lines.join('\n') + '\n'
  }

  const header = ['System', ...metricNames.map((name) => `\`${name}\``)].join(' | ')
  const separator = ['---', ...metricNames.map(() => '---')].join(' | ')
  lines.push(`| ${header} |`)
  lines.push(`| ${separator} |`)

  const bestByMetric = metricNames.map((metric) =>
    bestValue(systems.map((system) => system.metrics[metric] ?? Number.NaN))
  )

  for (const system of systems) {
    const row = metricNames
      .map((metric, i) =>
        cell(system, metric, includeCI, (system.metrics[metric] ?? Number.NaN) === bestByMetric[i])
      )
      .join(' | ')
    lines.push(`| ${system.systemId} | ${row} |`)
  }

  lines.push('')
  if (includeCI) {
    lines.push(
      'Cells show `estimate [low, high]` — 95% percentile bootstrap confidence intervals',
      '(2,000 resamples, deterministic per-system seeds). Best value per metric is bolded.'
    )
  } else {
    lines.push('Best value per metric is bolded.')
  }
  return lines.join('\n') + '\n'
}

/** The maximum of the column values (NaN-tolerant, ties kept). */
function bestValue(values: number[]): number {
  let best = Number.NaN
  for (const v of values) {
    if (Number.isNaN(v)) continue
    if (Number.isNaN(best) || v > best) best = v
  }
  return best
}

import { describe, expect, it } from 'vitest'
import { evaluate } from '../../src/evaluate.js'
import type { AggregateMetric } from '../../src/core/types.js'
import { evaluationReportToCsv, comparisonReportToCsv } from '../../src/reporting/csv.js'
import { diffReports } from '../../src/reporting/diff.js'
import { parseEvaluationReport, serializeEvaluationReport } from '../../src/reporting/json.js'
import {
  evaluationReportToMarkdown,
  comparisonReportToMarkdown,
} from '../../src/reporting/markdown.js'
import { buildComparisonReport, buildEvaluationReport } from '../../src/reporting/report.js'
import { VERSION } from '../../src/version.js'
import { HAND_CALCULATED_GOLDEN, HAND_CALCULATED_TRACE } from '../fixtures/hand-calculated.js'

const config = {
  metrics: [{ name: 'recall', k: 3 }, { name: 'mrr' }, { name: 'ndcg', k: 3 }] as const,
  seed: 42,
  resamples: 500,
  confidenceLevel: 0.95,
  minSampleCount: 30,
  onMissingTrace: 'error',
  onUnknownTraceQuery: 'error',
} as const

function buildReport() {
  const result = evaluate(
    { records: HAND_CALCULATED_GOLDEN, source: null, name: 'hand-calc' },
    { records: HAND_CALCULATED_TRACE, source: null, name: 'run-1' },
    config
  )
  return buildEvaluationReport(result)
}

describe('report building', () => {
  it('projects the evaluation into the report structure', () => {
    const report = buildReport()
    expect(report.schemaVersion).toBe(1)
    expect(report.tool).toEqual({ name: 'retrieval-eval', version: VERSION })
    expect(report.dataset.name).toBe('hand-calc')
    expect(report.dataset.queryCount).toBe(3)
    expect(report.dataset.gradedQueryCount).toBe(2)
    expect(report.execution).toEqual({ generatedAt: null, nodeVersion: null, durationMs: null })
    expect(report.gate).toBeNull()
    expect(report.reproducibility).toEqual({
      seed: 42,
      prng: 'mulberry32 (splitmix32-scrambled)',
      resamples: 500,
      toolVersion: VERSION,
    })
    expect(Object.keys(report.metricDefinitions)).toEqual(['recall@3', 'mrr', 'ndcg@3'])
    expect(report.metricDefinitions['ndcg@3']?.graded).toBe(true)
    expect(Object.keys(report.aggregate)).toEqual(['recall@3', 'mrr', 'ndcg@3'])
    expect(report.perQuery).toHaveLength(3)
  })

  it('embeds gate outcomes when provided', () => {
    const result = evaluate(
      { records: HAND_CALCULATED_GOLDEN, source: null, name: null },
      { records: HAND_CALCULATED_TRACE, source: null, name: null },
      config
    )
    const report = buildEvaluationReport(result, {
      execution: { generatedAt: '2025-01-01T00:00:00.000Z', nodeVersion: 'v24', durationMs: 3.5 },
      gate: {
        mode: 'thresholds',
        passed: true,
        thresholds: [
          {
            threshold: { metric: 'mrr', operator: '>=', value: 0.5 },
            actual: 0.5833333333333334,
            passed: true,
          },
        ],
        baseline: null,
        failures: [],
      },
    })
    expect(report.gate?.passed).toBe(true)
    expect(report.execution.generatedAt).toBe('2025-01-01T00:00:00.000Z')
  })
})

describe('JSON serialization', () => {
  it('round-trips through parseEvaluationReport', () => {
    const report = buildReport()
    const text = serializeEvaluationReport(report)
    expect(text.endsWith('\n')).toBe(true)
    const parsed = parseEvaluationReport(text)
    expect(parsed).toEqual(report)
  })

  it('is byte-deterministic for identical inputs', () => {
    expect(serializeEvaluationReport(buildReport())).toBe(serializeEvaluationReport(buildReport()))
  })

  it('rejects malformed baseline reports with descriptive errors', () => {
    expect(() => parseEvaluationReport('not json')).toThrow('not valid JSON')
    expect(() => parseEvaluationReport('[]')).toThrow('must be a JSON object')
    expect(() => parseEvaluationReport('{"schemaVersion": 2, "aggregate": {}}')).toThrow(
      'unsupported baseline report schemaVersion'
    )
    expect(() => parseEvaluationReport('{"schemaVersion": 1}')).toThrow(
      'missing its aggregate block'
    )
    expect(() =>
      parseEvaluationReport('{"schemaVersion": 1, "aggregate": {"mrr": {"summary": {}}}}')
    ).toThrow('no numeric summary.mean')
  })
})

describe('CSV serialization', () => {
  it('writes aggregate rows then per-query rows', () => {
    const csv = evaluationReportToCsv(buildReport())
    const lines = csv.split('\n').filter((line) => line.length > 0)
    expect(lines[0]).toBe('scope,query_id,metric,value,ci_low,ci_high,samples')
    expect(lines[1]?.startsWith('aggregate,,recall@3,')).toBe(true)
    expect(lines[2]?.startsWith('aggregate,,mrr,')).toBe(true)
    expect(lines[4]?.startsWith('query,q1,recall@3,')).toBe(true)
    expect(lines).toHaveLength(1 + 3 + 3 * 3)
    expect(csv.endsWith('\n')).toBe(true)
  })

  it('escapes fields containing commas and quotes (RFC 4180)', () => {
    const report = {
      ...buildReport(),
      perQuery: [
        ...buildReport().perQuery,
        { queryId: 'q,"tricky",x', metrics: { 'recall@3': 1 } },
      ],
    }
    const csv = evaluationReportToCsv(report)
    expect(csv).toContain('"q,""tricky"",x"')
  })

  it('serializes comparison reports', () => {
    const result = evaluate(
      { records: HAND_CALCULATED_GOLDEN, source: null, name: null },
      { records: HAND_CALCULATED_TRACE, source: null, name: 'a' },
      config
    )
    const comparison = buildComparisonReport({
      labelA: 'a',
      labelB: 'b',
      metrics: [],
      warnings: [],
      options: {
        seed: 1,
        resamples: 100,
        confidenceLevel: 0.95,
        alpha: 0.05,
        minSampleCount: 30,
      },
    })
    void result
    const csv = comparisonReportToCsv(comparison)
    expect(csv.split('\n')[0]).toBe(
      'metric,pairs,mean_a,mean_b,mean_diff,ci_low,ci_high,p_value,significant'
    )
    expect(csv.endsWith('\n')).toBe(true)
  })
})

describe('Markdown serialization', () => {
  it('renders headers, tables, definitions, and the statistical caveat', () => {
    const markdown = evaluationReportToMarkdown(buildReport())
    expect(markdown).toContain('# Retrieval evaluation report')
    expect(markdown).toContain('| Metric | Mean | 95% CI | n | Min | Max |')
    expect(markdown).toContain('| Query | `recall@3` | `mrr` | `ndcg@3` |')
    expect(markdown).toContain('## Metric definitions')
    expect(markdown).toContain('(2^rel_i − 1)/log₂(i+1)')
    expect(markdown).toContain('overlapping confidence intervals')
    expect(markdown).toContain('## Reproducibility')
    expect(markdown.endsWith('\n')).toBe(true)
  })

  it('escapes pipes in query IDs so tables stay well-formed', () => {
    const report = {
      ...buildReport(),
      perQuery: [...buildReport().perQuery, { queryId: 'q|broken', metrics: { 'recall@3': 1 } }],
    }
    const markdown = evaluationReportToMarkdown(report)
    expect(markdown).toContain('q\\|broken')
  })

  it('renders a failing gate with its failures', () => {
    const report = {
      ...buildReport(),
      gate: {
        mode: 'thresholds' as const,
        passed: false,
        thresholds: [
          {
            threshold: { metric: 'mrr', operator: '>=' as const, value: 0.9 },
            actual: 0.5833333333333334,
            passed: false,
          },
        ],
        baseline: null,
        failures: ['threshold mrr>=0.9 failed (actual 0.5833)'],
      },
    }
    const markdown = evaluationReportToMarkdown(report)
    expect(markdown).toContain('## Quality gate: FAIL')
    expect(markdown).toContain('| mrr >= 0.9 | 0.5833 | fail |')
    expect(markdown).toContain('- threshold mrr>=0.9 failed (actual 0.5833)')
  })

  it('renders comparison reports with regressions and improvements', () => {
    const markdown = comparisonReportToMarkdown(
      buildComparisonReport({
        labelA: 'bm25',
        labelB: 'dense',
        metrics: [
          {
            metric: 'mrr',
            nPairs: 3,
            meanA: 0.8,
            meanB: 0.5,
            meanDiff: 0.3,
            ci: { level: 0.95, resamples: 500, method: 'percentile', low: 0.1, high: 0.5 },
            pValue: 0.004,
            alpha: 0.05,
            significant: true,
          },
        ],
        warnings: [],
        options: {
          seed: 1,
          resamples: 500,
          confidenceLevel: 0.95,
          alpha: 0.05,
          minSampleCount: 30,
        },
      })
    )
    expect(markdown).toContain('# Retrieval comparison report')
    expect(markdown).toContain('Significantly worse in **dense**: `mrr`')
    expect(markdown).toContain('## Gate: FAIL (significant regressions found)')
    expect(markdown).toContain('p-value')
  })
})

describe('diffReports', () => {
  it('diffs shared metrics and lists added and removed ones', () => {
    const base = buildReport()
    const current = buildReport()
    // ndcg@3 regresses, map@5 is new, recall@3 identical.
    const regressedNdcg = current.aggregate['ndcg@3']!
    const aggregate: Record<string, AggregateMetric> = {
      ...current.aggregate,
      'ndcg@3': { ...regressedNdcg, summary: { ...regressedNdcg.summary, mean: 0.1 } },
      'map@5': current.aggregate['mrr']!,
    }
    delete aggregate['mrr']
    const diff = diffReports(base, { ...current, aggregate })
    const ndcg = diff.metrics.find((metric) => metric.metric === 'ndcg@3')
    expect(ndcg?.delta).toBeCloseTo(0.1 - 0.4068783634, 9)
    expect(diff.added).toEqual(['map@5'])
    expect(diff.removed).toEqual(['mrr'])
    expect(diff.identical).toBe(false)
    const recallDiff = diff.metrics.find((metric) => metric.metric === 'recall@3')
    expect(recallDiff?.delta).toBe(0)
    expect(recallDiff?.relativeDelta).toBe(0)
  })

  it('marks identical reports and handles zero baselines', () => {
    const base = buildReport()
    expect(diffReports(base, buildReport()).identical).toBe(true)
    const zeroed = buildReport()
    const mrrMetric = zeroed.aggregate['mrr']!
    const zeroedReport = {
      ...zeroed,
      aggregate: {
        ...zeroed.aggregate,
        mrr: { ...mrrMetric, summary: { ...mrrMetric.summary, mean: 0 } },
      },
    }
    const diff = diffReports(zeroedReport, buildReport())
    const mrr = diff.metrics.find((metric) => metric.metric === 'mrr')
    expect(mrr?.relativeDelta).toBeNull() // baseline mean is 0
  })
})

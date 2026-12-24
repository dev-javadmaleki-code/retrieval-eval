import { describe, expect, it } from 'vitest'
import { markdownReport } from '../../src/report.js'
import { evaluate, type Evaluation, type SystemResult } from '../../src/runner.js'
import type { EvalCase, RunResult } from '../../src/dataset.js'

// Small end-to-end fixture: two systems, one clearly better on every metric.
const dataset: EvalCase[] = [
  {
    queryId: 'q1',
    query: 'a',
    relevant: [
      { docId: 'd1', grade: 1 },
      { docId: 'd2', grade: 1 },
    ],
  },
  { queryId: 'q2', query: 'b', relevant: [{ docId: 'd3', grade: 2 }] },
  { queryId: 'q3', query: 'c', relevant: [{ docId: 'd4', grade: 1 }] },
]

const strong: RunResult[] = [
  { queryId: 'q1', ranked: ['d1', 'd2', 'x'] },
  { queryId: 'q2', ranked: ['d3'] },
  { queryId: 'q3', ranked: ['d4'] },
]

const weak: RunResult[] = [
  { queryId: 'q1', ranked: ['x', 'y', 'd1'] },
  { queryId: 'q2', ranked: ['x'] },
  { queryId: 'q3', ranked: ['x'] },
]

function evaluation(): Evaluation {
  return evaluate({
    dataset,
    runs: [
      { systemId: 'strong', results: strong },
      { systemId: 'weak', results: weak },
    ],
  })
}

function tableRows(report: string): string[] {
  return report
    .split('\n')
    .filter((line) => line.startsWith('| ') && !line.includes(' --- '))
    .slice(1) // drop the header row
}

describe('markdownReport — table shape', () => {
  it('renders a title, a context line and a systems × metrics table', () => {
    const report = markdownReport(evaluation())
    expect(report).toContain('# Retrieval evaluation report')
    expect(report).toContain('Systems: 2 — queries: 3 — k values: 1, 3, 5, 10')

    const lines = report.split('\n')
    const header = lines.find((l) => l.startsWith('| System |'))
    expect(header).toBeDefined()
    expect(header).toContain('`recall@1`')
    expect(header).toContain('`precision@3`')
    expect(header).toContain('`ndcg@10`')
    expect(header).toContain('`mrr`')
    expect(header).toContain('`map`')

    const separator = lines.find((l) => /^\| --- \|/.test(l))
    expect(separator).toBeDefined()

    expect(tableRows(report)).toHaveLength(2)
  })

  it('metric columns follow recall/precision/hitRate/ndcg per k, then mrr and map', () => {
    const report = markdownReport(evaluation())
    const header = report.split('\n').find((l) => l.startsWith('| System |')) ?? ''
    expect(header.indexOf('`recall@1`')).toBeLessThan(header.indexOf('`recall@3`'))
    expect(header.indexOf('`recall@10`')).toBeLessThan(header.indexOf('`precision@1`'))
    expect(header.indexOf('`hitRate@10`')).toBeLessThan(header.indexOf('`ndcg@1`'))
    expect(header.indexOf('`ndcg@10`')).toBeLessThan(header.indexOf('`mrr`'))
    expect(header.indexOf('`mrr`')).toBeLessThan(header.indexOf('`map`'))
  })

  it('every cell carries a 4-decimal estimate [low, high] CI column', () => {
    const report = markdownReport(evaluation())
    for (const row of tableRows(report)) {
      const cells = row.split('|').slice(2, -1) // between the leading/trailing pipes
      expect(cells.length).toBeGreaterThan(0)
      for (const cellValue of cells) {
        const cell = cellValue.trim()
        const bare = cell.replace(/\*\*/g, '')
        expect(bare).toMatch(/^\d\.\d{4} \[\d\.\d{4}, \d\.\d{4}\]$/)
      }
    }
  })

  it('includeCI: false drops the bracket columns', () => {
    const report = markdownReport(evaluation(), { includeCI: false })
    expect(report).not.toContain('[')
    for (const row of tableRows(report)) {
      for (const cellValue of row.split('|').slice(2, -1)) {
        expect(cellValue.trim().replace(/\*\*/g, '')).toMatch(/^\d\.\d{4}$/)
      }
    }
    expect(report).toContain('Best value per metric is bolded.')
  })

  it('reports the bootstrap provenance footnote when CIs are included', () => {
    const report = markdownReport(evaluation())
    expect(report).toContain('95% percentile bootstrap confidence intervals')
    expect(report).toContain('deterministic per-system seeds')
  })
})

describe('markdownReport — best-per-metric bolding', () => {
  it('the winning system is bolded in every metric column', () => {
    const report = markdownReport(evaluation())
    const rows = tableRows(report)
    const strongRow = rows.find((r) => r.includes('| strong |')) ?? ''
    const weakRow = rows.find((r) => r.includes('| weak |')) ?? ''

    // "strong" wins every metric on this fixture → every cell bolded
    const strongCells = strongRow.split('|').slice(2, -1)
    const weakCells = weakRow.split('|').slice(2, -1)
    expect(strongCells.length).toBeGreaterThan(0)
    for (const cell of strongCells) expect(cell.trim().startsWith('**')).toBe(true)
    for (const cell of weakCells) expect(cell.trim().startsWith('**')).toBe(false)
  })

  it('ties are all bolded (identical systems)', () => {
    const ev = evaluate({
      dataset,
      runs: [
        { systemId: 'a', results: strong },
        { systemId: 'b', results: strong },
      ],
    })
    const report = markdownReport(ev)
    const rows = tableRows(report)
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      for (const cell of row.split('|').slice(2, -1)) {
        expect(cell.trim().startsWith('**')).toBe(true)
      }
    }
  })

  it('bolds track the winning system per column, not per row', () => {
    // manual evaluation where each system wins a different metric:
    // alpha wins mrr (0.9 vs 0.4), beta wins map (0.8 vs 0.2)
    const systems: SystemResult[] = [
      {
        systemId: 'alpha',
        metrics: { mrr: 0.9, map: 0.2 },
        cis: { mrr: { low: 0.8, high: 1 }, map: { low: 0.1, high: 0.3 } },
      },
      {
        systemId: 'beta',
        metrics: { mrr: 0.4, map: 0.8 },
        cis: { mrr: { low: 0.3, high: 0.5 }, map: { low: 0.7, high: 0.9 } },
      },
    ]
    const report = markdownReport({ kValues: [1], systems, perQuery: [] })
    const rows = tableRows(report)
    const alpha = rows.find((r) => r.includes('| alpha |')) ?? ''
    const beta = rows.find((r) => r.includes('| beta |')) ?? ''
    const alphaCells = alpha
      .split('|')
      .slice(2, -1)
      .map((c) => c.trim())
    const betaCells = beta
      .split('|')
      .slice(2, -1)
      .map((c) => c.trim())
    expect(alphaCells[0]?.startsWith('**')).toBe(true) // mrr: alpha 0.9 wins
    expect(betaCells[0]?.startsWith('**')).toBe(false)
    expect(betaCells[1]?.startsWith('**')).toBe(true) // map: beta 0.8 wins
    expect(alphaCells[1]?.startsWith('**')).toBe(false)
  })

  it('metrics missing from one system render as n/a without bolding', () => {
    const systems: SystemResult[] = [
      { systemId: 'a', metrics: { mrr: 0.5, extra: 0.9 }, cis: {} },
      { systemId: 'b', metrics: { mrr: 0.7 }, cis: {} },
    ]
    const report = markdownReport({ kValues: [1], systems, perQuery: [] }, { includeCI: false })
    const rows = tableRows(report)
    const a = rows.find((r) => r.includes('| a |')) ?? ''
    const b = rows.find((r) => r.includes('| b |')) ?? ''
    // column order follows the first system: mrr, extra
    expect(
      a
        .split('|')
        .slice(2, -1)
        .map((c) => c.trim())
    ).toEqual(['0.5000', '**0.9000**'])
    expect(
      b
        .split('|')
        .slice(2, -1)
        .map((c) => c.trim())
    ).toEqual(['**0.7000**', 'n/a'])
  })
})

describe('markdownReport — degenerate evaluations', () => {
  it('empty evaluation renders a placeholder instead of a table', () => {
    const report = markdownReport({ kValues: [], systems: [], perQuery: [] })
    expect(report).toContain('# Retrieval evaluation report')
    expect(report).toContain('_No systems or metrics to report._')
    expect(report).not.toContain('| System |')
  })
})

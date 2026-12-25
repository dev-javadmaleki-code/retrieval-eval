/**
 * Quick start: evaluate a mock retriever against a golden dataset, check a
 * CI quality gate, and print a markdown report — fully offline.
 *
 * Run:  npm run build && node examples/quick-start.mjs
 */
import {
  QualityGate,
  evaluate,
  formatGateReport,
  markdownReport,
  parseDataset,
} from '../dist/index.js'

const dataset = parseDataset(
  [
    '{"queryId":"q1","query":"sqlite storage","relevant":[{"docId":"doc-a","grade":3},{"docId":"doc-b","grade":1}]}',
    '{"queryId":"q2","query":"hybrid search","relevant":[{"docId":"doc-c","grade":2}]}',
  ].join('\n')
)

// A deterministic mock retriever (a real one would call your engine).
const mockRankings = {
  'sqlite storage': ['doc-a', 'doc-b'],
  'hybrid search': ['doc-x', 'doc-c'],
}

const results = dataset.map((case_) => ({
  queryId: case_.queryId,
  ranked: mockRankings[case_.query] ?? [],
}))

const evaluation = evaluate({ dataset, runs: [{ systemId: 'mock', results }] }, { kValues: [5] })

console.log('metrics:', evaluation.systems[0].metrics)

const gate = new QualityGate({ 'recall@5': { min: 0.5 } })
const verdict = gate.check(evaluation)
console.log('gate passed:', verdict.passed)
if (!verdict.passed) {
  console.log(formatGateReport(verdict))
}

console.log('--- markdown report ---')
console.log(markdownReport(evaluation).slice(0, 400))

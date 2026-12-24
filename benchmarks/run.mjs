/**
 * retrieval-eval benchmark suite.
 *
 * Run with:  npm run build && npm run bench
 *
 * Uses tinybench directly (warm-up iterations before measurement). All
 * benchmarks exercise the public API from dist/index.js on synthetic judged
 * corpora: 200 queries, 5 graded docs each, 10-doc result lists drawn from a
 * 100-doc pool with seeded randomness, so metric values are realistic rather
 * than degenerate (every query has both hits and misses in the top-k).
 */
import { Bench } from 'tinybench'
import {
  bootstrapCI,
  compareSystems,
  evaluate,
  ndcgAtK,
  parseDataset,
  parseRun,
} from '../dist/index.js'

const QUERY_COUNT = 200
const RESULT_DEPTH = 10
const POOL = Array.from({ length: 100 }, (_, i) => `doc-${i}`)

/** Seeded mulberry32 — the same PRNG the library exports. */
function rng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function buildDataset() {
  const random = rng(42)
  const cases = []
  for (let q = 0; q < QUERY_COUNT; q++) {
    // 5 unique judged docs per case (docIds must be unique within a case)
    const pool = [...POOL]
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[pool[i], pool[j]] = [pool[j], pool[i]]
    }
    const relevant = pool.slice(0, 5).map((docId, j) => ({ docId, grade: 1 + (j % 3) }))
    cases.push({ queryId: `q${q}`, query: `query number ${q}`, relevant })
  }
  return cases
}

function buildRun(cases, seed) {
  const random = rng(seed)
  return cases.map((c) => {
    const pool = [...POOL]
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[pool[i], pool[j]] = [pool[j], pool[i]]
    }
    return { queryId: c.queryId, ranked: pool.slice(0, RESULT_DEPTH) }
  })
}

const CASES = buildDataset()
const RUN_A = buildRun(CASES, 7)
const RUN_B = buildRun(CASES, 99)

const DATASET_JSONL = CASES.map((c) => JSON.stringify(c)).join('\n')
const RUN_JSONL = RUN_A.map((r) => JSON.stringify(r)).join('\n')

const bench = new Bench({ warmupIterations: 10, time: 500 })

bench
  .add('parseDataset (200-row JSONL)', () => {
    const cases = parseDataset(DATASET_JSONL)
    if (cases.length !== QUERY_COUNT) throw new Error('parse must cover all rows')
  })
  .add('parseRun (200-row JSONL)', () => {
    const rows = parseRun(RUN_JSONL)
    if (rows.length !== QUERY_COUNT) throw new Error('parse must cover all rows')
  })
  .add('evaluate, 1 system, k=[1,3,5,10] (200 queries)', () => {
    const evaluation = evaluate(
      { dataset: CASES, runs: [{ systemId: 'a', results: RUN_A }] },
      { kValues: [1, 3, 5, 10] }
    )
    const m = evaluation.systems[0].metrics['recall@10']
    if (m === undefined || m < 0 || m > 1) throw new Error('metrics must be in [0, 1]')
  })
  .add('evaluate 2 systems + paired bootstrap (200 queries, 2000 resamples)', () => {
    const evaluation = evaluate(
      {
        dataset: CASES,
        runs: [
          { systemId: 'a', results: RUN_A },
          { systemId: 'b', results: RUN_B },
        ],
      },
      { kValues: [1, 3, 5, 10] }
    )
    const compared = compareSystems(
      evaluation.systems[0],
      evaluation.systems[1],
      evaluation.perQuery,
      {
        n: 2000,
        seed: 1,
      }
    )
    const recall = compared['recall@10']
    if (recall === undefined || recall.pValue < 0 || recall.pValue > 1) {
      throw new Error('comparison must produce a valid p-value')
    }
  })
  .add('ndcgAtK (pure, 10-doc ranking)', () => {
    const value = ndcgAtK(RUN_A[0].ranked, CASES[0].relevant, 10)
    if (value < 0 || value > 1) throw new Error('ndcg must be in [0, 1]')
  })
  .add('bootstrapCI (200 samples, 2000 resamples)', () => {
    const samples = CASES.map((_, i) => (i % 7) / 7)
    const ci = bootstrapCI(samples, { resamples: 2000 })
    if (ci.low > ci.high) throw new Error('CI bounds must be ordered')
  })

await bench.run()

console.log(
  `corpus: ${QUERY_COUNT} queries × 5 graded docs, ${RESULT_DEPTH}-doc results from a ${POOL.length}-doc pool\n`
)
const header =
  'benchmark'.padEnd(48) +
  'ops/sec'.padStart(12) +
  '  avg (ms)'.padStart(12) +
  '  p99 (ms)'.padStart(10)
console.log(header)
console.log('-'.repeat(header.length))
for (const task of bench.tasks) {
  const result = task.result
  if (result === undefined || result.state !== 'completed') {
    console.log(`${task.name.padEnd(48)}${result?.state ?? 'skipped'}`)
    continue
  }
  const ops = Math.round(result.throughput.mean)
  console.log(
    task.name.padEnd(48) +
      ops.toLocaleString().padStart(12) +
      result.latency.mean.toFixed(4).padStart(12) +
      result.latency.p99.toFixed(4).padStart(10)
  )
}

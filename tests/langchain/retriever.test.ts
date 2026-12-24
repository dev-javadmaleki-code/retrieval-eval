/**
 * LangChain adapter tests. `@langchain/core` is installed as a dev
 * dependency (and an optional peer dependency for consumers); these tests
 * evaluate a deterministic scripted BaseRetriever through the real
 * evaluate pipeline.
 */
import { describe, expect, it } from 'vitest'
import { BaseRetriever, type BaseRetrieverInput } from '@langchain/core/retrievers'
import type { DocumentInterface } from '@langchain/core/documents'
import type { CallbackManagerForRetrieverRun } from '@langchain/core/callbacks/manager'

import type { EvalCase } from '../../src/dataset.js'
import { evaluateRetriever } from '../../src/langchain/index.js'
import { QualityGate } from '../../src/index.js'

const DATASET: EvalCase[] = [
  {
    queryId: 'q1',
    query: 'sqlite storage',
    relevant: [
      { docId: 'doc-a', grade: 3 },
      { docId: 'doc-b', grade: 1 },
    ],
  },
  {
    queryId: 'q2',
    query: 'hybrid search',
    relevant: [{ docId: 'doc-c', grade: 2 }],
  },
]

/** A scripted retriever: fixed ranked ids per query, fully deterministic. */
class ScriptedRetriever extends BaseRetriever {
  static override lc_name() {
    return 'ScriptedRetriever'
  }

  readonly lc_namespace = ['retrieval_eval', 'ScriptedRetriever']

  constructor(
    private readonly rankings: Record<string, string[]>,
    fields?: BaseRetrieverInput
  ) {
    super(fields)
  }

  override async _getRelevantDocuments(
    query: string,
    _runManager?: CallbackManagerForRetrieverRun
  ): Promise<DocumentInterface<Record<string, unknown>>[]> {
    const ranked = this.rankings[query] ?? []
    return ranked.map((id, index) => ({
      pageContent: `document ${id}`,
      metadata: { id, rank: index + 1 },
    }))
  }
}

function perfectRankings() {
  return {
    'sqlite storage': ['doc-a', 'doc-b', 'doc-z'],
    'hybrid search': ['doc-c', 'doc-y'],
  }
}

describe('evaluateRetriever (LangChain adapter)', () => {
  it('a perfect retriever scores perfect recall@k and ndcg@k', async () => {
    const retriever = new ScriptedRetriever(perfectRankings())
    const evaluation = await evaluateRetriever(retriever, DATASET, { k: 5, kValues: [1, 3, 5] })
    const metrics = evaluation.systems[0]?.metrics
    expect(metrics?.['recall@5']).toBe(1)
    expect(metrics?.['ndcg@5']).toBeCloseTo(1, 12)
    expect(metrics?.mrr).toBe(1)
    expect(metrics?.map).toBeCloseTo(1, 12)
  })

  it('partial rankings produce honest intermediate scores', async () => {
    const retriever = new ScriptedRetriever({
      'sqlite storage': ['doc-z', 'doc-a'], // one of two relevant, at rank 2
      'hybrid search': ['doc-y'], // no relevant doc retrieved
    })
    const evaluation = await evaluateRetriever(retriever, DATASET, { k: 5, kValues: [5] })
    const metrics = evaluation.systems[0]?.metrics
    // q1: 1/2 relevant found (rank 2), q2: 0/1 → mean recall = (0.5 + 0) / 2
    expect(metrics?.['recall@5']).toBeCloseTo(0.25, 12)
    expect(metrics?.mrr).toBeCloseTo(0.25, 12) // q1 hit at rank 2, q2 no hit
  })

  it('documents without resolvable ids score as misses', async () => {
    const retriever = new (class extends BaseRetriever {
      static override lc_name() {
        return 'IdlessRetriever'
      }
      readonly lc_namespace = ['retrieval_eval', 'IdlessRetriever']
      override async _getRelevantDocuments(): Promise<
        DocumentInterface<Record<string, unknown>>[]
      > {
        return [{ pageContent: 'no ids here', metadata: { rank: 1 } }]
      }
    })()
    const evaluation = await evaluateRetriever(retriever, DATASET, { k: 5, kValues: [5] })
    expect(evaluation.systems[0]?.metrics['recall@5']).toBe(0)
  })

  it('respects the k cutoff (top-k only counts)', async () => {
    const retriever = new ScriptedRetriever({
      'sqlite storage': ['doc-z', 'doc-a'], // doc-a at rank 2
      'hybrid search': ['doc-y', 'doc-c'],
    })
    const evaluation = await evaluateRetriever(retriever, DATASET, { k: 1, kValues: [1] })
    // only first position visible at k=1: q1 misses (doc-z), q2 misses (doc-y)
    expect(evaluation.systems[0]?.metrics['recall@1']).toBe(0)
  })

  it('feeds the CI quality gate (exit-code semantics preserved)', async () => {
    const gate = new QualityGate({ 'recall@5': { min: 0.99 } })
    const good = await evaluateRetriever(new ScriptedRetriever(perfectRankings()), DATASET, {
      k: 5,
      kValues: [5],
    })
    expect(gate.check(good).passed).toBe(true)
    const bad = await evaluateRetriever(
      new ScriptedRetriever({
        'sqlite storage': [],
        'hybrid search': [],
      }),
      DATASET,
      { k: 5, kValues: [5] }
    )
    expect(gate.check(bad).passed).toBe(false)
  })

  it('records the system id the caller chooses', async () => {
    const evaluation = await evaluateRetriever(new ScriptedRetriever(perfectRankings()), DATASET, {
      k: 5,
      systemId: 'my-retriever',
      kValues: [5],
    })
    expect(evaluation.systems[0]?.systemId).toBe('my-retriever')
  })
})

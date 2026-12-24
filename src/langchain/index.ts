/**
 * Optional LangChain.js adapter: `evaluateRetriever`.
 *
 * Runs a LangChain `BaseRetriever` over a judged golden dataset and feeds
 * the results into this library's `evaluate` — so retrieval experiments run
 * on the same seeded statistics, gates and reports as everything else.
 *
 * This subpath is optional: `@langchain/core` is a peer dependency, marked
 * optional in `peerDependenciesMeta`. Import it explicitly:
 *
 * ```ts
 * import { parseDataset } from 'retrieval-eval'
 * import { evaluateRetriever } from 'retrieval-eval/langchain'
 *
 * const dataset = parseDataset(await loadFile('golden.jsonl'))
 * const evaluation = await evaluateRetriever(retriever, dataset, { k: 10 })
 * ```
 *
 * @module
 */
import type { BaseRetriever } from '@langchain/core/retrievers'
import type { DocumentInterface } from '@langchain/core/documents'

import { evaluate, type Evaluation, type EvaluateOptions, type EvalCase } from '../index.js'

/** Options for {@link evaluateRetriever}. */
export interface EvaluateRetrieverOptions extends EvaluateOptions {
  /** Number of documents to request per query. Default `10`. */
  k?: number
  /** System label recorded in the evaluation. Default `'retriever'`. */
  systemId?: string
}

/** Resolve a retrieved document's id for metric matching. */
function documentId(doc: DocumentInterface): string | undefined {
  const fromMetadata = doc.metadata?.['id']
  if (typeof fromMetadata === 'string' && fromMetadata !== '') return fromMetadata
  if (typeof doc.id === 'string' && doc.id !== '') return doc.id
  return undefined
}

/**
 * Evaluate a LangChain retriever against a judged dataset.
 *
 * Every golden case's `query` is sent to the retriever (`invoke`, top `k`);
 * the returned documents are reduced to their ids (`metadata.id`, falling
 * back to the document `id`) in rank order, and scored against the case's
 * `relevant` judgments through the standard {@link evaluate} pipeline —
 * per-query metrics, aggregate means and bootstrap CIs.
 *
 * A retrieved document without a resolvable id cannot match any judgment
 * and simply scores as a miss; retrievers should carry their corpus ids in
 * `metadata.id` (this portfolio's `hybrid-retrieval-engine/langchain`
 * adapter does).
 */
export async function evaluateRetriever(
  retriever: BaseRetriever,
  dataset: EvalCase[],
  options: EvaluateRetrieverOptions = {}
): Promise<Evaluation> {
  const { k = 10, systemId = 'retriever', ...evaluateOptions } = options
  const results = []
  for (const case_ of dataset) {
    const docs = await retriever.invoke(case_.query)
    const ranked = []
    for (const doc of docs.slice(0, k)) {
      const id = documentId(doc)
      if (id !== undefined) ranked.push(id)
    }
    results.push({ queryId: case_.queryId, ranked })
  }
  return evaluate({ dataset, runs: [{ systemId, results }] }, evaluateOptions)
}

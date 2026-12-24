/**
 * HAND-CALCULATED golden fixture (spec H).
 *
 * Every expected value below was derived by hand, on paper, from the raw
 * fixture data. The unit tests in tests/unit/metrics.test.ts assert the
 * engine's output against these literals, so any change in a metric formula
 * breaks a test that names the exact expected number.
 *
 * ─── Golden dataset (all judgments) ─────────────────────────────────────────
 *
 *   q1: relevant {d1, d2}, grades {d1: 3, d2: 1}
 *   q2: relevant {d3},     grades {d3: 2}
 *   q3: relevant {d4, d5, d6}            (binary: effective grades all 1)
 *
 * ─── Retriever trace (ranking order = array order) ──────────────────────────
 *
 *   q1 retrieved: [d2, d7, d1, d9]      (4 documents)
 *   q2 retrieved: [d8, d3, d9]           (3 documents)
 *   q3 retrieved: [d7, d8, d9, d4]       (4 documents)
 *
 * ─── Hand calculations ─────────────────────────────────────────────────────
 *
 * Constants used below:
 *   log2(2) = 1                     log2(3) = 1.5849625007211562
 *   log2(4) = 2                     1 / log2(3) = 0.6309297535714575
 *   3 / log2(3) = 1.8927892607143724
 *
 * q1 — relevant {d1,d2}, grades d1=3 d2=1, retrieved [d2, d7, d1, d9]:
 *   Recall@3:    top3 = {d2,d7,d1} ∩ {d1,d2} = {d2,d1} → 2/2 = 1
 *   Recall@4:    same hits over the full list → 2/2 = 1
 *   Precision@3: 2/3 = 0.6666666666666666…
 *   Precision@4: 2/4 = 0.5
 *   MRR:         first relevant at rank 1 (d2) → 1/1 = 1
 *   NDCG@3:      DCG@3  = (2^1−1)/log2(2)            [rank 1: d2, rel 1]
 *                        + (2^0−1)/log2(3)            [rank 2: d7, rel 0]
 *                        + (2^3−1)/log2(4)            [rank 3: d1, rel 3]
 *                      = 1/1 + 0 + 7/2 = 4.5
 *                IDCG@3 = 7/log2(2) + 1/log2(3)       [ideal order: 3, 1]
 *                      = 7 + 0.6309297535714575 = 7.6309297535714575
 *                NDCG@3 = 4.5 / 7.6309297535714575
 *                      = 0.5897053367…               (≈ 0.5897053367)
 *   AP (full):   k=1 hit (P@1 = 1/1), k=3 hit (P@3 = 2/3)
 *                AP = (1 + 2/3) / 2 = 5/6 = 0.8333333333333333…
 *   context-precision@3 = (P@1 + P@3) / 2 = (1 + 2/3)/2 = 5/6
 *   context-recall = 2/2 = 1
 *
 * q2 — relevant {d3} grade 2, retrieved [d8, d3, d9]:
 *   Recall@3:    d3 at rank 2 → 1/1 = 1
 *   Precision@3: 1/3 = 0.3333333333333333…
 *   MRR:         1/2 = 0.5
 *   NDCG@3:      DCG@3  = (2^2−1)/log2(3)             [rank 2: d3, rel 2]
 *                      = 3/1.5849625007211562 = 1.8927892607143724
 *                IDCG@3 = (2^2−1)/log2(2) = 3         [ideal: grade 2]
 *                NDCG@3 = 1.8927892607143724 / 3 = 0.6309297535714575
 *   AP:          k=2 hit (P@2 = 1/2) → AP = 0.5
 *   context-precision@3 = (1/2) / 1 = 0.5
 *   context-recall = 1/1 = 1
 *
 * q3 — relevant {d4,d5,d6} binary, retrieved [d7, d8, d9, d4]:
 *   Recall@3:    top3 has no relevant document → 0/3 = 0
 *   Recall@4:    d4 at rank 4 → 1/3 = 0.3333333333333333…
 *   Precision@3: 0/3 = 0
 *   MRR:         first relevant at rank 4 → 1/4 = 0.25
 *   NDCG@3:      DCG@3 = 0 (no relevant in top 3) → 0
 *   AP:          k=4 hit (P@4 = 1/4) → AP = 0.25/3 = 0.08333333333333333…
 *   context-precision@3 = 0 (no hits within the top 3)
 *   context-recall = 1/3 = 0.3333333333333333…
 *
 * ─── Aggregates (mean over the 3 queries) ──────────────────────────────────
 *
 *   recall@3  = (1 + 1 + 0)/3                     = 0.6666666666666666…
 *   recall@4  = (1 + 1 + 1/3)/3                   = 7/9 = 0.7777777777777778…
 *   precision@3 = (2/3 + 1/3 + 0)/3               = 0.3333333333333333…
 *   mrr       = (1 + 1/2 + 1/4)/3                 = 0.5833333333333333…
 *   ndcg@3    = (0.5897053367 + 0.6309297536 + 0)/3 ≈ 0.4068783634…
 *   map       = (5/6 + 1/2 + 1/12)/3              = 0.4722222222222222…
 *   context-precision@3 = (5/6 + 1/2 + 0)/3       = 0.4444444444444444…
 *   context-recall = (1 + 1 + 1/3)/3               = 7/9 = 0.7777777777777778…
 */

import type { GoldenRecord, TraceRecord } from '../../src/core/types.js'

export const HAND_CALCULATED_GOLDEN: readonly GoldenRecord[] = [
  {
    queryId: 'q1',
    query: 'hand calculated query one',
    relevantIds: ['d1', 'd2'],
    grades: { d1: 3, d2: 1 },
    line: 1,
  },
  {
    queryId: 'q2',
    query: 'hand calculated query two',
    relevantIds: ['d3'],
    grades: { d3: 2 },
    line: 2,
  },
  {
    queryId: 'q3',
    query: 'hand calculated query three',
    relevantIds: ['d4', 'd5', 'd6'],
    line: 3,
  },
]

export const HAND_CALCULATED_TRACE: readonly TraceRecord[] = [
  { queryId: 'q1', retrievedIds: ['d2', 'd7', 'd1', 'd9'], line: 1 },
  { queryId: 'q2', retrievedIds: ['d8', 'd3', 'd9'], line: 2 },
  { queryId: 'q3', retrievedIds: ['d7', 'd8', 'd9', 'd4'], line: 3 },
]

/** Expected per-query values, keyed as documented in the header comment. */
export const EXPECTED_PER_QUERY = {
  q1: {
    'recall@3': 1,
    'recall@4': 1,
    'precision@3': 2 / 3,
    'precision@4': 0.5,
    mrr: 1,
    'ndcg@3': 0.5897053367,
    map: 5 / 6,
    'context-precision@3': 5 / 6,
    'context-recall': 1,
  },
  q2: {
    'recall@3': 1,
    'recall@4': 1,
    'precision@3': 1 / 3,
    'precision@4': 0.25,
    mrr: 0.5,
    'ndcg@3': 0.6309297535714575,
    map: 0.5,
    'context-precision@3': 0.5,
    'context-recall': 1,
  },
  q3: {
    'recall@3': 0,
    'recall@4': 1 / 3,
    'precision@3': 0,
    'precision@4': 0.25,
    mrr: 0.25,
    'ndcg@3': 0,
    map: 1 / 12,
    'context-precision@3': 0,
    'context-recall': 1 / 3,
  },
} as const

/** Expected aggregate means over the three queries. */
export const EXPECTED_AGGREGATE_MEANS = {
  'recall@3': 2 / 3,
  'recall@4': 7 / 9,
  'precision@3': 1 / 3,
  mrr: 0.5833333333333334,
  'ndcg@3': 0.4068783634,
  map: 0.4722222222222222,
  'context-precision@3': 4 / 9,
  'context-recall': 7 / 9,
} as const

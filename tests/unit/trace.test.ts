import { describe, expect, it } from 'vitest'
import { ValidationError } from '../../src/core/errors.js'
import { loadRetrieverTrace, parseRetrieverTrace } from '../../src/core/trace.js'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const VALID = [
  '{"queryId": "q1", "retrievedIds": ["d2", "d7", "d1"], "scores": [0.9, 0.5, 0.3]}',
  '{"queryId": "q2", "retrievedIds": [], "retriever": {"name": "bm25", "version": "1.2"}, "execution": {"runId": "r1"}, "metadata": {"cold": true}}',
].join('\n')

function expectIssues(error: unknown): ValidationError['issues'] {
  expect(error).toBeInstanceOf(ValidationError)
  if (!(error instanceof ValidationError)) throw new Error('unreachable')
  return error.issues
}

describe('parseRetrieverTrace: valid input', () => {
  it('parses records with scores and metadata', () => {
    const trace = parseRetrieverTrace(VALID)
    expect(trace.records).toHaveLength(2)
    expect(trace.records[0]).toEqual({
      queryId: 'q1',
      retrievedIds: ['d2', 'd7', 'd1'],
      scores: [0.9, 0.5, 0.3],
      line: 1,
    })
    expect(trace.records[1]?.retrievedIds).toEqual([])
    expect(trace.records[1]?.retriever).toEqual({ name: 'bm25', version: '1.2' })
    expect(trace.records[1]?.execution).toEqual({ runId: 'r1' })
    expect(trace.records[1]?.metadata).toEqual({ cold: true })
    expect(trace.source).toBeNull()
    expect(trace.name).toBeNull()
  })

  it('accepts negative and zero scores (any finite number)', () => {
    const trace = parseRetrieverTrace(
      '{"queryId": "q1", "retrievedIds": ["d1", "d2"], "scores": [-3.2, 0]}'
    )
    expect(trace.records[0]?.scores).toEqual([-3.2, 0])
  })

  it('skips blank lines and strips CRLF like datasets', () => {
    const text = [
      '{"queryId": "q1", "retrievedIds": ["d1"]}\r',
      '',
      '{"queryId": "q2", "retrievedIds": ["d1"]}\r',
    ].join('\n')
    const trace = parseRetrieverTrace(text)
    expect(trace.records.map((record) => record.queryId)).toEqual(['q1', 'q2'])
    expect(trace.records[1]?.line).toBe(3)
  })
})

describe('parseRetrieverTrace: validation issues', () => {
  it('rejects an empty trace', () => {
    try {
      parseRetrieverTrace('   ')
      expect.unreachable()
    } catch (error) {
      expect(expectIssues(error)[0]?.code).toBe('EMPTY_FILE')
    }
  })

  it('reports unknown fields with exact columns', () => {
    const text = '{"queryId": "q1", "retrievedIds": ["d1"], "ranking": ["d1"]}'
    try {
      parseRetrieverTrace(text)
      expect.unreachable()
    } catch (error) {
      const issues = expectIssues(error)
      expect(issues).toHaveLength(1)
      expect(issues[0]?.code).toBe('UNKNOWN_FIELD')
      expect(issues[0]?.fieldPath).toBe('ranking')
      expect(issues[0]?.column).toBe(43)
    }
  })

  it('reports wrong types with element paths', () => {
    const text = '{"queryId": "q1", "retrievedIds": ["d1", 5], "scores": ["x"]}'
    try {
      parseRetrieverTrace(text)
      expect.unreachable()
    } catch (error) {
      const issues = expectIssues(error)
      expect(issues.map((issue) => issue.fieldPath)).toEqual(['retrievedIds[1]', 'scores[0]'])
    }
  })

  it('reports score length mismatches', () => {
    const text = '{"queryId": "q1", "retrievedIds": ["d1", "d2"], "scores": [0.9]}'
    try {
      parseRetrieverTrace(text)
      expect.unreachable()
    } catch (error) {
      const issues = expectIssues(error)
      expect(issues[0]?.code).toBe('LENGTH_MISMATCH')
      expect(issues[0]?.message).toContain('1 elements')
      expect(issues[0]?.message).toContain('2')
    }
  })

  it('rejects duplicate documents inside one ranking', () => {
    const text = '{"queryId": "q1", "retrievedIds": ["d1", "d2", "d1"]}'
    try {
      parseRetrieverTrace(text)
      expect.unreachable()
    } catch (error) {
      const issues = expectIssues(error)
      expect(issues[0]?.code).toBe('DUPLICATE')
      expect(issues[0]?.fieldPath).toBe('retrievedIds[2]')
      expect(issues[0]?.message).toContain('ranking cannot contain the same document twice')
    }
  })

  it('rejects duplicate query IDs across records (one execution per query)', () => {
    const text = [
      '{"queryId": "q1", "retrievedIds": ["d1"]}',
      '{"queryId": "q2", "retrievedIds": ["d2"]}',
      '{"queryId": "q1", "retrievedIds": ["d3"]}',
    ].join('\n')
    try {
      parseRetrieverTrace(text)
      expect.unreachable()
    } catch (error) {
      const issues = expectIssues(error)
      expect(issues[0]?.code).toBe('DUPLICATE')
      expect(issues[0]?.line).toBe(3)
      expect(issues[0]?.message).toContain('first traced at line 1')
      expect(issues[0]?.message).toContain('one execution per query')
    }
  })

  it('rejects missing required fields and non-object metadata blocks', () => {
    const text = [
      '{"retrievedIds": ["d1"]}',
      '{"queryId": "q2"}',
      '{"queryId": "q3", "retrievedIds": ["d3"], "retriever": "bm25"}',
    ].join('\n')
    try {
      parseRetrieverTrace(text)
      expect.unreachable()
    } catch (error) {
      const issues = expectIssues(error)
      expect(issues.map((issue) => issue.code)).toEqual([
        'MISSING_FIELD',
        'MISSING_FIELD',
        'TYPE',
      ])
      expect(issues.map((issue) => issue.line)).toEqual([1, 2, 3])
    }
  })
})

describe('loadRetrieverTrace: file identity', () => {
  it('computes sha256 and records the path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'retrieval-eval-'))
    try {
      const path = join(dir, 'trace.jsonl')
      await writeFile(path, VALID, 'utf-8')
      const trace = await loadRetrieverTrace(path, { name: 'run-42' })
      expect(trace.name).toBe('run-42')
      expect(trace.source?.path).toBe(path)
      expect(trace.source?.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(trace.source?.lineCount).toBe(2)
      expect(trace.source?.byteSize).toBe(Buffer.byteLength(VALID, 'utf-8'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('propagates file-system errors untouched', async () => {
    await expect(loadRetrieverTrace('/nonexistent/trace.jsonl')).rejects.toThrow()
  })
})

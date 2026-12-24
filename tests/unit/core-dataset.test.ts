import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ValidationError } from '../../src/core/errors.js'
import { loadGoldenDataset, parseGoldenDataset } from '../../src/core/dataset.js'

const VALID = [
  JSON.stringify({
    queryId: 'q1',
    query: 'what is vector search?',
    relevantIds: ['d1', 'd2'],
    grades: { d1: 3, d2: 1 },
    metadata: { notes: 'hand-verified' },
  }),
  JSON.stringify({ queryId: 'q2', query: 'hybrid ranking', relevantIds: ['d3'] }),
  JSON.stringify({ queryId: 'q3', query: 'bm25 scoring', relevantIds: ['d4', 'd5'] }),
].join('\n')

describe('parseGoldenDataset', () => {
  it('parses valid records with optional grades and metadata', () => {
    const dataset = parseGoldenDataset(VALID)
    expect(dataset.records.map((record) => record.queryId)).toEqual(['q1', 'q2', 'q3'])
    expect(dataset.records[0]?.grades).toEqual({ d1: 3, d2: 1 })
    expect(dataset.records[0]?.metadata).toEqual({ notes: 'hand-verified' })
    expect(dataset.records[1]?.grades).toBeUndefined()
    expect(dataset.records[1]?.metadata).toBeUndefined()
    expect(dataset.records[2]?.relevantIds).toEqual(['d4', 'd5'])
    expect(dataset.name).toBeNull()
  })

  it('propagates the dataset name option', () => {
    expect(parseGoldenDataset(VALID, 'dataset', { name: 'qa-v2' }).name).toBe('qa-v2')
  })

  it('rejects empty files with EMPTY_FILE', () => {
    for (const text of ['', '\n\n']) {
      try {
        parseGoldenDataset(text)
        expect.unreachable('should have thrown')
      } catch (error) {
        const validation = error as ValidationError
        expect(validation).toBeInstanceOf(ValidationError)
        expect(validation.issues[0]?.code).toBe('EMPTY_FILE')
      }
    }
  })

  it('reports JSON syntax errors with their line and column', () => {
    const broken = `{"queryId": "q1", "query": "x", "relevantIds": ["d1"]}\n{not json}\n`
    try {
      parseGoldenDataset(broken)
      expect.unreachable('should have thrown')
    } catch (error) {
      const validation = error as ValidationError
      expect(validation.issues).toHaveLength(1)
      const issue = validation.issues[0]
      expect(issue?.code).toBe('SYNTAX')
      expect(issue?.line).toBe(2)
      expect(issue?.column).toBeGreaterThan(1)
    }
  })

  it('collects unknown, missing, and mistyped fields with field paths', () => {
    const broken = [
      '{"queryId": "q1", "query": "x", "relevantIds": ["d1"], "bogus": 1}',
      '{"query": "missing id", "relevantIds": []}',
      '{"queryId": "q3", "relevantIds": ["d1"]}',
      '{"queryId": "q4", "query": 7, "relevantIds": ["d1"]}',
    ].join('\n')
    try {
      parseGoldenDataset(broken)
      expect.unreachable('should have thrown')
    } catch (error) {
      const validation = error as ValidationError
      const codes = validation.issues.map((issue) => issue.code)
      expect(codes).toContain('UNKNOWN_FIELD')
      expect(codes).toContain('MISSING_FIELD')
      expect(codes).toContain('TYPE')
      const unknown = validation.issues.find((issue) => issue.code === 'UNKNOWN_FIELD')
      expect(unknown?.fieldPath).toBe('bogus')
      expect(unknown?.line).toBe(1)
      // every issue carries a location
      for (const issue of validation.issues) {
        expect(issue.line).toBeGreaterThanOrEqual(1)
        expect(issue.column).toBeGreaterThanOrEqual(1)
      }
    }
  })

  it('rejects empty ids, whitespace ids, and duplicates inside relevantIds', () => {
    const broken = [
      '{"queryId": "q1", "query": "x", "relevantIds": ["d1", "d1"]}',
      '{"queryId": "  ", "query": "x", "relevantIds": ["d1"]}',
      '{"queryId": "q3", "query": "x", "relevantIds": ["  "]}',
    ].join('\n')
    expect(() => parseGoldenDataset(broken)).toThrow(ValidationError)
  })

  it('rejects grades outside the relevant set and out-of-range grades', () => {
    const broken = [
      '{"queryId": "q1", "query": "x", "relevantIds": ["d1"], "grades": {"d2": 1}}',
      '{"queryId": "q2", "query": "x", "relevantIds": ["d1"], "grades": {"d1": 0}}',
      '{"queryId": "q3", "query": "x", "relevantIds": ["d1"], "grades": {"d1": 65}}',
    ].join('\n')
    try {
      parseGoldenDataset(broken)
      expect.unreachable('should have thrown')
    } catch (error) {
      const validation = error as ValidationError
      expect(validation.issues.length).toBeGreaterThanOrEqual(3)
      expect(validation.issues.every((issue) => issue.fieldPath.startsWith('grades'))).toBe(true)
    }
  })

  it('rejects duplicate queryIds with a reference to the first definition', () => {
    const broken = [
      '{"queryId": "q1", "query": "first", "relevantIds": ["d1"]}',
      '{"queryId": "q2", "query": "other", "relevantIds": ["d2"]}',
      '{"queryId": "q1", "query": "again", "relevantIds": ["d1"]}',
    ].join('\n')
    try {
      parseGoldenDataset(broken)
      expect.unreachable('should have thrown')
    } catch (error) {
      const validation = error as ValidationError
      const duplicate = validation.issues.find((issue) => issue.code === 'DUPLICATE')
      expect(duplicate?.line).toBe(3)
      expect(duplicate?.message).toContain('first defined at line 1')
    }
  })
})

describe('loadGoldenDataset', () => {
  let dir: string

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'core-dataset-'))
    await writeFile(join(dir, 'golden.jsonl'), VALID, 'utf-8')
    await writeFile(join(dir, 'broken.jsonl'), '{"queryId": "q1"}\n', 'utf-8')
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('loads a file and records its identity (path, sha256, size, lines)', async () => {
    const dataset = await loadGoldenDataset(join(dir, 'golden.jsonl'), { name: 'golden' })
    expect(dataset.name).toBe('golden')
    expect(dataset.source?.path).toBe(join(dir, 'golden.jsonl'))
    expect(dataset.source?.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(dataset.source?.byteSize).toBeGreaterThan(0)
    expect(dataset.source?.lineCount).toBe(3)
  })

  it('rejects malformed files with the file path as the label', async () => {
    await expect(loadGoldenDataset(join(dir, 'broken.jsonl'))).rejects.toThrow(ValidationError)
  })

  it('propagates file-system errors for missing files', async () => {
    await expect(loadGoldenDataset(join(dir, 'nope.jsonl'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })
})

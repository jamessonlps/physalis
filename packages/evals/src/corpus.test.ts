import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EVAL_CATEGORIES } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { corpusIssues, datasetHash, parseCorpus, type Corpus } from './corpus.ts';

const RAW: unknown = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'corpus', 'golden-set.json'), 'utf8'));
const corpus = parseCorpus(RAW);

function reversedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversedKeys);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([key, inner]) => [key, reversedKeys(inner)]));
}

const SMALL: Corpus = {
  version: 1,
  lists: [{ key: 'ops', name: 'Operations' }],
  items: [{ key: 't-a', kind: 'task', list: 'ops', title: 'Task', body: '' }],
  questions: [{ id: 'q1', category: 'single_source', text: 'Question?', query: 'task', expected: ['t-a'] }],
};

describe('[evals:valid-corpus] the versioned corpus', () => {
  it('[evals:valid-corpus] has 30 to 50 questions and at least 30 items (20 tasks and 8 docs) in two lists', () => {
    expect(corpus.questions.length).toBeGreaterThanOrEqual(30);
    expect(corpus.questions.length).toBeLessThanOrEqual(50);
    expect(corpus.items.length).toBeGreaterThanOrEqual(30);
    expect(corpus.items.filter((item) => item.kind === 'task').length).toBeGreaterThanOrEqual(20);
    expect(corpus.items.filter((item) => item.kind === 'doc').length).toBeGreaterThanOrEqual(8);
    expect(corpus.lists).toHaveLength(2);
    expect(corpusIssues(corpus)).toEqual([]);
  });

  it('[evals:valid-corpus] the six categories meet their minimums; multiple sources have 2 or more expected items; a false premise has none; no literal ref', () => {
    for (const category of EVAL_CATEGORIES) {
      const count = corpus.questions.filter((question) => question.category === category).length;
      expect({ category, enough: count >= (category === 'false_premise' ? 6 : 4) }).toEqual({ category, enough: true });
    }
    for (const question of corpus.questions) {
      if (question.category === 'multi_source') expect(question.expected.length).toBeGreaterThanOrEqual(2);
      if (question.category === 'false_premise') expect(question.expected).toEqual([]);
      expect(question.query).not.toMatch(/\b(TASK|DOC)-\d+/i);
    }
  });

  it('[evals:valid-corpus] the datasetHash is stable to key order and changes with the content', () => {
    const hash = datasetHash(corpus);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(datasetHash(parseCorpus(reversedKeys(RAW)))).toBe(hash);
    expect(datasetHash(parseCorpus(JSON.parse(JSON.stringify(RAW, null, 4))))).toBe(hash);
    const [firstQuestion, ...rest] = corpus.questions;
    if (firstQuestion === undefined) throw new Error('empty corpus');
    expect(datasetHash({ ...corpus, questions: [{ ...firstQuestion, query: `${firstQuestion.query} x` }, ...rest] })).not.toBe(hash);
  });

  it('[evals:valid-corpus] a corpus with problems is refused with the list of problems', () => {
    const broken: Corpus = {
      ...SMALL,
      lists: [...SMALL.lists, { key: 'ops', name: 'Once again' }],
      items: [...SMALL.items, { key: 't-a', kind: 'doc', list: 'nothing', title: 'Doc', body: '' }],
      questions: [
        { id: 'q1', category: 'multi_source', text: 'P?', query: 'see TASK-1', expected: ['t-a', 'vanished'], avoid: ['other'], filters: { lists: ['outside'] } },
        { id: 'q1', category: 'false_premise', text: 'P?', query: 'x', expected: ['t-a'] },
        { id: 'q3', category: 'obsolete', text: 'P?', query: 'x', expected: [] },
        { id: 'q4', category: 'filtered', text: 'P?', query: 'x', expected: ['t-a'] },
      ],
    };
    expect(corpusIssues(broken)).toEqual([
      'repeated list: ops',
      'repeated item: t-a',
      'repeated question: q1',
      't-a: list nothing does not exist',
      'q1: item vanished does not exist',
      'q1: item other does not exist',
      'q1: list outside does not exist',
      'q1: the query carries a literal ref',
      'q1: false premise with an expected item',
      'q3: no expected item',
      'q3: obsolete with no item to avoid',
      'q4: filtered with no filter',
    ]);
    expect(corpusIssues({ ...SMALL, questions: [{ id: 'q5', category: 'multi_source', text: 'P?', query: 'x', expected: ['t-a'] }] })).toEqual(['q5: multiple sources with fewer than 2 expected items']);
    expect(() => parseCorpus(broken)).toThrow(/invalid corpus/);
    expect(() => parseCorpus({ ...SMALL, version: 2 })).toThrow();
    expect(parseCorpus(SMALL)).toEqual(SMALL);
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFakeEmbeddingPort, FAKE_CLOUD_SPACE, openTestDb, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { leaks } from '../abstention.ts';
import { datasetHash, parseCorpus, type Corpus } from '../corpus.ts';
import type { CompletedRun, RunOutcome } from '../outcome.ts';
import { formatRunReport } from '../report.ts';
import { runRetrieval } from './runner.ts';

const CORPUS: Corpus = parseCorpus(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'corpus', 'golden-set.json'), 'utf8')));

const SMALL: Corpus = {
  version: 1,
  lists: [{ key: 'ops', name: 'Operations' }],
  items: [
    { key: 't-a', kind: 'task', list: 'ops', title: 'Renew the site certificate', body: 'Due in March.' },
    { key: 'd-b', kind: 'doc', list: 'ops', title: 'Guide for the on-call', body: 'Who answers the alerts.' },
  ],
  questions: [{ id: 'q1', category: 'single_source', text: 'When is the certificate due?', query: 'certificate', expected: ['t-a'] }],
};

let testDb: TestDb;
let first: CompletedRun;

function completed(outcome: RunOutcome): CompletedRun {
  if (outcome.status !== 'completed') throw new Error(`the run failed: ${outcome.errorCode}`);
  return outcome;
}

const port = () => createFakeEmbeddingPort({ local: null });

async function evalRun(id: string) {
  const { rows } = await testDb.pool.query<{ status: string; brain_version: string; dataset_hash: string; latency_p95_ms: number | null; cost_micros: string; questions: number; metrics: unknown; error_code: string | null; embedding_space_id: string | null; workspace_id: string }>(
    'SELECT status, brain_version, dataset_hash, latency_p95_ms, cost_micros, questions, metrics, error_code, embedding_space_id, workspace_id FROM eval_runs WHERE id = $1',
    [id],
  );
  return rows[0];
}

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  first = completed(await runRetrieval({ db: testDb.db, corpus: CORPUS, port: port() }));
});

afterAll(async () => {
  await testDb.dispose();
});

describe('[evals:runner-through-core] the runner writes, indexes, measures and records through the core', () => {
  it('[evals:runner-through-core] the items are created through the core in series, in corpus order, with the counter refs', () => {
    const tasks = CORPUS.items.filter((item) => item.kind === 'task').map((item) => first.refs.get(item.key));
    const docs = CORPUS.items.filter((item) => item.kind === 'doc').map((item) => first.refs.get(item.key));
    expect(tasks).toEqual(tasks.map((_, index) => `TASK-${String(index + 1)}`));
    expect(docs).toEqual(docs.map((_, index) => `DOC-${String(index + 1)}`));
  });

  it('[evals:runner-through-core] indexes until no stale item is left, with chunks and a vector in the fake space, and records the completed run', async () => {
    const row = await evalRun(first.runId);
    expect(row).toMatchObject({
      status: 'completed',
      brain_version: 'preparation=2;embedding=fake/fake-embedding/64/cosine',
      dataset_hash: datasetHash(CORPUS),
      cost_micros: '0',
      questions: CORPUS.questions.length,
      metrics: first.metrics,
      error_code: null,
    });
    expect(row?.latency_p95_ms).toBe(first.latencyP95Ms);
    expect(first.latencyP95Ms).toBeGreaterThanOrEqual(0);
    const workspaceId = row?.workspace_id;
    const { rows: chunks } = await testDb.pool.query<{ items: number; embedded: number; spaces: number }>(
      `SELECT count(DISTINCT c.item_id)::int AS items, count(*) FILTER (WHERE c.embedding IS NOT NULL)::int AS embedded, count(DISTINCT s.id)::int AS spaces
         FROM chunks c LEFT JOIN embedding_spaces s ON s.workspace_id = c.workspace_id AND s.id = c.embedding_space_id
        WHERE c.workspace_id = $1 AND (s.id IS NULL OR (s.provider = $2 AND s.model = $3))`,
      [workspaceId, FAKE_CLOUD_SPACE.provider, FAKE_CLOUD_SPACE.model],
    );
    expect(chunks[0]?.items).toBe(CORPUS.items.length);
    expect(chunks[0]?.embedded).toBeGreaterThanOrEqual(CORPUS.items.length);
    expect(chunks[0]?.spaces).toBe(1);
    expect(row?.embedding_space_id).not.toBeNull();
  });

  it('[evals:runner-through-core] indexing that does not finish becomes a failed run (index_incomplete), with no metrics', async () => {
    const failing = createFakeEmbeddingPort({ local: null, fail: () => new Error('provider down') });
    const outcome = await runRetrieval({ db: testDb.db, corpus: SMALL, port: failing });
    expect(outcome).toMatchObject({ status: 'failed', errorCode: 'index_incomplete', datasetHash: datasetHash(SMALL) });
    expect(await evalRun(outcome.runId)).toMatchObject({ status: 'failed', error_code: 'index_incomplete', metrics: null, latency_p95_ms: null });
  });

  it('[evals:runner-through-core] with no embedding space, the version says embedding=none and the run points to no space', async () => {
    const outcome = completed(await runRetrieval({ db: testDb.db, corpus: SMALL, port: createFakeEmbeddingPort({ cloud: null, local: null }) }));
    expect(outcome.brainVersion).toBe('preparation=2;embedding=none');
    expect(outcome.metrics.overall.hitAt['1']).toBe(1);
    expect(await evalRun(outcome.runId)).toMatchObject({ status: 'completed', embedding_space_id: null, brain_version: 'preparation=2;embedding=none' });
  });
});

describe('[evals:repeatable-metrics] the same run gives the same metrics', () => {
  it('[evals:repeatable-metrics] three executions in three workspaces give byte-identical metrics', async () => {
    const second = completed(await runRetrieval({ db: testDb.db, corpus: CORPUS, port: port() }));
    const third = completed(await runRetrieval({ db: testDb.db, corpus: CORPUS, port: port() }));
    const workspaces = await Promise.all([first.runId, second.runId, third.runId].map(async (id) => (await evalRun(id))?.workspace_id));
    expect(new Set(workspaces).size).toBe(3);
    expect(JSON.stringify(second.metrics)).toBe(JSON.stringify(first.metrics));
    expect(JSON.stringify(third.metrics)).toBe(JSON.stringify(first.metrics));
    expect(second.results).toEqual(first.results);
  });

  it('[evals:repeatable-metrics] changing a corpus query changes the metric and the hash', async () => {
    const changed: Corpus = {
      ...CORPUS,
      questions: CORPUS.questions.map((question) => (question.id === 'q01' ? { ...question, query: 'certificate expired printer' } : question)),
    };
    const outcome = completed(await runRetrieval({ db: testDb.db, corpus: changed, port: port() }));
    expect(outcome.datasetHash).not.toBe(first.datasetHash);
    expect(outcome.metrics.byCategory.single_source).not.toEqual(first.metrics.byCategory.single_source);
    expect(outcome.metrics.overall.mrr).toBeLessThan(first.metrics.overall.mrr);
  });
});

describe('[evals:false-premise-abstains] a false premise comes back empty', () => {
  it('[evals:false-premise-abstains] in the versioned corpus, every false-premise question returns empty items and the rate is 1', () => {
    const falsePremise = first.results.filter((result) => result.category === 'false_premise');
    expect(falsePremise.length).toBeGreaterThanOrEqual(6);
    for (const result of falsePremise) expect({ id: result.id, returned: result.returned }).toEqual({ id: result.id, returned: [] });
    expect(first.metrics.abstention).toEqual({ total: falsePremise.length, correct: falsePremise.length, rate: 1 });
    expect(leaks(first.results)).toEqual([]);
  });

  it('[evals:false-premise-abstains] a trap query with all the terms in one item does not abstain and the report counts it as a leak', async () => {
    const trap: Corpus = {
      ...SMALL,
      questions: [...SMALL.questions, { id: 'trap', category: 'false_premise', text: 'When is the new site certificate due?', query: 'certificate site', expected: [] }],
    };
    const outcome = completed(await runRetrieval({ db: testDb.db, corpus: trap, port: port() }));
    expect(outcome.results.find((result) => result.id === 'trap')?.returned).toEqual([outcome.refs.get('t-a')]);
    expect(outcome.metrics.abstention).toEqual({ total: 1, correct: 0, rate: 0 });
    expect(leaks(outcome.results)).toEqual(['trap']);
    expect(formatRunReport(outcome)).toContain('Leaked an item: trap');
  });
});

import { randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { ListId, type EvalEmbeddingSpace, type ExecutionContextInput, type SearchInput } from '@physalis/contracts';
import { createCore, recordEvalRun, reindexWorkspace, type EmbeddingPort, type JobLog } from '@physalis/core';
import { createUserActor, createWorkspace } from '@physalis/testing/throwaway';
import { z } from 'zod';
import { brainVersionOf, p95 } from '../brain-version.ts';
import { datasetHash, type Corpus, type CorpusQuestion } from '../corpus.ts';
import { computeMetrics, type QuestionResult } from '../metrics.ts';
import type { RunOutcome } from '../outcome.ts';

export type EvalDatabase = Parameters<typeof createCore>[0];

export const MAX_INDEX_ROUNDS = 10;

export const SEARCH_PAGE = 10;

export interface RunRetrievalInput {
  readonly db: EvalDatabase;
  readonly corpus: Corpus;
  readonly port: EmbeddingPort;
}

const ignore = (): undefined => undefined;
const QUIET_LOG: JobLog = { info: ignore, warn: ignore, error: ignore };

const key = () => `golden-${randomUUID()}`;

function spaceOf(port: EmbeddingPort): EvalEmbeddingSpace | null {
  const cloud = port.spaces.cloud;
  return cloud === null ? null : { provider: cloud.provider, model: cloud.model, dimension: cloud.dimension };
}

function searchOf(question: CorpusQuestion, listIds: ReadonlyMap<string, string>): SearchInput {
  const filters = question.filters;
  return {
    q: question.query,
    limit: SEARCH_PAGE,
    ...(filters?.lists === undefined ? {} : { listIds: filters.lists.map((list) => ListId.parse(listIds.get(list))) }),
    ...(filters?.statusGroups === undefined ? {} : { statusGroups: filters.statusGroups }),
    ...(filters?.kinds === undefined ? {} : { kinds: filters.kinds }),
  };
}

export async function runRetrieval(input: RunRetrievalInput): Promise<RunOutcome> {
  const { db, corpus, port } = input;
  const startedAt = new Date();
  const traceId = randomBytes(16).toString('hex');
  const workspace = await createWorkspace(db, { name: 'Golden set' });
  const { actor } = await createUserActor(db, { workspaceId: workspace.id, name: 'Evaluation of the golden set' });
  const ctx: ExecutionContextInput = { workspaceId: workspace.id, actorId: actor.id, traceId };
  const core = createCore(db, { queryEmbedding: () => port });

  const space = await core.createSpace(ctx, { name: 'Golden set' }, key());
  const listIds = new Map<string, string>();
  for (const list of corpus.lists) listIds.set(list.key, (await core.createList(ctx, { spaceId: space.response.id, name: list.name }, key())).response.id);
  const hierarchy = await core.getHierarchy(ctx);
  const closedStatus = new Map(
    hierarchy.spaces
      .flatMap((found) => found.lists)
      .map((list) => [list.id, z.tuple([z.uuid()]).parse(list.statuses.filter((status) => status.group === 'closed').map((status) => status.id))[0]]),
  );

  const refs = new Map<string, string>();
  for (const item of corpus.items) {
    const listId = ListId.parse(listIds.get(item.list));
    if (item.kind === 'task') {
      const statusId = item.status === 'closed' ? z.uuid().parse(closedStatus.get(listId)) : undefined;
      const created = await core.createTask(ctx, { listId, title: item.title, descriptionMd: item.body, ...(statusId === undefined ? {} : { statusId }) }, key());
      refs.set(item.key, created.response.ref);
    } else {
      const created = await core.createDoc(ctx, { title: item.title, location: { kind: 'list', id: listId }, contentMd: item.body }, key());
      refs.set(item.key, created.response.ref);
    }
  }

  const embeddingSpace = spaceOf(port);
  const identity = { datasetHash: datasetHash(corpus), brainVersion: brainVersionOf(embeddingSpace) };
  const base = { kind: 'retrieval', ...identity, embeddingSpace, startedAt: startedAt.toISOString(), questions: corpus.questions.length, costMicros: 0, traceId } as const;

  let stale = Number.POSITIVE_INFINITY;
  for (let round = 0; round < MAX_INDEX_ROUNDS && stale > 0; round += 1) stale = (await reindexWorkspace(db, workspace.id, { embedding: port, log: QUIET_LOG })).stale;
  if (stale > 0) {
    const failed = await recordEvalRun(db, ctx, { ...base, status: 'failed', finishedAt: new Date().toISOString(), metrics: null, latencyP95Ms: null, errorCode: 'index_incomplete' }, key());
    return { status: 'failed', runId: failed.response.id, ...identity, errorCode: 'index_incomplete' };
  }

  const results: QuestionResult[] = [];
  const latencies: number[] = [];
  for (const question of corpus.questions) {
    const before = performance.now();
    const page = await core.search(ctx, searchOf(question, listIds));
    latencies.push(performance.now() - before);
    const refOf = (itemKey: string) => z.string().parse(refs.get(itemKey));
    results.push({
      id: question.id,
      category: question.category,
      expected: question.expected.map(refOf),
      avoid: (question.avoid ?? []).map(refOf),
      returned: page.items.map((hit) => hit.ref),
    });
  }
  const metrics = computeMetrics(results);
  const latencyP95Ms = p95(latencies);
  const recorded = await recordEvalRun(db, ctx, { ...base, status: 'completed', finishedAt: new Date().toISOString(), metrics, latencyP95Ms, errorCode: null }, key());
  return { status: 'completed', runId: recorded.response.id, ...identity, metrics, results, latencyP95Ms, refs };
}

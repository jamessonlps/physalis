import type { SearchKind } from '@physalis/contracts';
import { chunks, docs, embeddingSpaces, items, statuses, tasks } from '@physalis/db';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { SearchScope } from '../domain/results.ts';
import { SEARCH_CANDIDATES_PER_LIST, SEMANTIC_MAX_DISTANCE, type ExactHit, type NormalizedHybridSearch, type SearchCandidate } from '../domain/search-fusion.ts';
import { EMBEDDING_METRIC, PREPARATION_VERSION } from '../domain/chunking.ts';
import type { EmbeddingSpaceConfig } from './embedding-port.ts';
import type { Executor } from './embedding-spaces.ts';
import { docInScope, taskInScope } from '../../../shared/persistence/index.ts';

function visibleItem(workspaceId: string): SQL | undefined {
  return and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), isNull(items.archivedAt));
}

function periodConditions(search: NormalizedHybridSearch): (SQL | undefined)[] {
  return [
    search.updatedFrom === null ? undefined : gte(items.updatedAt, new Date(search.updatedFrom)),
    search.updatedBefore === null ? undefined : lt(items.updatedAt, new Date(search.updatedBefore)),
  ];
}

function taskConditions(workspaceId: string, search: NormalizedHybridSearch, scope: SearchScope | null): SQL | undefined {
  return and(
    eq(items.type, 'task'),
    search.listIds === null ? undefined : inArray(tasks.listId, [...search.listIds]),
    search.statusGroups === null ? undefined : inArray(statuses.group, [...search.statusGroups]),
    ...periodConditions(search),
    taskInScope(workspaceId, scope),
  );
}

function docConditions(workspaceId: string, search: NormalizedHybridSearch, scope: SearchScope | null): SQL | undefined {
  return and(
    eq(items.type, 'doc'),
    search.listIds === null ? undefined : inArray(docs.listId, [...search.listIds]),
    ...periodConditions(search),
    docInScope(workspaceId, scope),
  );
}

export function wantsDocs(search: NormalizedHybridSearch): boolean {
  return search.kinds.includes('doc') && search.statusGroups === null;
}

function itemConditions(workspaceId: string, search: NormalizedHybridSearch, scope: SearchScope | null): SQL | undefined {
  const parts = [
    search.kinds.includes('task') ? taskConditions(workspaceId, search, scope) : undefined,
    wantsDocs(search) ? docConditions(workspaceId, search, scope) : undefined,
  ].filter((part): part is SQL => part !== undefined);
  return parts.length === 0 ? sql`false` : or(...parts);
}

const CandidateRow = z.object({ itemId: z.uuid(), chunkId: z.uuid().nullable() });
const KindRow = z.object({ itemId: z.uuid(), chunkId: z.uuid().nullable(), type: z.enum(['task', 'doc']) });

export async function lexicalTaskCandidates(executor: Executor, workspaceId: string, search: NormalizedHybridSearch, scope: SearchScope | null, query: SQL): Promise<SearchCandidate[]> {
  const score = sql<number>`ts_rank(${tasks.tsv}, ${query})`;
  const rows = await executor
    .select({ itemId: items.id, chunkId: sql<null>`null::uuid` })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
    .where(and(visibleItem(workspaceId), sql`${tasks.tsv} @@ ${query}`, taskConditions(workspaceId, search, scope)))
    .orderBy(desc(score), asc(items.id))
    .limit(SEARCH_CANDIDATES_PER_LIST);
  return rows.map((row) => CandidateRow.parse(row)).map((row) => ({ kind: 'task', id: row.itemId, chunkId: null }));
}

export async function lexicalDocCandidates(executor: Executor, workspaceId: string, search: NormalizedHybridSearch, scope: SearchScope | null, query: SQL): Promise<SearchCandidate[]> {
  const rank = sql<number>`ts_rank(${chunks.tsv}, ${query})`;
  const best = executor
    .selectDistinctOn([chunks.itemId], { itemId: chunks.itemId, chunkId: sql<string>`${chunks.id}`.as('best_chunk_id'), rank: rank.as('best_rank') })
    .from(chunks)
    .innerJoin(items, and(eq(items.workspaceId, chunks.workspaceId), eq(items.id, chunks.itemId)))
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(eq(chunks.workspaceId, workspaceId), visibleItem(workspaceId), sql`${chunks.tsv} @@ ${query}`, docConditions(workspaceId, search, scope)))
    .orderBy(chunks.itemId, desc(rank), asc(chunks.id))
    .as('best');
  const rows = await executor
    .select({ itemId: best.itemId, chunkId: best.chunkId })
    .from(best)
    .orderBy(desc(best.rank), asc(best.itemId))
    .limit(SEARCH_CANDIDATES_PER_LIST);
  return rows.map((row) => CandidateRow.parse(row)).map((row) => ({ kind: 'doc', id: row.itemId, chunkId: row.chunkId }));
}

export async function semanticCandidates(
  executor: Executor,
  workspaceId: string,
  spaceId: string,
  vector: readonly number[],
  search: NormalizedHybridSearch,
  scope: SearchScope | null,
): Promise<SearchCandidate[]> {
  const distance = sql<number>`(${chunks.embedding} <=> ${`[${vector.join(',')}]`}::vector)`;
  const best = executor
    .selectDistinctOn([chunks.itemId], {
      itemId: chunks.itemId,
      chunkId: sql<string>`${chunks.id}`.as('near_chunk_id'),
      type: sql<string>`${items.type}`.as('near_type'),
      distance: distance.as('near_distance'),
    })
    .from(chunks)
    .innerJoin(items, and(eq(items.workspaceId, chunks.workspaceId), eq(items.id, chunks.itemId)))
    .leftJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .leftJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
    .leftJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(
      and(
        eq(chunks.workspaceId, workspaceId),
        eq(chunks.embeddingSpaceId, spaceId),
        eq(chunks.embeddingDimension, vector.length),
        isNotNull(chunks.embedding),
        visibleItem(workspaceId),
        sql`${distance} <= ${SEMANTIC_MAX_DISTANCE}::float8`,
        itemConditions(workspaceId, search, scope),
      ),
    )
    .orderBy(chunks.itemId, asc(distance), asc(chunks.id))
    .as('near');
  const rows = await executor
    .select({ itemId: best.itemId, chunkId: best.chunkId, type: best.type })
    .from(best)
    .orderBy(asc(best.distance), asc(best.itemId))
    .limit(SEARCH_CANDIDATES_PER_LIST);
  return rows.map((row) => KindRow.parse(row)).map((row) => ({ kind: row.type, id: row.itemId, chunkId: row.chunkId }));
}

export async function exactRefHit(executor: Executor, workspaceId: string, search: NormalizedHybridSearch, scope: SearchScope | null): Promise<ExactHit | null> {
  if (search.exactRef === null) return null;
  const [row] = await executor
    .select({ id: items.id, type: items.type })
    .from(items)
    .leftJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .leftJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
    .leftJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(visibleItem(workspaceId), eq(items.ref, search.exactRef), itemConditions(workspaceId, search, scope)));
  if (row === undefined) return null;
  return { kind: z.enum(['task', 'doc']).parse(row.type) satisfies SearchKind, id: row.id };
}

export interface ConsultableSpace {
  readonly id: string;
  readonly config: EmbeddingSpaceConfig;
}

export async function consultableSpace(executor: Executor, workspaceId: string, config: EmbeddingSpaceConfig): Promise<ConsultableSpace | null> {
  const [row] = await executor
    .select({ id: embeddingSpaces.id })
    .from(embeddingSpaces)
    .where(
      and(
        eq(embeddingSpaces.workspaceId, workspaceId),
        eq(embeddingSpaces.provider, config.provider),
        eq(embeddingSpaces.model, config.model),
        eq(embeddingSpaces.dimension, config.dimension),
        eq(embeddingSpaces.preparationVersion, PREPARATION_VERSION),
        eq(embeddingSpaces.metric, EMBEDDING_METRIC),
        isNull(embeddingSpaces.retiredAt),
        sql`exists (select 1 from ${chunks} where ${chunks.workspaceId} = ${workspaceId}::uuid and ${chunks.embeddingSpaceId} = ${embeddingSpaces.id} and ${chunks.embedding} is not null)`,
      ),
    );
  return row === undefined ? null : { id: row.id, config };
}

export async function chunkTexts(executor: Executor, workspaceId: string, chunkIds: readonly string[]): Promise<{ readonly id: string; readonly itemId: string; readonly text: string }[]> {
  if (chunkIds.length === 0) return [];
  return executor
    .select({ id: chunks.id, itemId: chunks.itemId, text: chunks.text })
    .from(chunks)
    .where(and(eq(chunks.workspaceId, workspaceId), inArray(chunks.id, [...chunkIds])));
}

import { randomBytes } from 'node:crypto';
import { AiPolicy } from '@physalis/contracts';
import { actors, chunks, comments, docs, folders, items, lists, projectionState, spaces, statuses, tasks, workspaceMembers, type Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  chunkItem,
  inputsHash,
  pickEmbeddingSpace,
  type ChunkSource,
  type PreparedChunk,
} from '../domain/chunking.ts';
import { resolveTraceId } from '../../../shared/domain/index.ts';
import type { EmbeddingPort, EmbeddingSpaceConfig } from './embedding-port.ts';
import { ensureEmbeddingSpace, findEmbeddingSpace, type Executor } from './embedding-spaces.ts';
import { FEATURES, folderPathNames, textVector } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

export const PROJECTION = 'chunks';

export type IndexOutcome = 'published' | 'unchanged' | 'discarded' | 'deferred';

const ItemRow = z.object({ type: z.string(), ref: z.string(), title: z.string(), revision: z.int(), updatedAt: z.date() });
const TaskRow = z.object({
  descriptionMd: z.string(),
  listId: z.uuid(),
  priority: z.string().nullable(),
  dueDate: z.string().nullable(),
  dueAt: z.date().nullable(),
  assigneeActorId: z.uuid().nullable(),
  status: z.string(),
  statusGroup: z.string(),
  listName: z.string(),
  spaceId: z.uuid(),
  folderNames: z.array(z.string()),
  spaceName: z.string(),
  aiPolicy: AiPolicy,
});
const DocRow = z.object({
  projectionMd: z.string(),
  projectionRevision: z.int(),
  serializerVersion: z.int(),
  spaceId: z.uuid().nullable(),
  aiPolicy: AiPolicy,
});

interface ItemSource {
  readonly source: ChunkSource;
  readonly sourceRevision: number;
  readonly itemSpaceId: string | null;
  readonly policy: AiPolicy;
  readonly latestTouch: Date | null;
}

async function readItemSource(executor: Executor, workspaceId: string, itemId: string): Promise<ItemSource | null> {
  const [found] = await executor
    .select({ type: items.type, ref: items.ref, title: items.title, revision: items.revision, updatedAt: items.updatedAt })
    .from(items)
    .where(
      and(eq(items.workspaceId, workspaceId), eq(items.id, itemId), inArray(items.type, ['task', 'doc']), isNull(items.deletedAt), isNull(items.archivedAt)),
    );
  if (found === undefined) return null;
  const item = ItemRow.parse(found);
  const commentRows = await executor
    .select({
      id: comments.id,
      bodyMd: comments.bodyMd,
      deleted: sql<boolean>`${comments.deletedAt} is not null`,
      touched: sql`greatest(${comments.createdAt}, ${comments.editedAt}, ${comments.deletedAt})`.mapWith(comments.createdAt),
    })
    .from(comments)
    .where(and(eq(comments.workspaceId, workspaceId), eq(comments.itemId, itemId)))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  const touches = commentRows.map((row) => row.touched.getTime());

  if (item.type === 'task') {
    const [row] = await executor
      .select({
        descriptionMd: tasks.descriptionMd,
        listId: tasks.listId,
        priority: tasks.priority,
        dueDate: tasks.dueDate,
        dueAt: tasks.dueAt,
        assigneeActorId: tasks.assigneeActorId,
        status: statuses.name,
        statusGroup: statuses.group,
        listName: lists.name,
        spaceId: lists.spaceId,
        folderNames: folderPathNames(folders.pathIds),
        spaceName: spaces.name,
        aiPolicy: spaces.aiPolicy,
      })
      .from(tasks)
      .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
      .innerJoin(lists, and(eq(lists.workspaceId, tasks.workspaceId), eq(lists.id, tasks.listId)))
      .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
      .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.itemId, itemId)));
    const task = TaskRow.parse(row);
    return {
      source: {
        kind: 'task',
        ref: item.ref,
        title: item.title,
        path: [task.spaceName, ...task.folderNames, task.listName],
        descriptionMd: task.descriptionMd,
        comments: commentRows.map((comment) => ({ id: comment.id, bodyMd: comment.bodyMd, deleted: comment.deleted })),
        metadata: {
          status: task.status,
          statusGroup: task.statusGroup,
          priority: task.priority,
          listId: task.listId,
          spaceId: task.spaceId,
          dueDate: task.dueDate,
          dueAt: task.dueAt === null ? null : task.dueAt.toISOString(),
          assigneeActorId: task.assigneeActorId,
        },
      },
      sourceRevision: item.revision,
      itemSpaceId: task.spaceId,
      policy: task.aiPolicy,
      latestTouch: touches.length === 0 ? null : new Date(Math.max(...touches)),
    };
  }

  const docSpace = sql`coalesce(${docs.spaceId}, ${folders.spaceId}, ${lists.spaceId})`;
  const [row] = await executor
    .select({
      projectionMd: docs.projectionMd,
      projectionRevision: docs.projectionRevision,
      serializerVersion: docs.serializerVersion,
      spaceId: sql<string | null>`${docSpace}`,
      aiPolicy: sql<string>`coalesce(${spaces.aiPolicy}, 'allowed')`,
    })
    .from(docs)
    .leftJoin(folders, and(eq(folders.workspaceId, docs.workspaceId), eq(folders.id, docs.folderId)))
    .leftJoin(lists, and(eq(lists.workspaceId, docs.workspaceId), eq(lists.id, docs.listId)))
    .leftJoin(spaces, and(eq(spaces.workspaceId, docs.workspaceId), sql`${spaces.id} = ${docSpace}`))
    .where(and(eq(docs.workspaceId, workspaceId), eq(docs.itemId, itemId)));
  const doc = DocRow.parse(row);
  return {
    source: { kind: 'doc', ref: item.ref, title: item.title, projectionMd: doc.projectionMd, serializerVersion: doc.serializerVersion, spaceId: doc.spaceId },
    sourceRevision: doc.projectionRevision,
    itemSpaceId: doc.spaceId,
    policy: doc.aiPolicy,
    latestTouch: new Date(Math.max(item.updatedAt.getTime(), ...touches)),
  };
}

export interface Published {
  readonly revision: number;
  readonly generation: number;
  readonly inputsHash: string;
  readonly at: Date;
}

export interface PublicationState {
  readonly desiredGeneration: number;
  readonly published: Published | null;
  readonly chunkSpaceId: string | null;
  readonly hasChunks: boolean;
}

interface Capture extends ItemSource, PublicationState {
  readonly chunks: readonly PreparedChunk[];
  readonly hash: string;
  readonly target: EmbeddingSpaceConfig | null;
}

const PublishedRow = z.object({ publishedRevision: z.int(), publishedGeneration: z.int(), inputsHash: z.string(), publishedAt: z.date() });

export async function readPublicationState(executor: Executor, workspaceId: string, itemId: string): Promise<PublicationState> {
  const [state] = await executor
    .select({
      publishedRevision: projectionState.publishedRevision,
      publishedGeneration: projectionState.publishedGeneration,
      inputsHash: projectionState.inputsHash,
      publishedAt: projectionState.publishedAt,
      desiredGeneration: projectionState.desiredGeneration,
    })
    .from(projectionState)
    .where(and(eq(projectionState.workspaceId, workspaceId), eq(projectionState.itemId, itemId), eq(projectionState.projection, PROJECTION)));
  const [chunk] = await executor
    .select({ spaceId: chunks.embeddingSpaceId })
    .from(chunks)
    .where(and(eq(chunks.workspaceId, workspaceId), eq(chunks.itemId, itemId)))
    .limit(1);
  const parsed = PublishedRow.safeParse(state);
  const published = parsed.success
    ? { revision: parsed.data.publishedRevision, generation: parsed.data.publishedGeneration, inputsHash: parsed.data.inputsHash, at: parsed.data.publishedAt }
    : null;
  return { desiredGeneration: state?.desiredGeneration ?? 1, published, chunkSpaceId: chunk?.spaceId ?? null, hasChunks: chunk !== undefined };
}

async function capture(executor: Executor, workspaceId: string, itemId: string, port: EmbeddingPort | undefined): Promise<Capture | null> {
  const item = await readItemSource(executor, workspaceId, itemId);
  if (item === null) return null;
  return {
    ...item,
    ...(await readPublicationState(executor, workspaceId, itemId)),
    chunks: chunkItem(item.source),
    hash: inputsHash(item.source),
    target: port === undefined ? null : pickEmbeddingSpace(item.policy, port.spaces),
  };
}

export function currentPublication(captured: PublicationState & { readonly hash: string }, targetSpaceId: string | null): Published | null {
  const { published } = captured;
  const current =
    published !== null &&
    published.inputsHash === captured.hash &&
    published.generation === captured.desiredGeneration &&
    captured.hasChunks &&
    captured.chunkSpaceId === targetSpaceId;
  return current ? published : null;
}

function isBehind(captured: Capture, published: Published): boolean {
  return published.revision < captured.sourceRevision || (captured.latestTouch !== null && captured.latestTouch > published.at);
}

export function sameTarget(a: EmbeddingSpaceConfig | null, b: EmbeddingSpaceConfig | null): boolean {
  return a?.provider === b?.provider && a?.model === b?.model && a?.dimension === b?.dimension;
}

export async function budgetActorId(executor: Executor, workspaceId: string): Promise<string> {
  const [row] = await executor
    .select({ id: actors.id })
    .from(workspaceMembers)
    .innerJoin(actors, and(eq(actors.workspaceId, workspaceMembers.workspaceId), eq(actors.userId, workspaceMembers.userId), eq(actors.kind, 'user')))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, 'owner')))
    .orderBy(asc(workspaceMembers.createdAt), asc(workspaceMembers.userId))
    .limit(1);
  return z.object({ id: z.uuid() }).parse(row).id;
}

export interface Vectors {
  readonly byHash: ReadonlyMap<string, readonly number[]>;
  readonly reused: number;
  readonly embedded: number;
}

export async function vectorsFor(
  db: Database,
  source: { readonly chunks: readonly PreparedChunk[]; readonly spaceIds: readonly string[] },
  workspaceId: string,
  spaceId: string,
  port: EmbeddingPort,
  target: EmbeddingSpaceConfig,
): Promise<Vectors> {
  const hashes = [...new Set(source.chunks.map((chunk) => chunk.embeddedTextHash))];
  const reusedRows = await db
    .selectDistinctOn([chunks.embeddedTextHash], { hash: chunks.embeddedTextHash, embedding: chunks.embedding })
    .from(chunks)
    .where(and(eq(chunks.workspaceId, workspaceId), eq(chunks.embeddingSpaceId, spaceId), inArray(chunks.embeddedTextHash, hashes), isNotNull(chunks.embedding)))
    .orderBy(chunks.embeddedTextHash);
  const byHash = new Map<string, readonly number[]>();
  for (const row of reusedRows) byHash.set(row.hash, z.array(z.number()).parse(row.embedding));
  const missing = hashes.filter((hash) => !byHash.has(hash));
  if (missing.length > 0) {
    const texts = missing.map((hash) => z.string().parse(source.chunks.find((chunk) => chunk.embeddedTextHash === hash)?.text));
    const context = { workspaceId, actorId: await budgetActorId(db, workspaceId) };
    const scope = { context, spaceIds: source.spaceIds };
    const vectors = z.array(z.array(z.number())).length(texts.length).parse(await port.embed(texts, target, scope));
    missing.forEach((hash, index) => byHash.set(hash, z.array(z.number()).parse(vectors[index])));
  }
  return { byHash, reused: reusedRows.length, embedded: missing.length };
}

export function chunkTraceId(spanTraceId: string): string {
  return resolveTraceId(undefined, spanTraceId) ?? randomBytes(16).toString('hex');
}

export async function lockProjection(tx: Transaction, workspaceId: string, itemId: string): Promise<SQL | undefined> {
  await tx
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.workspaceId, workspaceId), eq(items.id, itemId)))
    .for('no key update');
  await tx.insert(projectionState).values({ workspaceId, itemId, projection: PROJECTION }).onConflictDoNothing();
  const stateKey = and(eq(projectionState.workspaceId, workspaceId), eq(projectionState.itemId, itemId), eq(projectionState.projection, PROJECTION));
  await tx.select({ itemId: projectionState.itemId }).from(projectionState).where(stateKey).for('update');
  return stateKey;
}

export interface ChunkWrite {
  readonly workspaceId: string;
  readonly itemId: string;
  readonly chunks: readonly PreparedChunk[];
  readonly vectors: Vectors;
  readonly spaceId: string | null;
  readonly sourceRevision: number;
  readonly generation: number;
  readonly traceId: string;
}

export async function replaceChunks(tx: Transaction, write: ChunkWrite): Promise<void> {
  const { workspaceId, itemId } = write;
  await tx.delete(chunks).where(and(eq(chunks.workspaceId, workspaceId), eq(chunks.itemId, itemId)));
  await tx.insert(chunks).values(
    write.chunks.map((chunk) => {
      const embedding = write.vectors.byHash.get(chunk.embeddedTextHash) ?? null;
      return {
        workspaceId,
        itemId,
        embeddingSpaceId: embedding === null ? null : write.spaceId,
        embeddingDimension: embedding === null ? null : embedding.length,
        embedding: embedding === null ? null : [...embedding],
        sourceRevision: write.sourceRevision,
        generation: write.generation,
        ordinal: chunk.ordinal,
        text: chunk.text,
        embeddedTextHash: chunk.embeddedTextHash,
        tokenCount: chunk.tokenCount,
        metadata: chunk.metadata,
        tsv: textVector(sql`${chunk.text}::text`),
        traceId: embedding === null ? null : write.traceId,
      };
    }),
  );
}

interface PublishInput {
  readonly db: Database;
  readonly workspaceId: string;
  readonly itemId: string;
  readonly port: EmbeddingPort | undefined;
  readonly captured: Capture;
  readonly spaceId: string | null;
  readonly vectors: Vectors;
  readonly traceId: string;
}

function publish(input: PublishInput): Promise<IndexOutcome> {
  const { db, workspaceId, itemId, captured } = input;
  return inTransaction(db, async (tx) => {
    const stateKey = await lockProjection(tx, workspaceId, itemId);

    const again = await capture(tx, workspaceId, itemId, input.port);
    const space = captured.target === null ? null : await findEmbeddingSpace(tx, workspaceId, captured.target);
    const same =
      again !== null &&
      again.sourceRevision === captured.sourceRevision &&
      again.hash === captured.hash &&
      again.desiredGeneration === captured.desiredGeneration &&
      sameTarget(again.target, captured.target) &&
      (space === null || (!space.retired && space.id === input.spaceId));
    if (!same) return 'discarded';

    const publishedAt = sql`greatest(now(), ${again.latestTouch}::timestamptz)`;
    if (currentPublication(again, input.spaceId) !== null) {
      await tx
        .update(projectionState)
        .set({ publishedRevision: again.sourceRevision, publishedAt, updatedAt: sql`now()` })
        .where(stateKey);
      return 'unchanged';
    }
    await replaceChunks(tx, {
      workspaceId,
      itemId,
      chunks: again.chunks,
      vectors: input.vectors,
      spaceId: input.spaceId,
      sourceRevision: again.sourceRevision,
      generation: again.desiredGeneration,
      traceId: input.traceId,
    });
    await tx
      .update(projectionState)
      .set({
        publishedRevision: again.sourceRevision,
        publishedGeneration: again.desiredGeneration,
        inputsHash: again.hash,
        publishedAt,
        updatedAt: sql`now()`,
      })
      .where(stateKey);
    return 'published';
  });
}

export const BudgetRefusal = z.object({
  error: z.object({ kind: z.literal('conflict'), reason: z.enum(['ai_daily_limit', 'ai_too_many_calls', 'ai_policy_local_only']) }),
});

export interface IndexItemOptions {
  readonly embedding?: EmbeddingPort | undefined;
}

export function indexItem(db: Database, workspaceId: string, itemId: string, options: IndexItemOptions = {}): Promise<IndexOutcome> {
  const port = options.embedding;
  return withSpan(SPAN_NAMES.indexPublish, { workspace_id: workspaceId, session_id: NO_SESSION, feature: FEATURES.brain }, async (span) => {
    const attempt = async (retried: boolean): Promise<IndexOutcome> => {
      const captured = await capture(db, workspaceId, itemId, port);
      if (captured === null) return 'discarded';
      span.setAttribute(ATTRIBUTES.indexChunkCount, captured.chunks.length);
      const space = captured.target === null ? null : await ensureEmbeddingSpace(db, workspaceId, captured.target);
      const spaceId = space === null ? null : space.id;
      const base = { db, workspaceId, itemId, port, captured, spaceId, traceId: chunkTraceId(span.spanContext().traceId) };
      const current = currentPublication(captured, spaceId);
      if (current !== null) {
        if (!isBehind(captured, current)) return 'unchanged';
        return publish({ ...base, vectors: { byHash: new Map(), reused: 0, embedded: 0 } });
      }
      let vectors: Vectors = { byHash: new Map(), reused: 0, embedded: 0 };
      if (port !== undefined && captured.target !== null && space !== null) {
        try {
          vectors = await vectorsFor(db, { chunks: captured.chunks, spaceIds: [captured.itemSpaceId].filter((id): id is string => id !== null) }, workspaceId, space.id, port, captured.target);
        } catch (error) {
          const refusal = BudgetRefusal.safeParse(error);
          if (!refusal.success) throw error;
          if (refusal.data.error.reason !== 'ai_policy_local_only') return 'deferred';
          if (retried) throw error;
          return attempt(true);
        }
      }
      span.setAttribute(ATTRIBUTES.indexReusedCount, vectors.reused);
      span.setAttribute(ATTRIBUTES.indexEmbeddedCount, vectors.embedded);
      return publish({ ...base, vectors });
    };
    const outcome = await attempt(false);
    span.setAttribute(ATTRIBUTES.indexOutcome, outcome);
    return outcome;
  });
}

export async function isIndexingStale(db: Database, workspaceId: string, itemId: string): Promise<boolean> {
  return (await readItemSource(db, workspaceId, itemId)) === null;
}

import {
  ArchiveDocResponse,
  DeleteDocResponse,
  DocId,
  DocRef,
  JOB_PAYLOAD_VERSION,
  PurgeTrashedDocResponse,
  RestoreDocFromTrashResponse,
  TRASH_RETENTION_DAYS,
  WorkspaceId,
  type ExecutionContextInput,
} from '@physalis/contracts';
import {
  activity,
  attachments,
  chatDocEdits,
  chunks,
  comments,
  docOperations,
  docs,
  docVersionAuthors,
  docVersions,
  favorites,
  importNotes,
  importUnresolvedLinks,
  items,
  itemTags,
  links,
  notifications,
  projectionState,
  type Database,
} from '@physalis/db';
import { createLogger, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import {
  ARCHIVE_DOC_OPERATION,
  DELETE_DOC_OPERATION,
  docTrashPurgeCutoff,
  planArchiveDoc,
  planDeleteDoc,
  planPurgeTrashedDoc,
  planRestoreDocFromTrash,
  PURGE_DOC_OPERATION,
  PURGE_TRASHED_DOC_OPERATION,
  RESTORE_DOC_FROM_TRASH_OPERATION,
} from '../domain/doc-trash.ts';
import { normalizeRestoreDocInput, restoreDocLocator, type NormalizedRestoreDoc } from '../domain/archived-docs.ts';
import type { ArchiveDocResult, DeleteDocResult, PurgeTrashedDocResult, RestoreDocFromTrashResult } from '../domain/results.ts';
import { docLocationOf } from './doc-location-columns.ts';
import { chargeDocLifecycle, type DocLifecycleDone, type DocLifecycleWriter } from './doc-lifecycle-writer.ts';
import { locationIsActive } from './restore-doc.ts';
import { DOC_OPS, type JobQueue, type JobQueueSource } from '../../../queue/index.ts';
import {
  enqueueIndexing,
  FEATURES,
  inTransaction,
  lockWorkspaceStructure,
  personWrite,
  resolveIndexingQueue,
  scrubPurgedActivity,
  scrubStructuredText,
  type IndexingQueue,
  type IndexingSource,
  type Transaction,
} from '../../../shared/persistence/index.ts';

const LockedDoc = z.object({
  id: DocId,
  ref: DocRef,
  revision: z.int().min(1),
  archivedAt: z.date().nullable(),
  deletedAt: z.date().nullable(),
  expired: z.boolean(),
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
});
type LockedDoc = z.infer<typeof LockedDoc>;

const EXPIRED = sql<boolean>`coalesce(${items.deletedAt} <= now() - make_interval(days => ${TRASH_RETENTION_DAYS}), false)`;

async function lockDocForLifecycle(tx: Transaction, workspaceId: WorkspaceId, request: NormalizedRestoreDoc): Promise<LockedDoc | undefined> {
  await lockWorkspaceStructure(tx, workspaceId);
  const locator = restoreDocLocator(request);
  const [row] = await tx
    .select({
      id: items.id,
      ref: items.ref,
      revision: items.revision,
      archivedAt: items.archivedAt,
      deletedAt: items.deletedAt,
      expired: EXPIRED,
      spaceId: docs.spaceId,
      folderId: docs.folderId,
      listId: docs.listId,
    })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), eq(items.type, 'doc'), locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref)))
    .for('no key update', { of: items });
  return row === undefined ? undefined : LockedDoc.parse(row);
}

export async function resolveDocCloseQueue(source: JobQueueSource): Promise<JobQueue | null> {
  try {
    return await source();
  } catch {
    return null;
  }
}

async function enqueueDocClose(tx: Transaction, queue: JobQueue | null, workspaceId: WorkspaceId, docItemId: DocId): Promise<void> {
  if (queue === null) return;
  try {
    await tx.transaction(async (savepoint) => {
      await queue.enqueueInTransaction(savepoint, DOC_OPS, { version: JOB_PAYLOAD_VERSION, workspaceId, docItemId, operationId: null });
    });
  } catch {
    createLogger().warn({ job_queue: DOC_OPS.name }, 'doc close job was not enqueued');
  }
}

const Bumped = z.object({ revision: z.int().min(2), at: z.date() });


export async function archiveDocInTransaction(
  tx: Transaction,
  writer: DocLifecycleWriter,
  request: NormalizedRestoreDoc,
  queue: JobQueue | null,
): Promise<DocLifecycleDone<ArchiveDocResponse>> {
  const { ctx } = writer;
  const found = planArchiveDoc(await lockDocForLifecycle(tx, ctx.workspaceId, request));
  const sessionId = await chargeDocLifecycle(tx, writer, found.id);
  const [row] = await tx
    .update(items)
    .set({ archivedAt: sql`now()`, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, found.id)))
    .returning({ revision: items.revision, at: items.archivedAt });
  const done = Bumped.parse(row);
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: ARCHIVE_DOC_OPERATION,
    itemId: found.id,
    before: { archivedAt: null },
    after: { archivedAt: done.at.toISOString() },
    revision: done.revision,
    traceId: writer.traceId,
    sessionId,
  });
  await enqueueDocClose(tx, queue, ctx.workspaceId, found.id);
  return { response: ArchiveDocResponse.parse({ id: found.id, ref: found.ref, revision: done.revision, archivedAt: done.at.toISOString() }), archived: true };
}

export async function deleteDocInTransaction(
  tx: Transaction,
  writer: DocLifecycleWriter,
  request: NormalizedRestoreDoc,
  queue: JobQueue | null,
): Promise<DocLifecycleDone<DeleteDocResponse>> {
  const { ctx } = writer;
  const found = planDeleteDoc(await lockDocForLifecycle(tx, ctx.workspaceId, request));
  const sessionId = await chargeDocLifecycle(tx, writer, found.id);
  const [row] = await tx
    .update(items)
    .set({ deletedAt: sql`now()`, deletedByActorId: ctx.actorId, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, found.id)))
    .returning({ revision: items.revision, at: items.deletedAt });
  const done = Bumped.parse(row);
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: DELETE_DOC_OPERATION,
    itemId: found.id,
    before: { deletedAt: null },
    after: { deletedAt: done.at.toISOString() },
    revision: done.revision,
    traceId: writer.traceId,
    sessionId,
  });
  await enqueueDocClose(tx, queue, ctx.workspaceId, found.id);
  return {
    response: DeleteDocResponse.parse({ id: found.id, ref: found.ref, revision: done.revision, deletedAt: done.at.toISOString() }),
    archived: found.archivedAt !== null,
  };
}

const Restored = z.object({ revision: z.int().min(2) });

export async function restoreDocFromTrashInTransaction(
  tx: Transaction,
  writer: DocLifecycleWriter,
  request: NormalizedRestoreDoc,
  indexing: IndexingQueue | null,
): Promise<DocLifecycleDone<RestoreDocFromTrashResponse>> {
  const { ctx } = writer;
  const locked = await lockDocForLifecycle(tx, ctx.workspaceId, request);
  const available = locked === undefined ? false : await locationIsActive(tx, ctx.workspaceId, docLocationOf(locked));
  const found = planRestoreDocFromTrash(locked, available);
  const sessionId = await chargeDocLifecycle(tx, writer, found.id);
  const [row] = await tx
    .update(items)
    .set({ deletedAt: null, deletedByActorId: null, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, found.id)))
    .returning({ revision: items.revision });
  const { revision } = Restored.parse(row);
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: RESTORE_DOC_FROM_TRASH_OPERATION,
    itemId: found.id,
    before: { deletedAt: found.deletedAt.toISOString() },
    after: { deletedAt: null },
    revision,
    traceId: writer.traceId,
    sessionId,
  });
  await enqueueIndexing(tx, indexing, ctx.workspaceId, [found.id]);
  return { response: RestoreDocFromTrashResponse.parse({ id: found.id, ref: found.ref, revision }), archived: found.archivedAt !== null };
}

export async function purgeTrashedDocInTransaction(tx: Transaction, writer: DocLifecycleWriter, request: NormalizedRestoreDoc): Promise<PurgeTrashedDocResponse> {
  const { ctx } = writer;
  const found = planPurgeTrashedDoc(await lockDocForLifecycle(tx, ctx.workspaceId, request));
  await purgeDocs(tx, ctx.workspaceId, [found.id], ctx.actorId);
  return PurgeTrashedDocResponse.parse({ id: found.id, ref: found.ref });
}

export async function archiveDocOutcome(db: Database, jobQueue: JobQueueSource, context: ExecutionContextInput, doc: string, idempotencyKey: string): Promise<ArchiveDocResult> {
  const queue = await resolveDocCloseQueue(jobQueue);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.docArchive,
      operation: ARCHIVE_DOC_OPERATION,
      normalize: () => normalizeRestoreDocInput(doc),
      responseSchema: ArchiveDocResponse,
      run: async (tx, ctx, request, traceId) => (await archiveDocInTransaction(tx, { ctx, traceId, sessionId: null }, request, queue)).response,
    },
    FEATURES.docs,
  );
}

export async function deleteDocOutcome(db: Database, jobQueue: JobQueueSource, context: ExecutionContextInput, doc: string, idempotencyKey: string): Promise<DeleteDocResult> {
  const queue = await resolveDocCloseQueue(jobQueue);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.docDelete,
      operation: DELETE_DOC_OPERATION,
      normalize: () => normalizeRestoreDocInput(doc),
      responseSchema: DeleteDocResponse,
      run: async (tx, ctx, request, traceId) => (await deleteDocInTransaction(tx, { ctx, traceId, sessionId: null }, request, queue)).response,
    },
    FEATURES.docs,
  );
}

export async function restoreDocFromTrashOutcome(
  db: Database,
  context: ExecutionContextInput,
  doc: string,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<RestoreDocFromTrashResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.docRestoreFromTrash,
      operation: RESTORE_DOC_FROM_TRASH_OPERATION,
      normalize: () => normalizeRestoreDocInput(doc),
      responseSchema: RestoreDocFromTrashResponse,
      run: async (tx, ctx, request, traceId) => (await restoreDocFromTrashInTransaction(tx, { ctx, traceId, sessionId: null }, request, indexing)).response,
    },
    FEATURES.docs,
  );
}

export function purgeTrashedDocOutcome(db: Database, context: ExecutionContextInput, doc: string, idempotencyKey: string): Promise<PurgeTrashedDocResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.docPurge,
      operation: PURGE_TRASHED_DOC_OPERATION,
      normalize: () => normalizeRestoreDocInput(doc),
      responseSchema: PurgeTrashedDocResponse,
      run: (tx, ctx, request, traceId) => purgeTrashedDocInTransaction(tx, { ctx, traceId, sessionId: null }, request),
    },
    FEATURES.docs,
  );
}

const Purged = z.object({ id: DocId, ref: DocRef, actorId: z.uuid() });

export async function purgeDocs(tx: Transaction, workspaceId: WorkspaceId, ids: readonly string[], actorFor: string | null): Promise<z.infer<typeof Purged>[]> {
  const found = await tx
    .select({ id: items.id, ref: items.ref, actorId: sql<string>`coalesce(${actorFor}::uuid, ${items.deletedByActorId}, ${items.authorActorId})` })
    .from(items)
    .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, [...ids])))
    .orderBy(asc(items.id));
  const purged = found.map((row) => Purged.parse(row));
  const ofDocs = (workspaceColumn: AnyPgColumn, itemColumn: AnyPgColumn) => and(eq(workspaceColumn, workspaceId), inArray(itemColumn, [...ids]));

  await scrubPurgedActivity(tx, workspaceId, ids);
  await tx.insert(activity).values(
    purged.map((row) => ({ workspaceId, actorId: row.actorId, operation: PURGE_DOC_OPERATION, itemId: null, before: { ref: row.ref }, after: null, revision: null, traceId: null, sessionId: null })),
  );
  await scrubStructuredText(tx, workspaceId, 'doc', purged);

  await tx.delete(chunks).where(ofDocs(chunks.workspaceId, chunks.itemId));
  await tx.delete(projectionState).where(ofDocs(projectionState.workspaceId, projectionState.itemId));
  await tx.delete(itemTags).where(ofDocs(itemTags.workspaceId, itemTags.itemId));
  await tx.delete(comments).where(ofDocs(comments.workspaceId, comments.itemId));
  await tx.delete(favorites).where(ofDocs(favorites.workspaceId, favorites.itemId));
  await tx.delete(notifications).where(ofDocs(notifications.workspaceId, notifications.itemId));
  await tx.delete(links).where(and(eq(links.workspaceId, workspaceId), or(inArray(links.fromItemId, [...ids]), inArray(links.toItemId, [...ids]))));
  await tx.delete(attachments).where(ofDocs(attachments.workspaceId, attachments.ownerItemId));
  const notes = tx.select({ id: importNotes.id }).from(importNotes).where(ofDocs(importNotes.workspaceId, importNotes.targetItemId));
  await tx.delete(importUnresolvedLinks).where(and(eq(importUnresolvedLinks.workspaceId, workspaceId), inArray(importUnresolvedLinks.fromNoteId, notes)));
  await tx.delete(importNotes).where(ofDocs(importNotes.workspaceId, importNotes.targetItemId));
  await tx.update(importUnresolvedLinks).set({ suggestionItemId: null }).where(ofDocs(importUnresolvedLinks.workspaceId, importUnresolvedLinks.suggestionItemId));
  await tx
    .update(importUnresolvedLinks)
    .set({ resolvedItemId: null, resolvedAt: null })
    .where(ofDocs(importUnresolvedLinks.workspaceId, importUnresolvedLinks.resolvedItemId));
  await tx.delete(chatDocEdits).where(ofDocs(chatDocEdits.workspaceId, chatDocEdits.docItemId));
  await tx.delete(docVersionAuthors).where(
    and(eq(docVersionAuthors.workspaceId, workspaceId), inArray(docVersionAuthors.versionId, tx.select({ id: docVersions.id }).from(docVersions).where(ofDocs(docVersions.workspaceId, docVersions.docItemId)))),
  );
  await tx.delete(docVersions).where(ofDocs(docVersions.workspaceId, docVersions.docItemId));
  await tx.delete(docOperations).where(ofDocs(docOperations.workspaceId, docOperations.docItemId));
  await tx.delete(docs).where(ofDocs(docs.workspaceId, docs.itemId));
  await tx.delete(items).where(ofDocs(items.workspaceId, items.id));
  return purged;
}

export const DOC_TRASH_PURGE_BATCH_SIZE = 200;

const IdRow = z.object({ id: z.uuid() });

async function purgeDocBatch(db: Database, workspaceId: WorkspaceId, cutoff: Date, size: number): Promise<number> {
  return inTransaction(db, async (tx) => {
    await lockWorkspaceStructure(tx, workspaceId);
    const locked = await tx
      .select({ id: items.id })
      .from(items)
      .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
      .where(and(eq(items.workspaceId, workspaceId), isNotNull(items.deletedAt), sql`${items.deletedAt} <= ${cutoff.toISOString()}::timestamptz`))
      .orderBy(asc(items.deletedAt), asc(items.id))
      .limit(size)
      .for('update', { skipLocked: true, of: items });
    if (locked.length === 0) return 0;
    return (await purgeDocs(tx, workspaceId, locked.map((row) => IdRow.parse(row).id), null)).length;
  });
}

export async function purgeExpiredTrashDocs(db: Database, workspaceId: string, now: Date, options: { readonly batchSize?: number } = {}): Promise<{ readonly purged: number }> {
  const workspace = WorkspaceId.parse(workspaceId);
  const cutoff = docTrashPurgeCutoff(now);
  const size = options.batchSize ?? DOC_TRASH_PURGE_BATCH_SIZE;
  return withSpan(SPAN_NAMES.trashPurge, { workspace_id: workspace, session_id: NO_SESSION, feature: FEATURES.docs }, async () => {
    let purged = 0;
    for (;;) {
      const batch = await purgeDocBatch(db, workspace, cutoff, size);
      if (batch === 0) return { purged };
      purged += batch;
    }
  });
}

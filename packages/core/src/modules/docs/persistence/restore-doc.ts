import {
  RestoreDocResponse,
  type DocLocation,
  type ExecutionContextInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, docs, folders, items, lists, spaces, type Database } from '@physalis/db';
import { SPAN_NAMES } from '@physalis/telemetry';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  locationArchivedFailure,
  normalizeRestoreDocInput,
  planRestoreDoc,
  restoreDocLocator,
  RESTORE_DOC_OPERATION,
  type NormalizedRestoreDoc,
} from '../domain/archived-docs.ts';
import type { RestoreDocResult } from '../domain/results.ts';
import { docLocationOf } from './doc-location-columns.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';
import { chargeDocLifecycle, type DocLifecycleDone, type DocLifecycleWriter } from './doc-lifecycle-writer.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, folderPathArchived } from '../../../shared/persistence/index.ts';
import { lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const FoundRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  revision: z.int().min(1),
  archivedAt: z.date().nullable(),
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
});

const RestoredRow = z.object({ revision: z.int().min(2) });

export async function locationIsActive(tx: Transaction, workspaceId: WorkspaceId, location: DocLocation): Promise<boolean> {
  switch (location.kind) {
    case 'space': {
      const rows = await tx
        .select({ id: spaces.id })
        .from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, location.id), isNull(spaces.archivedAt)));
      return rows.length > 0;
    }
    case 'folder': {
      const rows = await tx
        .select({ id: folders.id })
        .from(folders)
        .innerJoin(spaces, and(eq(spaces.workspaceId, folders.workspaceId), eq(spaces.id, folders.spaceId)))
        .where(and(eq(folders.workspaceId, workspaceId), eq(folders.id, location.id), sql`not ${folderPathArchived(folders.pathIds)}`, isNull(spaces.archivedAt)));
      return rows.length > 0;
    }
    case 'list': {
      const rows = await tx
        .select({ id: lists.id })
        .from(lists)
        .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
        .where(
          and(
            eq(lists.workspaceId, workspaceId),
            eq(lists.id, location.id),
            isNull(lists.archivedAt),
            isNull(spaces.archivedAt),
            sql`not ${folderPathArchived(sql`(select list_folder.path_ids from ${folders} as list_folder where list_folder.workspace_id = ${lists.workspaceId} and list_folder.id = ${lists.folderId})`)}`,
          ),
        );
      return rows.length > 0;
    }
  }
}

export async function restoreDocInTransaction(
  tx: Transaction,
  writer: DocLifecycleWriter,
  request: NormalizedRestoreDoc,
  indexing: IndexingQueue | null,
): Promise<DocLifecycleDone<RestoreDocResponse>> {
  const { ctx } = writer;
  await lockWorkspaceStructure(tx, ctx.workspaceId);
  const locator = restoreDocLocator(request);
  const [row] = await tx
    .select({
      id: items.id,
      ref: items.ref,
      revision: items.revision,
      archivedAt: items.archivedAt,
      spaceId: docs.spaceId,
      folderId: docs.folderId,
      listId: docs.listId,
    })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(
      and(
        eq(items.workspaceId, ctx.workspaceId),
        eq(items.type, 'doc'),
        isNull(items.deletedAt),
        locator.by === 'id' ? eq(items.id, locator.id) : eq(items.ref, locator.ref),
      ),
    )
    .for('no key update', { of: items });
  const found = planRestoreDoc(row === undefined ? undefined : FoundRow.parse(row));
  if (!(await locationIsActive(tx, ctx.workspaceId, docLocationOf(found)))) throw locationArchivedFailure();
  const sessionId = await chargeDocLifecycle(tx, writer, found.id);
  const [bumped] = await tx
    .update(items)
    .set({ archivedAt: null, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, found.id)))
    .returning({ revision: items.revision });
  const { revision } = RestoredRow.parse(bumped);
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: RESTORE_DOC_OPERATION,
    itemId: found.id,
    before: { archivedAt: found.archivedAt.toISOString() },
    after: { archivedAt: null },
    revision,
    traceId: writer.traceId,
    sessionId,
  });
  await enqueueIndexing(tx, indexing, ctx.workspaceId, [found.id]);
  return { response: RestoreDocResponse.parse({ id: found.id, ref: found.ref, revision }), archived: false };
}

export async function restoreDocOutcome(
  db: Database,
  context: ExecutionContextInput,
  doc: string,
  idempotencyKey: string,
  indexingSource: IndexingSource | null = null,
): Promise<RestoreDocResult> {
  const indexing = await resolveIndexingQueue(indexingSource);
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.docRestore,
      operation: RESTORE_DOC_OPERATION,
      normalize: () => normalizeRestoreDocInput(doc),
      responseSchema: RestoreDocResponse,
      run: async (tx, ctx, request, traceId) => (await restoreDocInTransaction(tx, { ctx, traceId, sessionId: null }, request, indexing)).response,
    },
    FEATURES.docs,
  );
}

import { ActorId, ListArchivedDocsOutput, type ExecutionContextInput, type ListArchivedDocsInput, type WorkspaceId } from '@physalis/contracts';
import { docs, items, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, count, desc, eq, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { normalizeListArchivedDocsInput, type ArchivedDocSearch } from '../domain/archived-docs.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { ArchivedDocCursorKey } from '../domain/cursor.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { microseconds } from '../../../shared/persistence/index.ts';
import { docLocationOf } from './doc-location-columns.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';
import { ARCHIVED_BY_ACTOR_ID } from '../../../shared/persistence/index.ts';

function archivedDoc(workspaceId: WorkspaceId): SQL | undefined {
  return and(eq(items.workspaceId, workspaceId), eq(items.type, 'doc'), isNotNull(items.archivedAt), isNull(items.deletedAt));
}

function searchFilter(search: ArchivedDocSearch): SQL | undefined {
  return or(
    search.exactRef === null ? undefined : eq(items.ref, search.exactRef),
    sql`public.unaccent(lower(${items.title})) like '%' || public.unaccent(lower(${search.likeText}::text)) || '%' escape '\\'`,
  );
}

const Row = z.object({
  id: z.uuid(),
  ref: z.string(),
  title: z.string(),
  archivedAt: z.date(),
  archivedStamp: z.string(),
  archivedByActorId: ActorId,
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
});
const Total = z.object({ total: z.int().min(0) });

export async function listArchivedDocs(db: Database, context: ExecutionContextInput, input: ListArchivedDocsInput): Promise<ListArchivedDocsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.docListArchived, spanAttributes(ctx, FEATURES.docs), async () => {
    const query = normalizeListArchivedDocsInput(input);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const visible = archivedDoc(ctx.workspaceId);
      const [totalRow] = await tx.select({ total: count() }).from(items).where(visible);
      const after =
        query.after === null ? undefined : sql`(${items.archivedAt}, ${items.id}) < (${query.after.c}::timestamptz, ${query.after.id}::uuid)`;
      const rows = await tx
        .select({
          id: items.id,
          ref: items.ref,
          title: items.title,
          archivedAt: items.archivedAt,
          archivedStamp: microseconds(items.archivedAt),
          archivedByActorId: ARCHIVED_BY_ACTOR_ID,
          spaceId: docs.spaceId,
          folderId: docs.folderId,
          listId: docs.listId,
        })
        .from(items)
        .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
        .where(and(visible, query.search === null ? undefined : searchFilter(query.search), after))
        .orderBy(desc(items.archivedAt), desc(items.id))
        .limit(query.limit + 1);
      const page = rows.slice(0, query.limit).map((row) => Row.parse(row));
      const last = page.at(-1);
      const nextCursor =
        rows.length > query.limit && last !== undefined ? encodeCursor(query.queryHash, ArchivedDocCursorKey.parse({ c: last.archivedStamp, id: last.id })) : null;
      return ListArchivedDocsOutput.parse({
        items: page.map((row) => ({
          id: row.id,
          ref: row.ref,
          title: row.title,
          location: docLocationOf(row),
          archivedAt: row.archivedAt.toISOString(),
          archivedByActorId: row.archivedByActorId,
        })),
        nextCursor,
        total: Total.parse(totalRow).total,
      });
    });
  });
}

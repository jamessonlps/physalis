import { DocLocation, MentionCandidatesOutput, ReferencedItem, type ExecutionContextInput, type MentionCandidatesInput, type WorkspaceId } from '@physalis/contracts';
import { docs, items, statuses, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, desc, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext, type ReadScope } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace, docInScope, FEATURES, inTransaction, readReaderScope, spanAttributes, taskInScope, type Transaction } from '../../../shared/persistence/index.ts';
import { mergeCandidates, normalizeMentionCandidatesInput, type MentionSearch, type SortableCandidate } from '../domain/item-references.ts';

const UPDATED_AT = sql<string>`to_char(${items.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

function matches(search: MentionSearch | null): SQL | undefined {
  if (search === null) return undefined;
  return or(
    search.exactRef === null ? undefined : eq(items.ref, search.exactRef),
    sql`public.unaccent(lower(${items.title})) like '%' || public.unaccent(lower(${search.likeText}::text)) || '%' escape '\\'`,
  );
}

const TaskRow = z.object({ id: z.uuid(), ref: z.string(), title: z.string(), listId: z.uuid(), statusId: z.uuid(), statusGroup: z.string(), updatedAt: z.string() });
const DocRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  title: z.string(),
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
  updatedAt: z.string(),
});

async function taskCandidates(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope, search: MentionSearch | null, limit: number): Promise<SortableCandidate[]> {
  const rows = await tx
    .select({ id: items.id, ref: items.ref, title: items.title, listId: tasks.listId, statusId: tasks.statusId, statusGroup: statuses.group, updatedAt: UPDATED_AT })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), isNull(items.archivedAt), taskInScope(workspaceId, scope), matches(search)))
    .orderBy(desc(items.updatedAt), asc(items.id))
    .limit(limit);
  return rows.map((raw) => {
    const row = TaskRow.parse(raw);
    return { item: ReferencedItem.parse({ kind: 'task', id: row.id, ref: row.ref, title: row.title, listId: row.listId, statusId: row.statusId, statusGroup: row.statusGroup }), updatedAt: row.updatedAt };
  });
}

async function docCandidates(tx: Transaction, workspaceId: WorkspaceId, scope: ReadScope, search: MentionSearch | null, limit: number): Promise<SortableCandidate[]> {
  const rows = await tx
    .select({ id: items.id, ref: items.ref, title: items.title, spaceId: docs.spaceId, folderId: docs.folderId, listId: docs.listId, updatedAt: UPDATED_AT })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), isNull(items.archivedAt), docInScope(workspaceId, scope), matches(search)))
    .orderBy(desc(items.updatedAt), asc(items.id))
    .limit(limit);
  return rows.map((raw) => {
    const row = DocRow.parse(raw);
    const location = row.spaceId !== null ? { kind: 'space', id: row.spaceId } : row.folderId !== null ? { kind: 'folder', id: row.folderId } : { kind: 'list', id: row.listId };
    return { item: ReferencedItem.parse({ kind: 'doc', id: row.id, ref: row.ref, title: row.title, location: DocLocation.parse(location) }), updatedAt: row.updatedAt };
  });
}

export function listMentionCandidates(db: Database, context: ExecutionContextInput, input: MentionCandidatesInput): Promise<MentionCandidatesOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskLinksCandidates, spanAttributes(ctx, FEATURES.links), async () => {
    const query = normalizeMentionCandidatesInput(input);
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const scope = await readReaderScope(tx, ctx);
      const found: SortableCandidate[] = [];
      for (const kind of query.kinds) {
        found.push(...(kind === 'task' ? await taskCandidates(tx, ctx.workspaceId, scope, query.search, query.limit) : await docCandidates(tx, ctx.workspaceId, scope, query.search, query.limit)));
      }
      return MentionCandidatesOutput.parse({ items: mergeCandidates(found) });
    });
  });
}

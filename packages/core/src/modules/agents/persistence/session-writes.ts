import {
  DocRef,
  FolderId,
  ListId,
  ListSessionWritesOutput,
  SessionWrite,
  SpaceId,
  TaskId,
  TaskRef,
  type ExecutionContextInput,
  type ListSessionWritesInput,
  type SessionWriteTarget,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, docs, folders, items, lists, spaces, tasks, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { ActivityCursorKey } from '../../tasks/index.ts';
import {
  isSessionMove,
  normalizeSessionWritesInput,
  renameChanges,
  SESSION_WRITE_OPERATIONS,
  SessionWriteOperation,
  writeTargetRef,
  type WriteTargetRef,
} from '../domain/session-writes.ts';
import { activityChanges } from '../../tasks/index.ts';
import { placeNamePath, readPlaceNames } from '../../hierarchy/index.ts';
import { PURGED_DOC_MOVE } from './period-totals.ts';
import { moveStep } from '../domain/undo-moves.ts';
import { assertUserActor } from '../../../shared/persistence/index.ts';
import { findSession } from './work-periods.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { CREATED_AT_MICROSECONDS } from '../../tasks/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

const WriteRow = z.object({
  id: z.uuid(),
  operation: SessionWriteOperation,
  itemId: z.uuid().nullable(),
  itemType: z.string().nullable(),
  before: z.unknown(),
  after: z.unknown(),
  createdAt: z.date(),
  cursorAt: z.string(),
});

const CreatedTag = z.object({ name: z.string() });

const SpaceRow = z.object({ id: SpaceId, name: z.string() });
const FolderRow = z.object({ id: FolderId, name: z.string(), spaceId: SpaceId, parentFolderId: FolderId.nullable() });
const ListRow = z.object({ id: ListId, name: z.string(), spaceId: SpaceId, folderId: FolderId.nullable() });
const DocRow = z.object({
  id: z.uuid(),
  ref: DocRef,
  name: z.string(),
  spaceId: SpaceId.nullable(),
  folderId: FolderId.nullable(),
  listId: ListId.nullable(),
  folderSpaceId: SpaceId.nullable(),
  listSpaceId: SpaceId.nullable(),
  listFolderId: FolderId.nullable(),
});
const TaskRow = z.object({ id: TaskId, ref: TaskRef, name: z.string(), listId: ListId, spaceId: SpaceId, folderId: FolderId.nullable() });

function docPath(doc: z.infer<typeof DocRow>) {
  if (doc.listId !== null) return { spaceId: doc.listSpaceId, folderId: doc.listFolderId, listId: doc.listId };
  if (doc.folderId !== null) return { spaceId: doc.folderSpaceId, folderId: doc.folderId, listId: null };
  return { spaceId: doc.spaceId, folderId: null, listId: null };
}

function idsOf(refs: readonly WriteTargetRef[], kind: WriteTargetRef['kind']): string[] {
  return [...new Set(refs.filter((ref) => ref.kind === kind).map((ref) => ref.id))];
}

async function loadByIds<Row>(ids: readonly string[], load: (ids: string[]) => Promise<Row[]>): Promise<Row[]> {
  return ids.length === 0 ? [] : load([...ids]);
}

async function targetsOf(tx: Transaction, workspaceId: WorkspaceId, refs: readonly WriteTargetRef[], tagNames: ReadonlyMap<string, string>) {
  const [spaceRows, folderRows, listRows, taskRows, docRows] = await Promise.all([
    loadByIds(idsOf(refs, 'space'), (ids) =>
      tx.select({ id: spaces.id, name: spaces.name }).from(spaces).where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, ids))),
    ),
    loadByIds(idsOf(refs, 'folder'), (ids) =>
      tx
        .select({ id: folders.id, name: folders.name, spaceId: folders.spaceId, parentFolderId: folders.parentFolderId })
        .from(folders)
        .where(and(eq(folders.workspaceId, workspaceId), inArray(folders.id, ids))),
    ),
    loadByIds(idsOf(refs, 'list'), (ids) =>
      tx
        .select({ id: lists.id, name: lists.name, spaceId: lists.spaceId, folderId: lists.folderId })
        .from(lists)
        .where(and(eq(lists.workspaceId, workspaceId), inArray(lists.id, ids))),
    ),
    loadByIds(idsOf(refs, 'task'), (ids) =>
      tx
        .select({ id: items.id, ref: items.ref, name: items.title, listId: tasks.listId, spaceId: lists.spaceId, folderId: lists.folderId })
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .innerJoin(lists, and(eq(lists.workspaceId, tasks.workspaceId), eq(lists.id, tasks.listId)))
        .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, ids))),
    ),
    loadByIds(idsOf(refs, 'doc'), (ids) =>
      tx
        .select({
          id: items.id,
          ref: items.ref,
          name: items.title,
          spaceId: docs.spaceId,
          folderId: docs.folderId,
          listId: docs.listId,
          folderSpaceId: folders.spaceId,
          listSpaceId: lists.spaceId,
          listFolderId: lists.folderId,
        })
        .from(items)
        .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
        .leftJoin(folders, and(eq(folders.workspaceId, docs.workspaceId), eq(folders.id, docs.folderId)))
        .leftJoin(lists, and(eq(lists.workspaceId, docs.workspaceId), eq(lists.id, docs.listId)))
        .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, ids))),
    ),
  ]);
  const byId = <Row extends { id: string }>(schema: z.ZodType<Row>, rows: readonly unknown[]) =>
    new Map(rows.map((row) => schema.parse(row)).map((row) => [row.id, row]));
  const found = {
    space: byId(SpaceRow, spaceRows),
    folder: byId(FolderRow, folderRows),
    list: byId(ListRow, listRows),
    task: byId(TaskRow, taskRows),
    doc: byId(DocRow, docRows),
  };
  return (ref: WriteTargetRef): SessionWriteTarget => {
    switch (ref.kind) {
      case 'space': {
        const space = SpaceRow.parse(found.space.get(ref.id));
        return { kind: 'space', id: space.id, ref: null, name: space.name, spaceId: null, folderId: null, listId: null };
      }
      case 'folder': {
        const folder = FolderRow.parse(found.folder.get(ref.id));
        return { kind: 'folder', id: folder.id, ref: null, name: folder.name, spaceId: folder.spaceId, folderId: folder.parentFolderId, listId: null };
      }
      case 'list': {
        const list = ListRow.parse(found.list.get(ref.id));
        return { kind: 'list', id: list.id, ref: null, name: list.name, spaceId: list.spaceId, folderId: list.folderId, listId: null };
      }
      case 'task': {
        const task = TaskRow.parse(found.task.get(ref.id));
        return { kind: 'task', id: task.id, ref: task.ref, name: task.name, spaceId: task.spaceId, folderId: task.folderId, listId: task.listId };
      }
      case 'doc': {
        const doc = DocRow.parse(found.doc.get(ref.id));
        return { kind: 'doc', id: doc.id, ref: doc.ref, name: doc.name, ...docPath(doc) };
      }
      case 'tag':
        return { kind: 'tag', id: ref.id, ref: null, name: z.string().parse(tagNames.get(ref.id)), spaceId: null, folderId: null, listId: null };
    }
  };
}

export async function listSessionWrites(
  db: Database,
  context: ExecutionContextInput,
  sessionId: string,
  input: ListSessionWritesInput,
): Promise<ListSessionWritesOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.agentSessionRead, spanAttributes(ctx, FEATURES.agents), async (span) => {
    const query = normalizeSessionWritesInput(sessionId, input);
    span.setAttribute(ATTRIBUTES.sessionId, query.sessionId);
    return inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      const session = await findSession(tx, ctx.workspaceId, query.sessionId, false);
      const before =
        query.after === null
          ? undefined
          : sql`(${activity.createdAt}, ${activity.id}) < (${query.after.c}::timestamptz, ${query.after.id}::uuid)`;
      const rows = await tx
        .select({
          id: activity.id,
          operation: activity.operation,
          itemId: activity.itemId,
          itemType: items.type,
          before: activity.before,
          after: activity.after,
          createdAt: activity.createdAt,
          cursorAt: CREATED_AT_MICROSECONDS,
        })
        .from(activity)
        .leftJoin(items, and(eq(items.workspaceId, activity.workspaceId), eq(items.id, activity.itemId)))
        .where(
          and(
            eq(activity.workspaceId, ctx.workspaceId),
            eq(activity.sessionId, query.sessionId),
            eq(activity.actorId, session.agentActorId),
            inArray(activity.operation, [...SESSION_WRITE_OPERATIONS]),
            PURGED_DOC_MOVE,
            before,
          ),
        )
        .orderBy(desc(activity.createdAt), desc(activity.id))
        .limit(query.limit + 1);
      const page = rows
        .slice(0, query.limit)
        .map((row) => WriteRow.parse(row))
        .map((row) => ({ row, ref: writeTargetRef(row.operation, row.itemId, row.after, row.itemType) }));
      const tagNames = new Map(page.filter(({ row }) => row.operation === 'create_tag').map(({ row, ref }) => [ref.id, CreatedTag.parse(row.after).name]));
      const targetOf = await targetsOf(
        tx,
        ctx.workspaceId,
        page.map(({ ref }) => ref),
        tagNames,
      );
      const moves = new Map(page.flatMap(({ row }) => (isSessionMove(row.operation) ? [[row.id, moveStep(row)] as const] : [])));
      const names = await readPlaceNames(
        tx,
        ctx.workspaceId,
        [...moves.values()].flatMap((step) => [step.before.place, step.after.place].filter((place) => place !== null)),
      );
      const moveOf = (id: string) => {
        const step = moves.get(id);
        if (step === undefined) return null;
        const path = (place: typeof step.before.place) => (place === null ? null : placeNamePath(place, names));
        return { from: path(step.before.place), to: path(step.after.place) };
      };
      const totalRows = await tx
        .select({ operation: activity.operation, count: sql<number>`(count(*))::int` })
        .from(activity)
        .where(
          and(
            eq(activity.workspaceId, ctx.workspaceId),
            eq(activity.sessionId, query.sessionId),
            eq(activity.actorId, session.agentActorId),
            inArray(activity.operation, [...SESSION_WRITE_OPERATIONS]),
            PURGED_DOC_MOVE,
          ),
        )
        .groupBy(activity.operation)
        .orderBy(asc(activity.operation));
      const last = page.at(-1);
      return ListSessionWritesOutput.parse({
        items: page.map(({ row, ref }) =>
          SessionWrite.parse({
            id: row.id,
            operation: row.operation,
            createdAt: row.createdAt.toISOString(),
            target: targetOf(ref),
            changes: [...activityChanges(row.operation, row.before, row.after), ...renameChanges(row.operation, row.before, row.after)],
            move: moveOf(row.id),
          }),
        ),
        nextCursor:
          rows.length > query.limit && last !== undefined
            ? encodeCursor(query.queryHash, ActivityCursorKey.parse({ c: last.row.cursorAt, id: last.row.id }))
            : null,
        totals: totalRows,
      });
    });
  });
}

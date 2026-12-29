import {
  AgentSessionId,
  DocId,
  UndoAgentSessionPreview,
  UndoAgentSessionResponse,
  UndoComment,
  UndoContainer,
  UndoDoc,
  UndoItem,
  UndoMove,
  UndoRename,
  type ExecutionContext,
  type ExecutionContextInput,
  ListId,
  type TaskOutput,
  type UndoContainerKind,
  type UndoEffect,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, agentSessions, comments, docs, folders, items, lists, spaces, tasks, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { periodEndOnUndo } from '../../../shared/domain/index.ts';
import { parseContext } from '../../../shared/domain/index.ts';
import type { UndoAgentSessionResult } from '../domain/results.ts';
import { ADD_COMMENT_OPERATION } from '../../task-content/index.ts';
import { archiveContainerRow, CREATE_FOLDER_OPERATION, CREATE_LIST_OPERATION, CREATE_SPACE_OPERATION, placeNamePath, readPlaceNames, type PlaceNames } from '../../hierarchy/index.ts';
import { CREATE_TASK_OPERATION } from '../../tasks/index.ts';
import {
  APPEND_TO_DOC_OPERATION,
  CREATE_DOC_OPERATION,
  EDIT_DOC_OPERATION,
  enqueueDocUndoOperation,
  planSessionRevert,
  readSessionRevertInput,
  resolveDocCloseQueue,
} from '../../docs/index.ts';
import type { JobQueue, JobQueueSource } from '../../../queue/index.ts';
import { DOC_LIFECYCLE_OPERATIONS, isDocLifecycleOperation } from '../domain/undo-doc-lifecycle.ts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { CONTENT_UNDO_OPERATIONS, formerParentIds } from '../domain/undo-content.ts';
import {
  planCommentUndo,
  planContainerUndo,
  planDocUndo,
  planSessionUndo,
  sessionDocTexts,
  type CommentUndoPlan,
  type ContainerUndoPlan,
  type DocUndoPlan,
  type PlannedCommentDelete,
  type PlannedContainer,
  type PlannedDoc,
  type PlannedDocText,
  type PlannedUndo,
  type SessionContainer,
  type SessionDoc,
  type UndoPlan,
} from '../domain/undo-session.ts';
import { planRenameUndo, renameKey, renamedTargets, RENAME_UNDO_OPERATIONS, type PlannedRename, type RenameActivity, type RenameTargetState, type RenameUndoPlan } from '../domain/undo-renames.ts';
import { UNDO_SESSION_OPERATION } from '../../../shared/domain/index.ts';
import { planMoveUndo, withMovedNodes, type MoveUndoPlan, type PlannedMove } from '../domain/undo-moves.ts';
import { applyMoveBack, readMoveUndo, sessionMoveActivities } from './undo-moves.ts';
import { SPAWN_OCCURRENCE_OPERATION } from '../../tasks/index.ts';
import { UPDATE_TASK_OPERATION } from '../../tasks/index.ts';
import { formerStatuses } from '../../hierarchy/index.ts';
import { assertUserActor } from '../../../shared/persistence/index.ts';
import { findSession } from './work-periods.ts';
import { executeIdempotentWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { ITEM_COLUMNS, TASK_COLUMNS, toTaskOutput } from '../../../shared/persistence/index.ts';
import { refreshReminderTimes } from '../../reminders/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';
import { applyChanges } from '../../tasks/index.ts';
import { bumpRevision } from '../../tasks/index.ts';
import { applyContentUndo, deleteUnusedSessionTags, readContentStates } from './undo-content.ts';
import {
  applyTaskWritesUndo,
  planTaskWrites,
  readTaskWritesUndo,
  sessionTaskWriteActivities,
  toDocWriteItem,
  toTaskWriteItem,
  type TaskWritesUndo,
  type TouchedDocState,
} from './undo-task-writes.ts';
import { taskWriteTaskIds, touchedDocIds } from '../domain/undo-task-writes.ts';
import { enqueueIndexing, resolveIndexingQueue, type IndexingQueue, type IndexingSource } from '../../../shared/persistence/index.ts';

interface UndoSpan {
  setAttribute(key: string, value: string | number): unknown;
}

const StoredUndoResponse = UndoAgentSessionResponse.extend({
  items: z.array(UndoItem.extend({ detail: UndoItem.shape.detail.default(null) })),
  renames: z.array(UndoRename).default([]),
  moves: z.array(UndoMove).default([]),
});

const SessionActivityRow = z.object({
  id: z.uuid(),
  operation: z.string(),
  itemId: z.uuid(),
  before: z.unknown(),
  after: z.unknown(),
  revision: z.int().min(1),
});

const ChildRow = z.object({ id: z.uuid(), parentTaskId: z.uuid(), archived: z.boolean() });

const Archived = z.object({ revision: z.int().min(2), archivedAt: z.date() });

async function sessionActivities(tx: Transaction, workspaceId: WorkspaceId, sessionId: AgentSessionId, agentActorId: string) {
  const rows = await tx
    .select({ id: activity.id, operation: activity.operation, itemId: activity.itemId, before: activity.before, after: activity.after, revision: activity.revision })
    .from(activity)
    .where(
      and(
        eq(activity.workspaceId, workspaceId),
        eq(activity.sessionId, sessionId),
        eq(activity.actorId, agentActorId),
        isNotNull(activity.itemId),
        inArray(activity.operation, [CREATE_TASK_OPERATION, UPDATE_TASK_OPERATION, ...CONTENT_UNDO_OPERATIONS]),
      ),
    )
    .orderBy(asc(activity.createdAt), asc(activity.id));
  return rows.map((row) => SessionActivityRow.parse(row));
}

async function lockTaskLists(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]): Promise<void> {
  const rows = await tx
    .selectDistinct({ listId: tasks.listId })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.itemId, [...taskIds])))
    .orderBy(asc(tasks.listId));
  for (const row of rows) await lockListPositions(tx, workspaceId, ListId.parse(row.listId));
}

async function currentTasks(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[], lock: boolean): Promise<{ tasks: TaskOutput[]; deletedIds: Set<string> }> {
  const query = tx
    .select({ ...ITEM_COLUMNS, ...TASK_COLUMNS, deleted: sql<boolean>`${items.deletedAt} is not null` })
    .from(items)
    .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, [...taskIds])))
    .orderBy(asc(items.id));
  const rows = lock ? await query.for('no key update') : await query;
  return { tasks: rows.map(toTaskOutput), deletedIds: new Set(rows.filter((row) => row.deleted).map((row) => row.id)) };
}

async function childrenOf(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]) {
  const rows = await tx
    .select({ id: tasks.itemId, parentTaskId: tasks.parentTaskId, archived: sql<boolean>`${items.archivedAt} is not null` })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, workspaceId), isNull(items.deletedAt), inArray(tasks.parentTaskId, [...taskIds])));
  return rows.map((row) => ChildRow.parse(row));
}

async function compensatedAmong(tx: Transaction, workspaceId: WorkspaceId, activityIds: readonly string[]): Promise<Set<string>> {
  const rows = await tx
    .select({ id: activity.compensatedActivityId })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), inArray(activity.compensatedActivityId, [...activityIds])));
  return new Set(rows.map((row) => z.uuid().parse(row.id)));
}

const CommentRow = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  taskRef: z.string(),
  bodyMd: z.string(),
  deleted: z.boolean(),
  activityId: z.uuid(),
});

async function sessionComments(tx: Transaction, workspaceId: WorkspaceId, sessionId: AgentSessionId, agentActorId: string, lock: boolean) {
  const query = tx
    .select({
      id: comments.id,
      taskId: comments.itemId,
      taskRef: items.ref,
      bodyMd: comments.bodyMd,
      deleted: sql<boolean>`${comments.deletedAt} is not null`,
      activityId: activity.id,
    })
    .from(comments)
    .innerJoin(items, and(eq(items.workspaceId, comments.workspaceId), eq(items.id, comments.itemId)))
    .innerJoin(
      activity,
      and(
        eq(activity.workspaceId, comments.workspaceId),
        eq(activity.sessionId, sessionId),
        eq(activity.actorId, agentActorId),
        eq(activity.operation, ADD_COMMENT_OPERATION),
        sql`${activity.after}->>'commentId' = ${comments.id}::text`,
      ),
    )
    .where(and(eq(comments.workspaceId, workspaceId), eq(comments.sessionId, sessionId)))
    .orderBy(asc(comments.id));
  const rows = lock ? await query.for('no key update', { of: comments }) : await query;
  return rows.map((row) => CommentRow.parse(row));
}

const CREATION_KINDS = {
  [CREATE_SPACE_OPERATION]: 'space',
  [CREATE_FOLDER_OPERATION]: 'folder',
  [CREATE_LIST_OPERATION]: 'list',
} as const satisfies Record<string, UndoContainerKind>;

const CreationRow = z.object({ activityId: z.uuid(), operation: z.enum([CREATE_SPACE_OPERATION, CREATE_FOLDER_OPERATION, CREATE_LIST_OPERATION]), id: z.uuid() });
const ContainerRow = z.object({ id: z.uuid(), name: z.string(), archived: z.boolean(), depth: z.int().min(0) });

async function containerRows(tx: Transaction, workspaceId: WorkspaceId, kind: UndoContainerKind, ids: readonly string[], lock: boolean) {
  const table = { space: spaces, folder: folders, list: lists }[kind];
  const depth = kind === 'folder' ? sql<number>`cardinality(${folders.pathIds})` : sql<number>`0`;
  const query = tx
    .select({ id: table.id, name: table.name, archived: sql<boolean>`${table.archivedAt} is not null`, depth })
    .from(table)
    .where(and(eq(table.workspaceId, workspaceId), inArray(table.id, [...ids])))
    .orderBy(asc(table.id));
  const rows = lock ? await query.for('no key update') : await query;
  return rows.map((row) => ContainerRow.parse(row));
}

async function sessionContainers(tx: Transaction, workspaceId: WorkspaceId, sessionId: AgentSessionId, agentActorId: string, lock: boolean): Promise<SessionContainer[]> {
  const creations = (
    await tx
      .select({ activityId: activity.id, operation: activity.operation, id: sql<string>`${activity.after}->>'id'` })
      .from(activity)
      .where(
        and(
          eq(activity.workspaceId, workspaceId),
          eq(activity.sessionId, sessionId),
          eq(activity.actorId, agentActorId),
          inArray(activity.operation, [CREATE_SPACE_OPERATION, CREATE_FOLDER_OPERATION, CREATE_LIST_OPERATION]),
        ),
      )
      .orderBy(asc(activity.createdAt), asc(activity.id))
  ).map((row) => CreationRow.parse(row));
  const found = new Map<string, z.infer<typeof ContainerRow>>();
  for (const kind of ['list', 'folder', 'space'] as const) {
    const ids = creations.filter((creation) => CREATION_KINDS[creation.operation] === kind).map((creation) => creation.id);
    for (const row of await containerRows(tx, workspaceId, kind, ids, lock)) found.set(row.id, row);
  }
  return creations.map((creation) => {
    const row = ContainerRow.parse(found.get(creation.id));
    return { kind: CREATION_KINDS[creation.operation], id: row.id, name: row.name, archived: row.archived, activityId: creation.activityId, depth: row.depth };
  });
}

const DocActivityRow = z.object({ id: z.uuid(), operation: z.string(), itemId: z.uuid(), operationId: z.string().nullable() });
const DocRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  title: z.string(),
  archivedAt: z.date().nullable(),
  deletedAt: z.date().nullable(),
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
});
const LifecycleRow = z.object({ id: z.uuid(), itemId: z.uuid(), operation: z.string(), ofSession: z.boolean(), createdAt: z.date() });
const GoneDocRow = z.object({ ref: z.string() });

const DOC_TEXT_OPERATIONS = [APPEND_TO_DOC_OPERATION, EDIT_DOC_OPERATION] as const;

function isDocTextOperation(operation: string): operation is (typeof DOC_TEXT_OPERATIONS)[number] {
  return DOC_TEXT_OPERATIONS.some((candidate) => candidate === operation);
}

const SESSION_DOC_OPERATIONS = [CREATE_DOC_OPERATION, APPEND_TO_DOC_OPERATION, EDIT_DOC_OPERATION, ...DOC_LIFECYCLE_OPERATIONS];

function changedAfterSession(rows: readonly z.infer<typeof LifecycleRow>[]): boolean {
  const lastOfSession = rows.findLastIndex((row) => row.ofSession);
  return lastOfSession >= 0 && rows.slice(lastOfSession + 1).some((row) => !row.ofSession);
}

async function sessionDocs(
  tx: Transaction,
  workspaceId: WorkspaceId,
  sessionId: AgentSessionId,
  agentActorId: string,
  lock: boolean,
  extraDocIds: readonly string[],
): Promise<{ readonly docs: SessionDoc[]; readonly allDocs: ReadonlyMap<string, TouchedDocState>; readonly gone: readonly string[] }> {
  const ofSession = and(eq(activity.workspaceId, workspaceId), eq(activity.sessionId, sessionId), eq(activity.actorId, agentActorId), inArray(activity.operation, SESSION_DOC_OPERATIONS));
  const touches = (
    await tx
      .select({ id: activity.id, operation: activity.operation, itemId: activity.itemId, operationId: sql<string | null>`${activity.after} ->> 'operationId'` })
      .from(activity)
      .where(and(ofSession, isNotNull(activity.itemId)))
      .orderBy(asc(activity.createdAt), asc(activity.id))
  ).map((row) => DocActivityRow.parse(row));
  const goneRows = (
    await tx
      .select({ ref: sql<string>`${activity.before} ->> 'ref'` })
      .from(activity)
      .where(and(ofSession, isNull(activity.itemId)))
      .orderBy(asc(activity.createdAt), asc(activity.id))
  ).map((row) => GoneDocRow.parse(row));
  const gone = [...new Set(goneRows.map((row) => row.ref))];
  const createdBy = new Map<string, string>();
  for (const touch of touches) if (touch.operation === CREATE_DOC_OPERATION) createdBy.set(touch.itemId, touch.id);
  const order = [...new Set(touches.map((touch) => touch.itemId))];
  const allIds = [...new Set([...order, ...extraDocIds])];
  if (allIds.length === 0) return { docs: [], allDocs: new Map(), gone };
  const query = tx
    .select({
      id: items.id,
      ref: items.ref,
      title: items.title,
      archivedAt: items.archivedAt,
      deletedAt: items.deletedAt,
      spaceId: docs.spaceId,
      folderId: docs.folderId,
      listId: docs.listId,
    })
    .from(items)
    .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, allIds)))
    .orderBy(asc(items.id));
  const rows = (lock ? await query.for('no key update', { of: items }) : await query).map((row) => DocRow.parse(row));
  const allDocs = new Map<string, TouchedDocState>(
    rows.map((row) => [row.id, { id: row.id, ref: row.ref, title: row.title, gone: row.archivedAt !== null || row.deletedAt !== null }]),
  );
  const lifecycleRows = (
    await tx
      .select({
        id: activity.id,
        itemId: activity.itemId,
        operation: activity.operation,
        ofSession: sql<boolean>`coalesce(${activity.sessionId} = ${sessionId}::uuid and ${activity.actorId} = ${agentActorId}::uuid, false)`,
        createdAt: activity.createdAt,
      })
      .from(activity)
      .where(and(eq(activity.workspaceId, workspaceId), inArray(activity.itemId, order), inArray(activity.operation, [...DOC_LIFECYCLE_OPERATIONS])))
      .orderBy(asc(activity.createdAt), asc(activity.id))
  ).map((row) => LifecycleRow.parse(row));
  const touchedRows = rows.filter((row) => order.includes(row.id)).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const sessionDocList = touchedRows.map((row): SessionDoc => {
    const { id } = row;
    const ofDoc = lifecycleRows.filter((entry) => entry.itemId === id);
    const lifecycle = ofDoc.flatMap((entry) => (entry.ofSession && isDocLifecycleOperation(entry.operation) ? [{ operation: entry.operation, activityId: entry.id }] : []));
    const texts = touches.flatMap((touch) =>
      touch.itemId === id && isDocTextOperation(touch.operation) ? [{ activityId: touch.id, operation: touch.operation, operationId: touch.operationId }] : [],
    );
    return {
      id,
      ref: row.ref,
      title: row.title,
      archived: row.archivedAt !== null,
      deleted: row.deletedAt !== null,
      archivedAt: row.archivedAt?.toISOString() ?? null,
      deletedAt: row.deletedAt?.toISOString() ?? null,
      createdActivityId: createdBy.get(id) ?? null,
      lifecycle,
      changedAfter: changedAfterSession(ofDoc),
      spaceId: row.spaceId,
      folderId: row.folderId,
      listId: row.listId,
      texts,
    };
  });
  return { docs: sessionDocList, allDocs, gone };
}

const RenameActivityRow = z.object({ id: z.uuid(), operation: z.string(), itemId: z.uuid().nullable(), before: z.unknown(), after: z.unknown() });
const RenamedDocRow = z.object({ id: z.uuid(), ref: z.string(), title: z.string(), gone: z.boolean() });

async function sessionRenameActivities(tx: Transaction, workspaceId: WorkspaceId, sessionId: AgentSessionId, agentActorId: string): Promise<RenameActivity[]> {
  const rows = await tx
    .select({ id: activity.id, operation: activity.operation, itemId: activity.itemId, before: activity.before, after: activity.after })
    .from(activity)
    .where(
      and(
        eq(activity.workspaceId, workspaceId),
        eq(activity.sessionId, sessionId),
        eq(activity.actorId, agentActorId),
        inArray(activity.operation, [...RENAME_UNDO_OPERATIONS]),
      ),
    )
    .orderBy(asc(activity.createdAt), asc(activity.id));
  return rows.map((row) => RenameActivityRow.parse(row));
}

async function renameStates(tx: Transaction, workspaceId: WorkspaceId, activities: readonly RenameActivity[], lock: boolean): Promise<Map<string, RenameTargetState>> {
  const targets = renamedTargets(activities);
  const states = new Map<string, RenameTargetState>();
  for (const kind of ['list', 'folder', 'space'] as const) {
    const ids = targets.filter((target) => target.kind === kind).map((target) => target.id);
    if (ids.length > 0) for (const row of await containerRows(tx, workspaceId, kind, ids, lock)) states.set(renameKey(kind, row.id), { name: row.name, ref: null, gone: row.archived });
  }
  const docIds = targets.filter((target) => target.kind === 'doc').map((target) => target.id);
  if (docIds.length > 0) {
    const query = tx
      .select({ id: items.id, ref: items.ref, title: items.title, gone: sql<boolean>`${items.archivedAt} is not null or ${items.deletedAt} is not null` })
      .from(items)
      .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
      .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, docIds)))
      .orderBy(asc(items.id));
    for (const row of (lock ? await query.for('no key update', { of: items }) : await query).map((found) => RenamedDocRow.parse(found))) {
      states.set(renameKey('doc', row.id), { name: row.title, ref: row.ref, gone: row.gone });
    }
  }
  return states;
}

async function containerChildren(tx: Transaction, workspaceId: WorkspaceId, created: readonly SessionContainer[]) {
  const idsOf = (kind: UndoContainerKind) => created.filter((container) => container.kind === kind).map((container) => container.id);
  const [listIds, folderIds, spaceIds] = [idsOf('list'), idsOf('folder'), idsOf('space')];
  const taskRows = await tx
    .select({ id: tasks.itemId, listId: tasks.listId })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.listId, listIds), isNull(items.deletedAt), isNull(items.archivedAt)));
  const listRows = await tx
    .select({ id: lists.id, spaceId: lists.spaceId, folderId: lists.folderId })
    .from(lists)
    .where(and(eq(lists.workspaceId, workspaceId), isNull(lists.archivedAt), or(inArray(lists.folderId, folderIds), inArray(lists.spaceId, spaceIds))));
  const folderRows = await tx
    .select({ id: folders.id, spaceId: folders.spaceId, parentFolderId: folders.parentFolderId })
    .from(folders)
    .where(and(eq(folders.workspaceId, workspaceId), isNull(folders.archivedAt), or(inArray(folders.spaceId, spaceIds), inArray(folders.parentFolderId, folderIds))));
  const docRows = await tx
    .select({ id: docs.itemId, spaceId: docs.spaceId, folderId: docs.folderId, listId: docs.listId })
    .from(docs)
    .innerJoin(items, and(eq(items.workspaceId, docs.workspaceId), eq(items.id, docs.itemId)))
    .where(
      and(
        eq(docs.workspaceId, workspaceId),
        isNull(items.deletedAt),
        isNull(items.archivedAt),
        or(inArray(docs.listId, listIds), inArray(docs.folderId, folderIds), inArray(docs.spaceId, spaceIds)),
      ),
    );
  return { tasks: taskRows, docs: docRows, lists: listRows, folders: folderRows };
}

function withRestoredDocs(children: Awaited<ReturnType<typeof containerChildren>>, restored: readonly SessionDoc[]) {
  return { ...children, docs: [...children.docs, ...restored.map(({ id, spaceId, folderId, listId }) => ({ id, spaceId, folderId, listId }))] };
}

async function sessionOccurrences(tx: Transaction, workspaceId: WorkspaceId, sessionId: AgentSessionId, agentActorId: string): Promise<UndoItem[]> {
  const rows = await tx
    .select({ itemId: items.id, ref: items.ref, title: items.title })
    .from(activity)
    .innerJoin(items, and(eq(items.workspaceId, activity.workspaceId), sql`${items.id} = (${activity.after}->>'taskId')::uuid`))
    .where(
      and(
        eq(activity.workspaceId, workspaceId),
        eq(activity.sessionId, sessionId),
        eq(activity.actorId, agentActorId),
        eq(activity.operation, SPAWN_OCCURRENCE_OPERATION),
        isNull(items.deletedAt),
      ),
    )
    .orderBy(asc(activity.createdAt), asc(activity.id));
  return rows.map((row) => UndoItem.parse({ ...row, effect: 'preserve', reason: 'occurrence_by_recurrence', detail: null }));
}

interface SessionUndoPlan {
  readonly tasks: UndoPlan;
  readonly taskWrites: TaskWritesUndo;
  readonly occurrences: readonly UndoItem[];
  readonly comments: CommentUndoPlan;
  readonly docs: DocUndoPlan;
  readonly goneDocs: readonly string[];
  readonly containers: ContainerUndoPlan;
  readonly renames: RenameUndoPlan;
  readonly moves: MoveUndoPlan;
  readonly moveNames: PlaceNames;
}

async function readPlan(tx: Transaction, workspaceId: WorkspaceId, sessionId: AgentSessionId, agentActorId: string, lock: boolean, now: Date): Promise<SessionUndoPlan> {
  const activities = await sessionActivities(tx, workspaceId, sessionId, agentActorId);
  const writes = await sessionTaskWriteActivities(tx, workspaceId, sessionId, agentActorId);
  const taskIds = [...new Set(activities.map((entry) => entry.itemId))];
  const lockedIds = [...new Set([...taskIds, ...formerParentIds(activities), ...taskWriteTaskIds(writes)])];
  if (lock) {
    await lockWorkspaceStructure(tx, workspaceId);
    await lockTaskLists(tx, workspaceId, lockedIds);
  }
  const sessionUpdates = and(eq(activity.sessionId, sessionId), eq(activity.actorId, agentActorId), eq(activity.operation, UPDATE_TASK_OPERATION));
  const statusIds = await formerStatuses(tx, workspaceId, sessionUpdates, lock);
  const { tasks: current, deletedIds } = await currentTasks(tx, workspaceId, lockedIds, lock);
  const sessionCommentRows = await sessionComments(tx, workspaceId, sessionId, agentActorId, lock);
  const created = await sessionContainers(tx, workspaceId, sessionId, agentActorId, lock);
  const { docs: sessionDocList, allDocs, gone: goneDocs } = await sessionDocs(tx, workspaceId, sessionId, agentActorId, lock, touchedDocIds(writes));
  const touchedDocs: SessionDoc[] = [];
  for (const doc of sessionDocList) touchedDocs.push(await withTextRevert(tx, workspaceId, sessionId, doc));
  const writesRead = await readTaskWritesUndo(tx, workspaceId, writes, current, allDocs, deletedIds, lock, now);
  const moveReads = await readMoveUndo(tx, workspaceId, await sessionMoveActivities(tx, workspaceId, sessionId, agentActorId), sessionId, agentActorId, lock);
  const renameActivities = await sessionRenameActivities(tx, workspaceId, sessionId, agentActorId);
  const renamedStates = await renameStates(tx, workspaceId, renameActivities, lock);
  const compensated = await compensatedAmong(tx, workspaceId, [
    ...moveReads.activities.map((entry) => entry.id),
    ...renameActivities.map((entry) => entry.id),
    ...activities.map((entry) => entry.id),
    ...sessionCommentRows.map((comment) => comment.activityId),
    ...created.map((container) => container.activityId),
    ...touchedDocs.flatMap((doc) => [
      ...(doc.createdActivityId === null ? [] : [doc.createdActivityId]),
      ...doc.lifecycle.map((write) => write.activityId),
      ...sessionDocTexts(doc).map((write) => write.activityId),
    ]),
  ]);
  const children = await childrenOf(tx, workspaceId, taskIds);
  const content = await readContentStates(tx, workspaceId, activities, current, children);
  const taskPlan = planSessionUndo({ activities, tasks: current, deletedIds, compensated, children, statusIds, content });
  const archivedTaskIds = new Set(taskPlan.items.filter((item) => item.effect === 'archive').map((item) => item.task.id));
  const docPlan = planDocUndo(touchedDocs, compensated);
  const archivedDocIds = new Set(docPlan.docs.filter((planned) => planned.effect === 'archive' || planned.effect === 'delete').map((planned) => planned.doc.id));
  const restoredDocs = docPlan.docs.filter((planned) => planned.effect === 'restore').map((planned) => planned.doc);
  const kept = new Set<string>(taskPlan.items.filter((item) => item.effect !== 'archive').map((item) => item.task.id));
  const settledDocs = touchedDocs.filter((doc) => doc.createdActivityId !== null && (archivedDocIds.has(doc.id) || doc.archived)).map((doc) => doc.id);
  const settled = new Set([
    ...activities.filter((entry) => entry.operation === CREATE_TASK_OPERATION && !kept.has(entry.itemId)).map((entry) => entry.itemId),
    ...settledDocs,
  ]);
  const taskWrites = await planTaskWrites(tx, workspaceId, writesRead, settled);
  const createdBySession = new Set([...created.map((container) => container.id), ...touchedDocs.filter((doc) => doc.createdActivityId !== null).map((doc) => doc.id)]);
  const moves = planMoveUndo({
    ...moveReads,
    createdBySession,
    docsBack: new Set(restoredDocs.map((doc) => doc.id)),
    docsOut: archivedDocIds,
    compensated,
  });
  const moveNames = await readPlaceNames(
    tx,
    workspaceId,
    moves.moves.flatMap((move) => [move.from, move.to].filter((place) => place !== null)),
  );
  return {
    tasks: taskPlan,
    taskWrites,
    occurrences: await sessionOccurrences(tx, workspaceId, sessionId, agentActorId),
    comments: planCommentUndo(sessionCommentRows, compensated),
    docs: docPlan,
    goneDocs,
    containers: planContainerUndo(
      created,
      withMovedNodes(withRestoredDocs(await containerChildren(tx, workspaceId, created), restoredDocs), moves.moves),
      archivedTaskIds,
      archivedDocIds,
      compensated,
    ),
    renames: planRenameUndo(renameActivities, renamedStates, createdBySession, compensated),
    moves,
    moveNames,
  };
}

async function withTextRevert(tx: Transaction, workspaceId: WorkspaceId, sessionId: AgentSessionId, doc: SessionDoc): Promise<SessionDoc> {
  if (doc.createdActivityId !== null || sessionDocTexts(doc).length === 0) return doc;
  const { working, operations } = await readSessionRevertInput(tx, { workspaceId, docItemId: DocId.parse(doc.id), sessionId, createdBefore: null });
  const plan = planSessionRevert(
    working.map((block) => block.fingerprint),
    operations,
  );
  return { ...doc, textRevert: { restored: plan.restored, kept: plan.kept, pending: plan.pending, skipped: plan.skipped } };
}

function toUndoComment(planned: PlannedCommentDelete): UndoComment {
  const { comment } = planned;
  return UndoComment.parse({
    commentId: comment.id,
    taskId: comment.taskId,
    taskRef: comment.taskRef,
    excerpt: planned.excerpt,
    effect: 'delete',
    reason: 'comment_by_session',
  });
}

function toUndoDoc(planned: PlannedDoc | PlannedDocText): UndoDoc {
  const { doc } = planned;
  const detail = 'hunks' in planned ? { detail: { kind: 'doc_text', hunks: planned.hunks } } : {};
  return UndoDoc.parse({ docId: doc.id, ref: doc.ref, title: doc.title, effect: planned.effect, reason: planned.reason, ...detail });
}

function toGoneUndoDoc(ref: string): UndoDoc {
  return UndoDoc.parse({ docId: null, ref, title: ref, effect: 'preserve', reason: 'doc_gone' });
}

function toUndoContainer(planned: PlannedContainer): UndoContainer {
  const { container } = planned;
  return UndoContainer.parse({ kind: container.kind, id: container.id, name: container.name, effect: planned.effect, reason: planned.reason });
}

function toUndoRename(planned: PlannedRename): UndoRename {
  return UndoRename.parse({
    kind: planned.kind,
    id: planned.id,
    ref: planned.ref,
    effect: planned.effect,
    reason: planned.reason,
    detail: { kind: 'rename', from: planned.from, to: planned.to },
  });
}

function toUndoMove(planned: PlannedMove, names: PlaceNames): UndoMove {
  const path = (place: PlannedMove['from']) => (place === null ? null : placeNamePath(place, names));
  return UndoMove.parse({
    kind: planned.kind,
    id: planned.id,
    ref: planned.ref,
    name: planned.name,
    effect: planned.effect,
    reason: planned.reason,
    detail: { kind: 'move', from: path(planned.from), to: path(planned.to) },
  });
}

function describePlan(
  sessionId: AgentSessionId,
  plan: SessionUndoPlan,
  taskItems: readonly UndoItem[],
  docWriteItems: readonly UndoDoc[],
): UndoAgentSessionPreview {
  return UndoAgentSessionPreview.parse({
    sessionId,
    items: [...taskItems, ...plan.occurrences],
    comments: plan.comments.comments.map(toUndoComment),
    docs: [...plan.docs.rows.map(toUndoDoc), ...plan.goneDocs.map(toGoneUndoDoc), ...docWriteItems],
    containers: plan.containers.containers.map(toUndoContainer),
    renames: plan.renames.renames.map(toUndoRename),
    moves: plan.moves.moves.map((planned) => toUndoMove(planned, plan.moveNames)),
    alreadyUndone:
      plan.tasks.alreadyUndone +
      plan.taskWrites.plan.alreadyUndone +
      plan.comments.alreadyUndone +
      plan.docs.alreadyUndone +
      plan.containers.alreadyUndone +
      plan.renames.alreadyUndone +
      plan.moves.alreadyUndone,
  });
}

function toUndoItem(item: PlannedUndo, title: string): UndoItem {
  return { itemId: item.task.id, ref: item.task.ref, title, effect: item.effect, reason: item.reason, detail: null };
}

function recordCounts(span: UndoSpan, preview: UndoAgentSessionPreview): void {
  const total = (effect: UndoEffect) => preview.items.filter((item) => item.effect === effect).length;
  const containers = (effect: UndoEffect) => preview.containers.filter((container) => container.effect === effect).length;
  const docCount = (effect: UndoEffect) => preview.docs.filter((doc) => doc.effect === effect).length;
  span.setAttribute(ATTRIBUTES.undoArchiveCount, total('archive'));
  span.setAttribute(ATTRIBUTES.undoRestoreCount, total('restore'));
  span.setAttribute(ATTRIBUTES.undoPreserveCount, total('preserve'));
  span.setAttribute(ATTRIBUTES.undoConflictCount, total('conflict'));
  span.setAttribute(ATTRIBUTES.undoCommentDeleteCount, preview.comments.length);
  span.setAttribute(ATTRIBUTES.undoContainerArchiveCount, containers('archive'));
  span.setAttribute(ATTRIBUTES.undoContainerPreserveCount, containers('preserve'));
  span.setAttribute(ATTRIBUTES.undoDocArchiveCount, docCount('archive'));
  span.setAttribute(ATTRIBUTES.undoDocPreserveCount, docCount('preserve'));
}

function parseSessionId(span: UndoSpan, value: string): AgentSessionId {
  const id = parseOrFail(AgentSessionId, value, ['sessionId']);
  span.setAttribute(ATTRIBUTES.sessionId, id);
  return id;
}

export async function previewUndoAgentSession(
  db: Database,
  context: ExecutionContextInput,
  sessionId: string,
): Promise<UndoAgentSessionPreview> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.sessionUndoPreview, spanAttributes(ctx, FEATURES.agents), async (span) => {
    const id = parseSessionId(span, sessionId);
    return inTransaction(db, async (tx) => {
      await assertUserActor(tx, ctx);
      const session = await findSession(tx, ctx.workspaceId, id, false);
      const plan = await readPlan(tx, ctx.workspaceId, id, session.agentActorId, false, new Date());
      const taskItems = [
        ...plan.tasks.items.map((item) => toUndoItem(item, item.task.title)),
        ...plan.taskWrites.plan.items
          .filter((item) => item.ownerType !== 'doc')
          .map((item) => toTaskWriteItem(plan.taskWrites, item)),
      ];
      const docItems = plan.taskWrites.plan.items
        .filter((item) => item.ownerType === 'doc')
        .map((item) => toDocWriteItem(plan.taskWrites, item));
      const preview = describePlan(id, plan, taskItems, docItems);
      recordCounts(span, preview);
      return preview;
    });
  });
}

async function archive(tx: Transaction, task: TaskOutput) {
  const [row] = await tx
    .update(items)
    .set({ archivedAt: sql`now()`, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(items.workspaceId, task.workspaceId), eq(items.id, task.id)))
    .returning({ revision: items.revision, archivedAt: items.archivedAt });
  const archived = Archived.parse(row);
  return { revision: archived.revision, before: { archivedAt: null }, after: { archivedAt: archived.archivedAt.toISOString() } };
}

async function compensate(tx: Transaction, ctx: ExecutionContext, item: PlannedUndo, traceId: string | null, indexing: IndexingQueue | null): Promise<UndoItem> {
  const record = async (applied: { readonly revision: number; readonly before: object; readonly after: object }, title: string) => {
    await tx.insert(activity).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: UNDO_SESSION_OPERATION,
      itemId: item.task.id,
      before: applied.before,
      after: applied.after,
      revision: applied.revision,
      compensatedActivityId: item.compensatedActivityId,
      traceId,
      sessionId: null,
    });
    return toUndoItem(item, title);
  };
  if (item.effect === 'archive') return record(await archive(tx, item.task), item.task.title);
  if (item.restore !== null) {
    const parentRevision = item.content === null ? null : await applyContentUndo(tx, ctx, item.task, item.content, traceId, indexing);
    const revision =
      item.content === null || Object.keys(item.restore.after).length > 0
        ? await applyChanges(tx, item.task, item.restore.after)
        : (parentRevision ?? (await bumpRevision(tx, item.task, {})));
    return record({ revision, ...item.restore }, item.restore.after.title ?? item.task.title);
  }
  return toUndoItem(item, item.task.title);
}

async function deleteComment(tx: Transaction, ctx: ExecutionContext, planned: PlannedCommentDelete, traceId: string | null): Promise<void> {
  const { comment } = planned;
  await tx
    .update(comments)
    .set({ deletedAt: sql`clock_timestamp()` })
    .where(and(eq(comments.workspaceId, ctx.workspaceId), eq(comments.id, comment.id)));
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: UNDO_SESSION_OPERATION,
    itemId: null,
    before: { commentId: comment.id, taskId: comment.taskId },
    after: null,
    revision: null,
    compensatedActivityId: comment.activityId,
    traceId,
    sessionId: null,
  });
}

const DocUndone = z.object({ archivedAt: z.date().nullable(), deletedAt: z.date().nullable(), revision: z.int().min(1) });

async function applyDocUndo(tx: Transaction, ctx: ExecutionContext, planned: PlannedDoc, traceId: string | null): Promise<string | null> {
  const { doc, target } = planned;
  if (target === null) return null;
  const created = planned.reason === 'created_by_session';
  const archivedChanges = target.archived !== doc.archived;
  const deletedChanges = target.deleted !== doc.deleted;
  const [row] = await tx
    .update(items)
    .set({
      ...(archivedChanges ? { archivedAt: target.archived ? sql`now()` : null } : {}),
      ...(deletedChanges ? { deletedAt: target.deleted ? sql`now()` : null, deletedByActorId: target.deleted ? ctx.actorId : null } : {}),
      ...(created ? {} : { revision: sql`${items.revision} + 1`, updatedAt: sql`now()` }),
    })
    .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, doc.id)))
    .returning({ archivedAt: items.archivedAt, deletedAt: items.deletedAt, revision: items.revision });
  const done = DocUndone.parse(row);
  const iso = (value: Date | null) => value?.toISOString() ?? null;
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: UNDO_SESSION_OPERATION,
    itemId: doc.id,
    before: { ...(archivedChanges || created ? { archivedAt: doc.archivedAt } : {}), ...(deletedChanges ? { deletedAt: doc.deletedAt } : {}) },
    after: { ...(archivedChanges || created ? { archivedAt: iso(done.archivedAt) } : {}), ...(deletedChanges ? { deletedAt: iso(done.deletedAt) } : {}) },
    revision: created ? null : done.revision,
    compensatedActivityId: planned.compensatedActivityId,
    traceId,
    sessionId: null,
  });
  return !target.archived && !target.deleted ? doc.id : null;
}

export class UndoDocQueueMissingError extends Error {
  override readonly name = 'UndoDocQueueMissingError';

  constructor() {
    super('the session undo has doc text to bring back and the core has no doc-ops queue');
  }
}

async function applyDocTextUndo(
  tx: Transaction,
  ctx: ExecutionContext,
  sessionId: AgentSessionId,
  planned: PlannedDocText,
  queue: JobQueue | null,
  traceId: string | null,
): Promise<void> {
  if (!planned.writesUndo) return;
  if (queue === null) throw new UndoDocQueueMissingError();
  const { doc } = planned;
  const operationId = await enqueueDocUndoOperation(tx, queue, { workspaceId: ctx.workspaceId, docItemId: DocId.parse(doc.id), actorId: ctx.actorId, sessionId, traceId });
  const operations = new Map(sessionDocTexts(doc).map((write) => [write.activityId, write.operationId]));
  for (const activityId of planned.compensatedActivityIds) {
    await tx.insert(activity).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: UNDO_SESSION_OPERATION,
      itemId: doc.id,
      before: { operationId: operations.get(activityId) },
      after: { operationId },
      revision: null,
      compensatedActivityId: activityId,
      traceId,
      sessionId: null,
    });
  }
}

async function archiveContainer(tx: Transaction, ctx: ExecutionContext, planned: PlannedContainer, traceId: string | null): Promise<void> {
  const { container } = planned;
  if (planned.effect === 'preserve') return;
  await archiveContainerRow(tx, ctx, container, { operation: UNDO_SESSION_OPERATION, compensatedActivityId: container.activityId, traceId });
}

async function restoreName(tx: Transaction, ctx: ExecutionContext, planned: PlannedRename, traceId: string | null): Promise<string | null> {
  if (planned.effect === 'preserve') return null;
  const record = (itemId: string | null, before: object, after: object, revision: number | null) =>
    tx.insert(activity).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: UNDO_SESSION_OPERATION,
      itemId,
      before,
      after,
      revision,
      compensatedActivityId: planned.compensatedActivityId,
      traceId,
      sessionId: null,
    });
  if (planned.kind === 'doc') {
    const [row] = await tx
      .update(items)
      .set({ title: planned.from, revision: sql`${items.revision} + 1`, updatedAt: sql`now()` })
      .where(and(eq(items.workspaceId, ctx.workspaceId), eq(items.id, planned.id)))
      .returning({ revision: items.revision });
    await record(planned.id, { title: planned.to }, { title: planned.from }, z.int().parse(row?.revision));
    return planned.id;
  }
  const table = { space: spaces, folder: folders, list: lists }[planned.kind];
  await tx
    .update(table)
    .set({ name: planned.from })
    .where(and(eq(table.workspaceId, ctx.workspaceId), eq(table.id, planned.id)));
  await record(null, { kind: planned.kind, id: planned.id, name: planned.to }, { kind: planned.kind, id: planned.id, name: planned.from }, null);
  return null;
}

export async function undoAgentSession(
  db: Database,
  context: ExecutionContextInput,
  sessionId: string,
  idempotencyKey: string,
  now: Date | undefined,
  indexingSource: IndexingSource | null,
  jobQueue: JobQueueSource,
): Promise<UndoAgentSessionResult> {
  const clock = now ?? new Date();
  return executeIdempotentWrite(db, context, idempotencyKey, {
    access: 'user',
    span: SPAN_NAMES.sessionUndo,
    feature: FEATURES.agents,
    operation: UNDO_SESSION_OPERATION,
    normalize: () => parseOrFail(AgentSessionId, sessionId, ['sessionId']),
    hash: (id) => ({ sessionId: id }),
    storedSchema: StoredUndoResponse,
    prepare: async (id, span) => {
      span.setAttribute(ATTRIBUTES.sessionId, id);
      return { indexing: await resolveIndexingQueue(indexingSource), docOps: await resolveDocCloseQueue(jobQueue) };
    },
    onReplay: (stored, span) => {
      recordCounts(span, stored);
    },
    run: async ({ tx, ctx, request: id, traceId, span, prepared: { indexing, docOps } }) => {
      const session = await findSession(tx, ctx.workspaceId, id, true);
      if (session.endedAt === null) {
        await tx
          .update(agentSessions)
          .set({ endedAt: periodEndOnUndo(session, clock) })
          .where(and(eq(agentSessions.workspaceId, ctx.workspaceId), eq(agentSessions.id, id)));
      }
      const plan = await readPlan(tx, ctx.workspaceId, id, session.agentActorId, true, clock);
      const applied: UndoItem[] = [];
      const docApplied: UndoDoc[] = [];
      for (const item of plan.tasks.items) applied.push(await compensate(tx, ctx, item, traceId, indexing));
      for (const item of await applyTaskWritesUndo(tx, ctx, plan.taskWrites, traceId, clock)) {
        if (item.ownerType === 'doc') docApplied.push(toDocWriteItem(plan.taskWrites, item));
        else applied.push(toTaskWriteItem(plan.taskWrites, item));
      }
      await refreshReminderTimes(
        tx,
        ctx.workspaceId,
        plan.tasks.items.map((item) => item.task.id),
      );
      await deleteUnusedSessionTags(tx, ctx, id, session.agentActorId, traceId);
      for (const planned of plan.comments.comments) await deleteComment(tx, ctx, planned, traceId);
      await enqueueIndexing(tx, indexing, ctx.workspaceId, [
        ...plan.tasks.items.map((item) => item.task.id),
        ...plan.comments.comments.map((planned) => planned.comment.taskId),
      ]);
      const renamedDocIds: string[] = [];
      for (const planned of plan.docs.docs) {
        const docId = await applyDocUndo(tx, ctx, planned, traceId);
        if (docId !== null) renamedDocIds.push(docId);
      }
      for (const planned of plan.docs.texts) await applyDocTextUndo(tx, ctx, id, planned, docOps, traceId);
      for (const planned of plan.moves.moves) {
        await applyMoveBack(tx, ctx, planned, { operation: UNDO_SESSION_OPERATION, compensatedActivityId: planned.compensatedActivityId, indexing, traceId });
      }
      for (const planned of plan.containers.containers) await archiveContainer(tx, ctx, planned, traceId);
      for (const planned of plan.renames.renames) {
        const docId = await restoreName(tx, ctx, planned, traceId);
        if (docId !== null) renamedDocIds.push(docId);
      }
      await enqueueIndexing(tx, indexing, ctx.workspaceId, renamedDocIds);
      const response = UndoAgentSessionResponse.parse(describePlan(id, plan, applied, docApplied));
      recordCounts(span, response);
      return { stored: response, fresh: response };
    },
  });
}

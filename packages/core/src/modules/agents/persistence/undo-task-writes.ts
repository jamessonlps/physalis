import {
  ADD_LINK_OPERATION,
  DocId,
  DocRef,
  REMOVE_LINK_OPERATION,
  ReminderTrigger,
  TaskId,
  TaskRef,
  UndoDoc,
  type AgentSessionId,
  type ExecutionContext,
  type TaskOutput,
  type UndoDetail,
  type UndoItem,
  type WorkspaceId,
} from '@physalis/contracts';
import { activity, attachments, files, items, links } from '@physalis/db';
import { and, asc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  attachmentPairKey,
  docLinkItemIds,
  linkMayComeBack,
  linksToRecreate,
  linksToRemove,
  planTaskWritesUndo,
  recreatedEnds,
  recurrenceTaskIds,
  TASK_WRITE_UNDO_OPERATIONS,
  taskWriteTaskIds,
  touchedAttachmentFiles,
  touchedLinkIds,
  touchedReminderIds,
  type PlannedTaskWrite,
  type RecreateRefusal,
  type TaskWriteActivity,
  type TaskWritesPlan,
} from '../domain/undo-task-writes.ts';
import { lockFilesInOrder } from '../../files/index.ts';
import {
  deleteManualLink,
  insertManualLink,
  insertTaskDocLink,
  linkFileToOwner,
  linkRefusal,
  lockManualLink,
  relationSeenFrom,
  removeTaskDocLink,
  taskDocLinkRefusal,
  unlinkAttachmentFromOwner,
  writeLinkActivity,
  type LinkEnds,
  type PendingTaskDocLink,
} from '../../task-content/index.ts';
import { publicRecurrence, readRecurrenceState, writeRecurrence } from '../../tasks/index.ts';
import {
  ADD_REMINDER_OPERATION,
  markReminderRemoved,
  readTouchedReminders,
  reminderFireAt,
  REMOVE_REMINDER_OPERATION,
  restoreRemovedReminder,
  type TouchedReminder,
} from '../../reminders/index.ts';
import { lockItemLinks, type Transaction } from '../../../shared/persistence/index.ts';

const ActivityRow = z.object({ id: z.uuid(), operation: z.string(), itemId: z.uuid(), itemType: z.enum(['task', 'doc']), before: z.unknown(), after: z.unknown() });
const IdRow = z.object({ id: z.uuid() });
const RefRow = z.object({ id: z.uuid(), ref: z.string() });
const LockedLink = z.object({ id: z.uuid(), kind: z.enum(['blocks', 'related']), fromItemId: z.uuid(), toItemId: z.uuid() });

export interface TouchedDocState {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly gone: boolean;
}

export async function sessionTaskWriteActivities(tx: Transaction, workspaceId: WorkspaceId, sessionId: AgentSessionId, agentActorId: string): Promise<TaskWriteActivity[]> {
  const rows = await tx
    .select({ id: activity.id, operation: activity.operation, itemId: activity.itemId, itemType: items.type, before: activity.before, after: activity.after })
    .from(activity)
    .innerJoin(items, and(eq(items.workspaceId, activity.workspaceId), eq(items.id, activity.itemId)))
    .where(
      and(
        eq(activity.workspaceId, workspaceId),
        eq(activity.sessionId, sessionId),
        eq(activity.actorId, agentActorId),
        isNotNull(activity.itemId),
        inArray(activity.operation, [...TASK_WRITE_UNDO_OPERATIONS]),
      ),
    )
    .orderBy(asc(activity.createdAt), asc(activity.id));
  return rows.map((row) => ActivityRow.parse(row));
}

export interface TaskWritesUndo {
  readonly plan: TaskWritesPlan;
  readonly tasks: ReadonlyMap<string, TaskOutput>;
  readonly docs: ReadonlyMap<string, TouchedDocState>;
  readonly deletedIds: ReadonlySet<string>;
  readonly reminders: ReadonlyMap<string, TouchedReminder>;
}

async function existingLinks(tx: Transaction, workspaceId: WorkspaceId, activities: readonly TaskWriteActivity[], lock: boolean): Promise<Set<string>> {
  const ids = touchedLinkIds(activities);
  const query = tx
    .select({ id: links.id })
    .from(links)
    .where(and(eq(links.workspaceId, workspaceId), eq(links.category, 'manual'), inArray(links.id, ids)))
    .orderBy(asc(links.id));
  const rows = lock ? await query.for('update') : await query;
  return new Set(rows.map((row) => IdRow.parse(row).id));
}

function isDue(reminder: TouchedReminder, dueDate: string | null, now: Date): boolean {
  if (reminder.state !== 'scheduled') return true;
  const instant = reminderFireAt(reminder.trigger, dueDate, reminder.timeZone);
  return instant !== null && instant.getTime() <= now.getTime();
}

const TouchedReminderRow = z.object({ id: z.uuid(), taskId: z.uuid(), trigger: ReminderTrigger, state: z.string(), removed: z.boolean(), timeZone: z.string() });
const TouchedTask = z.object({ id: TaskId, ref: TaskRef, title: z.string(), dueDate: z.string().nullable() });

export interface TaskWritesRead {
  readonly activities: readonly TaskWriteActivity[];
  readonly tasks: ReadonlyMap<string, TaskOutput>;
  readonly docs: ReadonlyMap<string, TouchedDocState>;
  readonly deletedIds: ReadonlySet<string>;
  readonly existing: ReadonlySet<string>;
  readonly recurrences: ReadonlyMap<string, ReturnType<typeof publicRecurrence>>;
  readonly reminders: readonly TouchedReminder[];
  readonly attachments: ReadonlyMap<string, { readonly activeAttachmentId: string | null; readonly fileAvailable: boolean }>;
  readonly compensated: ReadonlySet<string>;
  readonly now: Date;
}

const FileStateUndoRow = z.object({ id: z.uuid(), state: z.enum(['pending', 'available', 'deleted']) });
const ActivePairRow = z.object({ id: z.uuid(), ownerItemId: z.uuid(), fileItemId: z.uuid() });

async function readTouchedAttachments(tx: Transaction, workspaceId: WorkspaceId, activities: readonly TaskWriteActivity[], lock: boolean) {
  const touched = touchedAttachmentFiles(activities);
  const result = new Map<string, { readonly activeAttachmentId: string | null; readonly fileAvailable: boolean }>();
  if (touched.length === 0) return result;
  const fileIds = [...new Set(touched.map((item) => item.fileId))];
  const ownerIds = [...new Set(touched.map((item) => item.ownerId))];
  if (lock) await lockFilesInOrder(tx, workspaceId, fileIds);
  const pairQuery = tx
    .select({ id: attachments.id, ownerItemId: attachments.ownerItemId, fileItemId: attachments.fileItemId })
    .from(attachments)
    .where(and(eq(attachments.workspaceId, workspaceId), inArray(attachments.ownerItemId, ownerIds), inArray(attachments.fileItemId, fileIds), isNull(attachments.deletedAt)))
    .orderBy(asc(attachments.id));
  const pairRows = lock ? await pairQuery.for('update') : await pairQuery;
  const activePairs = new Map(pairRows.map((row) => ActivePairRow.parse(row)).map((row) => [attachmentPairKey(row.ownerItemId, row.fileItemId), row.id]));
  const fileRows = await tx
    .select({ id: files.itemId, state: files.state })
    .from(files)
    .where(and(eq(files.workspaceId, workspaceId), inArray(files.itemId, fileIds)));
  const availableFiles = new Set(fileRows.map((row) => FileStateUndoRow.parse(row)).filter((row) => row.state === 'available').map((row) => row.id));
  for (const entry of touched) {
    const key = attachmentPairKey(entry.ownerId, entry.fileId);
    result.set(key, {
      activeAttachmentId: activePairs.get(key) ?? null,
      fileAvailable: availableFiles.has(entry.fileId),
    });
  }
  return result;
}

export async function readTaskWritesUndo(
  tx: Transaction,
  workspaceId: WorkspaceId,
  activities: readonly TaskWriteActivity[],
  tasksNow: readonly TaskOutput[],
  docsNow: ReadonlyMap<string, TouchedDocState>,
  deletedIds: ReadonlySet<string>,
  lock: boolean,
  now: Date,
): Promise<TaskWritesRead> {
  const touched = new Set(taskWriteTaskIds(activities));
  const tasks = new Map<string, TaskOutput>(tasksNow.filter((task) => touched.has(task.id)).map((task) => [task.id, task]));
  if (lock) await lockItemLinks(tx, workspaceId, docLinkItemIds(activities));
  const existing = await existingLinks(tx, workspaceId, activities, lock);
  const recurrences = new Map<string, ReturnType<typeof publicRecurrence>>();
  for (const taskId of recurrenceTaskIds(activities)) recurrences.set(taskId, publicRecurrence((await readRecurrenceState(tx, workspaceId, taskId)).stored));
  const reminders = await readTouchedReminders(tx, workspaceId, touchedReminderIds(activities), lock);
  const attachmentsState = await readTouchedAttachments(tx, workspaceId, activities, lock);
  const compensatedRows = await tx
    .select({ id: activity.compensatedActivityId })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), inArray(activity.compensatedActivityId, activities.map((entry) => entry.id))));
  return {
    activities,
    tasks,
    docs: docsNow,
    deletedIds,
    existing,
    recurrences,
    reminders,
    attachments: attachmentsState,
    compensated: new Set(compensatedRows.map((row) => z.uuid().parse(row.id))),
    now,
  };
}

export async function planTaskWrites(tx: Transaction, workspaceId: WorkspaceId, read: TaskWritesRead, settled: ReadonlySet<string>): Promise<TaskWritesUndo> {
  const { activities, tasks, docs } = read;
  const gone = new Map([...tasks.values()].map((task) => [task.id, { gone: task.archivedAt !== null || read.deletedIds.has(task.id) }]));
  const docsGone = new Map([...docs.values()].map((doc) => [doc.id, { gone: doc.gone }]));
  const removing = linksToRemove(activities, read.existing, settled);
  const refusals = new Map<string, RecreateRefusal | null>();
  const added: LinkEnds[] = [];
  const addedDocLinks: PendingTaskDocLink[] = [];
  for (const link of linksToRecreate(activities)) {
    if (!linkMayComeBack(link, { tasks: gone, docs: docsGone, settled })) continue;
    if (link.otherKind === 'doc') {
      const refusal = await taskDocLinkRefusal(tx, workspaceId, link.taskId, link.otherId, removing, addedDocLinks);
      refusals.set(link.linkId, refusal);
      if (refusal === null) addedDocLinks.push({ taskId: link.taskId, docId: link.otherId });
      continue;
    }
    const ends = recreatedEnds(link);
    const refusal = await linkRefusal(tx, workspaceId, ends, removing, added);
    refusals.set(link.linkId, refusal);
    if (refusal === null) added.push(ends);
  }
  const plan = planTaskWritesUndo(activities, {
    tasks: gone,
    docs: docsGone,
    links: read.existing,
    refusals,
    recurrences: read.recurrences,
    reminders: new Map(
      read.reminders.map((reminder) => [reminder.id, { removed: reminder.removed, due: isDue(reminder, TouchedTask.parse(tasks.get(reminder.taskId)).dueDate, read.now) }]),
    ),
    attachments: read.attachments,
    compensated: read.compensated,
    settled,
  });
  return { plan, tasks, docs, deletedIds: read.deletedIds, reminders: new Map(read.reminders.map((reminder) => [reminder.id, reminder])) };
}

function detailOf(undo: TaskWritesUndo, item: PlannedTaskWrite): UndoDetail {
  const { subject } = item;
  switch (subject.kind) {
    case 'link': {
      if (subject.otherKind === 'doc') {
        const doc = subject.otherId === null ? undefined : undo.docs.get(subject.otherId);
        return { kind: 'link', relation: subject.relation, otherRef: doc !== undefined && !doc.gone ? DocRef.parse(doc.ref) : null };
      }
      const other = subject.otherId === null ? undefined : undo.tasks.get(subject.otherId);
      const seen = other !== undefined && other.archivedAt === null && !undo.deletedIds.has(other.id);
      return { kind: 'link', relation: subject.relation, otherRef: seen ? other.ref : null };
    }
    case 'reminder':
      return { kind: 'reminder', trigger: TouchedReminderRow.parse(undo.reminders.get(subject.reminderId)).trigger };
    case 'recurrence':
      return { kind: 'recurrence', before: subject.before };
    case 'attachment':
      return { kind: 'attachment', name: subject.name };
  }
}

export function toTaskWriteItem(undo: TaskWritesUndo, item: PlannedTaskWrite): UndoItem {
  const task = TouchedTask.parse(undo.tasks.get(item.taskId));
  return { itemId: task.id, ref: task.ref, title: task.title, effect: item.effect, reason: item.reason, detail: detailOf(undo, item) };
}

const TouchedDoc = z.object({ id: DocId, ref: DocRef, title: z.string() });

export function toDocWriteItem(undo: TaskWritesUndo, item: PlannedTaskWrite): UndoDoc {
  const doc = TouchedDoc.parse(undo.docs.get(item.taskId));
  return UndoDoc.parse({
    docId: doc.id,
    ref: doc.ref,
    title: doc.title,
    effect: item.effect,
    reason: item.reason,
    detail: detailOf(undo, item),
  });
}

async function refOf(tx: Transaction, workspaceId: WorkspaceId, taskId: string): Promise<{ id: string; ref: string }> {
  const [row] = await tx.select({ id: items.id, ref: items.ref }).from(items).where(and(eq(items.workspaceId, workspaceId), eq(items.id, taskId)));
  return RefRow.parse(row);
}

async function applyRow(tx: Transaction, ctx: ExecutionContext, undo: TaskWritesUndo, item: PlannedTaskWrite, traceId: string | null, now: Date): Promise<PlannedTaskWrite> {
  const { action } = item;
  if (action === null) return item;
  const origin = { sessionId: null, compensatedActivityId: item.compensatedActivityId };
  const record = (operation: string, before: object | null, after: object | null) =>
    tx.insert(activity).values({ workspaceId: ctx.workspaceId, actorId: ctx.actorId, operation, itemId: item.taskId, before, after, revision: null, traceId, ...origin });
  switch (action.kind) {
    case 'remove_link': {
      if (action.otherKind === 'doc') {
        const task = await refOf(tx, ctx.workspaceId, action.taskId);
        await removeTaskDocLink(tx, ctx, traceId, task, action.linkId, origin);
        return item;
      }
      const found = LockedLink.parse(await lockManualLink(tx, ctx.workspaceId, action.taskId, action.linkId));
      const task = await refOf(tx, ctx.workspaceId, action.taskId);
      const other = await refOf(tx, ctx.workspaceId, found.fromItemId === task.id ? found.toItemId : found.fromItemId);
      await deleteManualLink(tx, ctx.workspaceId, found.id);
      await writeLinkActivity(tx, ctx, traceId, REMOVE_LINK_OPERATION, { linkId: found.id, relation: relationSeenFrom(found.kind, found.fromItemId, task.id), task, other }, origin);
      return item;
    }
    case 'recreate_link': {
      const task = await refOf(tx, ctx.workspaceId, action.taskId);
      const other = await refOf(tx, ctx.workspaceId, action.otherId);
      if (action.otherKind === 'doc') {
        const linkId = await insertTaskDocLink(tx, ctx, action.taskId, action.otherId);
        await writeLinkActivity(tx, ctx, traceId, ADD_LINK_OPERATION, { linkId, relation: action.relation, task, other: { ...other, kind: 'doc' } }, origin);
        return item;
      }
      const linkId = await insertManualLink(tx, ctx, recreatedEnds(action));
      await writeLinkActivity(tx, ctx, traceId, ADD_LINK_OPERATION, { linkId, relation: action.relation, task, other }, origin);
      return item;
    }
    case 'set_recurrence': {
      const task = TouchedTask.parse(undo.tasks.get(action.taskId));
      await writeRecurrence(tx, ctx, task, action.recurrence, now, { traceId, ...origin });
      return item;
    }
    case 'remove_reminder': {
      const reminder = TouchedReminderRow.parse(undo.reminders.get(action.reminderId));
      await markReminderRemoved(tx, ctx.workspaceId, reminder.id, now);
      await record(REMOVE_REMINDER_OPERATION, { ...reminder.trigger, reminderId: reminder.id }, null);
      return item;
    }
    case 'restore_reminder': {
      const reminder = TouchedReminderRow.parse(undo.reminders.get(action.reminderId));
      await restoreRemovedReminder(tx, ctx.workspaceId, reminder);
      await record(ADD_REMINDER_OPERATION, null, { ...reminder.trigger, reminderId: reminder.id });
      return item;
    }
    case 'remove_attachment': {
      await unlinkAttachmentFromOwner(tx, ctx, {
        ownerId: action.ownerId,
        ownerType: action.ownerType,
        attachmentId: action.attachmentId,
        fileId: action.fileId,
        fileName: action.name,
        traceId,
        sessionId: null,
        compensatedActivityId: item.compensatedActivityId,
        recordActivity: true,
      });
      return item;
    }
    case 'recreate_attachment': {
      await linkFileToOwner(tx, ctx, {
        ownerId: action.ownerId,
        ownerType: action.ownerType,
        fileId: action.fileId,
        fileName: action.name,
        traceId,
        sessionId: null,
        compensatedActivityId: item.compensatedActivityId,
        recordActivity: true,
      });
      return item;
    }
  }
}

export async function applyTaskWritesUndo(tx: Transaction, ctx: ExecutionContext, undo: TaskWritesUndo, traceId: string | null, now: Date): Promise<PlannedTaskWrite[]> {
  const applied = [...undo.plan.items];
  const removal = (item: PlannedTaskWrite) => item.action !== null && item.action.kind === 'remove_link';
  const attachRecreate = (item: PlannedTaskWrite) => item.action !== null && item.action.kind === 'recreate_attachment';
  const indexed = applied.map((item, index) => ({ item, index }));
  const ordered = [
    ...indexed.filter(({ item }) => removal(item)),
    ...indexed.filter(({ item }) => attachRecreate(item)),
    ...indexed.filter(({ item }) => !removal(item) && !attachRecreate(item)),
  ];
  for (const { item, index } of ordered) {
    applied[index] = await applyRow(tx, ctx, undo, item, traceId, now);
  }
  return applied;
}

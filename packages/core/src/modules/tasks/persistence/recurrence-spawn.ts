import { IanaTimeZone, ListId, StatusGroup, TASK_REF_PREFIX, type ExecutionContext, type TaskOutput, type TaskRef, type WorkspaceId } from '@physalis/contracts';
import {
  activity,
  actors,
  checklistItems,
  checklists,
  fieldDefs,
  fieldLists,
  fieldValues,
  items,
  itemTags,
  reminders,
  statuses,
  tags,
  tasks,
  users,
} from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CREATE_TASK_OPERATION } from '../domain/create-task.ts';
import { nextOccurrenceDate, occurrenceBase, shiftedStartDate, SPAWN_OCCURRENCE_OPERATION } from '../domain/recurrence.ts';
import { effectiveFireAt } from '../../reminders/index.ts';
import { localDate } from '../../../shared/domain/index.ts';
import { formatTaskRef } from '../../../shared/domain/index.ts';
import { resolveStatus } from '../../hierarchy/index.ts';
import { triggerOf } from '../../reminders/index.ts';
import { searchVector, taskLocatorCondition } from '../../../shared/persistence/index.ts';
import { positionAtEnd } from './siblings.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { allocateRefNumber, lockListPositions, lockWorkspaceStructure } from '../../../shared/persistence/index.ts';
import { ownerTimeZone, readRecurrenceState } from './task-recurrence.ts';
import { ITEM_ROW_COLUMNS, TASK_COLUMNS, toTaskOutput } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const InsertedItem = z.object({ id: z.uuid() });
export async function lockForOccurrence(tx: Transaction, workspaceId: WorkspaceId, locator: string): Promise<boolean> {
  const [row] = await tx
    .select({ listId: tasks.listId })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .where(and(eq(tasks.workspaceId, workspaceId), taskLocatorCondition(locator), isNull(items.deletedAt), isNotNull(tasks.recurrence)));
  if (row === undefined) return false;
  await lockWorkspaceStructure(tx, workspaceId);
  await lockListPositions(tx, workspaceId, ListId.parse(row.listId));
  return true;
}

const StatusGroupRow = z.object({ id: z.uuid(), group: StatusGroup });

export async function entersClosedGroup(tx: Transaction, workspaceId: WorkspaceId, fromStatusId: string, toStatusId: string): Promise<boolean> {
  const rows = (
    await tx
      .select({ id: statuses.id, group: statuses.group })
      .from(statuses)
      .where(and(eq(statuses.workspaceId, workspaceId), inArray(statuses.id, [fromStatusId, toStatusId])))
  ).map((row) => StatusGroupRow.parse(row));
  const groupOf = new Map(rows.map((row) => [row.id, row.group]));
  return groupOf.get(fromStatusId) !== 'closed' && groupOf.get(toStatusId) === 'closed';
}

export interface SpawnOccurrenceInput {
  readonly ctx: ExecutionContext;
  readonly task: TaskOutput;
  readonly traceId: string | null;
  readonly sessionId: string | null;
  readonly now: Date;
}

export interface SpawnedOccurrence {
  readonly id: string;
  readonly ref: TaskRef;
  readonly dueDate: string;
}

async function copyTags(tx: Transaction, workspaceId: WorkspaceId, fromId: string, toId: string): Promise<void> {
  const rows = await tx
    .select({ tagId: itemTags.tagId, position: itemTags.position })
    .from(itemTags)
    .innerJoin(tags, and(eq(tags.workspaceId, itemTags.workspaceId), eq(tags.id, itemTags.tagId)))
    .where(and(eq(itemTags.workspaceId, workspaceId), eq(itemTags.itemId, fromId)))
    .orderBy(asc(itemTags.position), asc(itemTags.tagId))
    .for('key share', { of: tags });
  if (rows.length === 0) return;
  await tx.insert(itemTags).values(rows.map((row) => ({ workspaceId, itemId: toId, tagId: row.tagId, position: row.position })));
}

async function copyFieldValues(tx: Transaction, workspaceId: WorkspaceId, listId: string, fromId: string, toId: string): Promise<void> {
  const rows = await tx
    .select({
      fieldId: fieldValues.fieldId,
      fieldType: fieldValues.fieldType,
      valueText: fieldValues.valueText,
      valueNumber: fieldValues.valueNumber,
      valueDate: fieldValues.valueDate,
      optionId: fieldValues.optionId,
    })
    .from(fieldValues)
    .innerJoin(fieldDefs, and(eq(fieldDefs.workspaceId, fieldValues.workspaceId), eq(fieldDefs.id, fieldValues.fieldId)))
    .innerJoin(
      fieldLists,
      and(eq(fieldLists.workspaceId, fieldValues.workspaceId), eq(fieldLists.fieldId, fieldValues.fieldId), eq(fieldLists.listId, listId)),
    )
    .where(and(eq(fieldValues.workspaceId, workspaceId), eq(fieldValues.itemId, fromId)))
    .orderBy(asc(fieldValues.fieldId))
    .for('key share', { of: fieldDefs });
  if (rows.length === 0) return;
  await tx.insert(fieldValues).values(rows.map((row) => ({ ...row, workspaceId, itemId: toId })));
}

const ChecklistRow = z.object({ id: z.uuid(), title: z.string() });

async function copyChecklists(tx: Transaction, workspaceId: WorkspaceId, fromId: string, toId: string): Promise<void> {
  const sources = (
    await tx
      .select({ id: checklists.id, title: checklists.title })
      .from(checklists)
      .where(and(eq(checklists.workspaceId, workspaceId), eq(checklists.itemId, fromId)))
      .orderBy(asc(checklists.createdAt), asc(checklists.id))
  ).map((row) => ChecklistRow.parse(row));
  for (const [index, source] of sources.entries()) {
    const [created] = await tx
      .insert(checklists)
      .values({ workspaceId, itemId: toId, title: source.title, createdAt: sql`now() + ${index} * interval '1 microsecond'` })
      .returning({ id: checklists.id });
    const { id } = InsertedItem.parse(created);
    const entries = await tx
      .select({ text: checklistItems.text, position: checklistItems.position })
      .from(checklistItems)
      .where(and(eq(checklistItems.workspaceId, workspaceId), eq(checklistItems.checklistId, source.id)))
      .orderBy(asc(checklistItems.position), asc(checklistItems.id));
    if (entries.length > 0) {
      await tx.insert(checklistItems).values(entries.map((entry) => ({ workspaceId, checklistId: id, text: entry.text, position: entry.position, done: false })));
    }
  }
}

const ReminderSource = z.object({
  authorActorId: z.uuid(),
  triggerKind: z.literal('before_due'),
  daysBefore: z.int(),
  timeOfDay: z.string(),
  at: z.null(),
  timeZone: IanaTimeZone,
});

async function copyReminders(tx: Transaction, workspaceId: WorkspaceId, fromId: string, toId: string, dueDate: string, now: Date): Promise<void> {
  const sources = (
    await tx
      .select({
        authorActorId: reminders.authorActorId,
        triggerKind: reminders.triggerKind,
        daysBefore: reminders.daysBefore,
        timeOfDay: reminders.timeOfDay,
        at: reminders.at,
        timeZone: users.timezone,
      })
      .from(reminders)
      .innerJoin(actors, and(eq(actors.workspaceId, reminders.workspaceId), eq(actors.id, reminders.authorActorId)))
      .innerJoin(users, eq(users.id, actors.userId))
      .where(
        and(eq(reminders.workspaceId, workspaceId), eq(reminders.itemId, fromId), eq(reminders.triggerKind, 'before_due'), isNull(reminders.deletedAt)),
      )
      .orderBy(asc(reminders.createdAt), asc(reminders.id))
  ).map((row) => ReminderSource.parse(row));
  const state = { dueDate, statusGroup: 'not_started', archived: false, deleted: false } as const;
  const copies = sources.flatMap((source) => {
    const fireAt = effectiveFireAt(triggerOf(source), state, source.timeZone);
    if (fireAt === null || fireAt.getTime() <= now.getTime()) return [];
    return [{ workspaceId, itemId: toId, authorActorId: source.authorActorId, triggerKind: 'before_due' as const, daysBefore: source.daysBefore, timeOfDay: source.timeOfDay, fireAt }];
  });
  if (copies.length > 0) await tx.insert(reminders).values(copies);
}

export async function spawnOccurrence(tx: Transaction, input: SpawnOccurrenceInput): Promise<SpawnedOccurrence | null> {
  const { ctx } = input;
  const source = input.task;
  const state = await readRecurrenceState(tx, ctx.workspaceId, source.id);
  if (state.stored === null || state.spawnedTaskId !== null) return null;
  const stored = state.stored;
  return withSpan(SPAN_NAMES.taskRecurrenceSpawn, spanAttributes(ctx, FEATURES.recurrence), async () => {
    const today = localDate(input.now, await ownerTimeZone(tx, ctx.workspaceId));
    const dueDate = nextOccurrenceDate(stored, stored.anchorDay, occurrenceBase(stored, source.dueDate, today), today);
    const statusId = await resolveStatus(tx, ctx.workspaceId, source.listId, null);
    const position = await positionAtEnd(tx, { workspaceId: ctx.workspaceId, listId: source.listId, parentTaskId: source.parentTaskId });
    const ref = formatTaskRef(await allocateRefNumber(tx, ctx.workspaceId, TASK_REF_PREFIX));

    const [item] = await tx
      .insert(items)
      .values({ workspaceId: ctx.workspaceId, type: 'task', title: source.title, ref, revision: 1, authorActorId: ctx.actorId })
      .returning(ITEM_ROW_COLUMNS);
    const { id } = InsertedItem.parse(item);
    const [taskRow] = await tx
      .insert(tasks)
      .values({
        itemId: id,
        workspaceId: ctx.workspaceId,
        listId: source.listId,
        parentTaskId: source.parentTaskId,
        descriptionMd: source.descriptionMd,
        statusId,
        taskType: source.taskType,
        priority: source.priority,
        startDate: shiftedStartDate(source.startDate, source.dueDate, dueDate),
        dueDate,
        assigneeActorId: source.assigneeActorId,
        estimateMinutes: source.estimateMinutes,
        position,
        recurrence: stored,
        tsv: searchVector(source.title, source.descriptionMd),
      })
      .returning(TASK_COLUMNS);
    const created = toTaskOutput({ ...item, ...taskRow, updatedByActorId: ctx.actorId });

    await copyTags(tx, ctx.workspaceId, source.id, id);
    await copyFieldValues(tx, ctx.workspaceId, source.listId, source.id, id);
    await copyChecklists(tx, ctx.workspaceId, source.id, id);
    await copyReminders(tx, ctx.workspaceId, source.id, id, dueDate, input.now);

    await tx
      .update(tasks)
      .set({ recurrenceSpawnedTaskId: id })
      .where(and(eq(tasks.workspaceId, ctx.workspaceId), eq(tasks.itemId, source.id)));
    const base = { workspaceId: ctx.workspaceId, actorId: ctx.actorId, traceId: input.traceId };
    await tx.insert(activity).values({ ...base, operation: CREATE_TASK_OPERATION, itemId: id, before: null, after: created, revision: 1, sessionId: null });
    await tx.insert(activity).values({
      ...base,
      operation: SPAWN_OCCURRENCE_OPERATION,
      itemId: source.id,
      before: null,
      after: { taskId: id, ref: created.ref, dueDate },
      revision: null,
      sessionId: input.sessionId,
    });
    return { id, ref: created.ref, dueDate };
  });
}

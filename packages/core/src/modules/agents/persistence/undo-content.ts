import { FieldId, Tag, TagId, TaskId, type AgentSessionId, type ExecutionContext, type TaskOutput, type WorkspaceId } from '@physalis/contracts';
import { activity, checklistItems, checklists, fieldDefs, fieldLists, fieldOptions, itemTags, tags } from '@physalis/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DELETE_CHECKLIST_ITEM_OPERATION, DELETE_CHECKLIST_OPERATION, UPDATE_CHECKLIST_ITEM_OPERATION } from '../../task-content/index.ts';
import { SET_TASK_PARENT_OPERATION, parentRefusal } from '../../tasks/index.ts';
import { nextTagIds } from '../domain/agent-content.ts';
import { CREATE_TAG_OPERATION } from '../../task-content/index.ts';
import { contentEvent, CONTENT_UNDO_OPERATIONS, type ContentEvent, type ContentPlan, type ContentState, type FieldRaw } from '../domain/undo-content.ts';
import type { SessionTaskActivity, UndoChild } from '../domain/undo-session.ts';
import { UNDO_SESSION_OPERATION } from '../../../shared/domain/index.ts';
import { checklistActivity, readChecklistsWhere } from '../../task-content/index.ts';
import type { IndexingQueue } from '../../../shared/persistence/index.ts';
import { positionAtEnd } from '../../tasks/index.ts';
import { applyPlaces } from '../../tasks/index.ts';
import { fieldValuesFor, tagsFor } from '../../../shared/persistence/index.ts';
import { applyTaskFields } from '../../task-content/index.ts';
import { applyTaskTags } from '../../task-content/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';
import { pruneTagFromViews } from '../../hierarchy/index.ts';

const CONTENT_OPERATIONS: ReadonlySet<string> = new Set(CONTENT_UNDO_OPERATIONS);

function eventsByTask(activities: readonly SessionTaskActivity[]): Map<string, ContentEvent[]> {
  const byTask = new Map<string, ContentEvent[]>();
  for (const entry of activities) {
    if (!CONTENT_OPERATIONS.has(entry.operation)) continue;
    byTask.set(entry.itemId, [...(byTask.get(entry.itemId) ?? []), contentEvent(entry.operation, entry.before, entry.after)]);
  }
  return byTask;
}

async function createdTags(tx: Transaction, workspaceId: WorkspaceId, tagIds: readonly string[]): Promise<Map<string, Tag>> {
  const rows = await tx
    .select({ after: activity.after })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), eq(activity.operation, CREATE_TAG_OPERATION), inArray(sql<string>`${activity.after}->>'id'`, [...tagIds])));
  return new Map(rows.map((row) => Tag.parse(row.after)).map((tag) => [tag.id, tag]));
}

function isEdited(tag: Tag, created: Tag | undefined): boolean {
  return created !== undefined && (created.name !== tag.name || created.color !== tag.color);
}

const TagLink = z.object({ itemId: z.uuid(), tagId: z.uuid() });
const FieldDefRow = z.object({ id: z.uuid(), type: z.string() });
const FieldListRow = z.object({ fieldId: z.uuid(), listId: z.uuid() });
const IdRow = z.object({ id: z.uuid() });
const ChecklistOwner = z.object({ id: z.uuid(), itemId: z.uuid() });

export async function readContentStates(
  tx: Transaction,
  workspaceId: WorkspaceId,
  activities: readonly SessionTaskActivity[],
  tasksNow: readonly TaskOutput[],
  children: readonly UndoChild[],
): Promise<Map<string, ContentState>> {
  const events = eventsByTask(activities);
  if (events.size === 0) return new Map();
  const taskIds = [...events.keys()];
  const all = [...events.values()].flat();
  const tagIds = [...new Set(all.flatMap((event) => (event.kind === 'tag' ? [event.tagId] : [])))];
  const fieldIds = [...new Set(all.flatMap((event) => (event.kind === 'field' ? [event.fieldId] : [])))];

  const applied = (
    await tx
      .select({ itemId: itemTags.itemId, tagId: itemTags.tagId })
      .from(itemTags)
      .where(and(eq(itemTags.workspaceId, workspaceId), inArray(itemTags.itemId, taskIds), inArray(itemTags.tagId, tagIds)))
  ).map((row) => TagLink.parse(row));
  const current = (
    await tx.select({ id: tags.id, name: tags.name, color: tags.color }).from(tags).where(and(eq(tags.workspaceId, workspaceId), inArray(tags.id, tagIds)))
  ).map((row) => Tag.parse(row));
  const known = new Set(current.map((tag) => tag.id));
  const created = await createdTags(tx, workspaceId, tagIds);
  const edited = new Set(current.filter((tag) => isEdited(tag, created.get(tag.id))).map((tag) => tag.id));

  const defs = new Map(
    (await tx.select({ id: fieldDefs.id, type: fieldDefs.type }).from(fieldDefs).where(and(eq(fieldDefs.workspaceId, workspaceId), inArray(fieldDefs.id, fieldIds)))).map(
      (row) => [FieldDefRow.parse(row).id, FieldDefRow.parse(row).type] as const,
    ),
  );
  const active = new Set(
    (
      await tx
        .select({ fieldId: fieldLists.fieldId, listId: fieldLists.listId })
        .from(fieldLists)
        .where(and(eq(fieldLists.workspaceId, workspaceId), inArray(fieldLists.fieldId, fieldIds)))
    ).map((row) => FieldListRow.parse(row)).map((row) => `${row.listId}:${row.fieldId}`),
  );
  const options = new Set(
    (await tx.select({ id: fieldOptions.id }).from(fieldOptions).where(and(eq(fieldOptions.workspaceId, workspaceId), inArray(fieldOptions.fieldId, fieldIds)))).map(
      (row) => IdRow.parse(row).id,
    ),
  );
  const values = await fieldValuesFor(tx, workspaceId, taskIds);

  const owners = (await tx.select({ id: checklists.id, itemId: checklists.itemId }).from(checklists).where(and(eq(checklists.workspaceId, workspaceId), inArray(checklists.itemId, taskIds)))).map((row) =>
    ChecklistOwner.parse(row),
  );
  const full = await readChecklistsWhere(
    tx,
    workspaceId,
    inArray(
      checklists.id,
      owners.map((owner) => owner.id),
    ),
  );

  const byId = new Map<string, TaskOutput>(tasksNow.map((task) => [task.id, task]));
  const states = new Map<string, ContentState>();
  for (const task of tasksNow) {
    const taskId = task.id;
    const taskEvents = events.get(taskId);
    if (taskEvents === undefined) continue;
    const mine = new Set(owners.filter((owner) => owner.itemId === taskId).map((owner) => owner.id));
    const fields = new Map<string, { current: FieldRaw; canSet: (value: FieldRaw) => boolean }>();
    for (const event of taskEvents) {
      if (event.kind !== 'field') continue;
      const type = defs.get(event.fieldId);
      if (type === undefined || !active.has(`${task.listId}:${event.fieldId}`)) continue;
      fields.set(event.fieldId, {
        current: values.get(taskId)?.[FieldId.parse(event.fieldId)] ?? null,
        canSet: (value) => value === null || type !== 'dropdown' || options.has(String(value)),
      });
    }
    const firstParent = taskEvents.find((event) => event.kind === 'parent');
    const former = firstParent !== undefined && firstParent.before !== null ? byId.get(firstParent.before) : undefined;
    const usable =
      former !== undefined &&
      parentRefusal({ listId: former.listId, parentTaskId: former.parentTaskId, archived: former.archivedAt !== null }, task.listId) === null &&
      !children.some((child) => child.parentTaskId === taskId);
    states.set(taskId, {
      tagIds: new Set(applied.filter((link) => link.itemId === taskId).map((link) => link.tagId)),
      knownTagIds: known,
      editedTagIds: edited,
      fields,
      checklists: new Map(full.filter((checklist) => mine.has(checklist.id)).map((checklist) => [checklist.id, { title: checklist.title, items: new Map(checklist.items.map((item) => [item.id, { text: item.text, done: item.done }])) }])),
      parent: { current: task.parentTaskId, usable: new Set(usable ? [former.id] : []) },
    });
  }
  return states;
}

const ItemRow = z.object({ id: z.uuid(), checklistId: z.uuid(), title: z.string(), text: z.string(), done: z.boolean() });

export async function applyContentUndo(
  tx: Transaction,
  ctx: ExecutionContext,
  task: TaskOutput,
  plan: ContentPlan,
  traceId: string | null,
  indexing: IndexingQueue | null,
): Promise<number | null> {
  const origin = { traceId, sessionId: null };
  const current = ((await tagsFor(tx, ctx.workspaceId, [task.id])).get(task.id) ?? []).map((tag) => tag.id);
  await applyTaskTags(
    tx,
    ctx,
    task,
    nextTagIds(
      current,
      plan.tagsAdd.map((id) => TagId.parse(id)),
      new Set(plan.tagsRemove.map((id) => TagId.parse(id))),
    ),
    origin,
  );
  await applyTaskFields(
    tx,
    ctx,
    task,
    plan.fields.map(({ fieldId, value }) => ({ fieldId: FieldId.parse(fieldId), value })),
    origin,
  );

  const rows = (
    await tx
      .select({ id: checklistItems.id, checklistId: checklistItems.checklistId, title: checklists.title, text: checklistItems.text, done: checklistItems.done })
      .from(checklistItems)
      .innerJoin(checklists, and(eq(checklists.workspaceId, checklistItems.workspaceId), eq(checklists.id, checklistItems.checklistId)))
      .where(and(eq(checklistItems.workspaceId, ctx.workspaceId), inArray(checklistItems.id, [...plan.itemsDelete, ...plan.itemsRestore.map((restore) => restore.itemId)])))
  ).map((row) => ItemRow.parse(row));
  const record = (operation: string, before: Record<string, unknown> | null, after: Record<string, unknown> | null) =>
    tx.insert(activity).values(checklistActivity(ctx, traceId, task.id, operation, { before, after }));
  const restores = new Map(plan.itemsRestore.map((restore) => [restore.itemId, restore]));
  for (const row of rows) {
    const restore = restores.get(row.id);
    if (restore === undefined) {
      await tx.delete(checklistItems).where(and(eq(checklistItems.workspaceId, ctx.workspaceId), eq(checklistItems.id, row.id)));
      await record(DELETE_CHECKLIST_ITEM_OPERATION, { checklistId: row.checklistId, title: row.title, text: row.text }, null);
      continue;
    }
    const next = { text: restore.text ?? row.text, done: restore.done ?? row.done };
    await tx
      .update(checklistItems)
      .set(next)
      .where(and(eq(checklistItems.workspaceId, ctx.workspaceId), eq(checklistItems.id, row.id)));
    await record(
      UPDATE_CHECKLIST_ITEM_OPERATION,
      { checklistId: row.checklistId, title: row.title, text: row.text, done: row.done },
      { checklistId: row.checklistId, title: row.title, ...next },
    );
  }
  const removed = await tx
    .select({ id: checklists.id, title: checklists.title })
    .from(checklists)
    .where(and(eq(checklists.workspaceId, ctx.workspaceId), inArray(checklists.id, [...plan.checklistsDelete])))
    .orderBy(asc(checklists.id));
  for (const checklist of removed) {
    await tx.delete(checklists).where(and(eq(checklists.workspaceId, ctx.workspaceId), eq(checklists.id, checklist.id)));
    await record(DELETE_CHECKLIST_OPERATION, { checklistId: checklist.id, title: checklist.title }, null);
  }

  if (plan.parent === null) return null;
  const parentTaskId = plan.parent.parentTaskId === null ? null : TaskId.parse(plan.parent.parentTaskId);
  const position = await positionAtEnd(tx, { workspaceId: ctx.workspaceId, listId: task.listId, parentTaskId });
  const revision = z.int().parse((await applyPlaces(tx, ctx.workspaceId, [{ id: task.id, listId: task.listId, statusId: task.statusId, parentTaskId, position }], indexing)).get(task.id));
  await tx.insert(activity).values({
    workspaceId: ctx.workspaceId,
    actorId: ctx.actorId,
    operation: SET_TASK_PARENT_OPERATION,
    itemId: task.id,
    before: { parentTaskId: task.parentTaskId, position: task.position },
    after: { parentTaskId, position },
    revision,
    traceId,
    sessionId: null,
  });
  return revision;
}

const CreatedTag = z.object({ activityId: z.uuid(), after: Tag });

export async function deleteUnusedSessionTags(
  tx: Transaction,
  ctx: ExecutionContext,
  sessionId: AgentSessionId,
  agentActorId: string,
  traceId: string | null,
): Promise<void> {
  const created = (
    await tx
      .select({ activityId: activity.id, after: activity.after })
      .from(activity)
      .where(
        and(
          eq(activity.workspaceId, ctx.workspaceId),
          eq(activity.sessionId, sessionId),
          eq(activity.actorId, agentActorId),
          eq(activity.operation, CREATE_TAG_OPERATION),
        ),
      )
      .orderBy(asc(activity.createdAt), asc(activity.id))
  ).map((row) => CreatedTag.parse(row));
  const ids = created.map((entry) => entry.after.id);
  const existing = (
    await tx
      .select({ id: tags.id, name: tags.name, color: tags.color })
      .from(tags)
      .where(and(eq(tags.workspaceId, ctx.workspaceId), inArray(tags.id, ids)))
      .orderBy(asc(tags.id))
      .for('update')
  ).map((row) => Tag.parse(row));
  const used = new Set(
    (await tx.selectDistinct({ id: itemTags.tagId }).from(itemTags).where(and(eq(itemTags.workspaceId, ctx.workspaceId), inArray(itemTags.tagId, ids)))).map((row) => IdRow.parse(row).id),
  );
  const alive = new Map(existing.map((tag) => [tag.id, tag]));
  for (const { activityId, after } of created) {
    const tag = alive.get(after.id);
    if (tag === undefined || used.has(tag.id) || isEdited(tag, after)) continue;
    await pruneTagFromViews(tx, ctx.workspaceId, tag.id);
    await tx.delete(tags).where(and(eq(tags.workspaceId, ctx.workspaceId), eq(tags.id, tag.id)));
    await tx.insert(activity).values({
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      operation: UNDO_SESSION_OPERATION,
      itemId: null,
      before: { tagId: tag.id, name: tag.name },
      after: null,
      revision: null,
      compensatedActivityId: activityId,
      traceId,
      sessionId: null,
    });
  }
}

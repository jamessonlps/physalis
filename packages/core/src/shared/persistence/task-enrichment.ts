import { FieldId, FieldOptionId, Tag, TaskFieldValues, TaskSummary, type FieldValue, type WorkspaceId } from '@physalis/contracts';
import { checklistItems, checklists, fieldLists, fieldValues, itemTags, items, links, statuses, tags, tasks } from '@physalis/db';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { SummaryRow, visibleTask } from './task-summary.ts';
import type { Transaction } from './transaction.ts';

const SubtaskCountRow = z.object({ parentTaskId: z.uuid(), total: z.int(), closed: z.int() });
const ChecklistCountRow = z.object({ itemId: z.uuid(), total: z.int(), closed: z.int() });
const TagRow = Tag.extend({ itemId: z.uuid() });
const BlockCountRow = z.object({ taskId: z.uuid(), total: z.int() });
const FieldValueRow = z.object({
  itemId: z.uuid(),
  fieldId: FieldId,
  valueText: z.string().nullable(),
  valueNumber: z.string().nullable(),
  valueDate: z.string().nullable(),
  optionId: FieldOptionId.nullable(),
});

export function storedFieldValue(row: { valueText: string | null; valueNumber: string | null; valueDate: string | null; optionId: string | null }): FieldValue {
  if (row.valueText !== null) return row.valueText;
  if (row.valueNumber !== null) return Number(row.valueNumber);
  if (row.valueDate !== null) return row.valueDate;
  return FieldOptionId.parse(row.optionId);
}

async function subtaskCountsFor(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]) {
  const counts = await tx
    .select({
      parentTaskId: tasks.parentTaskId,
      total: sql<number>`(count(*))::int`,
      closed: sql<number>`(count(*) filter (where ${statuses.group} = 'closed'))::int`,
    })
    .from(tasks)
    .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
    .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
    .where(and(visibleTask(workspaceId), inArray(tasks.parentTaskId, [...taskIds])))
    .groupBy(tasks.parentTaskId);
  return new Map(counts.map((count) => SubtaskCountRow.parse(count)).map((count) => [count.parentTaskId, count]));
}

export async function checklistCountsFor(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]) {
  const counts = await tx
    .select({
      itemId: checklists.itemId,
      total: sql<number>`(count(*))::int`,
      closed: sql<number>`(count(*) filter (where ${checklistItems.done}))::int`,
    })
    .from(checklists)
    .innerJoin(checklistItems, and(eq(checklistItems.workspaceId, checklists.workspaceId), eq(checklistItems.checklistId, checklists.id)))
    .where(and(eq(checklists.workspaceId, workspaceId), inArray(checklists.itemId, [...taskIds])))
    .groupBy(checklists.itemId);
  return new Map(counts.map((count) => ChecklistCountRow.parse(count)).map((count) => [count.itemId, count]));
}

export async function tagsFor(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]) {
  const rows = await tx
    .select({ itemId: itemTags.itemId, id: tags.id, name: tags.name, color: tags.color })
    .from(itemTags)
    .innerJoin(tags, and(eq(tags.workspaceId, itemTags.workspaceId), eq(tags.id, itemTags.tagId)))
    .where(and(eq(itemTags.workspaceId, workspaceId), inArray(itemTags.itemId, [...taskIds])))
    .orderBy(asc(itemTags.position), asc(itemTags.tagId));
  const byTask = new Map<string, Tag[]>();
  for (const row of rows.map((found) => TagRow.parse(found))) {
    const { itemId, ...tag } = row;
    byTask.set(itemId, [...(byTask.get(itemId) ?? []), tag]);
  }
  return byTask;
}

export async function fieldValuesFor(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]) {
  const rows = await tx
    .select({
      itemId: fieldValues.itemId,
      fieldId: fieldValues.fieldId,
      valueText: fieldValues.valueText,
      valueNumber: fieldValues.valueNumber,
      valueDate: fieldValues.valueDate,
      optionId: fieldValues.optionId,
    })
    .from(fieldValues)
    .innerJoin(tasks, and(eq(tasks.workspaceId, fieldValues.workspaceId), eq(tasks.itemId, fieldValues.itemId)))
    .innerJoin(
      fieldLists,
      and(eq(fieldLists.workspaceId, fieldValues.workspaceId), eq(fieldLists.fieldId, fieldValues.fieldId), eq(fieldLists.listId, tasks.listId)),
    )
    .where(and(eq(fieldValues.workspaceId, workspaceId), inArray(fieldValues.itemId, [...taskIds])));
  const byTask = new Map<string, Record<string, FieldValue>>();
  for (const row of rows.map((found) => FieldValueRow.parse(found))) {
    byTask.set(row.itemId, { ...byTask.get(row.itemId), [row.fieldId]: storedFieldValue(row) });
  }
  return new Map([...byTask].map(([itemId, values]) => [itemId, TaskFieldValues.parse(values)]));
}

export async function blockCountsFor(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]) {
  const countBy = async (own: typeof links.toItemId | typeof links.fromItemId, other: typeof links.toItemId | typeof links.fromItemId) => {
    const rows = await tx
      .select({ taskId: own, total: sql<number>`(count(*))::int` })
      .from(links)
      .innerJoin(items, and(eq(items.workspaceId, links.workspaceId), eq(items.id, other)))
      .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
      .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
      .where(
        and(
          eq(links.workspaceId, workspaceId),
          eq(links.category, 'manual'),
          eq(links.kind, 'blocks'),
          inArray(own, [...taskIds]),
          isNull(items.deletedAt),
          isNull(items.archivedAt),
          ne(statuses.group, 'closed'),
        ),
      )
      .groupBy(own);
    return new Map(rows.map((row) => BlockCountRow.parse(row)).map((row) => [row.taskId, row.total]));
  };
  return { blockedBy: await countBy(links.toItemId, links.fromItemId), blocking: await countBy(links.fromItemId, links.toItemId) };
}

export async function enrichSummaries(tx: Transaction, workspaceId: WorkspaceId, rows: readonly unknown[]): Promise<TaskSummary[]> {
  const parsed: SummaryRow[] = rows.map((row) => SummaryRow.parse(row));
  if (parsed.length === 0) return [];
  const ids = parsed.map((row) => row.id);
  const counts = await subtaskCountsFor(tx, workspaceId, ids);
  const tagsByTask = await tagsFor(tx, workspaceId, ids);
  const checklistCounts = await checklistCountsFor(tx, workspaceId, ids);
  const valuesByTask = await fieldValuesFor(tx, workspaceId, ids);
  const blocks = await blockCountsFor(tx, workspaceId, ids);
  return parsed.map((row) => {
    const found = counts.get(row.id);
    const progress = checklistCounts.get(row.id);
    return TaskSummary.parse({
      ...row,
      updatedAt: row.updatedAt.toISOString(),
      subtasks: { total: found?.total ?? 0, closed: found?.closed ?? 0 },
      tags: tagsByTask.get(row.id) ?? [],
      checklist: { total: progress?.total ?? 0, closed: progress?.closed ?? 0 },
      fields: valuesByTask.get(row.id) ?? {},
      blockedBy: blocks.blockedBy.get(row.id) ?? 0,
      blocking: blocks.blocking.get(row.id) ?? 0,
    });
  });
}

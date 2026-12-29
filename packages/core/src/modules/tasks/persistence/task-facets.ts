import { FieldValue, TagId, type WorkspaceId } from '@physalis/contracts';
import { fieldValues, itemTags } from '@physalis/db';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { storedFieldValue } from '../../../shared/persistence/index.ts';
import type { Transaction } from '../../../shared/persistence/index.ts';

const TagRow = z.object({ itemId: z.uuid(), tagId: TagId });
const ValueRow = z.object({
  itemId: z.uuid(),
  fieldId: z.uuid(),
  valueText: z.string().nullable(),
  valueNumber: z.string().nullable(),
  valueDate: z.string().nullable(),
  optionId: z.string().nullable(),
});

export async function tagIdsOf(tx: Transaction, workspaceId: WorkspaceId, taskIds: readonly string[]): Promise<Map<string, TagId[]>> {
  const byTask = new Map<string, TagId[]>();
  const rows = await tx
    .select({ itemId: itemTags.itemId, tagId: itemTags.tagId })
    .from(itemTags)
    .where(and(eq(itemTags.workspaceId, workspaceId), inArray(itemTags.itemId, [...taskIds])))
    .orderBy(asc(itemTags.itemId), asc(itemTags.position), asc(itemTags.tagId));
  for (const row of rows.map((raw) => TagRow.parse(raw))) byTask.set(row.itemId, [...(byTask.get(row.itemId) ?? []), row.tagId]);
  return byTask;
}

export async function fieldValuesOf(
  tx: Transaction,
  workspaceId: WorkspaceId,
  taskIds: readonly string[],
  fieldIds: readonly string[],
): Promise<Map<string, Record<string, FieldValue>>> {
  const byTask = new Map<string, Record<string, FieldValue>>();
  if (taskIds.length === 0 || fieldIds.length === 0) return byTask;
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
    .where(and(eq(fieldValues.workspaceId, workspaceId), inArray(fieldValues.itemId, [...taskIds]), inArray(fieldValues.fieldId, [...fieldIds])));
  for (const row of rows.map((raw) => ValueRow.parse(raw))) byTask.set(row.itemId, { ...byTask.get(row.itemId), [row.fieldId]: storedFieldValue(row) });
  return byTask;
}

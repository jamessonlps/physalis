import './zod-runtime.ts';
import { z } from 'zod';
import type { ValidationIssue } from './errors.ts';
import { FIELD_VALUE_CHANGES_MAX, FieldValueChange } from './field-values.ts';
import { TagId, TaskId, TaskRef } from './ids.ts';
import { TAG_IDS_MAX } from './tags.ts';
import { REVISION_MAX, TaskChanges } from './tasks.ts';

export const BULK_UPDATE_TASKS_MAX = 100;

export const TAG_IN_BOTH = 'tag_in_both';
export const TASKS_IN_DIFFERENT_LISTS = 'tasks_in_different_lists';

const Revision = z.int().min(1).max(REVISION_MAX);

export const BulkTaskItem = z.object({ taskId: TaskId, expectedRevision: Revision });
export type BulkTaskItem = z.infer<typeof BulkTaskItem>;

export const BulkChanges = TaskChanges.omit({ title: true, descriptionMd: true }).extend({
  addTagIds: z.array(TagId).max(TAG_IDS_MAX).optional(),
  removeTagIds: z.array(TagId).max(TAG_IDS_MAX).optional(),
  fields: z.array(FieldValueChange).max(FIELD_VALUE_CHANGES_MAX).optional(),
});
export type BulkChanges = z.input<typeof BulkChanges>;

export const BulkUpdateTasksInput = z.object({
  tasks: z.array(BulkTaskItem).min(1).max(BULK_UPDATE_TASKS_MAX),
  changes: BulkChanges,
});
export type BulkUpdateTasksInput = z.input<typeof BulkUpdateTasksInput>;
export type ParsedBulkUpdateTasksInput = z.output<typeof BulkUpdateTasksInput>;

export function bulkChangesIssues(changes: z.output<typeof BulkChanges>): ValidationIssue[] {
  const { addTagIds = [], removeTagIds = [], fields = [], ...core } = changes;
  const hasCore = Object.values(core).some((value) => value !== undefined);
  if (!hasCore && addTagIds.length === 0 && removeTagIds.length === 0 && fields.length === 0) {
    return [{ path: ['changes'], code: 'empty_changes' }];
  }
  const removed = new Set(removeTagIds);
  return addTagIds.flatMap((tagId, index) => (removed.has(tagId) ? [{ path: ['changes', 'addTagIds', index], code: TAG_IN_BOTH }] : []));
}

export const BulkChangedTask = z.object({ id: TaskId, ref: TaskRef, revision: z.int().min(2), spawnedRef: TaskRef.nullable() });
export type BulkChangedTask = z.infer<typeof BulkChangedTask>;

export const BULK_SKIP_REASONS = ['not_found', 'archived', 'conflict', 'start_after_due'] as const;
export const BulkSkipReason = z.enum(BULK_SKIP_REASONS);
export type BulkSkipReason = z.infer<typeof BulkSkipReason>;

export const BulkSkippedTask = z.object({ id: TaskId, ref: TaskRef.nullable(), reason: BulkSkipReason });
export type BulkSkippedTask = z.infer<typeof BulkSkippedTask>;

export const BulkUpdateTasksResponse = z.object({
  changed: z.array(BulkChangedTask),
  skipped: z.array(BulkSkippedTask),
  unchanged: z.array(TaskId),
});
export type BulkUpdateTasksResponse = z.infer<typeof BulkUpdateTasksResponse>;

export const UndoBulkStep = z.object({ taskId: TaskId, revision: Revision });
export type UndoBulkStep = z.infer<typeof UndoBulkStep>;

export const UndoBulkUpdateTasksInput = z.object({ steps: z.array(UndoBulkStep).min(1).max(BULK_UPDATE_TASKS_MAX) });
export type UndoBulkUpdateTasksInput = z.input<typeof UndoBulkUpdateTasksInput>;
export type ParsedUndoBulkUpdateTasksInput = z.output<typeof UndoBulkUpdateTasksInput>;

export const UNDO_BULK_EFFECTS = ['restored', 'kept'] as const;
export const UndoBulkEffect = z.enum(UNDO_BULK_EFFECTS);
export type UndoBulkEffect = z.infer<typeof UndoBulkEffect>;

export const UNDO_BULK_REASONS = ['changed_after_bulk'] as const;
export const UndoBulkReason = z.enum(UNDO_BULK_REASONS);
export type UndoBulkReason = z.infer<typeof UndoBulkReason>;

export const UndoBulkResult = z.object({
  id: TaskId,
  ref: TaskRef,
  effect: UndoBulkEffect,
  reason: UndoBulkReason.nullable(),
  keptOccurrence: TaskRef.nullable(),
});
export type UndoBulkResult = z.infer<typeof UndoBulkResult>;

export const UndoBulkUpdateTasksResponse = z.object({ items: z.array(UndoBulkResult) });
export type UndoBulkUpdateTasksResponse = z.infer<typeof UndoBulkUpdateTasksResponse>;

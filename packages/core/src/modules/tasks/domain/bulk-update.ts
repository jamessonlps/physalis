import {
  bulkChangesIssues,
  BulkChanges,
  BulkUpdateTasksInput,
  conflict,
  FieldId,
  FieldValue,
  TagId,
  TaskId,
  notFound,
  TaskChanges,
  TaskRef,
  UndoBulkUpdateTasksInput,
  validation,
  type BulkSkipReason,
  type DomainError,
  type FieldType,
  type FieldValueInput,
  type TaskChangeField,
  type ValidationIssue,
} from '@physalis/contracts';
import { z } from 'zod';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { DUPLICATE_TASK } from './move-tasks.ts';
import { comparePositions } from '../../../shared/domain/index.ts';
import { requestHash, type CanonicalValue } from '../../../shared/domain/index.ts';
import { diffTaskChanges, mergedDateIssues, type TaskFieldChanges, type TaskFieldDiff, type TaskFieldValues } from './update-task.ts';

export const BULK_UPDATE_TASKS_OPERATION = 'bulk_update_tasks';
export const UNDO_BULK_UPDATE_TASKS_OPERATION = 'undo_bulk_update_tasks';

export const DUPLICATE_FIELD = 'duplicate_field';

export type BulkCoreField = Exclude<TaskChangeField, 'title' | 'descriptionMd'>;
export const BULK_CORE_FIELDS = ['statusId', 'priority', 'taskType', 'startDate', 'dueDate', 'assigneeActorId', 'estimateMinutes'] as const satisfies readonly BulkCoreField[];

export type RequestedBulkTask = { readonly taskId: TaskId; readonly expectedRevision: number };

export type RequestedFieldChange = { readonly fieldId: FieldId; readonly value: FieldValueInput; readonly index: number };

export interface NormalizedBulkChanges {
  readonly core: Readonly<TaskFieldChanges>;
  readonly addTagIds: readonly TagId[];
  readonly removeTagIds: readonly TagId[];
  readonly fields: readonly RequestedFieldChange[];
}

export interface NormalizedBulkUpdate {
  readonly tasks: readonly RequestedBulkTask[];
  readonly changes: NormalizedBulkChanges;
}

function byTaskId<T extends { readonly taskId: string }>(a: T, b: T): number {
  return comparePositions(a.taskId, b.taskId);
}

export function normalizeBulkUpdateInput(value: unknown): NormalizedBulkUpdate {
  const parsed = parseOrFail(BulkUpdateTasksInput, value);
  const taskIssues: ValidationIssue[] = [];
  const unique = new Map<TaskId, RequestedBulkTask>();
  parsed.tasks.forEach((item, index) => {
    const seen = unique.get(item.taskId);
    if (seen === undefined) unique.set(item.taskId, { taskId: item.taskId, expectedRevision: item.expectedRevision });
    else if (seen.expectedRevision !== item.expectedRevision) taskIssues.push({ path: ['tasks', index, 'taskId'], code: DUPLICATE_TASK });
  });
  return { tasks: [...unique.values()].sort(byTaskId), changes: normalizeBulkChanges(parsed.changes, taskIssues) };
}

export function normalizeBulkChanges(changes: z.output<typeof BulkChanges>, otherIssues: readonly ValidationIssue[] = []): NormalizedBulkChanges {
  const issues: ValidationIssue[] = [...bulkChangesIssues(changes), ...otherIssues];
  const { addTagIds = [], removeTagIds = [], fields = [], ...raw } = changes;
  const fieldsById = new Map<FieldId, RequestedFieldChange>();
  fields.forEach((change, index) => {
    const seen = fieldsById.get(change.fieldId);
    if (seen === undefined) fieldsById.set(change.fieldId, { fieldId: change.fieldId, value: change.value, index });
    else if (seen.value !== change.value) issues.push({ path: ['changes', 'fields', index, 'fieldId'], code: DUPLICATE_FIELD });
  });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  const core: TaskFieldChanges = {};
  if (raw.statusId !== undefined) core.statusId = raw.statusId;
  if (raw.priority !== undefined) core.priority = raw.priority;
  if (raw.taskType !== undefined) core.taskType = raw.taskType;
  if (raw.startDate !== undefined) core.startDate = raw.startDate;
  if (raw.dueDate !== undefined) core.dueDate = raw.dueDate;
  if (raw.assigneeActorId !== undefined) core.assigneeActorId = raw.assigneeActorId;
  if (raw.estimateMinutes !== undefined) core.estimateMinutes = raw.estimateMinutes;
  return {
    core,
    addTagIds: [...new Set(addTagIds)],
    removeTagIds: [...new Set(removeTagIds)].sort(comparePositions),
    fields: [...fieldsById.values()].sort((a, b) => comparePositions(a.fieldId, b.fieldId)),
  };
}

export function bulkHashValue(request: NormalizedBulkUpdate): CanonicalValue {
  return {
    tasks: request.tasks,
    changes: {
      core: request.changes.core,
      addTagIds: request.changes.addTagIds,
      removeTagIds: request.changes.removeTagIds,
      fields: request.changes.fields.map(({ fieldId, value }) => ({ fieldId, value })),
    },
  };
}

export function bulkRequestHash(request: NormalizedBulkUpdate): string {
  return requestHash(BULK_UPDATE_TASKS_OPERATION, bulkHashValue(request));
}

export function finalTagIds(current: readonly TagId[], addTagIds: readonly TagId[], removeTagIds: readonly TagId[]): TagId[] {
  const removed = new Set(removeTagIds);
  const kept = current.filter((id) => !removed.has(id));
  const present = new Set(kept);
  return [...kept, ...addTagIds.filter((id) => !present.has(id))];
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export interface BulkTaskState {
  readonly id: TaskId;
  readonly ref: TaskRef;
  readonly revision: number;
  readonly archived: boolean;
  readonly inList: boolean;
  readonly values: TaskFieldValues;
  readonly tagIds: readonly TagId[];
  readonly fields: Readonly<Record<string, FieldValue>>;
}

export type BulkFieldWrite = { readonly fieldId: FieldId; readonly value: FieldValue | null };

export interface FieldValuesDiff {
  readonly before: Record<string, FieldValue | null>;
  readonly after: Record<string, FieldValue | null>;
}

export type BulkTaskPlan =
  | { readonly kind: 'skip'; readonly reason: BulkSkipReason }
  | { readonly kind: 'unchanged' }
  | {
      readonly kind: 'change';
      readonly core: TaskFieldDiff;
      readonly tags: { readonly before: readonly TagId[]; readonly after: readonly TagId[] } | null;
      readonly fields: FieldValuesDiff | null;
    };

export function planBulkTask(
  state: BulkTaskState | undefined,
  expectedRevision: number,
  changes: Pick<NormalizedBulkChanges, 'core' | 'addTagIds' | 'removeTagIds'>,
  fieldWrites: readonly BulkFieldWrite[],
): BulkTaskPlan {
  if (state === undefined) return { kind: 'skip', reason: 'not_found' };
  if (state.archived) return { kind: 'skip', reason: 'archived' };
  if (!state.inList || state.revision !== expectedRevision) return { kind: 'skip', reason: 'conflict' };
  if (mergedDateIssues(state.values, changes.core).length > 0) return { kind: 'skip', reason: 'start_after_due' };
  const core = diffTaskChanges(state.values, changes.core);
  const nextTags = finalTagIds(state.tagIds, changes.addTagIds, changes.removeTagIds);
  const tags = sameList(state.tagIds, nextTags) ? null : { before: state.tagIds, after: nextTags };
  const fields: FieldValuesDiff = { before: {}, after: {} };
  for (const write of fieldWrites) {
    const was = state.fields[write.fieldId] ?? null;
    if (was === write.value) continue;
    fields.before[write.fieldId] = was;
    fields.after[write.fieldId] = write.value;
  }
  const fieldsChanged = Object.keys(fields.after).length > 0;
  if (Object.keys(core.after).length === 0 && tags === null && !fieldsChanged) return { kind: 'unchanged' };
  return { kind: 'change', core, tags, fields: fieldsChanged ? fields : null };
}

export function bulkSkipError(reason: BulkSkipReason, core: Readonly<TaskFieldChanges>): DomainError {
  switch (reason) {
    case 'not_found':
      return notFound('task');
    case 'archived':
      return validation([{ path: ['taskId'], code: 'task_archived' }]);
    case 'conflict':
      return conflict('revision');
    case 'start_after_due':
      return validation([{ path: ['changes', core.startDate === undefined ? 'dueDate' : 'startDate'], code: 'start_after_due' }]);
  }
}

export const SpawnedPayload = z.object({ taskId: TaskId, ref: TaskRef });
export type SpawnedPayload = z.infer<typeof SpawnedPayload>;

export function bulkActivityPayload(
  plan: { readonly core: TaskFieldDiff; readonly tags: { readonly before: readonly TagId[]; readonly after: readonly TagId[] } | null; readonly fields: FieldValuesDiff | null },
  spawned: SpawnedPayload | null,
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  return {
    before: {
      ...plan.core.before,
      ...(plan.tags === null ? {} : { tagIds: plan.tags.before }),
      ...(plan.fields === null ? {} : { fields: plan.fields.before }),
    },
    after: {
      ...plan.core.after,
      ...(plan.tags === null ? {} : { tagIds: plan.tags.after }),
      ...(plan.fields === null ? {} : { fields: plan.fields.after }),
      ...(spawned === null ? {} : { spawned }),
    },
  };
}

export type RequestedBulkUndo = { readonly taskId: TaskId; readonly revision: number };

export type NormalizedUndoBulk = { readonly steps: readonly RequestedBulkUndo[] };

export function normalizeUndoBulkInput(value: unknown): NormalizedUndoBulk {
  const parsed = parseOrFail(UndoBulkUpdateTasksInput, value);
  const issues: ValidationIssue[] = [];
  const unique = new Map<TaskId, RequestedBulkUndo>();
  parsed.steps.forEach((item, index) => {
    const seen = unique.get(item.taskId);
    if (seen === undefined) unique.set(item.taskId, { taskId: item.taskId, revision: item.revision });
    else if (seen.revision !== item.revision) issues.push({ path: ['steps', index, 'taskId'], code: DUPLICATE_TASK });
  });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { steps: [...unique.values()].sort(byTaskId) };
}

const FieldValues = z.record(z.uuid(), FieldValue.nullable());

export const BulkRecordSide = TaskChanges.omit({ title: true, descriptionMd: true }).loose().extend({
  tagIds: z.array(TagId).optional(),
  fields: FieldValues.optional(),
  spawned: SpawnedPayload.optional(),
});
export type BulkRecordSide = z.infer<typeof BulkRecordSide>;

export interface BulkRecord {
  readonly before: BulkRecordSide;
  readonly after: BulkRecordSide;
}

export interface UndoBulkCatalog {
  readonly tagIds: ReadonlySet<string>;
  readonly activeFields: ReadonlyMap<string, FieldType>;
  readonly optionIds: ReadonlySet<string>;
  readonly statusIds: ReadonlySet<string>;
}

export interface UndoBulkRestore {
  readonly core: TaskFieldDiff;
  readonly tagIds: readonly TagId[] | null;
  readonly fields: readonly BulkFieldWrite[];
}

export interface UndoBulkTaskPlan {
  readonly restore: UndoBulkRestore | null;
  readonly keptOccurrence: TaskRef | null;
}

function restoreCoreField<Field extends BulkCoreField>(
  field: Field,
  current: Pick<TaskFieldValues, Field>,
  record: { readonly before: { readonly [Key in Field]?: TaskFieldValues[Key] | undefined }; readonly after: { readonly [Key in Field]?: TaskFieldValues[Key] | undefined } },
  diff: { readonly before: Pick<TaskFieldChanges, Field>; readonly after: Pick<TaskFieldChanges, Field> },
): boolean {
  const to = record.after[field];
  if (to === undefined) return true;
  const back = record.before[field];
  if (current[field] !== to || back === undefined) return false;
  diff.before[field] = current[field];
  diff.after[field] = back;
  return true;
}

export function planUndoBulkTask(
  state: BulkTaskState,
  revision: number,
  record: BulkRecord | undefined,
  catalog: UndoBulkCatalog,
): UndoBulkTaskPlan {
  if (record === undefined) return { restore: null, keptOccurrence: null };
  const keptOccurrence = record.after.spawned?.ref ?? null;
  const kept = { restore: null, keptOccurrence };
  if (state.archived || state.revision !== revision) return kept;
  const core: TaskFieldDiff = { before: {}, after: {} };
  for (const field of BULK_CORE_FIELDS) {
    if (!restoreCoreField(field, state.values, record, core)) return kept;
  }
  if (core.after.statusId !== undefined && !catalog.statusIds.has(core.after.statusId)) return kept;
  if (record.after.tagIds !== undefined && !sameList(state.tagIds, record.after.tagIds)) return kept;
  const afterFields = Object.entries(record.after.fields ?? {});
  if (afterFields.some(([fieldId, value]) => (state.fields[fieldId] ?? null) !== value)) return kept;

  const tagIds = record.after.tagIds === undefined ? null : record.before.tagIds;
  if (tagIds === undefined || (tagIds !== null && tagIds.some((id) => !catalog.tagIds.has(id)))) return kept;
  const fields = afterFields.map(([fieldId]) => ({ fieldId: FieldId.parse(fieldId), value: record.before.fields?.[fieldId] ?? null }));
  for (const write of fields) {
    const type = catalog.activeFields.get(write.fieldId);
    if (type === undefined) return kept;
    if (type === 'dropdown' && write.value !== null && !catalog.optionIds.has(String(write.value))) return kept;
  }
  return { restore: { core, tagIds, fields }, keptOccurrence };
}

export type BulkIndexOutcome =
  | { readonly kind: 'changed'; readonly taskId: string; readonly spawnedId: string | null }
  | { readonly kind: 'unchanged'; readonly taskId: string }
  | { readonly kind: 'skipped'; readonly taskId: string };

export function bulkIndexTargets(outcomes: readonly BulkIndexOutcome[]): string[] {
  const targets = outcomes.flatMap((outcome) => (outcome.kind === 'changed' ? [outcome.taskId, outcome.spawnedId] : [])).filter((id): id is string => id !== null);
  return [...new Set(targets)];
}

export function undoBulkIndexTargets(items: readonly { readonly id: string; readonly effect: 'restored' | 'kept' }[]): string[] {
  return [...new Set(items.filter((item) => item.effect === 'restored').map((item) => item.id))];
}

import {
  DESCRIPTION_MAX_LENGTH,
  TASK_CHANGE_FIELDS,
  TITLE_MAX_LENGTH,
  UpdateTaskInput,
  validation,
  type TaskChangeField,
  type TaskOutput,
  type ValidationIssue,
} from '@physalis/contracts';
import { canonicalTaskLocator, DomainFailure, parseOrFail, type TaskLocatorText } from '../../../shared/domain/index.ts';
import { normalizeText } from '../../../shared/domain/index.ts';

export const UPDATE_TASK_OPERATION = 'update_task';

export type TaskFieldValues = Readonly<Pick<TaskOutput, TaskChangeField>>;

export type TaskFieldChanges = { -readonly [Field in TaskChangeField]?: TaskFieldValues[Field] };

export type NormalizedUpdateTask = {
  readonly taskId: TaskLocatorText;
  readonly expectedRevision: number;
  readonly changes: Readonly<TaskFieldChanges>;
};

export function normalizeUpdateTaskInput(value: unknown): NormalizedUpdateTask {
  const parsed = parseOrFail(UpdateTaskInput, value);
  const raw = parsed.changes;
  const issues: ValidationIssue[] = [];
  const changes: TaskFieldChanges = {};
  if (raw.title !== undefined) {
    changes.title = normalizeText(raw.title, ['changes', 'title'], TITLE_MAX_LENGTH, issues);
  }
  if (raw.descriptionMd !== undefined) {
    changes.descriptionMd = normalizeText(raw.descriptionMd ?? '', ['changes', 'descriptionMd'], DESCRIPTION_MAX_LENGTH, issues);
  }
  if (raw.statusId !== undefined) changes.statusId = raw.statusId;
  if (raw.priority !== undefined) changes.priority = raw.priority;
  if (raw.taskType !== undefined) changes.taskType = raw.taskType;
  if (raw.startDate !== undefined) changes.startDate = raw.startDate;
  if (raw.dueDate !== undefined) changes.dueDate = raw.dueDate;
  if (raw.assigneeActorId !== undefined) changes.assigneeActorId = raw.assigneeActorId;
  if (raw.estimateMinutes !== undefined) changes.estimateMinutes = raw.estimateMinutes;
  if (Object.keys(changes).length === 0) issues.push({ path: ['changes'], code: 'empty_changes' });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { taskId: canonicalTaskLocator(parsed.taskId), expectedRevision: parsed.expectedRevision, changes };
}

export interface TaskFieldDiff {
  readonly before: TaskFieldChanges;
  readonly after: TaskFieldChanges;
}

function recordChange<Field extends TaskChangeField>(
  field: Field,
  current: Pick<TaskFieldValues, Field>,
  changes: Readonly<Pick<TaskFieldChanges, Field>>,
  diff: { readonly before: Pick<TaskFieldChanges, Field>; readonly after: Pick<TaskFieldChanges, Field> },
): void {
  const next = changes[field];
  if (next === undefined || next === current[field]) return;
  diff.before[field] = current[field];
  diff.after[field] = next;
}

export function diffTaskChanges(current: TaskFieldValues, changes: Readonly<TaskFieldChanges>): TaskFieldDiff {
  const diff: TaskFieldDiff = { before: {}, after: {} };
  for (const field of TASK_CHANGE_FIELDS) recordChange(field, current, changes, diff);
  return diff;
}

export function mergedDateIssues(current: TaskFieldValues, changes: Readonly<TaskFieldChanges>): ValidationIssue[] {
  if (changes.startDate === undefined && changes.dueDate === undefined) return [];
  const startDate = changes.startDate === undefined ? current.startDate : changes.startDate;
  const dueDate = changes.dueDate === undefined ? current.dueDate : changes.dueDate;
  if (startDate === null || dueDate === null || startDate <= dueDate) return [];
  return [{ path: ['changes', changes.startDate === undefined ? 'dueDate' : 'startDate'], code: 'start_after_due' }];
}

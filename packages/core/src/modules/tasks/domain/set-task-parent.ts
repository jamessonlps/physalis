import {
  conflict,
  notFound,
  SetTaskParentInput,
  validation,
  type ListId,
  type TaskId,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';

export const SET_TASK_PARENT_OPERATION = 'set_task_parent';

export type NormalizedSetTaskParent = {
  readonly taskId: TaskId;
  readonly expectedRevision: number;
  readonly parentTaskId: TaskId | null;
};

function refuse(code: string): DomainFailure {
  return new DomainFailure(validation([{ path: ['parentTaskId'], code }]));
}

export function normalizeSetTaskParentInput(value: unknown): NormalizedSetTaskParent {
  const parsed = parseOrFail(SetTaskParentInput, value);
  if (parsed.parentTaskId === parsed.taskId) throw refuse('parent_is_self');
  return { taskId: parsed.taskId, expectedRevision: parsed.expectedRevision, parentTaskId: parsed.parentTaskId };
}

export interface ParentRow {
  readonly listId: ListId;
  readonly parentTaskId: TaskId | null;
  readonly archived: boolean;
}

export function parentRefusal(parent: ParentRow, listId: ListId): ValidationIssue | null {
  let code: string | null = null;
  if (parent.listId !== listId) code = 'parent_outside_list';
  else if (parent.archived) code = 'parent_archived';
  else if (parent.parentTaskId !== null) code = 'parent_is_subtask';
  return code === null ? null : { path: ['parentTaskId'], code };
}

export interface ReparentedTask {
  readonly listId: ListId;
  readonly parentTaskId: TaskId | null;
  readonly revision: number;
}

export interface ParentChange {
  readonly request: NormalizedSetTaskParent;
  readonly task: ReparentedTask;
  readonly parent: ParentRow | undefined;
  readonly hasSubtasks: boolean;
}

export function assertParentChange(change: ParentChange): void {
  const { request, task } = change;
  if (task.revision !== request.expectedRevision) throw new DomainFailure(conflict('revision'));
  if (request.parentTaskId === null) {
    if (task.parentTaskId === null) throw refuse('already_root');
    return;
  }
  if (change.parent === undefined) throw new DomainFailure(notFound('task'));
  const refusal = parentRefusal(change.parent, task.listId);
  if (refusal !== null) throw new DomainFailure(validation([refusal]));
  if (change.hasSubtasks) throw refuse('task_has_subtasks');
}

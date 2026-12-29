import {
  conflict,
  duplicateStatusIssues,
  MoveTasksInput,
  notFound,
  validation,
  type ListId,
  type StatusGroup,
  type StatusId,
  type TaskId,
  type ValidationIssue,
} from '@physalis/contracts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { comparePositions } from '../../../shared/domain/index.ts';

export const MOVE_TASKS_OPERATION = 'move_tasks';

export const DUPLICATE_TASK = 'duplicate_task';

export type RequestedMove = {
  readonly taskId: TaskId;
  readonly expectedRevision: number;
};

export type RequestedMapping = {
  readonly fromStatusId: StatusId;
  readonly toStatusId: StatusId;
};

export type NormalizedMoveTasks = {
  readonly tasks: readonly RequestedMove[];
  readonly toListId: ListId;
  readonly statusMap: readonly RequestedMapping[] | null;
};

function byId<T extends { readonly taskId: string }>(a: T, b: T): number {
  return comparePositions(a.taskId, b.taskId);
}

export function normalizeMoveTasksInput(value: unknown): NormalizedMoveTasks {
  const parsed = parseOrFail(MoveTasksInput, value);
  const issues: ValidationIssue[] = [];
  const unique = new Map<TaskId, RequestedMove>();
  parsed.tasks.forEach((item, index) => {
    const seen = unique.get(item.taskId);
    if (seen === undefined) unique.set(item.taskId, { taskId: item.taskId, expectedRevision: item.expectedRevision });
    else if (seen.expectedRevision !== item.expectedRevision) issues.push({ path: ['tasks', index, 'taskId'], code: DUPLICATE_TASK });
  });
  const statusMap = parsed.statusMap ?? null;
  issues.push(...duplicateStatusIssues(statusMap ?? []));
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return {
    tasks: [...unique.values()].sort(byId),
    toListId: parsed.toListId,
    statusMap: statusMap === null ? null : statusMap.map((entry) => ({ fromStatusId: entry.fromStatusId, toStatusId: entry.toStatusId })),
  };
}

export interface MovingRow {
  readonly id: TaskId;
  readonly ref: string;
  readonly listId: ListId;
  readonly parentTaskId: TaskId | null;
  readonly statusId: StatusId;
  readonly statusGroup: StatusGroup;
  readonly position: string;
  readonly revision: number;
  readonly archived: boolean;
  readonly deleted: boolean;
}

export interface DestinationStatus {
  readonly id: StatusId;
  readonly group: StatusGroup;
  readonly isDefault: boolean;
}

export interface MovePlanInput {
  readonly request: NormalizedMoveTasks;
  readonly rows: readonly MovingRow[];
  readonly lockedListOf: ReadonlyMap<TaskId, ListId>;
  readonly destination: readonly DestinationStatus[];
}

export interface PlannedMoveTask {
  readonly task: MovingRow;
  readonly statusId: StatusId;
  readonly parentTaskId: TaskId | null;
  readonly rootTaskId: TaskId;
  readonly isRoot: boolean;
  readonly visible: boolean;
}

export interface MovePlan {
  readonly tasks: readonly PlannedMoveTask[];
}

function manualOrder(a: MovingRow, b: MovingRow): number {
  const byPosition = comparePositions(a.position, b.position);
  return byPosition !== 0 ? byPosition : comparePositions(a.id, b.id);
}

const STATUS_MAPPING: ValidationIssue = { path: ['statusMap'], code: 'status_mapping' };

function statusResolver(request: NormalizedMoveTasks, destination: readonly DestinationStatus[], issues: ValidationIssue[]) {
  const inDestination = new Set<string>(destination.map((status) => status.id));
  const defaults = new Map(destination.filter((status) => status.isDefault).map((status) => [status.group, status.id]));
  const entries = new Map((request.statusMap ?? []).map((entry, index) => [entry.fromStatusId, { ...entry, index }]));
  const add = (issue: ValidationIssue) => {
    if (!issues.some((seen) => seen.code === issue.code && seen.path.join('.') === issue.path.join('.'))) issues.push(issue);
  };
  return (task: MovingRow, visible: boolean): StatusId | null => {
    const entry = entries.get(task.statusId);
    if (entry !== undefined) {
      if (inDestination.has(entry.toStatusId)) return entry.toStatusId;
      add({ path: ['statusMap', entry.index, 'toStatusId'], code: 'status_outside_list' });
      return null;
    }
    const fallback = request.statusMap !== null && visible ? undefined : defaults.get(task.statusGroup);
    if (fallback === undefined) add(STATUS_MAPPING);
    return fallback ?? null;
  };
}

export function planMoveTasks(input: MovePlanInput): MovePlan {
  const rows = new Map(input.rows.map((row) => [row.id, row]));
  const requested = input.request.tasks.map((item) => {
    const row = rows.get(item.taskId);
    if (row === undefined || row.deleted || row.archived) throw new DomainFailure(notFound('task'));
    return { item, row };
  });
  if (requested.some(({ row }) => row.listId !== input.lockedListOf.get(row.id))) throw new DomainFailure(conflict('revision'));
  if (requested.some(({ row }) => row.listId === input.request.toListId)) {
    throw new DomainFailure(validation([{ path: ['toListId'], code: 'same_list' }]));
  }
  if (requested.some(({ item, row }) => row.revision !== item.expectedRevision)) throw new DomainFailure(conflict('revision'));

  const requestedIds = new Set<string>(requested.map(({ row }) => row.id));
  const roots = requested
    .map(({ row }) => row)
    .filter((row) => row.parentTaskId === null || !requestedIds.has(row.parentTaskId))
    .sort(manualOrder);
  const issues: ValidationIssue[] = [];
  const resolve = statusResolver(input.request, input.destination, issues);
  const planned: PlannedMoveTask[] = [];
  const plan = (task: MovingRow, rootTaskId: TaskId, visible: boolean) => {
    const statusId = resolve(task, visible);
    const isRoot = task.id === rootTaskId;
    if (statusId !== null) planned.push({ task, statusId, parentTaskId: isRoot ? null : rootTaskId, rootTaskId, isRoot, visible });
  };
  for (const root of roots) {
    plan(root, root.id, true);
    const children = input.rows.filter((row) => row.parentTaskId === root.id).sort(manualOrder);
    for (const child of children) plan(child, root.id, !child.archived && !child.deleted);
  }
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { tasks: planned };
}

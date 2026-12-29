import {
  ArchiveTasksInput,
  conflict,
  ListArchivedTasksInput,
  notFound,
  RestoreTasksInput,
  validation,
  type TaskId,
  type TaskRef,
  type ValidationIssue,
} from '@physalis/contracts';
import { z } from 'zod';
import { decodeCursor } from '../../../shared/domain/index.ts';
import { ArchivedCursorKey } from './cursor.ts';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import type { ListSearch } from './list-tasks.ts';
import { escapeLike } from '../../../shared/domain/index.ts';
import { DUPLICATE_TASK } from './move-tasks.ts';
import { comparePositions } from '../../../shared/domain/index.ts';
import { requestHash } from '../../../shared/domain/index.ts';
import { taskRefFrom } from '../../../shared/domain/index.ts';
import { hasNul } from '../../../shared/domain/index.ts';

export const ARCHIVE_TASK_OPERATION = 'archive_task';
export const RESTORE_TASK_OPERATION = 'restore_task';

export const PARENT_STILL_ARCHIVED = 'parent_still_archived';
export const NOT_ARCHIVED = 'not_archived';
export const TASK_ARCHIVED = 'task_archived';

function byId<T extends { readonly taskId: string }>(a: T, b: T): number {
  return comparePositions(a.taskId, b.taskId);
}

export type RequestedArchive = {
  readonly taskId: TaskId;
  readonly expectedRevision: number;
};

export type NormalizedArchiveTasks = {
  readonly tasks: readonly RequestedArchive[];
};

export function normalizeArchiveTasksInput(value: unknown): NormalizedArchiveTasks {
  const parsed = parseOrFail(ArchiveTasksInput, value);
  const issues: ValidationIssue[] = [];
  const unique = new Map<TaskId, RequestedArchive>();
  parsed.tasks.forEach((item, index) => {
    const seen = unique.get(item.taskId);
    if (seen === undefined) unique.set(item.taskId, { taskId: item.taskId, expectedRevision: item.expectedRevision });
    else if (seen.expectedRevision !== item.expectedRevision) issues.push({ path: ['tasks', index, 'taskId'], code: DUPLICATE_TASK });
  });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { tasks: [...unique.values()].sort(byId) };
}

export function requestIndexOf(taskIds: readonly string[]): (taskId: string) => number {
  const indexes = new Map<string, number>();
  taskIds.forEach((taskId, index) => {
    if (!indexes.has(taskId)) indexes.set(taskId, index);
  });
  return (taskId) => z.int().parse(indexes.get(taskId));
}

export interface ArchivingRow {
  readonly id: TaskId;
  readonly ref: TaskRef;
  readonly parentTaskId: TaskId | null;
  readonly revision: number;
  readonly archived: boolean;
  readonly deleted: boolean;
}

export interface ArchivePlanInput {
  readonly request: NormalizedArchiveTasks;
  readonly rows: readonly ArchivingRow[];
  readonly indexOf: (taskId: string) => number;
}

export interface ArchivePlan {
  readonly tasks: readonly ArchivingRow[];
}

export function planArchiveTasks(input: ArchivePlanInput): ArchivePlan {
  const rows = new Map(input.rows.map((row) => [row.id, row]));
  const requested = input.request.tasks.map((item) => {
    const row = rows.get(item.taskId);
    if (row === undefined || row.deleted) throw new DomainFailure(notFound('task'));
    return { item, row };
  });
  const archived = requested.filter(({ row }) => row.archived);
  if (archived.length > 0) {
    throw new DomainFailure(
      validation(archived.map(({ row }) => ({ path: ['tasks', input.indexOf(row.id), 'taskId'], code: TASK_ARCHIVED }))),
    );
  }
  if (requested.some(({ item, row }) => row.revision !== item.expectedRevision)) throw new DomainFailure(conflict('revision'));

  const requestedIds = new Set<string>(requested.map(({ row }) => row.id));
  const roots = requested.map(({ row }) => row).filter((row) => row.parentTaskId === null || !requestedIds.has(row.parentTaskId));
  const rootIds = new Set<string>(roots.map((row) => row.id));
  const children = input.rows.filter((row) => row.parentTaskId !== null && rootIds.has(row.parentTaskId) && !row.archived && !row.deleted);
  const tasks = [...roots, ...children].sort((a, b) => comparePositions(a.id, b.id));
  return { tasks };
}

export type NormalizedRestoreTasks = {
  readonly taskIds: readonly TaskId[];
};

export function normalizeRestoreTasksInput(value: unknown): NormalizedRestoreTasks {
  const parsed = parseOrFail(RestoreTasksInput, value);
  return { taskIds: [...new Set(parsed.taskIds)].sort(comparePositions) };
}

export interface RestoringRow {
  readonly id: TaskId;
  readonly ref: TaskRef;
  readonly parentTaskId: TaskId | null;
  readonly revision: number;
  readonly archivedStamp: string | null;
  readonly deleted: boolean;
}

export interface RestorePlanInput {
  readonly request: NormalizedRestoreTasks;
  readonly rows: readonly RestoringRow[];
  readonly indexOf: (taskId: string) => number;
}

export interface RestorePlan {
  readonly tasks: readonly RestoringRow[];
}

export function planRestoreTasks(input: RestorePlanInput): RestorePlan {
  const rows = new Map(input.rows.map((row) => [row.id, row]));
  const requested = input.request.taskIds.map((taskId) => {
    const row = rows.get(taskId);
    if (row === undefined || row.deleted) throw new DomainFailure(notFound('task'));
    return row;
  });
  const issues: ValidationIssue[] = [];
  const at = (row: RestoringRow) => input.indexOf(row.id);
  for (const row of requested) if (row.archivedStamp === null) issues.push({ path: ['taskIds', at(row)], code: NOT_ARCHIVED });
  if (issues.length === 0) {
    const requestedIds = new Set<string>(input.request.taskIds);
    for (const row of requested) {
      const parent = row.parentTaskId === null ? undefined : rows.get(row.parentTaskId);
      if (parent !== undefined && parent.archivedStamp !== null && !requestedIds.has(parent.id)) issues.push({ path: ['taskIds', at(row)], code: PARENT_STILL_ARCHIVED });
    }
  }
  if (issues.length > 0) throw new DomainFailure(validation(issues));

  const requestedSet = new Set<string>(input.request.taskIds);
  const together = input.rows.filter((row) => {
    if (row.deleted || row.archivedStamp === null || row.parentTaskId === null || !requestedSet.has(row.parentTaskId)) return false;
    return rows.get(row.parentTaskId)?.archivedStamp === row.archivedStamp;
  });
  const tasks = [...new Map([...requested, ...together].map((row) => [row.id, row])).values()].sort((a, b) => comparePositions(a.id, b.id));
  return { tasks };
}

export const LIST_ARCHIVED_TASKS_OPERATION = 'list_archived_tasks';

export interface NormalizedListArchived {
  readonly search: ListSearch | null;
  readonly limit: number;
  readonly after: ArchivedCursorKey | null;
  readonly queryHash: string;
}

export function normalizeListArchivedInput(value: unknown): NormalizedListArchived {
  const parsed = parseOrFail(ListArchivedTasksInput, value);
  const q = (parsed.q ?? '').normalize('NFC');
  if (hasNul(q)) throw new DomainFailure(validation([{ path: ['q'], code: 'invalid_character' }]));
  const queryHash = requestHash(LIST_ARCHIVED_TASKS_OPERATION, { q: q === '' ? null : q });
  const after = parsed.cursor === undefined || parsed.cursor === null ? null : decodeCursor(parsed.cursor, queryHash, ArchivedCursorKey);
  return { search: q === '' ? null : { exactRef: taskRefFrom(q), likeText: escapeLike(q) }, limit: parsed.limit, after, queryHash };
}

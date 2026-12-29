import './zod-runtime.ts';
import { z } from 'zod';
import { Cursor } from './cursor.ts';
import { ActorId, TaskId, TaskRef } from './ids.ts';
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX, TaskSummary } from './reads.ts';
import { SEARCH_QUERY_MAX_LENGTH } from './search.ts';
import { IsoDateTime, REVISION_MAX } from './tasks.ts';

export const ARCHIVE_TASKS_MAX = 100;

export const RESTORE_TASKS_MAX = 100;

const Revision = z.int().min(1).max(REVISION_MAX);

export const ArchiveTaskItem = z.object({ taskId: TaskId, expectedRevision: Revision });
export type ArchiveTaskItem = z.infer<typeof ArchiveTaskItem>;

export const ArchiveTasksInput = z.object({ tasks: z.array(ArchiveTaskItem).min(1).max(ARCHIVE_TASKS_MAX) });
export type ArchiveTasksInput = z.input<typeof ArchiveTasksInput>;
export type ParsedArchiveTasksInput = z.output<typeof ArchiveTasksInput>;

export const ArchivedTaskRef = z.object({
  id: TaskId,
  ref: TaskRef,
  parentTaskId: TaskId.nullable(),
  revision: z.int().min(2),
});
export type ArchivedTaskRef = z.infer<typeof ArchivedTaskRef>;

export const ArchiveTasksResponse = z.object({ archived: z.array(ArchivedTaskRef) });
export type ArchiveTasksResponse = z.infer<typeof ArchiveTasksResponse>;

export const RestoreTasksInput = z.object({ taskIds: z.array(TaskId).min(1).max(RESTORE_TASKS_MAX) });
export type RestoreTasksInput = z.input<typeof RestoreTasksInput>;
export type ParsedRestoreTasksInput = z.output<typeof RestoreTasksInput>;

export const RestoreTasksResponse = z.object({ restored: z.array(ArchivedTaskRef) });
export type RestoreTasksResponse = z.infer<typeof RestoreTasksResponse>;

export const ListArchivedTasksInput = z.object({
  q: z.string().trim().max(SEARCH_QUERY_MAX_LENGTH).optional(),
  cursor: Cursor.nullish(),
  limit: z.int().min(1).max(PAGE_LIMIT_MAX).default(PAGE_LIMIT_DEFAULT),
});
export type ListArchivedTasksInput = z.input<typeof ListArchivedTasksInput>;
export type ParsedListArchivedTasksInput = z.output<typeof ListArchivedTasksInput>;

export const ArchivedTask = z.object({
  task: TaskSummary,
  archivedAt: IsoDateTime,
  archivedByActorId: ActorId,
  subtaskCount: z.int().min(0),
});
export type ArchivedTask = z.infer<typeof ArchivedTask>;

export const ListArchivedTasksOutput = z.object({
  items: z.array(ArchivedTask),
  nextCursor: z.string().nullable(),
  total: z.int().min(0),
});
export type ListArchivedTasksOutput = z.infer<typeof ListArchivedTasksOutput>;

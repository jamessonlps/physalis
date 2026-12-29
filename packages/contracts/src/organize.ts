import './zod-runtime.ts';
import { z } from 'zod';
import type { ValidationIssue } from './errors.ts';
import { ListId, StatusId, TaskId, TaskRef } from './ids.ts';
import { REVISION_MAX } from './tasks.ts';

export const MOVE_TASKS_MAX = 100;

export const UNDO_MOVES_MAX = 1000;

export const STATUS_MAP_MAX = 1000;

export const DUPLICATE_STATUS = 'duplicate_status';

const Revision = z.int().min(1).max(REVISION_MAX);

export const MoveTaskItem = z.object({ taskId: TaskId, expectedRevision: Revision });
export type MoveTaskItem = z.infer<typeof MoveTaskItem>;

export const StatusMapping = z.object({ fromStatusId: StatusId, toStatusId: StatusId });
export type StatusMapping = z.infer<typeof StatusMapping>;

export const MoveTasksInput = z.object({
  tasks: z.array(MoveTaskItem).min(1).max(MOVE_TASKS_MAX),
  toListId: ListId,
  statusMap: z.array(StatusMapping).max(STATUS_MAP_MAX).optional(),
});
export type MoveTasksInput = z.input<typeof MoveTasksInput>;
export type ParsedMoveTasksInput = z.output<typeof MoveTasksInput>;

export function duplicateStatusIssues(statusMap: readonly StatusMapping[]): ValidationIssue[] {
  const seen = new Set<string>();
  const issues: ValidationIssue[] = [];
  statusMap.forEach((entry, index) => {
    if (seen.has(entry.fromStatusId)) issues.push({ path: ['statusMap', index, 'fromStatusId'], code: DUPLICATE_STATUS });
    seen.add(entry.fromStatusId);
  });
  return issues;
}

export const MovedTask = z.object({
  id: TaskId,
  ref: TaskRef,
  statusId: StatusId,
  parentTaskId: TaskId.nullable(),
  revision: z.int().min(2),
});
export type MovedTask = z.infer<typeof MovedTask>;

export const MoveTasksResponse = z.object({ toListId: ListId, moved: z.array(MovedTask) });
export type MoveTasksResponse = z.infer<typeof MoveTasksResponse>;

export const UndoMoveItem = z.object({ taskId: TaskId, revision: Revision });
export type UndoMoveItem = z.infer<typeof UndoMoveItem>;

export const UndoMoveTasksInput = z.object({ moves: z.array(UndoMoveItem).min(1).max(UNDO_MOVES_MAX) });
export type UndoMoveTasksInput = z.input<typeof UndoMoveTasksInput>;
export type ParsedUndoMoveTasksInput = z.output<typeof UndoMoveTasksInput>;

export const UNDO_MOVE_EFFECTS = ['restored', 'kept'] as const;
export const UndoMoveEffect = z.enum(UNDO_MOVE_EFFECTS);
export type UndoMoveEffect = z.infer<typeof UndoMoveEffect>;

export const UNDO_MOVE_REASONS = ['changed_after_move'] as const;
export const UndoMoveReason = z.enum(UNDO_MOVE_REASONS);
export type UndoMoveReason = z.infer<typeof UndoMoveReason>;

export const UndoMoveResult = z.object({
  id: TaskId,
  ref: TaskRef,
  effect: UndoMoveEffect,
  reason: UndoMoveReason.nullable(),
});
export type UndoMoveResult = z.infer<typeof UndoMoveResult>;

export const UndoMoveTasksResponse = z.object({ items: z.array(UndoMoveResult) });
export type UndoMoveTasksResponse = z.infer<typeof UndoMoveTasksResponse>;

export const SetTaskParentInput = z.object({
  taskId: TaskId,
  expectedRevision: Revision,
  parentTaskId: TaskId.nullable(),
});
export type SetTaskParentInput = z.input<typeof SetTaskParentInput>;
export type ParsedSetTaskParentInput = z.output<typeof SetTaskParentInput>;

export const SetTaskParentResponse = z.object({
  id: TaskId,
  ref: TaskRef,
  parentTaskId: TaskId.nullable(),
  revision: z.int().min(2),
});
export type SetTaskParentResponse = z.infer<typeof SetTaskParentResponse>;

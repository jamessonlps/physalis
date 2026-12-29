import {
  ListId,
  StatusId,
  TaskId,
  UndoMoveTasksInput,
  validation,
  type UndoMoveEffect,
  type UndoMoveReason,
  type ValidationIssue,
} from '@physalis/contracts';
import { z } from 'zod';
import { DomainFailure, parseOrFail } from '../../../shared/domain/index.ts';
import { DUPLICATE_TASK } from './move-tasks.ts';
import { comparePositions } from '../../../shared/domain/index.ts';

export const UNDO_MOVE_TASKS_OPERATION = 'undo_move_tasks';

export type RequestedUndo = {
  readonly taskId: TaskId;
  readonly revision: number;
};

export type NormalizedUndoMove = { readonly moves: readonly RequestedUndo[] };

export function normalizeUndoMoveInput(value: unknown): NormalizedUndoMove {
  const parsed = parseOrFail(UndoMoveTasksInput, value);
  const issues: ValidationIssue[] = [];
  const unique = new Map<TaskId, RequestedUndo>();
  parsed.moves.forEach((item, index) => {
    const seen = unique.get(item.taskId);
    if (seen === undefined) unique.set(item.taskId, { taskId: item.taskId, revision: item.revision });
    else if (seen.revision !== item.revision) issues.push({ path: ['moves', index, 'taskId'], code: DUPLICATE_TASK });
  });
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return { moves: [...unique.values()].sort((a, b) => comparePositions(a.taskId, b.taskId)) };
}

export const MovePlace = z.object({
  listId: ListId,
  statusId: StatusId,
  parentTaskId: TaskId.nullable(),
  position: z.string().min(1),
});
export type MovePlace = z.infer<typeof MovePlace>;

export const MoveAfter = MovePlace.extend({ rootTaskId: TaskId });
export type MoveAfter = z.infer<typeof MoveAfter>;

export interface MoveRecord {
  readonly itemId: TaskId;
  readonly revision: number;
  readonly before: MovePlace;
  readonly after: MoveAfter;
}

export interface UndoTaskRow {
  readonly id: TaskId;
  readonly ref: string;
  readonly revision: number;
  readonly listId: ListId;
  readonly parentTaskId: TaskId | null;
  readonly statusId: StatusId;
  readonly position: string;
  readonly archived: boolean;
}

export interface FormerParent {
  readonly listId: ListId;
  readonly parentTaskId: TaskId | null;
  readonly archived: boolean;
  readonly deleted: boolean;
}

export interface UndoUnit {
  readonly root: UndoTaskRow | undefined;
  readonly children: readonly UndoTaskRow[];
}

export interface UndoMovePlanInput {
  readonly items: readonly { readonly item: RequestedUndo; readonly task: UndoTaskRow }[];
  readonly record: (itemId: TaskId, revision: number) => MoveRecord | undefined;
  readonly unit: (rootId: TaskId) => UndoUnit;
  readonly formerParent: (parentId: TaskId) => FormerParent | undefined;
  readonly statusExists: (statusId: StatusId) => boolean;
}

export interface UndoRestore {
  readonly task: UndoTaskRow;
  readonly to: MovePlace;
}

export interface UndoMoveItemPlan {
  readonly task: UndoTaskRow;
  readonly effect: UndoMoveEffect;
  readonly reason: UndoMoveReason | null;
}

export interface UndoMovePlan {
  readonly items: readonly UndoMoveItemPlan[];
  readonly restores: readonly UndoRestore[];
}

function formerParentAccepts(former: FormerParent | undefined, listId: ListId): boolean {
  if (former === undefined || former.deleted || former.archived) return false;
  return former.parentTaskId === null && former.listId === listId;
}

export function planUndoMove(input: UndoMovePlanInput): UndoMovePlan {
  const restoresOf = (rootId: TaskId): readonly UndoRestore[] | null => {
    const unit = input.unit(rootId);
    if (unit.root === undefined) return null;
    const moved = (task: UndoTaskRow): MovePlace | null => {
      const record = input.record(task.id, task.revision);
      return record?.after.rootTaskId === rootId ? record.before : null;
    };
    const place = moved(unit.root);
    if (place === null) return null;
    const restores: UndoRestore[] = [{ task: unit.root, to: place }];
    for (const task of unit.children) {
      const to = moved(task);
      if (to === null) return null;
      restores.push({ task, to });
    }
    if (place.parentTaskId !== null && !formerParentAccepts(input.formerParent(place.parentTaskId), place.listId)) return null;
    if (restores.some((restore) => !input.statusExists(restore.to.statusId))) return null;
    const members = new Set<string>(restores.map((restore) => restore.task.id));
    if (input.items.some(({ item, task }) => members.has(task.id) && item.revision !== task.revision)) return null;
    return restores;
  };

  const roots = input.items.map(({ item, task }) => {
    const record = task.revision === item.revision ? input.record(task.id, item.revision) : undefined;
    return { task, rootId: record?.after.rootTaskId ?? null };
  });
  const itemRoots = [...new Set(roots.flatMap(({ rootId }) => (rootId === null ? [] : [rootId])))];
  const restores = itemRoots.flatMap((rootId) => restoresOf(rootId) ?? []);
  const restored = new Set<string>(restores.map((restore) => restore.task.id));
  const items = roots.map(({ task }): UndoMoveItemPlan =>
    restored.has(task.id) ? { task, effect: 'restored', reason: null } : { task, effect: 'kept', reason: 'changed_after_move' },
  );
  return { items, restores };
}

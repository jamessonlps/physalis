import { ReorderTaskInput, type StatusId, type TaskId, type ValidationIssue, validation } from '@physalis/contracts';
import { DomainFailure, neighborGap, parseOrFail, planPlacement } from '../../../shared/domain/index.ts';

export const REORDER_TASK_OPERATION = 'reorder_task';

export type NormalizedReorderTask = {
  readonly taskId: TaskId;
  readonly expectedRevision: number;
  readonly statusId: StatusId | null;
  readonly beforeTaskId: TaskId | null;
  readonly afterTaskId: TaskId | null;
};

export function normalizeReorderTaskInput(value: unknown): NormalizedReorderTask {
  const parsed = parseOrFail(ReorderTaskInput, value);
  const issues: ValidationIssue[] = [];
  if (parsed.beforeTaskId === parsed.taskId) issues.push({ path: ['beforeTaskId'], code: 'neighbor_is_task' });
  if (parsed.afterTaskId === parsed.taskId) {
    issues.push({ path: ['afterTaskId'], code: 'neighbor_is_task' });
  } else if (parsed.afterTaskId !== null && parsed.afterTaskId === parsed.beforeTaskId) {
    issues.push({ path: ['afterTaskId'], code: 'same_neighbor' });
  }
  if (issues.length > 0) throw new DomainFailure(validation(issues));
  return {
    taskId: parsed.taskId,
    expectedRevision: parsed.expectedRevision,
    statusId: parsed.statusId ?? null,
    beforeTaskId: parsed.beforeTaskId,
    afterTaskId: parsed.afterTaskId,
  };
}

export interface ColumnTask {
  readonly id: string;
  readonly position: string;
}

export type NeighborRequest = Pick<NormalizedReorderTask, 'beforeTaskId' | 'afterTaskId'>;

export function requestedGap(column: readonly ColumnTask[], request: NeighborRequest): number {
  return neighborGap(column, { before: request.beforeTaskId, after: request.afterTaskId });
}

export interface PlannedMove {
  readonly unchanged: boolean;
  readonly lower: string | null;
  readonly upper: string | null;
}

export function planMove(column: readonly ColumnTask[], taskId: TaskId, request: NeighborRequest): PlannedMove {
  const placement = planPlacement(column, taskId, { before: request.beforeTaskId, after: request.afterTaskId });
  return { unchanged: placement.unchanged, lower: placement.lower?.position ?? null, upper: placement.upper?.position ?? null };
}

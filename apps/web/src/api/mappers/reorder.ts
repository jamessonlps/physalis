import type { MoveRequest } from '../endpoints/reorder';

export interface MoveIntent {
  taskId: string;
  toStatusId?: string;
  beforeId: string | null;
  afterId: string | null;
}

export function moveRequestOf(intent: MoveIntent, currentStatusId: string | null, expectedRevision: number): MoveRequest {
  const changesColumn = intent.toStatusId !== undefined && intent.toStatusId !== currentStatusId;
  return {
    taskId: intent.taskId,
    body: {
      expectedRevision,
      ...(changesColumn ? { statusId: intent.toStatusId } : {}),
      beforeTaskId: intent.beforeId,
      afterTaskId: intent.afterId,
    },
  };
}

export type Placement = { kind: 'after'; id: string } | { kind: 'before'; id: string } | { kind: 'end' };

export function placementOf(beforeId: string | null, afterId: string | null): Placement {
  if (beforeId !== null) return { kind: 'after', id: beforeId };
  if (afterId !== null) return { kind: 'before', id: afterId };
  return { kind: 'end' };
}

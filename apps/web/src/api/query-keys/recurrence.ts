import { keysAffectedByTaskWrite, queryKeys } from './index';

export const recurrenceKeys = {
  task: (workspaceId: string, taskRef: string) => [...queryKeys.task(workspaceId, taskRef), 'recurrence'] as const,
};

export function keysAffectedByRecurrenceWrite(workspaceId: string): (readonly unknown[])[] {
  return [queryKeys.tasks(workspaceId)];
}

export function keysAffectedBySpawnedOccurrence(workspaceId: string): (readonly unknown[])[] {
  return keysAffectedByTaskWrite(workspaceId);
}

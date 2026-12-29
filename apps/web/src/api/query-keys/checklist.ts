import { keysAffectedByTaskWrite, queryKeys } from './index';

export const CHECKLISTS_SEGMENT = 'checklists';

export const checklistKeys = {
  task: (workspaceId: string, taskRef: string) => [...queryKeys.task(workspaceId, taskRef), CHECKLISTS_SEGMENT] as const,
  isTaskKey: (key: readonly unknown[]) => key.length === 5 && key[4] === CHECKLISTS_SEGMENT,
};

export function keysAffectedByChecklistWrite(workspaceId: string): (readonly unknown[])[] {
  return keysAffectedByTaskWrite(workspaceId);
}

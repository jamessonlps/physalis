import { keysAffectedByTaskWrite, queryKeys } from './index';
import { viewKeys } from './view';

export const tagKeys = {
  all: (workspaceId: string) => [...queryKeys.workspace(workspaceId), 'tags'] as const,
  task: (workspaceId: string, taskRef: string) => [...queryKeys.task(workspaceId, taskRef), 'tags'] as const,
};

export function keysAffectedByTagWrite(workspaceId: string): (readonly unknown[])[] {
  return [tagKeys.all(workspaceId), viewKeys.all(workspaceId), ...keysAffectedByTaskWrite(workspaceId)];
}

export function keysOfTagCatalog(workspaceId: string): (readonly unknown[])[] {
  return [tagKeys.all(workspaceId)];
}
